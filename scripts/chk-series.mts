/**
 * chk-series.mts —— 系列圣经：第 2 本里，上一本的伙伴还在不在（2026-12-07）
 *
 * ```bash
 * node scripts/chk-series.mts
 * ```
 *
 * 它不联网、不花钱、不启浏览器：整条路是 `series-store.ts` + `engine/plan.ts`
 *   + 一份写死的替身（`scripts/fixtures/series-bible.json`）。
 *
 * 四段，缺一不可：
 *
 * 1. **第 1 本**：盘上有一份 `story.json` → `resolveSeries` 数出"这是第 2 本"，
 *    并从锚点现场提一份圣经、落进 `series/<id>/bible.json`。
 * 2. **接上了**：第 2 本的正文里两个名字都在 → `kept`，一版就过，
 *    而且提示词里真有那一段（带名字、带"第 2 本"）。
 * 3. **没接上**：同一份漏人的正文，试满 `SERIES_ATTEMPTS` 次 → 照常交付、
 *    `degraded`、发一条非致命的 `series-degraded`。**不抛错**是这一条的重点。
 * 4. **空对照**：同一份漏人的正文，**不给系列** → 只调一次模型、没有 `series` 字段、
 *    交出来的正文与第 3 段逐页相同。
 *
 * ★ 3 与 4 必须是**同一份正文**。这样两次读数之间的差就只剩"接不接系列"这一个变量：
 *   接上时多出的那一次调用、那条 `degraded`、那个 `series` 字段，都只能是系列检查做的。
 *   换成两份不同的正文，3 与 4 的差就说不清是"系列在起作用"还是"替身换了一段字"。
 *
 * ★ 它证不到的那一格，照实说：HTTP 那一层（`POST /api/books` 在流里调
 *   `resolveSeries`、把 `provenance.series` 写进 `story.json`）与书架那颗
 *   「接着写」的入口不在这条脚本里——那边是 `typecheck` 与手点验的。
 */
import { readFile } from 'node:fs/promises'

import { planStory } from '../src/lib/engine/plan.ts'
import { SERIES_ATTEMPTS } from '../src/lib/engine/series.ts'
import { createMemoryStore } from '../src/lib/engine/providers/stores.ts'
import { STUB_CARD_ID, STUB_CHILD } from '../src/lib/stub-fixture.ts'
import { readSeriesBible, resolveSeries } from '../src/lib/series-store.ts'
import { storyPathOf, type StoryDraft } from '../src/lib/story-draft.ts'
import type { EngineEvent, EngineEventPayload } from '../src/lib/engine/events.ts'
import type { TextGenerator, TextRequest, TextResponse } from '../src/lib/engine/providers/types.ts'
import type { StoryPlanInput } from '../src/lib/prompts/story-plan.ts'

type Node = { scene: string; body: string[]; imagePrompt: string; mood: string }
type Draft = { title: string; nodes: Node[] }
type Fixture = {
  world: string
  characters: { name: string; note: string }[]
  anchorTitle: string
  anchor: Draft
  next: Draft
  nextMissing: Draft
}

/** 锚点那本书的书号。★ 形状与 `isBookId` 一致（字母数字下划线） */
const ANCHOR_ID = 'chk_series_anchor'

/** 提取那一步的 system 开头。替身靠它认出"这是要圣经，不是要故事" */
const EXTRACT_MARK = '你是绘本系列的设定整理员'

const INPUT: StoryPlanInput = {
  childName: STUB_CHILD.name,
  nameReading: STUB_CHILD.nameReading,
  ageBand: STUB_CHILD.ageBand,
  interestTags: STUB_CHILD.interestTags,
  lookTags: STUB_CHILD.lookTags,
  theme: '潮水退下去的时候',
  form: 'solo',
  pages: 4,
}

let failed = 0
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    process.stdout.write(`通过    ${name}\n`)
  } else {
    failed += 1
    process.stdout.write(`没通过  ${name}${detail ? ` —— ${detail}` : ''}\n`)
  }
}

type Seen = { req: TextRequest; text: string }

/** 一份按请求内容回字的替身，并把每次请求原样留着（判据要看"提示词里有没有那一段"） */
function scriptedText(replyOf: (req: TextRequest) => string): {
  text: TextGenerator
  seen: Seen[]
} {
  const seen: Seen[] = []
  const answer = (req: TextRequest): TextResponse => {
    const text = replyOf(req)
    seen.push({ req, text })
    return { text, modelId: 'chk-series@stub' }
  }
  return {
    seen,
    text: {
      id: 'chk-series@stub',
      modelId: 'chk-series@stub',
      async complete(req) {
        return answer(req)
      },
      async stream(req, _budget, onDelta) {
        const response = answer(req)
        onDelta({ text: response.text, streamed: false })
        return response
      },
    },
  }
}

