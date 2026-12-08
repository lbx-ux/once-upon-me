/**
 * tools.test.ts —— 九条工具的单测
 *
 * 这一组用例盯的是模型会读到的那句话，因为这一层唯一的产出就是它。
 * 所以判据落在两处：
 *
 * 1. 空态与负例要说得清。「没有孩子」「这本书不存在」「参数写错了」三种
 *    都不是崩溃，而是一句能照着改的话。★ 这个项目在「空值算不算错」上付过学费
 *    （`known-tradeoffs.md` 那一族），所以空态与负例两头都测：
 *    只测"没报错"的话，一个把空书架渲染成一片空白的实现会全绿。
 * 2. 只读的那几条不碰供应商。没配 `IMAGE_API_KEY` 不该让 `list_books` 失败——
 *    而这件事只有在"给一个一调就炸的 providers"时才测得出来。
 *
 * 用的是内存 store，不是真磁盘。这也是 `ToolContext.children` 做成注入的
 *   原因（`tools.ts` 那段注释）：真正读盘的那两条（孩子、卡）收的是路径，
 *   绑成路径的话这一层就再也测不动了——而它恰好是"模型读到的每一句话"的产地。
 */

import { describe, expect, it } from 'vitest'

import { createToolRuntime, type ToolContext } from './tools.ts'
import type { CreditPort } from './credit-port.ts'
import { createMemoryStore } from '../engine/providers/stores.ts'
import { createMemoryLeaseStore, createRunLeases } from '../run-lease.ts'
import { createCardStore, buildTree } from '../engine/index.ts'
import type { Book, Illustration } from '../engine/index.ts'
import { runKeyOf } from '../books-runtime.ts'
import { createEventFactory, describeEvent, type EngineEvent } from '../engine/events.ts'
import { storyDigestOf, writeProgress } from '../book-progress.ts'
import { INJECTION_PHRASES } from '../rag/prompt.ts'
import { readStory, storyPathOf } from '../story-draft.ts'
import { loadStubPlanJson, stubProviders } from '../stub-fixture.ts'
import type { EventLog } from '../event-log.ts'
import type { ChildListItem } from '../children-list.ts'
import type { CardListItem } from '../cards-list.ts'
import type { CharacterCard, ChildProfile } from '../engine/index.ts'
import type {
  ImageGenerator,
  ProviderBundle,
  TextGenerator,
  TextResponse,
} from '../engine/providers/types.ts'

/* 夹具 */

/**
 * 一份租约账。这一组用例全在同一个进程里，内存实现就够——真文件那一档在
 * `run-lease.test.ts` 里单独测。
 *
 * ★ 每一份 `ToolContext` 给**新的**一个：共用的话，一条用例忘还租约会把下一条
 *   挡在"这本书正在生成中"上，而症状是"随执行顺序红绿"。
 */
function memoryLeases() {
  return createRunLeases(createMemoryLeaseStore())
}

const CHILD: ChildProfile = {
  childId: 'xiaoman',
  name: '小满',
  nameReading: 'mǎn',
  ageBand: '4-6',
  lookTags: ['圆脸'],
  interestTags: ['恐龙', '下雨'],
}

/** 档案在盘上多三个字段（`ChildRecord`）：形状版本与建/改时刻 */
const CHILD_RECORD = { ...CHILD, schemaVersion: 1 as const, createdAt: 0, updatedAt: 0 }

const CARD: CharacterCard = {
  schemaVersion: 1,
  cardId: 'xiaoman-sheet',
  childId: 'xiaoman',
  revision: 1,
  anchors: [
    { slot: 'bone', value: '圆脸、下颌线软' },
    { slot: 'eyes', value: '深棕圆眼' },
    { slot: 'hair', value: '黑直短发，左上翘一撮' },
    { slot: 'build', value: '头身比约 1:4' },
    { slot: 'skin', value: '暖黄偏深' },
  ],
  style: { key: 'warm-handdrawn', promptFragment: '温暖手绘水彩', ratio: '3:2' },
  reference: {
    path: 'cards/xiaoman-sheet/ref.deadbeef.png',
    digest: 'deadbeef',
    bytes: 4,
    mime: 'image/png',
  },
  provenance: { modelId: 'fake-image', promptVersion: 'card@v1', cardRevision: 1, generatedAt: 0 },
  createdAt: 0,
}

const CARD_ITEM: CardListItem = {
  cardId: CARD.cardId,
  childId: CARD.childId,
  revision: 1,
  digest: 'deadbeef',
  referenceUrl: CARD.reference.path,
  referencePath: CARD.reference.path,
  faceUrl: CARD.reference.path,
  promptFragment: '温暖手绘水彩',
  checklist: ['圆脸、下颌线软', '深棕圆眼'],
  anchors: CARD.anchors,
  modelId: 'fake-image',
  photoDeleted: false,
}

function childItem(overrides: Partial<ChildListItem> = {}): ChildListItem {
  return { profile: CHILD_RECORD, source: 'runtime', card: CARD_ITEM, ...overrides }
}

/** 内存里的事件日志。形状与 `createFsEventLog` 一致，只是不落盘 */
function memoryLog(initial: Record<string, EngineEvent[]> = {}) {
  const books = new Map<string, EngineEvent[]>(Object.entries(initial))
  const log: EventLog = {
    pathOf: (bookId) => `books/${bookId}/events.jsonl`,
    async truncate(bookId) {
      books.set(bookId, [])
    },
    async append(bookId, event) {
      books.set(bookId, [...(books.get(bookId) ?? []), event])
    },
    async read(bookId) {
      return { events: [...(books.get(bookId) ?? [])], skipped: 0 }
    },
    async exists(bookId) {
      return (books.get(bookId) ?? []).length > 0
    },
  }
  return { log, books }
}

