/**
 * series-store.ts —— 系列圣经在盘上的家（`series/<id>/bible.json`）
 *
 * 与 `story-draft.ts` 是同一个位置上的两件事：那个存"这一本写了什么"，
 * 这个存"这个系列下一本还要接着用什么"。两者的形状也一样——薄薄一层读盘 / 写盘，
 * 语义全在 `engine/series.ts` 里（那份文件不碰盘，与 `engine/` 一族的纪律相同）。
 *
 * ```
 *   .out/web/u/<userId>/books/<bookId>/story.json    ← 某一本写了什么
 *   .out/web/u/<userId>/series/<seriesId>/bible.json ← 这个系列的世界与伙伴
 * ```
 *
 * ★ `seriesId` 就是**第 1 本的 bookId**。
 *
 *   这样定，是为了一件事：系列不需要自己的账本。盘上有哪几本属于这个系列，
 *   用两条判据就数得出来（`seriesOrderOf`）——
 *   「书号 = 系列号」（锚点那一本）或者「`seriesId` = 系列号」（之后每一本）。
 *   再开一张 `series.json` 记"这个系列有哪几本"，它就得跟着删除、跟着改名、
 *   跟着两个人同时开书而并发写——而那本账和盘上那几本书漂移的那天，
 *   谁对谁错没有判据。系列只是几本书之间的一条边，不是第四个实体。
 *
 * ★ 落在用户那一片里（`createUserStore` 的 `u/<userId>/`），不是根上。
 *   与其他资产同一条：读到别人家的书在这条路上不会发生，因为 store 本身就是那一片。
 *
 * 为什么这一层要有 I/O、而 `engine/series.ts` 没有
 *
 *   与 `rag/load.ts` 同一条分工：`engine/` 是纯函数（`seriesViolations` /
 *   `bibleFromExtraction` 全都只吃内存里的值），"盘在哪、怎么读"收在这一个适配器里。
 *   `eslint.config.mjs` 的 PURE_ENGINE_FILES 只禁 React / DOM / 组件目录，不禁 node:fs，
 *   所以这一层放在 `src/lib/` 而不是 `engine/` 里，是**它本来就不该进引擎**：
 *   引擎要知道"上一本有哪些伙伴"，但不需要知道那是从哪个文件读出来的。
 */

import type { AssetStore, TextGenerator } from './engine/providers/types.ts'
import {
  buildTree,
  extractSeriesBible,
  parseSeriesBible,
  type SeriesBible,
  type SeriesRequest,
} from './engine/index.ts'
import { listBooks, noCovers, type BookSummary } from './library.ts'
import { readStory } from './story-draft.ts'

/** 系列目录的前缀。与 `engine/index.ts` 的 `BOOKS_PREFIX` 同一层，不相干 */
export const SERIES_PREFIX = 'series'
export const BIBLE_FILE = 'bible.json'

/**
 * 一个系列的圣经在哪。
 *
 * `seriesId` 会直接拼进路径，所以它的形状是**校验过的**（`book-api.ts` 的
 *   `parseCreateBody` 只放 `[A-Za-z0-9_-]{1,64}` 进来，与 `isBookId` 同一个理由：
 *   `..` 会跑出这一片）。这个函数与 `bookDirOf` 一样只负责拼，不负责判。
 */
export function biblePathOf(seriesId: string): string {
  return `${SERIES_PREFIX}/${seriesId}/${BIBLE_FILE}`
}

/**
 * 读一份圣经。读不出来就是 `null`——不存在、半截 JSON、形状不对，
 * 三种都是"这个系列没有圣经"，之后的续集照常编成独立一本。
 *
 * 与 `story-draft.ts` 的 `readStory` 同一条纪律：盘上那一份可能是旧的、
 *   手改坏的、或从一个更早的版本留下来的，"读不出来"不该让开一本书的请求 500。
 *   ★ 那是**照实没有**，不是静默降级：书仍然是好书，只是没有续集的那条约束。
 */
export async function readSeriesBible(
  store: AssetStore,
  seriesId: string,
): Promise<SeriesBible | null> {
  let raw: unknown
  try {
    // `readJson` 对半截 JSON 是抛错、对不存在是 `null`（library.ts 那条注释实测过）
    raw = await store.readJson<unknown>(biblePathOf(seriesId))
  } catch {
    return null
  }
  if (raw === null || raw === undefined) return null
  const bible = parseSeriesBible(raw)
  if (!bible) return null
  /**
   * ★ 盘上那一份写着**别的**系列号：那不是这个系列的圣经。
   *
   *   复制目录、手改坏、或者一次迁移搬错了地方，都长这样。拿它比不拿更坏——
   *   它会把另一个系列的伙伴塞进这一本，而那正是这条功能要防的事
   *   （"第二本里的那个小伙伴得还是那一个"）。判据写成硬相等：
   *   对不上就是没有，不去猜"大概是同一份"。
   */
  return bible.seriesId === seriesId ? bible : null
}