function isExtract(req: TextRequest): boolean {
  return (req.system ?? '').includes(EXTRACT_MARK)
}

/**
 * 一份请求里的提示词全文。
 * ★ 圣经那一段在**用户**消息里（`prompts/story-plan.ts` 的 `bookIntroLines`），
 *   不在 system 里——判据写成只查 system 的话，"注入生效了"这条会恒假。
 *   两边都读，是为了这一条判据不依赖"作者把它放在了哪一半"。
 */
function promptOf(req: TextRequest): string {
  return `${req.system ?? ''}\n${req.user ?? ''}`
}

function isPlan(req: TextRequest): boolean {
  return !isExtract(req)
}

/** 一页正文里有没有这个名字（`seriesViolations` 的判据：正文，逐字） */
function pagesWithName(draft: Draft, name: string): number {
  return draft.nodes.filter((node) => node.body.some((line) => line.includes(name))).length
}

function pagesWithNameInTree(nodes: readonly { body: string[] }[], name: string): number {
  return nodes.filter((node) => node.body.some((line) => line.includes(name))).length
}

function collector(): { events: EngineEvent[]; emit: (payload: EngineEventPayload) => void } {
  const events: EngineEvent[] = []
  let seq = 0
  return {
    events,
    emit: (payload) => {
      seq += 1
      events.push({ seq, at: 0, stage: 'planning', ...payload } as unknown as EngineEvent)
    },
  }
}

