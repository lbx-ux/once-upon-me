/**
 * series.test.ts —— 系列圣经（2026-12-07）
 *
 * 两组判据，分开测：
 *
 * 1. **纯函数**（`seriesViolations` / `bibleFromExtraction`）：名字在不在、提取时筛掉哪些。
 *    它们不碰网络、不碰盘，所以判据可以写得很死。
 * 2. **规划里的那一步**（`plan.ts` 的 ③-c）：它是一道**软失败**——
 *    - 接不上时重试一次（`SERIES_ATTEMPTS`），用尽之后**不抛错**，按独立一本交付；
 *    - 预算按"真的检查了几版"数，不从 `attempt` 推（前几次死在 Schema 上的书
 *      不该因此没试过带名字重写）；
 *    - 降级要发一条非致命事件，不许静默——家长看到"第二本里没有朵朵"时，
 *      日志里得答得上来。
 *
 * 第三组是"没有系列时一个字都不多"：`series` 字段缺席、没有 `series-degraded` 事件。
 * 这条与 `plan-retrieval.test.ts` 里"不检索时不给 provenance"是同一条纪律。
 */

import { describe, expect, it } from 'vitest'

import { bibleFromExtraction, seriesViolations, type SeriesBible } from './series.ts'
import { planStory } from './plan.ts'
import type { EngineEvent, EngineEventPayload } from './events.ts'
import type { StoryTree } from './domain.ts'
import type { TextGenerator, TextResponse } from './providers/types.ts'
import type { StoryPlanInput } from '../prompts/story-plan.ts'

const BIBLE: SeriesBible = {
  seriesId: 'sr_demo',
  world: '屋檐下有一间给旅人歇脚的小木屋',
  characters: [
    { name: '朵朵', note: '住在树洞里的小松鼠' },
    { name: '阿婆', note: '木屋的主人' },
  ],
}

/* ── 1. 纯函数 ──────────────────────────────────────────────────────── */

/** 只有正文算数：scene / imagePrompt / 书名里的名字，孩子一次都听不到 */
function treeWith(texts: readonly string[]): StoryTree {
  const pages = texts.map((body, index) => ({
    nodeId: `n${index + 1}`,
    pageNo: index + 1,
    scene: '朵朵在窗外招手',
    body: [body],
    imagePrompt: '阿婆的小木屋，窗台上摆着一盏灯',
    mood: 'wonder' as const,
    next: index === texts.length - 1 ? [] : [`n${index + 2}`],
    pathFromRoot: ['n1', ...Array.from({ length: index }, (_, i) => `n${i + 2}`)],
  }))
  return { form: 'solo', title: '朵朵的小木屋', rootId: 'n1', nodes: pages }
}

describe('seriesViolations', () => {
  it('名字都出现过：一条都不报', () => {
    const tree = treeWith(['朵朵抱着松果跑过来。', '阿婆把灯挂到窗上。', '他们一起看星星。'])
    expect(seriesViolations(tree, BIBLE)).toEqual([])
  })

  it('只报没出现的那一个，并带上它的说明', () => {
    const tree = treeWith(['朵朵抱着松果跑过来。', '灯挂在窗上。', '他们一起看星星。'])
    expect(seriesViolations(tree, BIBLE)).toEqual([{ name: '阿婆', note: '木屋的主人' }])
  })

  it('★ 只看正文：scene / imagePrompt / 书名里有名字不算接上', () => {
    // treeWith 的 scene 与 imagePrompt 里都有名字，正文一条都没有
    const tree = treeWith(['松果从树上滚下来。', '灯挂在窗上。', '他们一起看星星。'])
    const misses = seriesViolations(tree, BIBLE)
    expect(misses.map((miss) => miss.name)).toEqual(['朵朵', '阿婆'])
  })

  it('逐字包含：「小朵朵」算接上（名字原样在里面），「小朵」不算', () => {
    // 判据是 `includes`：名字那一串原样出现在正文里就算接上，前后多一个字不影响——
    //   「小朵朵」是同一个称呼，"给孩子听"这件事上它比 `includes` 想拦的更常见。
    // 反过来，名字被改写、拆开（只写「小朵」）就不算，那时孩子听到的已经不是那个人了。
    const prefixed = treeWith(['小朵朵抱着松果跑过来。', '阿婆把灯挂到窗上。', '他们一起看星星。'])
    expect(seriesViolations(prefixed, BIBLE)).toEqual([])

    const renamed = treeWith(['小朵抱着松果跑过来。', '阿婆把灯挂到窗上。', '他们一起看星星。'])
    expect(seriesViolations(renamed, BIBLE).map((miss) => miss.name)).toEqual(['朵朵'])
  })
})

