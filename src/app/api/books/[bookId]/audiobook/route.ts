/**
 * GET /api/books/<bookId>/audiobook?pick=a|b —— 整本朗读拼成一个 mp3
 *
 * 一分钟版：把这条路要念的那几段（`lib/audiobook.ts` 的 `audiobookPlan`）从盘上
 * 读出来，只拼音频帧（`lib/mp3.ts`），按 Range 舌出去。文件名带书名与那一支的名字。
 *
 * 四条约定
 *
 * 1. **共读版一支一个文件，不带 pick 就不给。** 选择点那三段在两条里都念，
 *    之后各走各的支。替孩子选一支等于替他做了那个决定，所以不带 `pick`
 *    回 400 并交出两条的名字（界面早就知道两条叫什么，它拿这两个链接给人点）。
 * 2. **录不全就不拼。** 缺一段会变成一段静默，听起来像文件坏了，而"哪一页缺"
 *    这句话就没人说得出来。所以缺哪段就报哪段（`describeClip`），不拿静默补洞。
 * 3. **认人与 `/reader/<bookId>` 同一条口径，不是与 `/api/assets` 同一条。**
 *    登录了就只读你自己那一片（别人的书号在这里不存在 → 404）；
 *    没登录就只剩演示书那一条——演示书是随仓库提交的公开内容，而这一条导出
 *    只是把它已有的那几段拼起来。★ 与资产路由的差别是刻意的：资产那条路
 *    一律要会话，因为它服务的是"你生成的东西"；这一条服务的是"这一本书"，
 *    而匿名能打开 `/reader/<演示书>` 这件事本来就成立。
 *    `?share=<票>` 是第二条入口，比会话窄：票必须验得过，而且票里那本书
 *    必须就是地址里这一本（与 `access.ts` 的"只对一本书有效"同一条）。
 * 4. **不缓存。** 地址里没有内容指纹（`?pick=` 不是指纹），而书是可以在同号上
 *    重做的。整本音频是派生物，每次现拼——一本书二十来页，拼一次是几毫秒的拷贝。
 *
 * 拼不起来的三件事分开报（400 / 500）：「该挑一支了」是调用方少给了一个参数，
 * 「录音格式不一致」是盘上的数据变了（厂商换了采样率、文件坏了），
 * 两者对人下一步的动作不一样。
 */

import { readFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'

import type { NextRequest } from 'next/server'

import { createUserStore } from '@/lib/asset-scope.ts'
import { assetRoot } from '@/lib/books-runtime.ts'
import { currentUserId } from '@/lib/auth/session.ts'
import { resolveShareAccess } from '@/lib/share/access.ts'
import { resolveBook, assetPathInDemo, DEMO_DIR } from '@/lib/book-source.ts'
import { audiobookPlan, describeClip, narrationAssetOf } from '@/lib/audiobook.ts'
import { concatMp3, describeMp3Format } from '@/lib/mp3.ts'
import { byteResponse, contentDispositionOf } from '@/lib/byte-response.ts'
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

/** 运行期那一片里的一个文件。读不到就 `null`（不存在、越界、坏文件同一个出口） */
async function readFromStore(store: AssetStore, path: string): Promise<Uint8Array | null> {
  try {
    return await store.read(path)
  } catch {
    return null
  }
}

/**
 * 演示书的一个文件。它不在任何人的 store 里，就在 `public/` 下。
 *
 * ★ 路径来自 `book.json` 里的 `asset.path`，那是数据、不是代码：拼之前要确认
 *   落点仍在这本书自己的目录里（`resolve` 之后比较前缀）。这一条与
 *   `resolveBook` 开头那个 `isBookId` 是同一类防守——书号那一处挡住的是 URL，
 *   这一处挡住的是清单里一个被手改过的路径。
 */
async function readFromDemo(bookId: string, assetPath: string): Promise<Uint8Array | null> {
  const root = join(process.cwd(), 'public', DEMO_DIR, bookId)
  const file = resolve(root, assetPathInDemo(bookId, assetPath))
  if (file !== root && !file.startsWith(root + sep)) return null
  try {
    return new Uint8Array(await readFile(file))
  } catch {
    return null
  }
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
    // ★ 不要求登录：见文件头第 3 条。没有会话时只剩演示书那一条（`resolveBook` 的约定）
    const userId = await currentUserId()
    store = userId ? await createUserStore(assetRoot(), userId) : null
  }

  const resolved = await resolveBook(bookId, store, { allowDemo })
  if (!resolved) return text('找不到这本书', 404)

  const rawPick = req.nextUrl.searchParams.get('pick')
  if (rawPick !== null && rawPick !== 'a' && rawPick !== 'b') {
    return text('pick 只认 a 或 b', 400)
  }
  // 独读版没有岔路：带了 pick 也当作没带，不因为一个多余的参数拒掉一次下载
  const pick = resolved.story.form === 'shared' ? rawPick : null

  const plan = audiobookPlan(resolved.story, pick)
  if (plan.kind === 'empty') return text('这本书没有可念的内容', 400)
  if (plan.kind === 'need-pick') {
    return text(
      `这本书有两个结尾，整本音频也是一支一条：${plan.options[0]}（?pick=a）或 ${plan.options[1]}（?pick=b）`,
      400,
    )
  }
  if (plan.kind === 'missing') {
    return text(
      `这一支的朗读不全：${plan.missing.map(describeClip).join('、')}还没有录音，拼出来会是一段静默`,
      400,
    )
  }

  const clips: Uint8Array[] = []
  for (const clip of plan.clips) {
    const assetPath = narrationAssetOf(resolved.book, clip)
    if (!assetPath) {
      return text(`这本书的清单里找不到${describeClip(clip)}的录音`, 500)
    }
    const bytes =
      resolved.source === 'runtime' && store
        ? await readFromStore(store, assetPath)
        : await readFromDemo(bookId, assetPath)
    if (!bytes) {
      return text(`这本书的${describeClip(clip)}读不出来（文件不在盘上）`, 500)
    }
    clips.push(bytes)
  }

  const result = concatMp3(clips)
  if (result.kind === 'empty') return text('这本书没有可念的内容', 400)
  if (result.kind === 'unreadable') {
    const clip = plan.clips[result.index]
    return text(
      clip
        ? `${describeClip(clip)}的录音不是能读的 mp3，拼不起来`
        : `第 ${result.index + 1} 段的录音不是能读的 mp3，拼不起来`,
      500,
    )
  }
  if (result.kind === 'mismatch') {
    const clip = plan.clips[result.index]
    return text(
      `${clip ? describeClip(clip) : `第 ${result.index + 1} 段`}是 ${describeMp3Format(result.actual)}，` +
        `与前面的 ${describeMp3Format(result.expected)} 拼不到一起（拼起来会变速）`,
      500,
    )
  }

  /**
   * 文件名：书名 + 那一支的名字。★ 用选项的 label（"去彩虹桥"）而不是 a/b——
   * 家长下载下来要认得出这是哪一个结尾，而 a/b 只有这本书的树知道。
   */
  const suffix = plan.branch ? `·${plan.branch}` : '·整本朗读'
  const filename = `${resolved.book.tree.title}${suffix}.mp3`

  return byteResponse(result.bytes, 'audio/mpeg', false, req.headers.get('range'), {
    'Content-Disposition': contentDispositionOf(filename),
  })
}