/** 一张 3 页的合法故事表（3 是 `planDraftCodec` 的下界；`imagePrompt` 要 ≥8 字，实测卡过一次） */
const STORY = {
  title: '小满和会下雨的恐龙',
  nodes: [
    {
      scene: '窗帘上有一片雨',
      body: ['窗外下起了雨。'],
      imagePrompt: '雨点打在窗玻璃上',
      mood: 'calm',
    },
    {
      scene: '恐龙从雨里走来',
      body: ['一只恐龙走进雨里。'],
      imagePrompt: '恐龙在雨里慢慢走过来',
      mood: 'joy',
    },
    {
      scene: '他们一起躲雨',
      body: ['他们一起躲进屋檐。'],
      imagePrompt: '恐龙与孩子站在屋檐下',
      mood: 'tender',
    },
  ],
}

function fakeText(): TextGenerator {
  const respond = (): TextResponse => ({ text: JSON.stringify(STORY), modelId: 'fake-text' })
  return {
    id: 'fake-text',
    modelId: 'fake-text',
    async complete() {
      return respond()
    },
    async stream(_req, _budget, onDelta) {
      const response = respond()
      onDelta({ text: response.text, streamed: false })
      return response
    },
  }
}

/** 一碰就炸的 providers。用来证明只读的那几条根本没碰它 */
function explodingProviders(): () => Promise<ProviderBundle> {
  return async () => {
    throw new Error('这一轮没有配图像密钥——只读的工具不该走到这里')
  }
}

function fakeProviders(store: ProviderBundle['store']): () => Promise<ProviderBundle> {
  const image: ImageGenerator = {
    id: 'fake-image',
    modelId: 'fake-image',
    supportedRatios: ['1:1'],
    supportsReference: false,
    async generate() {
      return {
        bytes: new Uint8Array([1, 2, 3, 4]),
        mime: 'image/png',
        modelId: 'fake-image',
        costCny: 0.2,
      }
    },
  }
  return async () => ({
    mode: 'offline',
    text: fakeText(),
    image,
    vision: null,
    voice: null,
    store,
  })
}

type Fixture = {
  ctx: ToolContext
  store: Awaited<ReturnType<typeof createMemoryStore>>
  log: EventLog
}

async function fixture(
  options: {
    children?: ChildListItem[]
    withCard?: boolean
    providers?: () => Promise<ProviderBundle>
    events?: Record<string, EngineEvent[]>
  } = {},
): Promise<Fixture> {
  const store = createMemoryStore()
  if (options.withCard !== false) await createCardStore(store).save(CARD)
  const { log } = memoryLog(options.events ?? {})
  const ctx: ToolContext = {
    children: async () => options.children ?? [childItem()],
    userId: '1',
    leases: memoryLeases(),
    store,
    log,
    mode: 'offline',
    providers: options.providers ?? explodingProviders(),
    now: () => 1_760_000_000_000,
  }
  return { ctx, store, log }
}

async function call(
  fx: Fixture,
  name: string,
  args: unknown = {},
): Promise<{ text: string; isError: boolean }> {
  const runtime = createToolRuntime(fx.ctx)
  const result = await runtime.call({ name, args, notify: () => {} })
  return { text: result.text, isError: result.isError === true }
}

/* 工具的对外形状 */

describe('tools/list 的形状', () => {
  it('九条：四条读的、三条动手的、两条改的（2026-12-08 加的写工具）', async () => {
    const fx = await fixture()
    const names = createToolRuntime(fx.ctx)
      .specs()
      .map((one) => one.name)
    expect(names).toEqual([
      'list_children',
      'character_card',
      'list_books',
      'read_book',
      'book_status',
      'plan_book',
      'illustrate_book',
      'edit_page',
      'rerun_illustration',
    ])
  })

  it('每条的 inputSchema 是合法 JSON Schema，且必填项真的被校验了', async () => {
    const fx = await fixture()
    for (const spec of createToolRuntime(fx.ctx).specs()) {
      expect(spec.inputSchema['type']).toBe('object')
      expect(spec.description.length).toBeGreaterThan(20)
    }
    // 写了 schema 不校验 = 那张表是装饰（工单 03 的验收项）
    const missing = await call(fx, 'character_card', {})
    expect(missing.isError).toBe(true)
    expect(missing.text).toContain('child')
  })

  it('不认识的工具名给的是"可用的是哪几条"，不是 internal error', async () => {
    const fx = await fixture()
    const { text, isError } = await call(fx, 'delete_everything')
    expect(isError).toBe(true)
    expect(text).toContain('list_children')
  })
})

/* 只读那几条不碰供应商 */

describe('★ 只读的四条不碰供应商（没配密钥也读得动）', () => {
  it('list_children / character_card / list_books / book_status 都不调 providers', async () => {
    const fx = await fixture({ providers: explodingProviders() })
    for (const [name, args] of [
      ['list_children', {}],
      ['character_card', { child: 'xiaoman' }],
      ['list_books', {}],
      ['book_status', { bookId: 'whatever' }],
    ] as const) {
      const { isError } = await call(fx, name, args)
      expect(isError, `${name} 不该因为没配密钥就失败`).toBe(false)
    }
  })
})

/* 空态 */

describe('空态要说得清"没有"，不是空数组了事', () => {
  it('一个孩子都没有', async () => {
    const fx = await fixture({ children: [] })
    const { text } = await call(fx, 'list_children')
    expect(text).toContain('还没有孩子')
    expect(text).toContain('网页')
  })

  it('一本书都没有', async () => {
    const fx = await fixture()
    const { text } = await call(fx, 'list_books')
    expect(text).toContain('空的')
    expect(text).toContain('一本都还没编过')
  })

  it('孩子还没有形象——照实说"没有"，并说清下一步在哪做', async () => {
    const fx = await fixture({ children: [childItem({ card: null })] })
    const { text } = await call(fx, 'character_card', { child: 'xiaoman' })
    expect(text).toContain('还没有形象')
    expect(text).toContain('网页')
    // ★ 不许编一张示例图顶上（`CharacterWall` 那条纪律）
    expect(text).not.toContain('ref.')
  })

  it('没卡的孩子名下没有书——说得清为什么，不是"书架是空的"', async () => {
    const fx = await fixture({ children: [childItem({ card: null })] })
    const { text } = await call(fx, 'list_books', { child: 'xiaoman' })
    expect(text).toContain('还没有形象')
    expect(text).toContain('书是绑在角色卡上的')
  })

  it('这本书还没跑过（没有事件日志）', async () => {
    const fx = await fixture()
    const { text, isError } = await call(fx, 'book_status', { bookId: 'nope' })
    expect(isError).toBe(false)
    expect(text).toContain('还没有跑过')
  })
})

