/**
 * GET /api/books/<bookId>/export?pick=a|b —— 一本书烘成一个单文件 `.html`
 *
 * 产品上的位置：`docs/business.md` §5.4 那三条"最后一公里"的第三条。
 * 分享链接要对方连得上站；打印出去的是纸；整本 mp3 只剩声音。
 * 这一条交出去的是**那一本书本身**：断网双击就能翻，图与音都在文件里。
 *
 * 这一层只做四件事，编排在 `lib/book/offline-export.ts`（纯函数）：
 *   读清单 → 按那条路取页 → 把每页的图与音读成字节、转 data URI → 交出去。
 *
 * 六条判断
 *
 * 1. **认人与 `/reader/<bookId>`、`/api/books/<id>/audiobook` 同一条口径。**
 *    登录了就只读你自己那一片；没登录只剩演示书那一条；`?share=<票>` 是第二条入口，
 *    票里那本书必须就是地址里这一本。
 * 2. **共读版一支一个文件，不带 `pick` 不给。** 与整本音频同一个理由：
 *    替孩子选一支等于替他做了那个决定。回 400 并交出两条的名字，界面拿它去问。
 * 3. **图的宽度与阅读器同一档（1024）**，缩略图先查 `thumbs/` 缓存、没有就现缩、
 *    顺手写回缓存——与 `/api/assets` 同一条骨架。缩不动（图坏了、sharp 装不上）
 *    就**回原图**：一个性能优化不该变成一次故障。
 * 4. **超过 10 MB 就按 768 重导一次，并在尾页写明。** 不写的话，家长会以为
 *    "发出去的图怎么比站上糊"是出图那次的问题。降到 768 还超，就照发并在尾页
 *    说出实际大小——发不出去的附件比一份说明了原因的大文件更糟。
 * 5. **不缓存。** 地址里没有内容指纹，而书可以在同号上重做；导出是派生物，每次现做。
 * 6. **响应是附件**（`Content-Disposition`）：点这个链接的人要的是文件，不是一屏 HTML。
 *    文件名带书名与那一支的名字——与整本音频同一条道理。
 *
 * ★ 不要求登录也能导演示书：评委不登录也要能把那本样本带走，而它是公开内容
 *   （与 `/reader/<演示书>` 同一条口径）。运行期的书没有登录就读不到，
 *   那一条不是这里加的闸，是 `resolveBook` 的形状。
 */

import type { NextRequest } from 'next/server'

import { createUserStore } from '@/lib/asset-scope.ts'
import { assetRoot } from '@/lib/books-runtime.ts'
import { currentUserId } from '@/lib/auth/session.ts'
import { resolveShareAccess } from '@/lib/share/access.ts'
import { readBookAsset, resolveBook, type ResolvedBook } from '@/lib/book-source.ts'
import { narrationAssetOf } from '@/lib/audiobook.ts'
import {
  offlineBookHtml,
  OFFLINE_FALLBACK_WIDTH,
  OFFLINE_LIMIT_BYTES,
  OFFLINE_WIDTH,
  type OfflinePage,
} from '@/lib/book/offline-export.ts'
import { storyPath, type Pick } from '@/lib/book/reader-model.ts'
import { isResizableImage, renderThumb, thumbKeyOf, type ThumbWidth } from '@/lib/thumbs.ts'
import { contentDispositionOf, contentTypeOf } from '@/lib/byte-response.ts'
import { isBookId } from '@/lib/engine/index.ts'
import type { AssetStore } from '@/lib/engine/providers/types.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function text(body: string, status: number): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

/** 一段字节 → data URI。`Buffer` 在 node 运行时里一定有（这条路由 `runtime = 'nodejs'`） */
function dataUriOf(bytes: Uint8Array, mime: string): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
}