/** 写一份圣经。它在 `seriesId` 指的那个目录下，不在任何一本书里 */
export async function writeSeriesBible(store: AssetStore, bible: SeriesBible): Promise<void> {
  await store.putJson({ path: biblePathOf(bible.seriesId), value: bible })
}

/**
 * 这一本是系列里的第几本。
 *
 * 两种书都算"在它前面"：锚点那一本（`bookId === seriesId`，它是第 1 本），
 * 与之后接着写的每一本（`seriesId === seriesId`）。
 * 所以新开的那一本拿到的是"已有的本数 + 1"——第 2 本、第 3 本……
 *
 * ★ 数的是**盘上的书**，不是"这个系列想写几本"。删掉一本之后，下一本会补上
 *   那个号：`series/` 里不会留下一个空洞。这不是 bug——`seriesOrder` 的意思是
 *   "读的顺序"，而一个被删掉的书本来就不在孩子的阅读顺序里。
 *   代价要说清楚：已经交付的那几本上写着的号**不会**跟着改（改它等于重写别人的
 *   清单），所以一个系列被删过中间一本之后，架子上会出现 1、3 这样的号。
 *   那比"号全错"好：至少每一本上的号都是它被做出来那一刻的真实处境。
 */
export function seriesOrderOf(books: readonly BookSummary[], seriesId: string): number {
  const earlier = books.filter(
    (book) => book.bookId === seriesId || book.seriesId === seriesId,
  ).length
  return earlier + 1
}

/**
 * 开一本续集要的那一份：第几本 + 手上有哪份圣经。
 *
 * `bible` 缺席是合法结果，而且**不等于失败**：提取不到合格配角的那一系
 *   就是没有圣经（`engine/series.ts` 的 `bibleFromExtraction`）。那种情况下这一本
 *   照常编、照常记下 `seriesId` / `seriesOrder`，只是提示词里没有那一段——
 *   与"这一本根本不打算做系列"的区别只落在圣经上，不落在归属上。
 *
 * 两个会抛的调用都收在里面，理由同 `readSeriesBible`：系列是一段可选的约束，
 *   不是这本书的前提。真的读不到、提取不出来，回一份**没有圣经**的请求，
 *   让 `planStory` 编一本独立的好书——比让整本打水漂诚实。
 */
export async function resolveSeries(input: {
  store: AssetStore
  seriesId: string
  text: TextGenerator
}): Promise<SeriesRequest> {
  let order = 1
  try {
    order = seriesOrderOf(await listBooks(input.store, noCovers), input.seriesId)
  } catch {
    // 数不出来（盘坏了、半截清单）就当第 1 本：号写错是小事，开不了书是大事
    order = 1
  }
  const bible = await resolveSeriesBible(input)
  return { id: input.seriesId, order, ...(bible ? { bible } : {}) }
}

/**
 * 手上那份圣经：盘上已经有就用盘上的，没有就**从锚点那本现场提一份**并落盘。
 *
 * 为什么提一份而不是"第 1 本开书时就顺手提好"：第 1 本开的时候还没有人说要写续集，
 *   那时候花一次文本调用是替一个可能永远不发生的需求付钱。等到真有人点「接着写这本」
 *   再提，这一次调用的收益是确定的。代价是第 2 本开书时会多等几秒——那几秒花在
 *   "这一本要有上一本的世界"上，比花在别处值。
 *
 * 提完就落盘：第 3 本、第 4 本不必为同一本锚点再花一次。
 *   落盘失败不算失败（这一轮手上已经有 bible 了），但也不静默——下一本会再提一次，
 *   而那比"每开一本都少一次调用、但系列悄悄断了"好。
 */
async function resolveSeriesBible(input: {
  store: AssetStore
  seriesId: string
  text: TextGenerator
}): Promise<SeriesBible | null> {
  const saved = await readSeriesBible(input.store, input.seriesId)
  if (saved) return saved

  // 锚点 = 系列号本身（见文件头那段）。读不到就是"这个系列没有第 1 本"——
  //   地址被手改成 `series=xxx` 时走的就是这一支，回一份没有圣经的请求
  const anchor = await readStory(input.store, input.seriesId)
  if (!anchor) return null
  /* `pages` 不传：盘上那一本有几页就是几页。传请求页数进来是错的——
     那是"做它的时候要几页"，而家长可能已经改过它的正文 */
  const built = buildTree(anchor.input.form, anchor.doc.title, anchor.doc.nodes)
  if (!built.ok) return null

  const outcome = await extractSeriesBible({
    seriesId: input.seriesId,
    tree: built.tree,
    text: input.text,
  }).catch(() => null)
  if (!outcome?.bible) return null

  await writeSeriesBible(input.store, outcome.bible).catch(() => undefined)
  return outcome.bible
}