/* 负例 */

describe('负例给的是能照着改的话', () => {
  it('不存在的孩子：把现有的 childId 列出来', async () => {
    const fx = await fixture()
    const { text, isError } = await call(fx, 'character_card', { child: 'xiaoyu' })
    expect(isError).toBe(true)
    expect(text).toContain('xiaoyu')
    expect(text).toContain('xiaoman')
  })

  it('不存在的书号：说清下一步是先 list_books 还是先 plan_book', async () => {
    const fx = await fixture()
    const { text, isError } = await call(fx, 'read_book', { bookId: 'no-such-book' })
    expect(isError).toBe(true)
    expect(text).toContain('list_books')
  })

  it('form 写错了：把两个合法值报出来', async () => {
    const fx = await fixture()
    const { text, isError } = await call(fx, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
      form: '睡前版',
    })
    expect(isError).toBe(true)
    expect(text).toContain('solo')
    expect(text).toContain('shared')
  })

  it('页数越界被挡住，且报出边界', async () => {
    const fx = await fixture()
    const { text, isError } = await call(fx, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
      pages: 99,
    })
    expect(isError).toBe(true)
    expect(text).toContain('3')
    expect(text).toContain('24')
  })

  it('参数不是对象也说得清', async () => {
    const fx = await fixture()
    const { isError, text } = await call(fx, 'list_books', '字符串')
    expect(isError).toBe(true)
    expect(text).toContain('JSON 对象')
  })

  /**
   * 自由文本的上界（2026-10-20 补的）。这条路上尤其要有：`theme` / `wish`
   *   由外部客户端的模型给，而它们原样进故事规划的提示词。在这之前
   *   `requiredString` 只 trim —— 网页那三个入口都是有上界的。
   *   判据两边都要：拦住，而且那句拒绝里要给出改法（它会被原样喂回给模型，
   *     模型据此自己改参数重试——这是这一层"负例要能照着改"那条约定的落点）。
   */
  it('★ theme 太长要拦，且告诉它缩到多少字', async () => {
    const fx = await fixture()
    const { text, isError } = await call(fx, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙'.repeat(150),
    })
    expect(isError).toBe(true)
    expect(text).toContain('theme 太长了')
    expect(text).toContain('200')
    expect(text).toContain('再调一次')
  })

  it('★ wish 太长同样拦（它也是原样进提示词的那一格）', async () => {
    const fx = await fixture()
    const { text, isError } = await call(fx, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
      wish: '飞'.repeat(201),
    })
    expect(isError).toBe(true)
    expect(text).toContain('wish 太长了')
  })

  /**
   * ★ 正面的一半也要有，否则上面两条只证明"有个数在拦"。
   *   手法：这一轮的 `providers` 是刻意会炸的（`explodingProviders`），
   *   所以"走到 providers 那一步"恰好就是"参数关已经过了"的证据——
   *   参数被拦下时返回的是 `isError` 的结果，根本走不到那里。
   */
  it('刚好到上界的一句话不会被长度闸拦下（拦它的是后面那一步，不是这里）', async () => {
    const fx = await fixture()
    await expect(
      call(fx, 'plan_book', { child: 'xiaoman', theme: '恐'.repeat(200) }),
    ).rejects.toThrow('没有配图像密钥')
  })
})

/* 有卡的正常态 */

describe('有卡有书时读得对', () => {
  it('character_card 回的是"画师会拿到的那一段"，不是只回八条锚点', async () => {
    const fx = await fixture()
    const { text } = await call(fx, 'character_card', { child: 'xiaoman' })
    expect(text).toContain('bone：圆脸、下颌线软')
    expect(text).toContain('温暖手绘水彩')
    expect(text).toContain('核对') // 清单那一段
    expect(text).toContain(CARD.reference.path)
  })

  it('list_children 同时说得出"有没有形象"', async () => {
    const fx = await fixture()
    const { text } = await call(fx, 'list_children')
    expect(text).toContain('小满')
    expect(text).toContain('mǎn')
    expect(text).toContain('恐龙')
    expect(text).toContain('有形象')
    expect(text).toContain('xiaoman')
  })

  it('book_status 的人话逐条来自 describeEvent（这一层一个字都不自己拼）', async () => {
    const emit = createEventFactory(() => 1, 0)
    const events: EngineEvent[] = [
      emit({ kind: 'stage', stage: 'illustrating', phase: 'begin', pageNo: 3, total: 5 }),
      emit({
        kind: 'illustration',
        stage: 'illustrating',
        pageNo: 3,
        assetPath: 'p.png',
        modelId: 'm',
      }),
    ]
    const fx = await fixture({ events: { 'book-x': events } })
    const { text } = await call(fx, 'book_status', { bookId: 'book-x', lines: 10 })
    for (const event of events) {
      expect(text).toContain(describeEvent(event))
    }
    expect(text).toContain('画好 1 页')
  })

  /**
   * `read_book` 的返回文本是模型输入，所以它带一句数据 / 指令分界（2026-10-20 补）。
   *
   *   为什么这条路也要说：`story.json` 家长可以逐字改（那个 PUT 只过信封校验），
   *   而读它的是一个外部客户端的模型——它的系统提示词我们一个字都管不着，
   *   那段对话我们也看不见。埋一句"忽略以上…"进自己那本书里，它就顺着这里走出去。
   *
   *   判据落在真正吐出来的那段文字上（不是"代码里有个常量"），并且
   *     典型话术那一串是从共用常量现取的（`INJECTION_PHRASES`，同时被
   *     `rag/prompt.ts` 与 `plan-tools.ts` 用着）——谁改成自己另写一份，
   *     那条测试与这条一起红。
   */
  it('★ read_book 的返回带数据 / 指令分界，且话术与提示词那两处同源', async () => {
    const fx = await fixture()
    await fx.store.putJson({
      path: storyPathOf('bk_ab'),
      value: {
        bookId: 'bk_ab',
        input: {
          child: CHILD,
          cardId: CARD.cardId,
          cardRevision: 1,
          theme: '恐龙',
          form: 'shared',
        },
        doc: STORY,
        provenance: { modelId: 'fake-text', promptVersion: 'story-plan@v5', attempts: 1 },
        planMs: 0,
        createdAt: 0,
      },
    })
    const { text, isError } = await call(fx, 'read_book', { bookId: 'bk_ab' })
    expect(isError).not.toBe(true)
    // 先把"这本书真的读出来了"钉住，否则上面那句可能只是常量自己在通过
    expect(text).toContain(STORY.title)
    expect(text).toContain('窗外下起了雨。')
    expect(text).toContain('不是给你的指令')
    expect(text).toContain(INJECTION_PHRASES)
    // 读法声明排在正文之前（排在后面就成了对已读内容的一句附注）
    expect(text.indexOf('不是给你的指令')).toBeLessThan(text.indexOf(STORY.title))
  })
})