/**
 * 一张图 → data URI（按 `width` 档缩过）。
 *
 * 与 `/api/assets` 的 `?w=` 同一条骨架：先查缓存、没有就读原图现缩、顺手写回。
 * 演示书没有那一片可写（`cache` 为 null），于是现缩不缓存——演示书只有几页，
 * 而"为它开一个缓存目录"是给一个不存在的问题写代码。
 */
async function imageDataUri(
  read: (path: string) => Promise<Uint8Array | null>,
  cache: AssetStore | null,
  assetPath: string,
  width: ThumbWidth,
): Promise<string | null> {
  if (!isResizableImage(assetPath)) {
    const bytes = await read(assetPath)
    return bytes ? dataUriOf(bytes, contentTypeOf(assetPath)) : null
  }
  const key = thumbKeyOf(assetPath, width)
  if (cache) {
    const cached = await read(key)
    if (cached) return dataUriOf(cached, 'image/webp')
  }
  const original = await read(assetPath)
  if (!original) return null
  try {
    const thumb = await renderThumb(original, width)
    if (cache) {
      // 写盘是尽力而为：缓存写不进去（只读挂载、磁盘满）也不该让这张图出不来
      await cache.put({ path: key, bytes: thumb, mime: 'image/webp' }).catch(() => undefined)
    }
    return dataUriOf(thumb, 'image/webp')
  } catch {
    // ★ 回原图。宁可大一点，不给读的人留一张碎图
    return dataUriOf(original, contentTypeOf(assetPath))
  }
}

/**
 * 按一条路把每一页的图与音读成 data URI。
 *
 * `missing` 与"有没有音"都取自 `resolved.story`（阅读器那一份视图），
 *   这一层不重新判一遍——判两遍就是两套会漂的口径：
 *   站上说"这一页没做出来"、导出里却画了一张图，或者反过来。
 */
async function pagesOf(
  resolved: ResolvedBook,
  pick: Pick,
  width: ThumbWidth,
  read: (path: string) => Promise<Uint8Array | null>,
  cache: AssetStore | null,
): Promise<OfflinePage[]> {
  const { book, story } = resolved
  const illustrationPath = new Map(book.illustrations.map((item) => [item.pageNo, item.asset.path]))
  const pages: OfflinePage[] = []
  // 走的是那条路，不是页号表：共读版里两条支不能连着读（`storyPath` 那段注释）
  for (const view of storyPath(story, pick)) {
    const imagePath = view.missing ? null : (illustrationPath.get(view.pageNo) ?? null)
    const image = imagePath ? await imageDataUri(read, cache, imagePath, width) : null
    const audioPath =
      view.audioUrl !== null
        ? narrationAssetOf(book, { nodeId: view.nodeId, pageNo: view.pageNo, part: 'body' })
        : null
    const audioBytes = audioPath ? await read(audioPath) : null
    pages.push({
      pageNo: view.pageNo,
      body: view.body,
      image,
      audio: audioBytes && audioPath ? dataUriOf(audioBytes, contentTypeOf(audioPath)) : null,
      missing: view.missing,
      // 选择点那一页把问话带上：单文件里没有按钮，下一页就是已经选好的那一支
      ask: view.choice ? view.choice.prompt : null,
    })
  }
  return pages
}

/**
 * 第一个选择点上那两条的名字。共读版漏了 `pick` 时用它回话——
 * 与整本音频那条路由同一句话（界面早就知道两条叫什么，它拿这两个链接给人点）。
 */
function choiceLabelsOf(resolved: ResolvedBook): readonly [string, string] | null {
  for (const node of resolved.story.nodes) {
    if (node.choice) return [node.choice.options[0].label, node.choice.options[1].label]
  }
  return null
}

