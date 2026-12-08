/**
 * /api/books/[bookId]/story/rewrite —— 「让 AI 重写一版」（故事闸门）
 *
 * ```
 *   POST /api/books/<bookId>/story/rewrite    { note: "结局改成她带着全班一起飞" }
 * ```
 *
 * 家长看完第一版故事，写一句"想让故事往哪儿发展"，模型按这个方向重写整篇。
 * 过程以 SSE 吐出来（与开一本那一条同一个协议、同一个解码器）。
 *
 * 四条：
 *
 * 1. 输入从 `story.json` 里拿，不是从请求体里拿。 请求体只有一个 `note`。
 *    客户端重传孩子 / 卡 / 主题的话，那份数据就多了一个家，而它们在这一步上
 *    根本没有要动的地方（`story-draft.ts` 文件头第 2 条）。
 * 2. 先截断日志，序号从 1 重来。 被弃掉的那一版故事不该留在日志里：
 *    `frames.ts` 的 `deskOf` 里 `total` 只增不减（判据 2），12 页重写成 8 页之后，
 *    重放出来的画桌会多出 4 个永远填不上的格子。这与"开跑前先截断"是同一条理由。
 * 3. `editedAt` 会被清掉：重写之后盘上那一份是模型刚写的，不是家长改的。
 *    留着上一个 `editedAt` 会让"这个字是谁写的"这个问题答错。
 * 4. `createdAt` 不动：这一本从哪一刻开始做，与重写了几版故事无关
 *    （②收尾写进 `book.json` 的 `Book.createdAt` 用的是它，书架按它排次序）。
 *
 * ★ 已经画过的书不许重写（409）：那一本的正文已经在 `book.json` 里了。
 */