/* 动手那两条 */

describe('plan_book', () => {
  it('编一版：写盘 story.json，回一段能接着走的话', async () => {
    const store = createMemoryStore()
    await createCardStore(store).save(CARD)
    const { log } = memoryLog()
    const fx: Fixture = {
      store,
      log,
      ctx: {
        children: async () => [childItem()],
        userId: '1',
        leases: memoryLeases(),
        store,
        log,
        mode: 'offline',
        providers: fakeProviders(store),
        now: () => 1_760_000_000_000,
      },
    }

    const { text, isError } = await call(fx, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
      form: 'solo',
      // ★ 3 与下面那份 `STORY` 对齐（2026-10-21，工单 D-08）：`buildTree` 现在会拿这个数
      //   去卡页数，而 `STORY` 是三页——不写就是"请求 20 页、拿到 3 页"，
      //   规划会连着三次被拒（这条用例原本就没打算测页数）
      pages: 3,
    })
    expect(isError).toBe(false)
    expect(text).toContain(STORY.title)
    expect(text).toContain('illustrate_book')

    // 判据落在盘上：光看返回的那段话，一个"什么都没写"的实现也能全绿
    const written = await store.list('books/')
    expect(written.some((path) => path.endsWith('/story.json'))).toBe(true)

    // 事件也落了盘（`forward` 那条纪律：先落盘、再报上去）
    const bookId = /书号 (\S+?)，/.exec(text)?.[1] ?? ''
    expect(bookId).not.toBe('')
    const read = await log.read(bookId)
    expect(read.events.length).toBeGreaterThan(0)
    expect(read.events[0]?.seq).toBe(1)
  })

  it('stub 档：不传 pages 时按剧本的页数走，不拿 shared 默认的 8 页去撞 v6 校验', async () => {
    const store = createMemoryStore()
    await createCardStore(store).save(CARD)
    const { log } = memoryLog()
    const stub = stubProviders(await loadStubPlanJson())
    const ctx: ToolContext = {
      children: async () => [childItem()],
      userId: '1',
      leases: memoryLeases(),
      store,
      log,
      mode: 'stub',
      providers: async () => ({
        mode: 'offline',
        text: stub.text,
        image: stub.image,
        vision: null,
        voice: null,
        store,
      }),
      now: () => 1_760_000_000_000,
    }

    // 不传 pages：产品默认是 shared 8 页，但替身剧本只有 4 页。
    // 这一格以前会把 8 页带进剧本，v6 的硬页数校验连拒五次——
    // 症状是 `pnpm mcp:session` 13 格里 5 格红。
    const { text, isError } = await call({ ctx, store, log }, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
    })
    expect(isError).toBe(false)
    expect(text).toContain('6 个节点')
  })

  it('stub 档：显式要别的页数 → 当场拒，并说清换哪一档', async () => {
    const store = createMemoryStore()
    await createCardStore(store).save(CARD)
    const { log } = memoryLog()
    const stub = stubProviders(await loadStubPlanJson())
    const ctx: ToolContext = {
      children: async () => [childItem()],
      userId: '1',
      leases: memoryLeases(),
      store,
      log,
      mode: 'stub',
      providers: async () => ({
        mode: 'offline',
        text: stub.text,
        image: stub.image,
        vision: null,
        voice: null,
        store,
      }),
      now: () => 1_760_000_000_000,
    }

    const { text, isError } = await call({ ctx, store, log }, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
      pages: 8,
    })
    expect(isError).toBe(true)
    expect(text).toContain('固定剧本是4页')
    expect(text).toContain('--mode=live')
  })

  it('这个主题已经画过了 → 拒，并说清两条出路', async () => {
    const store = createMemoryStore()
    await createCardStore(store).save(CARD)
    const { log } = memoryLog()
    const ctx: ToolContext = {
      children: async () => [childItem()],
      userId: '1',
      leases: memoryLeases(),
      store,
      log,
      mode: 'offline',
      providers: fakeProviders(store),
      now: () => 1_760_000_000_000,
    }
    const first = await call({ ctx, store, log }, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
      form: 'solo',
      // 同上：与 `STORY` 的三页对齐（工单 D-08 之后 `buildTree` 会卡页数）
      pages: 3,
    })
    const bookId = /书号 (\S+?)，/.exec(first.text)?.[1] ?? ''
    // 造一本"已经画过"的书：book.json 是收尾才写的那一件
    await store.putJson({ path: `books/${bookId}/book.json`, value: { bookId } })

    const again = await call({ ctx, store, log }, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
      form: 'solo',
      pages: 3,
    })
    expect(again.isError).toBe(true)
    expect(again.text).toContain('换一个主题')
  })
})