describe('bibleFromExtraction', () => {
  const extract = (characters: readonly { name: string; note: string }[], banned: string[] = []) =>
    bibleFromExtraction({
      seriesId: 'sr_demo',
      world: '  屋檐下有一间小木屋  ',
      characters,
      bannedChars: banned,
    })

  it('正常的表：原样（trim 过）收下', () => {
    expect(extract([{ name: ' 朵朵 ', note: ' 小松鼠 ' }])).toEqual({
      seriesId: 'sr_demo',
      world: '屋檐下有一间小木屋',
      characters: [{ name: '朵朵', note: '小松鼠' }],
    })
  })

  it('一个名字都没有 → null（不是一份空圣经）', () => {
    expect(extract([])).toBeNull()
    // 只留得下不合格的，也是 null——"这个系列没有圣经"与"圣经里没人"是两件事
    expect(extract([{ name: '朵', note: '单字' }])).toBeNull()
  })

  it('三个筛子：单字 / 含红线单字 / 重复', () => {
    const bible = extract(
      [
        { name: '朵', note: '一个字，includes 恒真' },
        { name: '小血', note: '含红词「血」，每本续集都会被审核拦下' },
        { name: '朵朵', note: '小松鼠' },
        { name: '朵朵', note: '又说了一遍' },
        { name: '阿婆', note: '木屋的主人' },
      ],
      ['血'],
    )
    expect(bible?.characters).toEqual([
      { name: '朵朵', note: '小松鼠' },
      { name: '阿婆', note: '木屋的主人' },
    ])
  })

  it('上限四个：多的不要（正文会被挤成点名册）', () => {
    const bible = extract(
      ['朵朵', '阿婆', '小鹿', '小灰', '小蓝'].map((name) => ({ name, note: '' })),
    )
    expect(bible?.characters.map((character) => character.name)).toEqual([
      '朵朵',
      '阿婆',
      '小鹿',
      '小灰',
    ])
  })

  it('超过六个字的不是名字', () => {
    expect(extract([{ name: '住在树洞里的小松鼠', note: '' }])).toBeNull()
  })
})

/* ── 2. 规划里的 ③-c ───────────────────────────────────────────────── */

const INPUT: StoryPlanInput = {
  childName: '小乐',
  nameReading: 'xiǎo lè',
  ageBand: '4-6',
  interestTags: ['云'],
  lookTags: ['短发'],
  theme: 'cloud',
  form: 'solo',
  pages: 3,
}

const node = (body: string) => ({
  scene: '窗外一片绿',
  body: [body],
  imagePrompt: '小女孩站在窗前，窗外一整片绿',
  mood: 'wonder',
})

/** 第 2 页正文里有两位伙伴（一次就接上的那一版） */
const KEPT = JSON.stringify({
  title: '小乐的绿天空',
  nodes: [
    node('她把天空涂成了绿色。'),
    node('朵朵抱着松果跑过来，阿婆把灯挂到窗上。'),
    node('整座城都绿了，她合上了眼睛。'),
  ],
})

/** 第 2 页正文里只有朵朵（每次都漏掉阿婆的那一版） */
const MISSING = JSON.stringify({
  title: '小乐的绿天空',
  nodes: [
    node('她把天空涂成了绿色。'),
    node('朵朵抱着松果跑过来。'),
    node('整座城都绿了，她合上了眼睛。'),
  ],
})

function fakeText(plan: readonly string[]): { text: TextGenerator; calls: () => number } {
  let index = 0
  const textAt = (): string => plan[Math.min(index, plan.length - 1)] ?? ''
  return {
    calls: () => index,
    text: {
      id: 'fake-text',
      modelId: 'fake-text',
      async complete(): Promise<TextResponse> {
        const response: TextResponse = { text: textAt(), modelId: 'fake-text' }
        index += 1
        return response
      },
      async stream(_req, _budget, onDelta): Promise<TextResponse> {
        const response: TextResponse = { text: textAt(), modelId: 'fake-text' }
        index += 1
        onDelta({ text: response.text, streamed: false })
        return response
      },
    },
  }
}

async function runPlan(
  plan: readonly string[],
  options: { maxAttempts: number; series?: StoryPlanInput['series'] },
) {
  const { text, calls } = fakeText(plan)
  const events: EngineEvent[] = []
  let seq = 0
  const emit = (payload: EngineEventPayload): void => {
    seq += 1
    events.push({ seq, at: 0, stage: 'planning', ...payload } as unknown as EngineEvent)
  }
  let error: Error | null = null
  let outcome: Awaited<ReturnType<typeof planStory>> | null = null
  try {
    outcome = await planStory(options.series ? { ...INPUT, series: options.series } : INPUT, {
      text,
      form: 'solo',
      maxAttempts: options.maxAttempts,
      emit,
    })
  } catch (err) {
    error = err instanceof Error ? err : new Error(String(err))
  }
  const retries = events.filter((event) => event.kind === 'retry')
  const degraded = events.filter(
    (event) => event.kind === 'error' && event.code === 'series-degraded',
  )
  return { events, calls, error, outcome, retries, degraded }
}