import type { NextRequest } from 'next/server'
import { createCardStore, createProviders, planBook, type EngineEvent } from '@/lib/engine/index.ts'
import type { TextDelta } from '@/lib/engine/providers/types.ts'
import { MAX_TEXT } from '@/lib/book-api.ts'
import { encodeBookFrameToText, type BookStreamFrame } from '@/lib/book-stream.ts'
import { createFsEventLog } from '@/lib/event-log.ts'
import { assetRoot, bookExists, finishRun, runKeyOf, tryStartRun } from '@/lib/books-runtime.ts'
import { userFailureOf } from '@/lib/provider-messages.ts'
import { readStory, storyRequestOf, writeStory, type StoryDraft } from '@/lib/story-draft.ts'
import { serverEnv } from '@/lib/settings/server-env.ts'
import { createUserStore, userSliceRoot } from '@/lib/asset-scope.ts'
import { createPlanRetriever, ownerOf } from '@/lib/rag/load.ts'
import { readSeriesBible } from '@/lib/series-store.ts'
import { requireCapability } from '@/lib/auth/session.ts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no',
} as const

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ bookId: string }> },
): Promise<Response> {
  // 与开一本那一条同一条口径：这一步只调文本模型
  const guard = await requireCapability(req, ['text'])
  if (!guard.ok) return guard.response

  const { bookId } = await ctx.params

  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return jsonError(400, 'bad-json', '请求体不是合法的 JSON')
  }
  const note =
    typeof (raw as { note?: unknown })?.note === 'string'
      ? (raw as { note: string }).note.trim()
      : ''
  if (note === '') {
    return jsonError(400, 'invalid-request', '先写一句想让故事怎么变——不然重写出来的还是原来那一版')
  }
  /**
   * 上界（2026-10-20 补）。这一格原来只判非空，而它原样进提示词
   *   （`prompts/story-plan.ts` 的 `reviseNote` 那一段）。
   *   数与同一类东西的另外三个入口同档：`book-api.ts` 的 `MAX_TEXT = 200`、
   *   `rerun-api.ts` 的 `MAX_FIX_NOTE = 200`、`optimize` 那条的 `MAX_WISH = 200`
   *   ——「同一类东西不该因为走了另一个入口就换一套长度规矩」。
   *   超了拒收，不截断：截断之后那句"按要求重写整篇"会带着半句话去重写，
   *     而家长看不到自己那半句被丢了。
   */
  if (note.length > MAX_TEXT) {
    return jsonError(
      400,
      'invalid-request',
      `想改的地方写短一点（${MAX_TEXT} 字以内）——一句话说清方向就够，细节可以改完再看`,
    )
  }

  const root = assetRoot()
  const store = await createUserStore(root, guard.session.userId)
  const draft = await readStory(store, bookId)
  if (!draft) {
    return jsonError(404, 'story-not-found', '这一本的故事不在了，回「创作」重新编一版吧')
  }
  if (await bookExists(store, bookId)) {
    return jsonError(
      409,
      'book-exists',
      '这本书已经画好了，故事改不动了。要改故事就是新做一本（换一个主题）。',
    )
  }

  const card = await createCardStore(store).load(draft.input.cardId, draft.input.cardRevision)
  if (!card) {
    return jsonError(
      404,
      'card-not-found',
      `这一本要用的角色卡（${draft.input.cardId}）不在了，重写不了`,
    )
  }
  const request = storyRequestOf(draft.input, card)

  const runKey = runKeyOf(guard.session.userId, bookId)
  if (!(await tryStartRun(runKey))) {
    return jsonError(409, 'book-busy', '这一本正在做，等它跑完再重写')
  }

  let providers
  try {
    providers = await createProviders({
      env: serverEnv(),
      mode: 'live',
      assetRoot: root,
      store,
    })
  } catch (err) {
    await finishRun(runKey)
    const failure = userFailureOf(err)
    return jsonError(failure.status, failure.code, failure.message)
  }

  const log = await createFsEventLog(userSliceRoot(root, guard.session.userId))
  // 见文件头第 2 条：上一版故事的过程日志从这一刻起不属于这一本了
  //
  // ★ 2026-10-20（`books/route-leases.test.ts` 钉着）：这一行**在租约窗口里**，必须包 catch。
  //   它写盘，会抛（资产根只读、磁盘满、目录权限）。裸着写的话，异常从 `POST` 直穿出去，
  //   下面那个流 `finally { finishRun(runKey) }` 永远不执行——这一本记在这一进程里
  //   永远是"在跑"，此后每一次点它都收 409，直到进程重启；而用户看到的是一个未捕获的
  //   500，不是一句人话。紧邻的 `createProviders` 失败就老老实实还了租约，
  //   所以这是同一套纪律上漏掉的那一格，不是"设计上没想"。
  //   码用 `asset-write-failed` 而**不是** `userFailureOf(err)`：后者会把一条非
  //   `EngineError` 的异常规约成 `provider-call-failed`，而那句文案在
  //   `provider-messages.ts` 里是讲厂商那边成败的——磁盘写不进去说成"调模型失败"就是假话。
  //   这个码在本仓库已有先例：`story/route.ts` 的 `writeStory` 失败走的就是它。
  try {
    await log.truncate(bookId)
  } catch (err) {
    await finishRun(runKey)
    return jsonError(500, 'asset-write-failed', err instanceof Error ? err.message : String(err))
  }

  const encoder = new TextEncoder()
  let clientGone = false

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (frame: BookStreamFrame): void => {
        if (clientGone) return
        try {
          controller.enqueue(encoder.encode(encodeBookFrameToText(frame)))
        } catch {
          clientGone = true
        }
      }

      let chain: Promise<void> = Promise.resolve()
      const onEvent = (event: EngineEvent): void => {
        chain = chain.then(async () => {
          await log.append(bookId, event)
          send({ kind: 'engine', event })
        })
      }

      /**
       * ★ 令牌级增量（2026-10-21，工单 D-04）。重写这一条路上它比"开一本"更有用：
       *   家长刚写了一句"结局改成她带着全班一起飞"，他要看的就是那句话有没有被听进去——
       *   而重写一次要等 101 秒（实测那一次 3 遍重试）。
       *
       * 与 `/api/books` 那一条逐字同一条纪律：**不落盘**（`book-stream.ts` 文件头第 1 条：
       *   重放一段打字机动画没有意义，而它会把日志变成几十万行），只 `send`。
       */
      const onDelta = (delta: TextDelta): void => {
        send({ kind: 'delta', text: delta.text, streamed: delta.streamed })
      }

      try {
        // 重写一版也要检索，而且这一条路上它更有用：
        //   家长说"结局改成她带着全班一起飞"时，检索那一栏里的反例正是"他读过的落点"，
        //   而范例是他自己以前那几本的句子——续写这一件事本来就该看着旧稿写。
        //   （与"开一本"那条一样：建这个函数不读盘，失败由引擎发事件）
        // 检索（2026-10-19，`.scratch/rag`）。建这个函数不读盘——语料是惰性的，
        //   读不到会抛在 `plan.ts` 的 `retrieveOnce` 里，由它发事件（那里有事件工厂）。
        //   所以这一行不需要 try/catch：它挡不住任何东西，只会把失败变成静默。
        const retriever = createPlanRetriever({ store, owner: ownerOf(guard.session.userId) })

        /**
         * 重写一版也要过那道系列检查（2026-12-07）。
         *
         * `storyRequestOf` 从草稿里带回来的 `series` 只有 id/order、没有圣经——
         *   ②逐页画只需要归属，而这一条是**重新编故事**，家长那句"把那只猫删掉"
         *   真能把伙伴删掉。所以这里把盘上的圣经读回来，让 `plan.ts` 的 ③-c 再判一次：
         *   接不上就带名字重试，两次还接不上就照实降级（`series-degraded`）。
         * 读不到圣经（锚点删了、当年就没提出来）是合法结果：这一版按独立一本编，
         *   `provenance.series` 缺席——那是"这一版没对照过"，不是"这一本不在系列里"
         *   （归属还在 `input.seriesId` 上）。
         */
        const bible = request.series ? await readSeriesBible(store, request.series.id) : null
        const plan = await planBook(
          request.series
            ? { ...request, series: { ...request.series, ...(bible ? { bible } : {}) } }
            : request,
          {
            providers,
            onEvent,
            reviseNote: note,
            retriever,
            onDelta,
          },
        )
        await chain
        const next: StoryDraft = {
          ...draft,
          doc: plan.doc,
          provenance: {
            modelId: plan.modelId,
            promptVersion: plan.promptVersion,
            attempts: plan.attempts,
            // 重写一版会把上一版的出处整个换掉：这个字段说的是"盘上这一版
            //   是看着什么写的"，不是"这一路上一共看过什么"（与 `attempts` 同一条口径）
            ...(plan.retrieval ? { retrieval: plan.retrieval } : {}),
            // 系列对照同理：上面重判过一遍，判出来的是什么就写什么
            ...(plan.series ? { series: plan.series } : {}),
          },
          planMs: plan.elapsedMs,
          // ★ `createdAt` 不动；`editedAt` 清掉（见文件头第 3、4 条）
        }
        delete next.editedAt
        await writeStory(store, next)
        send({ kind: 'status', running: false, bookReady: false })
      } catch (err) {
        const failure = userFailureOf(err)
        await chain.catch(() => undefined)
        send({
          kind: 'fatal',
          code: failure.code,
          message: failure.message,
          retryable: failure.retryable,
        })
      } finally {
        await finishRun(runKey)
        try {
          controller.close()
        } catch {
          /* 已经关了：正常 */
        }
      }
    },
    cancel() {
      clientGone = true
    },
  })

  return new Response(stream, { headers: SSE_HEADERS })
}