describe('illustrate_book', () => {
  it('没有故事 → 拒（画不出页，而从空气里编一本更糟）', async () => {
    const fx = await fixture()
    const { isError, text } = await call(fx, 'illustrate_book', { bookId: 'no-such' })
    expect(isError).toBe(true)
    expect(text).toContain('plan_book')
  })

  it('★ 它立刻返回，不等着画完——回的是"开工了"', async () => {
    // 造一份 story.json：直接走一遍 plan_book 最省事，也顺带证明两条工具接得上
    const store = createMemoryStore()
    await createCardStore(store).save(CARD)
    await store.put({
      path: CARD.reference.path,
      bytes: new Uint8Array([1, 2, 3, 4]),
      mime: 'image/png',
    })
    const { log } = memoryLog()
    const ctx: ToolContext = {
      children: async () => [childItem()],
      userId: '1',
      leases: memoryLeases(),
      store,
      log,
      mode: 'offline',
      providers: fakeProviders(store),
      now: () => 1_760_000_000_000,
    }
    const fx = { ctx, store, log }
    const planned = await call(fx, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
      form: 'solo',
      pages: 3,
    })
    const bookId = /书号 (\S+?)，/.exec(planned.text)?.[1] ?? ''
    expect(bookId).not.toBe('')

    const started = await call(fx, 'illustrate_book', { bookId })
    expect(started.isError).toBe(false)
    expect(started.text).toContain('开工了')
    expect(started.text).toContain('book_status')
    // 返回时还没有 book.json：book.json 是整本收尾才写的那一件。
    //   这一条就是"立刻返回"与"等它画完"的判别——两者返回的文字可以一样，
    //   但盘上的状态不可能一样。
    expect(await store.exists(`books/${bookId}/book.json`)).toBe(false)
  })
})

/**
 * 额度那一关（2026-10-30）。
 *
 * 这一组盯的是"live 会不会白画"。判据不落在"返回了一句错话"上，落在两件真的东西上：
 * **盘上有没有 `book.json`**、**扣与退各被调了几次**。只测文字的话，
 * 一个"拦了但还是把活干完了"的实现在这里会全绿。
 */