async function main(): Promise<void> {
  const fixture = JSON.parse(
    await readFile('scripts/fixtures/series-bible.json', 'utf8'),
  ) as Fixture
  process.stdout.write('系列圣经自查 · 盘上一本 + 接着写一本 + 空对照\n\n')

  /* ── 1. 第 1 本落在盘上 ─────────────────────────────────────────── */

  const store = createMemoryStore()
  const anchorDraft: StoryDraft = {
    bookId: ANCHOR_ID,
    input: {
      child: STUB_CHILD,
      cardId: STUB_CARD_ID,
      cardRevision: 1,
      theme: '潮水退下去的时候',
      form: 'solo',
      pages: fixture.anchor.nodes.length,
    },
    doc: fixture.anchor,
    provenance: { modelId: 'chk-series@stub', promptVersion: 'story-plan@v7', attempts: 1 },
    planMs: 10,
    createdAt: 1,
  }
  await store.putJson({ path: storyPathOf(ANCHOR_ID), value: anchorDraft })

  const extractionText = scriptedText((req) =>
    isExtract(req) ? JSON.stringify({ world: fixture.world, characters: fixture.characters }) : '',
  )
  const series = await resolveSeries({ store, seriesId: ANCHOR_ID, text: extractionText.text })

  check('数出"这是第 2 本"（盘上有第 1 本）', series.order === 2, `order=${series.order}`)
  check(
    '圣经从锚点现场提出来，并且落了盘',
    series.bible !== undefined && (await readSeriesBible(store, ANCHOR_ID)) !== null,
  )
  check(
    '盘上那份圣经的系列号与请求一致',
    (await readSeriesBible(store, ANCHOR_ID))?.seriesId === ANCHOR_ID,
  )
  check('提取只调了一次模型（一版就给出合法 JSON）', extractionText.seen.length === 1)

  if (!series.bible) {
    process.stdout.write('\n圣经没提出来，后面三段无从谈起。\n')
    process.exitCode = 1
    return
  }
  const bible = series.bible
  const names = bible.characters.map((character) => character.name)

  check(
    '替身那份正文里，两个名字都真的出现过（判据不是"文件里写了就成立"）',
    names.every((name) => pagesWithName(fixture.anchor, name) >= 1),
    names.map((name) => `${name}=${pagesWithName(fixture.anchor, name)} 页`).join(' '),
  )

  const seriesInput: StoryPlanInput = {
    ...INPUT,
    series: { id: series.id, order: series.order, bible },
  }

  /* ── 2. 接上了：kept，一版就过 ──────────────────────────────────── */

  const keptText = scriptedText(() => JSON.stringify(fixture.next))
  const kept = collector()
  const keptOutcome = await planStory(seriesInput, {
    text: keptText.text,
    form: 'solo',
    maxAttempts: 3,
    emit: kept.emit,
  })

  check('接上时 status 是 kept', keptOutcome.series?.status === 'kept')
  check('接上时一版就过（checks=1，没有多余的重写）', keptOutcome.series?.checks === 1)
  check('kept 时 misses 是空数组', (keptOutcome.series?.misses ?? []).length === 0)
  check(
    '第 2 本的正文里，每个圣经名字都逐字出现过至少一次',
    names.every((name) => pagesWithNameInTree(keptOutcome.tree.nodes, name) >= 1),
    names
      .map((name) => `${name}=${pagesWithNameInTree(keptOutcome.tree.nodes, name)} 页`)
      .join(' '),
  )
  const keptPlans = keptText.seen.filter((item) => isPlan(item.req))
  check('只调了一次"写故事"（提取那一步在这条路上不再发生）', keptPlans.length === 1)
  const keptPrompt = keptPlans[0] ? promptOf(keptPlans[0].req) : ''
  check(
    '提示词里带着那一段：第几本 + 名字',
    keptPrompt.includes(`【这一本是系列里的第 ${series.order} 本`) &&
      names.every((name) => keptPrompt.includes(name)),
  )

  /* ── 3. 没接上：试满次数，照常交付 ──────────────────────────────── */

  const missText = scriptedText(() => JSON.stringify(fixture.nextMissing))
  const miss = collector()
  const missOutcome = await planStory(seriesInput, {
    text: missText.text,
    form: 'solo',
    maxAttempts: 3,
    emit: miss.emit,
  })

  const missPlans = missText.seen.filter((item) => isPlan(item.req))
  check(
    `漏了人：写到第 ${SERIES_ATTEMPTS} 版就停（不跟着 maxAttempts=3 走）`,
    missPlans.length === SERIES_ATTEMPTS,
    `实际 ${missPlans.length} 次`,
  )
  check('两次都没接上：**书照常交付**（有完整的树）', missOutcome.tree.nodes.length > 0)
  check('两次都没接上：status 是 degraded', missOutcome.series?.status === 'degraded')
  check(
    'degraded 的 misses 里写着漏掉的那个名字',
    missOutcome.series?.misses.some((item) => item.name === '阿婆') === true,
    JSON.stringify(missOutcome.series?.misses),
  )
  const degradedEvents = miss.events.filter(
    (event) => event.kind === 'error' && event.code === 'series-degraded',
  )
  check('降级不是静默的：发了一条 series-degraded', degradedEvents.length === 1)
  const degradedEvent = degradedEvents[0]
  check(
    'series-degraded 是非致命的（fatal=false）',
    degradedEvent?.kind === 'error' && degradedEvent.fatal === false,
  )

  /* ── 4. 空对照：同一份漏人的正文，不接系列 ─────────────────────── */

  const controlText = scriptedText(() => JSON.stringify(fixture.nextMissing))
  const control = collector()
  const controlOutcome = await planStory(INPUT, {
    text: controlText.text,
    form: 'solo',
    maxAttempts: 3,
    emit: control.emit,
  })

  check('对照：没有 series 字段', controlOutcome.series === undefined)
  check(
    '对照：只调了一次"写故事"（没有检查、没有重试）',
    controlText.seen.filter((item) => isPlan(item.req)).length === 1,
  )
  check(
    '对照：交出来的正文与漏人那一版逐页相同（同一个变量，只差接不接系列）',
    JSON.stringify(controlOutcome.tree.nodes.map((node) => node.body)) ===
      JSON.stringify(missOutcome.tree.nodes.map((node) => node.body)),
  )
  check(
    '对照：提示词里没有那一段',
    controlText.seen.every((item) => !promptOf(item.req).includes('【这一本是系列里的第')),
  )
  const controlRetries = control.events.filter((event) => event.kind === 'retry')
  check('对照：一条 retry 都没有', controlRetries.length === 0)

  process.stdout.write(
    '\n没证到的：HTTP 那一层（`POST /api/books` 在流里调 `resolveSeries`、把 ' +
      '`provenance.series` 写进 story.json）与书架那颗「接着写」入口不在这条脚本里。\n',
  )

  process.stdout.write(failed === 0 ? '\n全部通过。\n' : `\n${failed} 条没通过。\n`)
  if (failed > 0) process.exitCode = 1
}

main().catch((err: unknown) => {
  process.stderr.write(
    `\n失败：${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  )
  process.exitCode = 1
})