describe('规划里的系列检查', () => {
  it('一版就接上：status 是 kept，一条 retry 都不发', async () => {
    const { outcome, calls, retries, degraded, error } = await runPlan([KEPT], {
      maxAttempts: 3,
      series: { id: 'sr_demo', order: 2, bible: BIBLE },
    })
    expect(error).toBeNull()
    expect(calls()).toBe(1)
    expect(outcome?.series).toEqual({
      seriesId: 'sr_demo',
      order: 2,
      status: 'kept',
      misses: [],
      checks: 1,
    })
    expect(retries).toEqual([])
    expect(degraded).toEqual([])
  })

  it('第一版漏了人：发一条 retry（带上名字），第二版接上 → kept / checks 2', async () => {
    const { outcome, calls, retries, degraded, error } = await runPlan([MISSING, KEPT], {
      maxAttempts: 3,
      series: { id: 'sr_demo', order: 2, bible: BIBLE },
    })
    expect(error).toBeNull()
    expect(calls()).toBe(2)
    expect(retries).toHaveLength(1)
    const retry = retries[0]
    expect(retry?.kind === 'retry' ? retry.reason : '').toContain('阿婆')
    expect(outcome?.series?.status).toBe('kept')
    expect(outcome?.series?.checks).toBe(2)
    expect(degraded).toEqual([])
  })

  it('两次都没接上：不抛错，按独立一本交付，发一条非致命事件', async () => {
    const { outcome, calls, retries, degraded, events, error } = await runPlan([MISSING], {
      maxAttempts: 3,
      series: { id: 'sr_demo', order: 2, bible: BIBLE },
    })
    // ★ 这是这一组里最重要的判据：书交出去了，没有"生成失败"
    expect(error).toBeNull()
    expect(outcome?.tree.nodes).toHaveLength(3)
    // SERIES_ATTEMPTS = 2，不跟着 maxAttempts = 3 走
    expect(calls()).toBe(2)
    expect(retries).toHaveLength(1)
    expect(outcome?.series?.status).toBe('degraded')
    expect(outcome?.series?.checks).toBe(2)
    expect(outcome?.series?.misses.map((miss) => miss.name)).toEqual(['阿婆'])
    expect(degraded).toHaveLength(1)
    const event = degraded[0]
    expect(event?.kind === 'error' ? event.message : '').toContain('阿婆')
    expect(event?.kind === 'error' ? event.fatal : true).toBe(false)
    // 交付承诺照旧：降级那条事件在 plan-ready 之前，书照常走到"可以拿去画"
    const readySeq = events.find((item) => item.kind === 'plan-ready')?.seq ?? 0
    expect(readySeq).toBeGreaterThan(event?.seq ?? Number.MAX_SAFE_INTEGER)
  })

  it('★ 预算不从 attempt 推：先死在 Schema 上的那一次不算系列检查', async () => {
    // 第 1 版不是 JSON（Schema 没过，根本没走到系列检查），第 2 版漏人，第 3 版接上
    const { outcome, calls, retries, error } = await runPlan(['这不是 JSON', MISSING, KEPT], {
      maxAttempts: 3,
      series: { id: 'sr_demo', order: 2, bible: BIBLE },
    })
    expect(error).toBeNull()
    expect(calls()).toBe(3)
    // 第一次是 Schema 的 retry，第二次才是系列；两条都要在
    expect(retries).toHaveLength(2)
    expect(outcome?.series?.status).toBe('kept')
    expect(outcome?.series?.checks).toBe(2)
  })

  it('第 1 本（没有圣经）：没有 series 字段，也没有系列事件', async () => {
    const { outcome, retries, degraded, error } = await runPlan([MISSING], {
      maxAttempts: 3,
      series: { id: 'sr_demo', order: 1 },
    })
    expect(error).toBeNull()
    expect(callsOnlyOnce(outcome)).toBe(true)
    expect(outcome?.series).toBeUndefined()
    expect(retries).toEqual([])
    expect(degraded).toEqual([])
  })

  it('根本不是系列（不给 series）：同上，一个字都不多', async () => {
    const { outcome, retries, degraded, error } = await runPlan([MISSING], { maxAttempts: 3 })
    expect(error).toBeNull()
    expect(callsOnlyOnce(outcome)).toBe(true)
    expect(outcome?.series).toBeUndefined()
    expect(retries).toEqual([])
    expect(degraded).toEqual([])
  })
})

/** 交付了、而且只调了一次模型（"没有约束"不该多花一次调用） */
function callsOnlyOnce(outcome: Awaited<ReturnType<typeof planStory>> | null): boolean {
  return outcome !== null && outcome.attempts === 1
}