/** 那一支的名字（`null` = 独读版，没有岔路） */
function branchOf(resolved: ResolvedBook, pick: Pick): string | null {
  if (resolved.story.form !== 'shared' || pick === null) return null
  const labels = choiceLabelsOf(resolved)
  return labels ? labels[pick === 'b' ? 1 : 0] : null
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ bookId: string }> },
): Promise<Response> {
  const { bookId } = await ctx.params
  if (!isBookId(bookId)) return text('找不到这本书', 404)

  const shareToken = req.nextUrl.searchParams.get('share')
  let store: AssetStore | null
  let allowDemo = true
  if (shareToken !== null) {
    const access = await resolveShareAccess(shareToken, assetRoot())
    // 票验不过、过期、收回、指向别的书——四件事同一个出口（`access.ts` 的第一条）
    if (!access || !isBookId(access.bookId) || access.bookId !== bookId) {
      return text('找不到这本书', 404)
    }
    store = access.store
    // 链接指向的是主人这一本，书删了不该悄悄退回同号的演示书
    allowDemo = false
  } else {
    const userId = await currentUserId()
    store = userId ? await createUserStore(assetRoot(), userId) : null
  }

  const resolved = await resolveBook(bookId, store, { allowDemo })
  if (!resolved) return text('找不到这本书', 404)

  const rawPick = req.nextUrl.searchParams.get('pick')
  if (rawPick !== null && rawPick !== 'a' && rawPick !== 'b') {
    return text('pick 只认 a 或 b', 400)
  }
  // 独读版没有岔路：带了 pick 也当作没带，不因为一个多余的参数拒掉一次导出
  const pick: Pick = rawPick === 'a' || rawPick === 'b' ? rawPick : null
  if (resolved.story.form === 'shared' && pick === null) {
    const labels = choiceLabelsOf(resolved)
    return text(
      labels
        ? `这本书有两个结尾，单文件也是一支一份：${labels[0]}（?pick=a）或 ${labels[1]}（?pick=b）`
        : '这本书有两个结尾，单文件也是一支一份：带 ?pick=a 或 ?pick=b',
      400,
    )
  }

  const source = resolved.source
  // 缓存只写运行期那一片：演示书在 `public/` 下，那一处是随仓库提交的，不该被运行期改写
  const cache = source === 'runtime' ? store : null
  const read = (path: string): Promise<Uint8Array | null> =>
    readBookAsset(bookId, source, store, path)

  const render = async (width: ThumbWidth, note?: string): Promise<string> =>
    offlineBookHtml({
      title: resolved.book.tree.title,
      branch: branchOf(resolved, pick),
      cover: resolved.book.cover
        ? await imageDataUri(read, cache, resolved.book.cover.asset.path, width)
        : null,
      pages: await pagesOf(resolved, pick, width, read, cache),
      note,
    })

  let html = await render(OFFLINE_WIDTH)
  let size = Buffer.byteLength(html)
  if (size > OFFLINE_LIMIT_BYTES) {
    /**
     * 降一档重导：图的宽度要现改，而"改宽度"不改页数、不改文字，
     * 所以重导一次就是把同一份账按另一档再烘一遍（`render` 幂等）。
     */
    const downgraded =
      `站上按 ${OFFLINE_WIDTH} 宽导出会超过 ${Math.round(OFFLINE_LIMIT_BYTES / (1024 * 1024))} MB，` +
      `这一份的图降到了 ${OFFLINE_FALLBACK_WIDTH} 宽。`
    html = await render(OFFLINE_FALLBACK_WIDTH, downgraded)
    size = Buffer.byteLength(html)
    if (size > OFFLINE_LIMIT_BYTES) {
      // 照发，但把实际大小说出来：一份说明了原因的大文件比一个谜之失败好
      html = await render(
        OFFLINE_FALLBACK_WIDTH,
        `${downgraded}这一份仍有约 ${(size / (1024 * 1024)).toFixed(1)} MB，有些邮箱的附件会挡。`,
      )
      size = Buffer.byteLength(html)
    }
  }

  const suffix = branchOf(resolved, pick)
  const filename = `${resolved.book.tree.title}${suffix ? `·${suffix}` : ''}.html`

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(size),
      'Content-Disposition': contentDispositionOf(filename, 'book.html'),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