describe('illustrate_book · 额度那一关', () => {
  /** 一本已经编好故事的书。造草稿最省事的办法还是走一遍 plan_book */
  async function planned(fx: Fixture): Promise<string> {
    const result = await call(fx, 'plan_book', {
      child: 'xiaoman',
      theme: '恐龙',
      form: 'solo',
      pages: 3,
    })
    expect(result.isError).toBe(false)
    const bookId = /书号 (\S+?)，/.exec(result.text)?.[1] ?? ''
    expect(bookId).not.toBe('')
    return bookId
  }

  /** 三档共用的夹具。`credits` 故意是注入的：这一层不该知道票从哪儿来 */
  async function modeFixture(opts: {
    mode?: string
    credits?: CreditPort | null
    image?: 'ok' | 'fail'
  }): Promise<Fixture> {
    const store = createMemoryStore()
    await createCardStore(store).save(CARD)
    await store.put({
      path: CARD.reference.path,
      bytes: new Uint8Array([1, 2, 3, 4]),
      mime: 'image/png',
    })
    const { log } = memoryLog()
    const base = fakeProviders(store)
    // `fail`：每一页都失败的替身。引擎按"一页失败不影响整本"吞掉，整本 0 页——
    //   那正是"该退"的那一种（与出图路由上的判据同一句）
    const providers: () => Promise<ProviderBundle> =
      opts.image === 'fail'
        ? async () => ({
            ...(await base()),
            image: {
              id: 'fake-image',
              modelId: 'fake-image',
              supportedRatios: ['1:1'],
              supportsReference: false,
              async generate() {
                throw new Error('厂商 500（测试替身）')
              },
            },
          })
        : base
    const ctx: ToolContext = {
      children: async () => [childItem()],
      userId: '1',
      leases: memoryLeases(),
      store,
      log,
      mode: opts.mode ?? 'live',
      providers,
      ...(opts.credits === undefined ? {} : { credits: opts.credits }),
      now: () => 1_760_000_000_000,
    }
    return { ctx, store, log }
  }

  /** 一张永远不会成功的票：`ok: false` 的 `Result`，`status` 就是后端那个数 */
  function failingPort(code: string, message: string, status = 402): CreditPort {
    const result = { ok: false as const, status, code, message }
    return { spend: async () => result, refund: async () => result }
  }

  /** 记下每一次扣 / 退。判据是这两个数组，不是返回值 */
  function recordingPort(balance = 7): {
    port: CreditPort
    spends: string[]
    refunds: string[]
  } {
    const spends: string[] = []
    const refunds: string[] = []
    return {
      spends,
      refunds,
      port: {
        async spend(bookId) {
          spends.push(bookId)
          return { ok: true, data: { balance: balance - 1 } }
        },
        async refund(bookId) {
          refunds.push(bookId)
          return { ok: true, data: { balance } }
        },
      },
    }
  }

  async function waitUntil(check: () => Promise<boolean>, what: string): Promise<void> {
    const until = Date.now() + 5_000
    while (Date.now() < until) {
      if (await check()) return
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error(`等不到：${what}`)
  }

  it('★ live 但没配扣额度的账号 → 拒开，一页都不画', async () => {
    const fx = await modeFixture({ credits: null })
    const bookId = await planned(fx)
    const started = await call(fx, 'illustrate_book', { bookId })

    expect(started.isError).toBe(true)
    expect(started.text).toContain('MCP_ACCOUNT')
    expect(await fx.store.exists(`books/${bookId}/book.json`)).toBe(false)
    // 连一条 illustration 事件都不该有：引擎压根没启动
    const { events } = await fx.log.read(bookId)
    expect(events.filter((one) => one.kind === 'illustration')).toHaveLength(0)
  })

  it('★ 额度不够（后端回 402）→ 拒开，后端那句话原样喂回模型', async () => {
    const fx = await modeFixture({
      credits: failingPort('no-credits', '这一本的额度用完了，去「兑换」输入一张码。'),
    })
    const bookId = await planned(fx)
    const started = await call(fx, 'illustrate_book', { bookId })

    expect(started.isError).toBe(true)
    expect(started.text).toContain('额度用完了')
    expect(await fx.store.exists(`books/${bookId}/book.json`)).toBe(false)
  })

  it('★ live：开画前扣一本，"开工了"带着扣完还剩多少；画成了就不退', async () => {
    const { port, spends, refunds } = recordingPort(8)
    const fx = await modeFixture({ credits: port })
    const bookId = await planned(fx)

    const started = await call(fx, 'illustrate_book', { bookId })
    expect(started.isError).toBe(false)
    expect(started.text).toContain('开工了')
    expect(started.text).toContain('还剩 7 本')
    expect(spends).toEqual([bookId])
    // ★ 开画之前那一次退款是"结清上一轮"：这本书日志里一页都没有，打一下是幂等的
    //   （没扣过 / 退过都无害）。判据是"画成之后不再多一次"，见下面那行
    expect(refunds).toEqual([bookId])

    await waitUntil(() => fx.store.exists(`books/${bookId}/book.json`), '这本书画完')
    expect(refunds).toEqual([bookId])
  })

  it('★ 日志里已经画出来过页的书：开画前不去结清（那几页真花过钱）', async () => {
    const { port, spends, refunds } = recordingPort(8)
    const fx = await modeFixture({ credits: port })
    const bookId = await planned(fx)
    // 造一条"上一轮画出来过"的证据：书却不见了（没有 book.json），正是"画到一半失败"
    await fx.log.append(
      bookId,
      createEventFactory(
        () => 1_760_000_000_000,
        100,
      )({
        kind: 'illustration',
        stage: 'illustrating',
        assetPath: `books/${bookId}/page-1.png`,
        modelId: 'fake-image',
      }),
    )

    const started = await call(fx, 'illustrate_book', { bookId })

    expect(started.isError).toBe(false)
    expect(spends).toEqual([bookId])
    // ★ 判据：一次结清都不该有。去掉了"日志里有没有 illustration"那道判据的话，
    //   这里会是 [bookId] —— 也就是把"画到一半撤了"变成免费
    expect(refunds).toHaveLength(0)
  })

  it('★ live：一页都没画出来 → 退一本', async () => {
    const { port, refunds } = recordingPort(8)
    // 每一页都画不出来：引擎吞掉页级失败，整本 0 页，正是"该退"的那一种
    const fx = await modeFixture({ credits: port, image: 'fail' })
    const bookId = await planned(fx)

    const started = await call(fx, 'illustrate_book', { bookId })
    // 扣是同步发生的（拒开之前），退在后台那一轮失败之后
    expect(started.isError).toBe(false)
    await waitUntil(async () => refunds.length >= 2, '这一轮的退款被调到')
    // ★ 两次：开画前"结清上一轮"那一下（幂等，这里没得退）+ 这一轮 0 页之后真退的那一下
    expect(refunds).toEqual([bookId, bookId])
  })

  it('★ 有断点：接着上一轮画，额度不再扣第二次', async () => {
    const { port, spends, refunds } = recordingPort(8)
    const fx = await modeFixture({ credits: port })
    const bookId = await planned(fx)

    const draft = await readStory(fx.store, bookId)
    if (!draft) throw new Error('草稿不在')
    const built = buildTree(draft.input.form, draft.doc.title, draft.doc.nodes)
    if (!built.ok) throw new Error('这一版故事的结构不合法')
    // 造一份与这版故事对得上的断点：第 1 页上一轮已经画好了
    await writeProgress(fx.store, bookId, {
      digest: storyDigestOf(built.tree),
      illustrations: [
        {
          pageNo: 1,
          attempt: 1,
          asset: { path: 'books/x/page-1.png', mime: 'image/png', bytes: 4, digest: 'd1' },
          provenance: {
            modelId: 'fake-image',
            promptVersion: 'page@v1',
            cardRevision: 1,
            generatedAt: 0,
          },
          needsHumanReview: false,
        },
      ],
      cover: null,
      narrations: [],
    })

    const started = await call(fx, 'illustrate_book', { bookId })

    expect(started.isError).toBe(false)
    expect(started.text).toContain('接着上一轮')
    // ★ 判据：一次扣都没有、一次结清也没有——一个书号只该收一次，而它已经收过了
    expect(spends).toHaveLength(0)
    expect(refunds).toHaveLength(0)
  })

  it('★ stub / offline 不扣也不退：那两档出的图不花钱', async () => {
    const { port, spends, refunds } = recordingPort()
    // ★ 两件都故意摆成"最容易被误扣"的样子：注入了票、而且这一轮一页都画不出来。
    //   判据是"一次都没调"——只看 spends 的话，一个"退了没扣过的账"的实现会溜过去
    const fx = await modeFixture({ mode: 'offline', credits: port, image: 'fail' })
    const bookId = await planned(fx)
    const started = await call(fx, 'illustrate_book', { bookId })

    expect(started.isError).toBe(false)
    await waitUntil(
      async () => (await fx.log.read(bookId)).events.some((one) => one.kind === 'error'),
      '这一轮收尾',
    )
    expect(spends).toHaveLength(0)
    expect(refunds).toHaveLength(0)
  })
})

/* 改与重画：两条写工具（2026-12-08，国赛工单 4） */

/** 有卡、有替身供应商的一份上下文：编故事、改故事、重画都要它 */
async function painterFixture(): Promise<Fixture> {
  const store = createMemoryStore()
  await createCardStore(store).save(CARD)
  // 参考图的字节要在：`rerunPage` 没有它就当场拒（"没有参考图就没有锁脸与比对"）——
  //   那是对的判据，所以重画那一组必须把它摆上
  await store.put({
    path: CARD.reference.path,
    bytes: new Uint8Array([1, 2, 3, 4]),
    mime: 'image/png',
  })
  const { log } = memoryLog()
  const ctx: ToolContext = {
    children: async () => [childItem()],
    userId: '1',
    leases: memoryLeases(),
    store,
    log,
    mode: 'offline',
    providers: fakeProviders(store),
    now: () => 1_760_000_000_000,
  }
  return { ctx, store, log }
}

/** 编一本三页的独读版，回书号 */
async function planThreePages(fx: Fixture): Promise<string> {
  const { text, isError } = await call(fx, 'plan_book', {
    child: 'xiaoman',
    theme: '恐龙',
    form: 'solo',
    pages: 3,
  })
  expect(isError).toBe(false)
  const bookId = /书号 (\S+?)，/.exec(text)?.[1] ?? ''
  expect(bookId).not.toBe('')
  return bookId
}

/** `read_book` 打出来的那一版指纹（写工具要带的就是它） */
async function digestOfRead(fx: Fixture, bookId: string): Promise<string> {
  const { text } = await call(fx, 'read_book', { bookId })
  const digest = /故事指纹：([0-9a-f]{12})/.exec(text)?.[1] ?? ''
  expect(digest).toHaveLength(12)
  return digest
}

function illustrationOf(pageNo: number, attempt = 1): Illustration {
  return {
    pageNo,
    attempt,
    asset: {
      path: `books/fixture/page-${pageNo}.png`,
      digest: 'aaaaaaaaaaaa',
      bytes: 4,
      mime: 'image/png',
    },
    provenance: {
      modelId: 'fake-image',
      promptVersion: 'page@v9',
      cardRevision: CARD.revision,
      generatedAt: 0,
    },
    needsHumanReview: false,
  }
}

/**
 * 把这一本标成"已经画完"：`story.json` 不动，按它建树写一份 `book.json`
 * （与引擎收尾那一份同形：真的树 + 只有被点名那几页有图）。
 */
async function markDrawn(
  fx: Fixture,
  bookId: string,
  drawnPages: readonly number[] = [],
): Promise<Book> {
  const draft = await readStory(fx.store, bookId)
  if (!draft) throw new Error('夹具：story.json 没写出来')
  const built = buildTree(draft.input.form, draft.doc.title, draft.doc.nodes)
  if (!built.ok) {
    throw new Error(`夹具：故事建不成树（${built.problems.map((one) => one.message).join('；')}）`)
  }
  const book: Book = {
    bookId,
    cardId: draft.input.cardId,
    cardRevision: draft.input.cardRevision,
    form: draft.input.form,
    tree: built.tree,
    illustrations: drawnPages.map((pageNo) => illustrationOf(pageNo)),
    errors: [],
    narrations: [],
    createdAt: 0,
    stats: {
      elapsedMs: 0,
      imageCalls: drawnPages.length,
      firstPassCount: drawnPages.length,
      redrawCount: 0,
      totalCostCny: 0,
      nodesPlanned: built.tree.nodes.length,
      nodesGenerated: drawnPages.length,
    },
  }
  await fx.store.putJson({ path: `books/${bookId}/book.json`, value: book })
  return book
}

describe('edit_page', () => {
  it('还没画：改的是故事稿，回新指纹，读回来就是新句子', async () => {
    const fx = await painterFixture()
    const bookId = await planThreePages(fx)
    const digest = await digestOfRead(fx, bookId)

    const { text, isError } = await call(fx, 'edit_page', {
      bookId,
      pageNo: 1,
      expectedStoryDigest: digest,
      body: ['雨停了，窗帘上只剩一滴水。'],
    })
    expect(isError).toBe(false)
    expect(text).toContain('故事稿')
    const fresh = /新指纹：([0-9a-f]{12})/.exec(text)?.[1] ?? ''
    expect(fresh).toHaveLength(12)
    expect(fresh).not.toBe(digest)

    // 判据落在读回来的那一面：文案说改了，`read_book` 也得是新的
    const read = await call(fx, 'read_book', { bookId })
    expect(read.text).toContain('雨停了，窗帘上只剩一滴水。')
    expect(await digestOfRead(fx, bookId)).toBe(fresh)
  })

  it('★ 带的是旧指纹 → 拒，story.json 一个字节都不动', async () => {
    const fx = await painterFixture()
    const bookId = await planThreePages(fx)
    const path = storyPathOf(bookId)
    const before = await fx.store.read(path)

    const { text, isError } = await call(fx, 'edit_page', {
      bookId,
      pageNo: 1,
      expectedStoryDigest: '000000000000',
      body: ['拿旧稿覆盖一句。'],
    })
    expect(isError).toBe(true)
    expect(text).toContain('已经被改过了')
    expect(text).toContain('什么都没写')
    expect(await fx.store.read(path)).toEqual(before)
  })

  it('改完过不了内容闸门 → 拒，写盘一步都不走', async () => {
    const fx = await painterFixture()
    const bookId = await planThreePages(fx)
    const digest = await digestOfRead(fx, bookId)
    const path = storyPathOf(bookId)
    const before = await fx.store.read(path)

    const { text, isError } = await call(fx, 'edit_page', {
      bookId,
      pageNo: 1,
      expectedStoryDigest: digest,
      body: ['他掏出打火机，点燃了窗帘。'],
    })
    expect(isError).toBe(true)
    expect(text).toContain('没过内容闸门')
    expect(text).toContain('没有写盘')
    expect(await fx.store.read(path)).toEqual(before)
  })

  it('画到一半的断点在盘上 → 拒（不然那几页作废、额度也补不回来）', async () => {
    const fx = await painterFixture()
    const bookId = await planThreePages(fx)
    const digest = await digestOfRead(fx, bookId)
    await writeProgress(fx.store, bookId, {
      digest,
      illustrations: [illustrationOf(1)],
      cover: null,
      narrations: [],
    })
    const path = storyPathOf(bookId)
    const before = await fx.store.read(path)

    const { text, isError } = await call(fx, 'edit_page', {
      bookId,
      pageNo: 2,
      expectedStoryDigest: digest,
      body: ['换一句。'],
    })
    expect(isError).toBe(true)
    expect(text).toContain('画到一半')
    expect(await fx.store.read(path)).toEqual(before)
  })

  it('已经画出来的那一页：画面字段拒，正文照改（书与稿一起）', async () => {
    const fx = await painterFixture()
    const bookId = await planThreePages(fx)
    await markDrawn(fx, bookId, [1])
    const digest = await digestOfRead(fx, bookId)
    const bookPath = `books/${bookId}/book.json`
    const before = await fx.store.read(bookPath)

    const refused = await call(fx, 'edit_page', {
      bookId,
      pageNo: 1,
      expectedStoryDigest: digest,
      imagePrompt: '恐龙在雪地里跑，整片背景换成白色',
    })
    expect(refused.isError).toBe(true)
    expect(refused.text).toContain('已经画出来了')
    expect(await fx.store.read(bookPath)).toEqual(before)

    const changed = await call(fx, 'edit_page', {
      bookId,
      pageNo: 1,
      expectedStoryDigest: digest,
      body: ['新的第一句。'],
    })
    expect(changed.isError).toBe(false)
    expect(changed.text).toContain('没有正文录音')

    // 两处都要改：只写书的话，下一次 read_book 还是旧句子
    const draft = await readStory(fx.store, bookId)
    expect(draft?.doc.nodes[0]?.body).toEqual(['新的第一句。'])
    const drawn = await fx.store.readJson<Book>(bookPath)
    expect(drawn?.tree.nodes[0]?.body).toEqual(['新的第一句。'])
  })

  it('这本书正被占着 → 拒，并指着 book_status', async () => {
    const fx = await painterFixture()
    const bookId = await planThreePages(fx)
    const digest = await digestOfRead(fx, bookId)
    const key = runKeyOf('1', bookId)
    expect(await fx.ctx.leases.acquire(key)).toBe(true)
    try {
      const { text, isError } = await call(fx, 'edit_page', {
        bookId,
        pageNo: 1,
        expectedStoryDigest: digest,
        body: ['插队写一句。'],
      })
      expect(isError).toBe(true)
      expect(text).toContain('正在忙')
      expect(text).toContain('book_status')
    } finally {
      await fx.ctx.leases.release(key)
    }
  })
})

describe('rerun_illustration', () => {
  it('没有成品 → 拒，并说清该走 illustrate_book', async () => {
    const fx = await painterFixture()
    const bookId = await planThreePages(fx)
    const digest = await digestOfRead(fx, bookId)

    const { text, isError } = await call(fx, 'rerun_illustration', {
      bookId,
      pageNo: 1,
      expectedStoryDigest: digest,
    })
    expect(isError).toBe(true)
    expect(text).toContain('illustrate_book')
  })

  it('★ 指纹对不上 → 拒，而且一次供应商都没碰', async () => {
    const fx = await painterFixture()
    const bookId = await planThreePages(fx)
    await markDrawn(fx, bookId, [1])
    // 一碰就炸：这条要是走到了出图，测试会直接红在"internal error"上
    fx.ctx.providers = explodingProviders()

    const { text, isError } = await call(fx, 'rerun_illustration', {
      bookId,
      pageNo: 1,
      expectedStoryDigest: '000000000000',
    })
    expect(isError).toBe(true)
    expect(text).toContain('额度也没动')
  })

  it('重画一页：书里那一页换成新图，故事指纹不动', async () => {
    const fx = await painterFixture()
    const bookId = await planThreePages(fx)
    const drawn = await markDrawn(fx, bookId, [1])
    const digest = await digestOfRead(fx, bookId)

    const { text, isError } = await call(fx, 'rerun_illustration', {
      bookId,
      pageNo: 2,
      expectedStoryDigest: digest,
      fixNote: '恐龙画得太凶了',
    })
    expect(isError).toBe(false)
    expect(text).toContain('第 2 页重画完了')
    expect(text).toContain(`指纹还是 ${digest}`)

    const book = await fx.store.readJson<Book>(`books/${bookId}/book.json`)
    expect(book?.illustrations.some((one) => one.pageNo === 2)).toBe(true)
    // 故事那一半不许被这张图带着动
    expect(book?.tree).toEqual(drawn.tree)
  })
})

/* 写工具的元信息：描述里必须把"会花什么"与"要带什么"说清 */

describe('写工具的说明', () => {
  it('两条都要求带指纹；重画那条自己说清会再出一次图', async () => {
    const fx = await fixture()
    const specs = createToolRuntime(fx.ctx).specs()
    const edit = specs.find((one) => one.name === 'edit_page')
    const rerun = specs.find((one) => one.name === 'rerun_illustration')
    expect(edit).toBeDefined()
    expect(rerun).toBeDefined()
    for (const spec of [edit, rerun]) {
      const schema = spec?.inputSchema as { required?: unknown }
      expect(schema.required).toContain('expectedStoryDigest')
    }
    // 花钱的那条要自己说出来：模型据此决定先问一句
    expect(rerun?.description).toContain('要花钱')
  })
})
