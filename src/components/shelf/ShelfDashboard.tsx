'use client'

/**
 * ShelfDashboard —— 书架
 *
 * 2026-10-16：这一屏从"仪表盘"改成一排真的书架
 *
 * 用户给的是一句要求和一张参考图：「书架就应该像一个真正的书架一样」——
 * 参考图里是一格木头书架，书立着、封面朝外，书名写在每本下面。
 * 同时划线圈掉了旧版顶部那一整块（问候语 + 四格统计 + 「只记在这台设备上」
 * 那句 + 「继续上次创作」卡 + 最近/主题模板两个 tab），并说明了"圈里的字都不要了"。
 *
 * 于是这一屏现在的形状只剩两样东西：一排立着的书 + 一本虚线的新书。
 *
 * 第二轮（同日）：第一版把书与板圈在一块 `--card-paper` 的暖纸里（`.shelf__case`，
 *   当书架的背板用，参考图里那格木头书架就是这么个形状）。用户看着那一版圈出右半边说
 *   「和背景有点突兀」——暖色硬边压在天空背景上太硬。所以圈撤了，书与板现在直接
 *   落在天光上。这一轮只动"色"，没动"空"（板仍然通长，没缩到书下面）。
 *   记录见 `.scratch/shelf-on-sky/`；`shelf-bookcase/` 那一册已经冻结，不回头改。
 *
 * 第三轮（同日）：加一个可见的标题 + 右上角那颗「编辑」。
 *   用户的第二句话是「左上角写上"书架"这两个字，和其他保持一致，然后右上角有一个编辑
 *   功能，可以移动多个书籍之间的顺序和删除书籍的功能」。两件事都按选项确认过：
 *   拖拽换位（不是左右箭头）、真删磁盘（删完"书架底下什么也不要留"）。
 *
 *   | 谁        | 在哪                                                          |
 *   | --------- | ------------------------------------------------------------- |
 *   | 次序      | `shelf/order.json`（`lib/shelf-order.ts`），服务端读写     |
 *   | 删除      | `books/<id>/` + 五个档位的缩略图（`lib/book-deletion.ts`）     |
 *   | 标题/编辑 | `header.shelf__head`，与 `/character` 的 `.cw__head` 同版式   |
 *
 *   这一屏从纯服务端组件变回客户端组件了，但"首屏就有内容"这条没退：
 *     App Router 里客户端组件在服务端也会渲染出 HTML，而这里的状态是从 props
 *     接过来的（次序由 `shelf/page.tsx` 排好）——没有 `useEffect` 取数、
 *     没有"挂载前后两副面孔"。上次撤掉 `'use client'` 撤的是那两样，不是这三行指令。
 *
 * 删掉的那几块不是"没做出来"，是做过、量过、然后判断它不该在这一屏——
 *   免得下一个看到 diff 的人以为丢了一段功能：
 *
 *   | 删掉的              | 它现在在哪                                                       |
 *   | ------------------- | ---------------------------------------------------------------- |
 *   | 四格统计            | 没了。三个数的台账仍在本机（`reading-log.ts`），只是不再摆出来   |
 *   | 「只记在这台设备上」 | 跟着统计一起删——那句话是为那几个数写的，数没了它就没有主语   |
 *   | 继续上次创作        | 用户明确选了"彻底不要"（不是搬走、不是改成书签）                 |
 *   | 最近 / 主题模板 tab | 没了。「主题模板」本来是从 tab「推荐」换过来的（工单 05 §一），   |
 *   |                     | 现在按主题进去做书那条路走 `/booklist` —— 那边 12 个主题各一本   |
 *   |                     | 样书，比 12 个只有 emoji 的格子更能说明"点进去会得到什么"        |
 *   | 问候语              | 没了（工单 05 §三讨论过"不写'小宇妈妈'"；这一轮连问候一起去掉） |
 *   | 「我的故事」小标题  | 没了。侧栏那一格就写着「书架」——但现在页头有了可见的「书架」，   |
 *   |                     | 那条"一屏只有一样东西时不必再说一遍"的理由就不再适用了（第三轮）  |
 *
 * 书架是怎么摆出来的
 *
 * 用一个 CSS grid（列宽 `--book-w`、行高 `--row-h`，都在 `shelf.css` 里由同一个数
 * 推出来），搁板本身是容器上的一张平铺背景——每 `--row-h` 一格，
 * 底部画一条板。这样不论一行摆几本、末行是不是满的，板都是通长的：
 * 一格一格的板各自画，末行就会缩到最后一本书下面，看着像半截货架。
 *
 * 编辑模式（第三轮）
 *
 * 两件事：挪次序与删一本。三条实现上的讲究：
 *
 * 1. 指针捕获挂在 `<ul>` 上，不挂在被拖的那一本上。 被拖的那一本要拿
 *    `pointer-events: none` —— 否则 `elementFromPoint` 只会永远返回它自己，
 *    "指针现在压在哪一本上面"就永远问不出答案。捕获挂在不会动的容器上，
 *    这条路才走得通。（同一个理由决定了它必须 `position: fixed`：留在流里的话，
 *    次序一变它自己在格子里的位置就跟着变，"跟手"这件事会变成抖。）
 * 2. 触摸上"按封面拖 = 翻页"，"按抓手拖 = 换位"。 `touch-action: none` 只给
 *    抓手那颗按钮：整本书都给的话，手机上编辑模式就再也滚不动了（书多了要往下翻）。
 *    手指按在封面上拖时浏览器会发 `pointercancel`，这一层照单全收——撤销，不写盘。
 * 3. 写盘失败要回滚。 拖完立刻 PUT，失败就把次序退回上一次服务端确认过的那一份，
 *    并在页头底下说一句。让界面留着一个没存上的次序，比当场退回去糟得多：
 *    用户以为存上了，下次打开发现书跳回原位，而中间什么都没提示。
 *
 * ★ 删完之后页面上什么也不留（用户的原话："书架底下什么也不要留"）。
 *   确认框本身也只有一句话（用户的第二句话，2026-10-16：「也不要写这么多，
 *   就一个确认是否删除，还是算了」）——它不列"要失去什么"，因为那一张"预演"的凭据
 *   连同服务端那条 `GET` 一起撤了。这里不做"最近删除"、不做回执行。
 *   （删到一半失败是例外：那不是"留下的记录"，是必须说的话，见 `shelf__confirm` 那个分支。）
 */

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'

import type { BookSummary } from '@/lib/library.ts'
import { publishBook } from '@/lib/creation/api.ts'
import { moveTo } from '@/lib/shelf-order.ts'
import ShareDialog from './ShareDialog.tsx'

export type ShelfDashboardProps = {
  books: BookSummary[]
  /**
   * 这本书有没有活着的分享链接（书号 → 最晚到期，毫秒）。服务端读好递进来
   * （`lib/share/store.ts` 的 `shareStatesOf`），这样首帧就是对的——
   * 与次序、草稿那两条同一条纪律：不在客户端等一次 fetch 再"猜对"。
   * 缺省 `{}`：未登录的空书架与老调用点不用改。
   */
  shareUntil?: Record<string, number>
}

/** 空态那条线出去的成品书（ADR-0003 的演示书）。
 *  2026-10-17：首页那颗「看一本成品」改指 `/booklist` 了，演示书现在只剩这一个入口。
 */
const DEMO_BOOK_ID = 'xiaoyu-r1-4fe055c5723b'

/**
 * 删除凭据的一行（`lib/book-deletion.ts` 的 `DeletionPlace` 的界面版）。
 * 只声明用得到的那几个字段：界面不该因为服务端那边多一个字段就要跟着改
 *   （与 `ChildDetail.tsx` 里那个同名的界面版同一条）。
 */
type DeletionPlaceView = {
  place: string
  at: string
  deleted: number
  note?: string
  failed?: string
}

/** `DELETE` 回来的那张凭据里，界面用得到的部分 */
type ReceiptView = {
  places: DeletionPlaceView[]
  complete: boolean
}

/**
 * 正要删的那一本。★ 只有这两个字段：确认框只问一句话，
 * 而书名本地就有（`BookSummary.title`），不必为了问一句话去问服务端。
 */
type PendingDelete = { bookId: string; title: string }

/** 拖动的暂态。★ 存在 ref 里而不是 state 里：每 move 一次都重渲染一次就够慢了，
 *  再把"这次拖到哪儿"也塞进渲染循环，等于让 React 替一个手势记账
 */
type DragState = {
  pointerId: number
  bookId: string
  /** 按下那一刻的指针位置（视口坐标）与页面滚动量 */
  fromX: number
  fromY: number
  scrollY: number
  /** 按下那一刻那一本的矩形（视口坐标）。之后它就不再参与布局了 */
  rect: { left: number; top: number; width: number; height: number }
}

export default function ShelfDashboard({
  books,
  shareUntil: serverShareUntil = {},
}: ShelfDashboardProps) {
  const router = useRouter()
  const rackRef = useRef<HTMLUListElement | null>(null)
  const confirmRef = useRef<HTMLElement | null>(null)

  /**
   * 书架上现在的次序。初值就是服务端排好的那一份（`shelf/page.tsx` 已经按
   * `shelf/order.json` 排过），所以第一帧画出来的就是对的。
   */
  const [order, setOrder] = useState<string[]>(() => books.map((book) => book.bookId))
  const [editing, setEditing] = useState(false)
  /** 正在被拖的那一本 + 它的位移（含拖动期间页面滚动的那一部分）。`null` = 没在拖 */
  const [drag, setDrag] = useState<{ bookId: string; dx: number; dy: number } | null>(null)
  const [confirming, setConfirming] = useState<PendingDelete | null>(null)
  /**
   * 删到一半没删干净的位置。★ 它只在失败时有东西——成功时这一屏什么也不留
   * （用户的"书架底下什么也不要留"）。
   */
  const [failed, setFailed] = useState<DeletionPlaceView[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** 读屏播报（挪了一格之后要能听见自己挪到第几位了） */
  const [announce, setAnnounce] = useState('')

  /**
   * 分享（2026-10-29）。`sharing` = 弹窗正开着的那一本；`shareUntil` = 这一屏
   * 现在认为哪几本有活链接。初值来自服务端（首帧就对），生成/收回之后由弹窗
   * 回调改这一份——不 `router.refresh()`：那一趟会把整排书重读一遍，而这里
   * 变的只有一个小圆点的颜色。
   */
  const [sharing, setSharing] = useState<BookSummary | null>(null)
  const [shareUntil, setShareUntil] = useState<Record<string, number>>(serverShareUntil)
  /** 服务端给了新的一份（刷新、另一个标签页收回）就跟着走；依赖同 `serverKey` 那条理由 */
  const shareKey = JSON.stringify(serverShareUntil)
  useEffect(() => {
    setShareUntil(serverShareUntil)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 见上一行：靠序列化后的值判变化
  }, [shareKey])

  const dragRef = useRef<DragState | null>(null)
  /** 服务端确认过的次序。写盘失败就退回它，见文件头第 3 条 */
  const savedRef = useRef<string[]>(order)
  const orderRef = useRef(order)
  orderRef.current = order

  /**
   * 服务端给了新的一份（`router.refresh()` 之后、或者另一处删了一本）就跟着走。
   * 依赖用拼出来的字符串而不是那个数组：数组每次渲染都是新身份，
   * 用它当依赖会让这一段每渲染一次就跑一次（而那正是"两副面孔"的写法）。
   */
  const serverKey = books.map((book) => book.bookId).join('\u0000')
  useEffect(() => {
    const next = serverKey === '' ? [] : serverKey.split('\u0000')
    setOrder(next)
    savedRef.current = next
  }, [serverKey])

  /**
   * 确认框出来的时候把它带进视口。
   *
   * 这是实测出来的一条：书多了以后（探针夹子里九本，两排）确认框挂在整排书的
   *   下面，而点 ✕ 的那本书多半在屏幕中间——面板就落在屏幕外面一点。
   *   那时的症状是"点了 ✕ 什么都没发生"，人只会再点一次。
   *   `block: 'nearest'` 是"能看见就够"：它不会为了居中把已经看得到的整屏推走。
   */
  useEffect(() => {
    if (confirming) confirmRef.current?.scrollIntoView({ block: 'nearest' })
  }, [confirming])

  const byId = useMemo(() => new Map(books.map((book) => [book.bookId, book])), [books])
  /**
   * 还没画成一本书的都进这一栏（工单 03，2026-10-17 扩了一档）。
   *
   * 那一排成品书架是"我做过什么"，而它整套交互都建立在"每一本都读得完"上：
   * 点开是阅读器、拖动是给成品排序。还没画完的书塞进去，会得到一个点开就跳到
   * "这本书还没做完"的阅读器、以及一个给草稿排位的位置——而"下一篇要接着做的是哪一本"
   * 根本不是那一排要回答的问题。
   *
   * 所以它们单独一排摆在上面，带着自己那几个动作。★ 它不离场：藏起来的话，
   * 一本被放弃的本子会占着盘、却没有任何入口找回来。
   *
   * | `status` | 盘上有什么 | 那一张卡上的动作 |
   * | --- | --- | --- |
   * | `'story'` | 只有故事（还没画） | 接着编（整张卡是链接） / 删除。没有「制作为绘本」 |
   * | `'draft'` | 画完了没装订 | 继续编辑 / 制作为绘本 / 删除 |
   *
   * `'story'` 那一档不给「制作为绘本」：那一颗打的是 `publish`，而盘上还没有
   *   `book.json`——它会以一个 404 告终。一颗必然失败的按钮比没有按钮糟。
   */
  const drafts = useMemo(() => books.filter((book) => book.status !== 'published'), [books])
  const published = useMemo(() => books.filter((book) => book.status === 'published'), [books])

  /**
   * 摆出来的那一列。★ 末尾那一段不是多余的防御：`router.refresh()` 之后`books` 先变、
   * 上面那个 effect 后跑（effect 在绘制之后），中间那一帧 `order` 还是旧的那一份——
   * 只认 `order` 的话，新做的那一本会先闪一下不见。补上"order 里没提到的"就没有这一帧。
   */
  const shown = useMemo(() => {
    const listed = order
      .map((id) => byId.get(id))
      .filter((book): book is BookSummary => !!book && book.status === 'published')
    const seen = new Set(listed.map((book) => book.bookId))
    return [...listed, ...published.filter((book) => !seen.has(book.bookId))]
  }, [order, byId, published])

  async function putOrder(next: string[]): Promise<void> {
    const before = savedRef.current
    setOrder(next)
    try {
      const response = await fetch('/api/books', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order: next }),
      })
      const payload = (await response.json().catch(() => null)) as {
        order?: string[]
        message?: string
      } | null
      if (!response.ok || !Array.isArray(payload?.order)) {
        setOrder(before)
        setError(payload?.message ?? `服务端回了 HTTP ${response.status}，次序没存上。`)
        return
      }
      // ★ 以服务端回的那一份为准（它剪掉了盘上已经没有的书号），别拿本地这份覆盖它
      savedRef.current = payload.order
      setOrder(payload.order)
      setError(null)
    } catch {
      setOrder(before)
      setError('连不上服务端，次序没存上——书架还是原来的排法。')
    }
  }

  /* 拖 */

  function onPointerDown(event: ReactPointerEvent<HTMLUListElement>): void {
    if (!editing || dragRef.current || event.button !== 0) return
    const target = event.target as Element
    // 移除那颗按钮不吃这一手（它是"点一下"的动作，不是"拖"的起点）
    if (target.closest('[data-nodrag]')) return
    const li = target.closest('li[data-book-id]')
    const bookId = li?.getAttribute('data-book-id')
    if (!li || !bookId) return
    const rect = li.getBoundingClientRect()
    rackRef.current?.setPointerCapture(event.pointerId)
    dragRef.current = {
      pointerId: event.pointerId,
      bookId,
      fromX: event.clientX,
      fromY: event.clientY,
      scrollY: window.scrollY,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    }
    setDrag({ bookId, dx: 0, dy: 0 })
  }

  function onPointerMove(event: ReactPointerEvent<HTMLUListElement>): void {
    const state = dragRef.current
    if (!state || event.pointerId !== state.pointerId) return
    const dx = event.clientX - state.fromX
    // 滚动量在这一层就算进位移里，渲染那边就不必去读 `window`
    //   （那个渲染在服务端也会跑一遍，`window` 在那儿不存在）
    const dy = event.clientY - state.fromY - (window.scrollY - state.scrollY)
    setDrag({ bookId: state.bookId, dx, dy })

    // 指针底下现在是哪一本？被拖的那一本已经 pointer-events: none，所以问得到别人
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest('li[data-book-id]')
    const hitId = hit?.getAttribute('data-book-id') ?? null
    if (hitId && hitId === state.bookId) return

    let target = hitId
    if (!target) {
      // 落在一行的右边空处或两行之间：退到"离指针最近的那一本"。
      // 只按 x 比会在多行时把上面一行的那本抢过来，所以比的是中心距
      let best = Number.POSITIVE_INFINITY
      for (const one of rackRef.current?.querySelectorAll('li[data-book-id]') ?? []) {
        const id = one.getAttribute('data-book-id')
        if (!id || id === state.bookId) continue
        const box = one.getBoundingClientRect()
        const distance =
          (event.clientX - (box.left + box.width / 2)) ** 2 +
          (event.clientY - (box.top + box.height / 2)) ** 2
        if (distance < best) {
          best = distance
          target = id
        }
      }
    }
    if (!target || target === state.bookId) return

    // 插到它前面还是后面：看指针在这一本水平中心的哪一侧（书架是一列一列排的）
    const box = (
      rackRef.current?.querySelector(`li[data-book-id="${target}"]`) as HTMLElement
    )?.getBoundingClientRect()
    const after = box ? event.clientX > box.left + box.width / 2 : true
    setOrder((current) => {
      // 目标位置是"在去掉被拖的那一本之后的那一列里"数出来的：
      //   这正是 `moveTo` 的签名（`shelf-order.ts` 里那段注释）
      const rest = current.filter((id) => id !== state.bookId)
      const at = rest.indexOf(target as string) + (after ? 1 : 0)
      const next = moveTo(current, state.bookId, at)
      return next.join('\u0000') === current.join('\u0000') ? current : next
    })
  }

  function onPointerUp(event: ReactPointerEvent<HTMLUListElement>): void {
    const state = dragRef.current
    if (!state || event.pointerId !== state.pointerId) return
    rackRef.current?.releasePointerCapture(event.pointerId)
    dragRef.current = null
    setDrag(null)
    const next = orderRef.current
    // 位置没变就不写盘（点一下也会走到这儿）
    if (next.join('\u0000') !== savedRef.current.join('\u0000')) void putOrder(next)
  }

  /** 浏览器把手势收走了（手机上多半是"判定成翻页"）。★ 撤销，不写盘 */
  function onPointerCancel(event: ReactPointerEvent<HTMLUListElement>): void {
    const state = dragRef.current
    if (!state || event.pointerId !== state.pointerId) return
    dragRef.current = null
    setDrag(null)
    setOrder(savedRef.current)
  }

  /* 键盘：正片（拖）之外的等价路径 */

  function moveByKey(event: ReactKeyboardEvent, bookId: string, title: string): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const at = orderRef.current.indexOf(bookId)
    if (at < 0) return
    const next = moveTo(orderRef.current, bookId, at + (event.key === 'ArrowLeft' ? -1 : 1))
    if (next.join('\u0000') === orderRef.current.join('\u0000')) return
    setAnnounce(`《${title}》移到了第 ${next.indexOf(bookId) + 1} 位，共 ${next.length} 本`)
    void putOrder(next)
  }

  /* 制作 */

  /**
   * 「制作为绘本」：草稿 → 成品。
   *
   * 它打的是运行视图那颗「确定生成」同一个接口（`POST /api/books/<id>/publish`，
   *   幂等）。不是第二条路径——两条路径的差别只在于用户在哪儿按的那一下，
   *   而"一本书是什么时候从草稿变成成品的"这件事只该有一种答案。
   * 不问一句"确定吗"：这一步不销毁任何东西（书还在，只是换了那一栏），
   *   而删除那一边要问——两边都弹框会让"要不要紧"这件事失去区分度。
   * 成功之后 `router.refresh()` 让服务端重读清单：那一本会从这一栏挪到下面的书架上，
   *   用户看得见后果。`announce` 那句是给读屏的（这一屏本来就有那条 live region）。
   */
  async function makeBook(bookId: string, title: string): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await publishBook(bookId)
      setAnnounce(`《${title}》做好了，挪到下面书架上。`)
      router.refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  /* 删 */

  /**
   * 问一句：删掉《X》？ ★ 这一步不发任何请求。
   *
   * 第一版这里去 `GET` 一张"删掉这本书会失去什么"的凭据（`ChildDetail.tsx` 那个形状，
   * 数在服务端），确认框把三行位置逐行列出来。2026-10-16 用户看着那份清单说
   * 「也不要写这么多，就一个确认是否删除，还是算了」——于是那一张凭据连同服务端那条
   * `GET` 一起撤了（见 `lib/book-deletion.ts` 文件头）。一句话不需要服务端算任何东西，
   * 书名本地就有。
   */
  function askDeletion(bookId: string, title: string): void {
    setError(null)
    setFailed(null)
    setConfirming({ bookId, title })
  }

  /**
   * 第二步：真删。
   *
   * ★ 成功之后页面不留任何回执（用户的"书架底下什么也不要留"），只把书从架上
   *   拿掉——`router.refresh()` 让服务端那份清单重新读一次。删到一半失败是例外：
   *   那时确认框留着，把 `failed` 的位置标出来。那不是"留下的记录"，是必须说的话。
   */
  async function confirmDeletion(bookId: string): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      const response = await fetch(`/api/books/${encodeURIComponent(bookId)}`, { method: 'DELETE' })
      const payload = (await response.json().catch(() => null)) as {
        receipt?: ReceiptView
        message?: string
      } | null
      const receipt = payload?.receipt
      if (receipt?.complete) {
        setConfirming(null)
        setFailed(null)
        router.refresh()
        return
      }
      if (receipt) {
        /* 删到一半失败：确认框留着，把没删干净的那几行标出来。
           ★ 这一屏是唯一会看见"位置清单"的地方——它不是"留下的记录"，是必须说的话 */
        setFailed(receipt.places.filter((one) => one.failed))
        setError(payload?.message ?? '有些位置没删干净，凭据里标出来了。')
        return
      }
      setError(payload?.message ?? '没删掉。')
    } catch {
      setError('网络断了。删除可能已经发生，也可能没有——刷新这一页看还在不在。')
    } finally {
      setBusy(false)
    }
  }

  /* 渲染 */

  return (
    <main className="shelf">
      {/* 页头与 `/character` 的 `.cw__head` 同版式：左标题、右动作。
          这一屏的 h1 现在是**可见的**（上一版是 `sr-only` 的「我的书架」——
          那是"一屏只有一样东西时不必再说一遍"的产物，现在页头有了别的东西，
          那条理由就不成立了） */}
      <header className="shelf__head">
        <div>
          <h1 className="shelf__title">书架</h1>
          {/* ★ 2026-10-18 加：用户说"每一个模块都有一个简短的介绍，给角色卡和书架补上"。
              与 `/voice` 的 `.vc__sub`、`/booklist` 的 `.blw__sub`、`/character` 的
              `.cw__sub` 同一个身份：一句说清这一屏是干什么的。
              ★ 只写"做完的书"这一件——上面那栏「正在编辑」是**有时才在**的
              （`drafts.length > 0 && !editing`），页头这句话不能指一个可能不存在的东西。
              ★ 压在天空带上，所以用 `--ink-on-sky`（governing rule）。 */}
          {/* prettier-ignore */}
          <p className="shelf__sub">做好的书都摆在这里，点开就能读。</p>
        </div>
        <button
          type="button"
          className="shelf__edit"
          data-editing={editing ? 'true' : 'false'}
          aria-pressed={editing}
          onClick={() => {
            setEditing((on) => !on)
            setConfirming(null)
            setError(null)
          }}
        >
          {editing ? '完成' : '编辑'}
        </button>
      </header>

      {error && <p className="shelf__notice">{error}</p>}
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>

      {/* ★ 还没画成一本书的那一栏（工单 03 + 2026-10-17 的故事闸门）。它在上、成品的架子在下
          ——因为它是**还没做完**的东西，而"接着做哪一本"是进这一屏最先要看见的。
          编辑模式下不渲染：排书架那套交互（拖动、✕）是给成品用的，草稿的次序没有意义。
          ★ 2026-10-16 用户："用户点击退出之后，这个待编辑就放到书架上，状态设为「正在编辑」，
            然后用户可以选择是删除还是制作为绘本；书架应该增加一栏，用于存放编辑的书籍。"
            所以这一栏从「还没做完」改名为「正在编辑」，一张卡上给**三**个出口：
            继续编辑（整张卡本身就是那个链接）/ 制作为绘本 / 删除。
          ★ 2026-10-17 这一栏里多了一种状态：「故事写好了、还没开始画」（`status: 'story'`）。
            它只有**两个**出口——接着编 / 删除。（那一本还没有 `book.json`，
            「制作为绘本」打的是 publish，会以 404 告终。）
          ★ 磁盘上那个状态字仍然是 `draft`，**没有**跟着改成 `editing`：
            它是迁移判据（`engine/domain.ts` 的 `Book.status`：缺省 = 成品），
            改它等于让所有老书重新分堆。改的只是**这一屏叫它什么**。 */}
      {drafts.length > 0 && !editing && (
        <section className="shelf__drafts" aria-labelledby="shelf-drafts-head">
          {/* ★ 类名 2026-10-18 从 `.shelf__sub` 改成 `.shelf__drafts-title`：
              `.shelf__sub` 这个名字全站指的是**页头那句说明**（`blw__sub` / `vc__sub` /
              `pf__sub` 都是），而这一颗是这一栏的小标题，不是页头——页头这一轮真的要用
              这个名字了。同一种处置在 `.shelf__title` → `.shelf__name` 那次写过：
              两个意思共用一个名字，改页头时一定会改错那一个。 */}
          <h2 className="shelf__drafts-title" id="shelf-drafts-head">
            正在编辑
          </h2>
          {/* ★ 这一句**写在一行里**：JSX 把文本里的换行折成一个空格，拆两行就会在
              「的。」和「点开」之间多一个空格（第一版就是这样，从 SSR 出来的 HTML 上看见的）。
              `.out/shelftext/check.mjs` 就是那句话的读法。 */}
          <p className="shelf__drafts-hint">
            这里放的是还没完成的书：退出的、故事写好但还没开始画的，以及正在画但还没装订的。点开可以继续；已经开始画的书会打开画桌。
          </p>
          <ul className="shelf__draftlist">
            {drafts.map((book) => {
              /** 只有故事、一页没画（闸门那一屏停着的那一本） */
              const onlyStory = book.status === 'story'
              return (
                <li key={book.bookId} className="shelf__draft">
                  <Link className="shelf__draft-open" href={`/create?book=${book.bookId}`}>
                    <span
                      className="shelf__cover shelf__cover--draft"
                      style={
                        book.coverUrl ? { backgroundImage: `url(${book.coverUrl})` } : undefined
                      }
                      data-ready={book.coverUrl ? 'true' : undefined}
                    />
                    <span className="shelf__label">
                      <span className="shelf__name">{book.title}</span>
                      {/* ★ 「正在编辑」是一句**说明**，不是一个标签：它说的是这本书现在的状态，
                          点不动。而"继续编辑"是那一下点击本身，所以它写在下一行 */}
                      <span className="shelf__meta">
                        {book.pageCount} 页
                        {/* ★ 草稿这一栏也要标形态：一本**共读版**的故事草稿与独读版
                            在架子上同样分不出。★ 它这一栏的页数口径与成品那一栏
                            是**同一个**（`summarizeStory`）——写的也是路长，
                            所以那一本 9 个节点 / 路长 7 的草稿在这里写 7 页 */}
                        {book.form === 'shared' && (
                          <span
                            className="shelf__form"
                            title="两条路各是一个结尾，孩子只会读到其中一条；架子上写的就是那一条的长度"
                          >
                            共读版
                          </span>
                        )}
                        {' · '}
                        {/* ★ 2026-10-17（用户实测报的 bug）：只有故事的那一本**不一定**还没开始画。
                            他点完「就按这个画」、从运行视图退出之后，盘上已经躺着几张页图，
                            而这一行原来恒写"还没开始画"——他的原话是"他告诉我正在生成中，
                            我看不到画的什么"。现在照实说画到第几页（`illustratedCount` 是
                            盘上真数出来的页图数）。 */}
                        {onlyStory
                          ? book.illustratedCount > 0
                            ? `画到第 ${book.illustratedCount} 页`
                            : '还没开始画'
                          : '正在编辑'}
                        {/* ★ 把动作**写出来**，不留给人猜：整张卡是一个链接，而"正在编辑"
                            只说了状态、没说点它会怎样。一句「继续编辑」比一个箭头有用——
                            会读的人先知道要去哪儿，读屏念到的也是这句话。
                            ★ 只有故事的那一本：**一页没画**说「继续编」（点进去是改故事那一屏），
                              **已经画上了**说「看它画」（点进去是运行视图那一屏：正在跑的那一本
                              现在会直接落到画桌上，见 `GenerationRun` 那一支） */}
                        <span className="shelf__meta-go">
                          {onlyStory
                            ? book.illustratedCount > 0
                              ? '看它画 →'
                              : '继续编 →'
                            : '继续编辑 →'}
                        </span>
                      </span>
                    </span>
                  </Link>
                  <div className="shelf__draft-acts">
                    {/* ★ 「制作为绘本」只在**画完了**的那一档出现（见上面 `onlyStory` 那段） */}
                    {!onlyStory && (
                      <button
                        type="button"
                        className="shelf__make"
                        disabled={busy}
                        onClick={() => void makeBook(book.bookId, book.title)}
                      >
                        制作为绘本
                      </button>
                    )}
                    <button
                      type="button"
                      className="shelf__discard"
                      disabled={busy}
                      onClick={() => askDeletion(book.bookId, book.title)}
                    >
                      删除
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      )}

      <ul
        className="shelf__rack"
        ref={rackRef}
        data-editing={editing ? 'true' : 'false'}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
      >
        {shown.map((book, index) => {
          const dragging = drag?.bookId === book.bookId
          /** 被拖的那一本脱离布局跟着指针走。位置与尺寸都取自按下那一刻 */
          const style =
            dragging && dragRef.current
              ? {
                  position: 'fixed' as const,
                  left: dragRef.current.rect.left,
                  top: dragRef.current.rect.top,
                  width: dragRef.current.rect.width,
                  height: dragRef.current.rect.height,
                  margin: 0,
                  // 见文件头第 1 条：没有这一行，`elementFromPoint` 永远返回它自己
                  pointerEvents: 'none' as const,
                  transform: `translate(${drag.dx}px, ${drag.dy}px)`,
                  zIndex: 3,
                }
              : undefined

          const cover = (
            <>
              <span
                className="shelf__cover"
                style={book.coverUrl ? { backgroundImage: `url(${book.coverUrl})` } : undefined}
                data-ready={book.coverUrl ? 'true' : undefined}
              >
                {/* 封面还没到位：一张相纸 + 一枚通用书图标。不留空框、不留裂图 */}
                {!book.coverUrl && (
                  <span className="shelf__glyph" aria-hidden="true">
                    📖
                  </span>
                )}
              </span>
              <span className="shelf__label">
                <span className="shelf__name">{book.title}</span>
                <span className="shelf__meta">
                  {/* ★ 页数是**路长**（孩子会读到的那条路），不是这本书一共画了几页——
                      共读版多出来的那一支永远读不到，而"这本书读起来多长"才是家长在
                      架子上挑一本书时要比的数（`BookSummary.pageCount` 那条注释） */}
                  {book.pageCount} 页
                  {/* ★ 只有真的有朗读才写这一句。没有的不写"无朗读"——
                      一本没有朗读的书不需要一直在书名旁边道歉（旧版同一条） */}
                  {book.hasNarration && <span className="shelf__audio">有朗读</span>}
                  {/* ★ 共读版必须标：两种形态在架子上**长得一模一样**（封面 + 书名 + N 页），
                      不标就分不出——而它们对孩子是两件事。`title` 里那句回答的正是
                      家长会问的那一问："为什么页数比图少" */}
                  {book.form === 'shared' && (
                    <span
                      className="shelf__form"
                      title="两条路各是一个结尾，孩子只会读到其中一条；架子上写的就是那一条的长度"
                    >
                      共读版
                    </span>
                  )}
                </span>
              </span>
            </>
          )

          return (
            <li
              key={book.bookId}
              data-book-id={book.bookId}
              className="shelf__slot"
              style={style}
              data-dragging={dragging ? 'true' : undefined}
            >
              {editing ? (
                /* 编辑模式下不是链接：点一本书不许跳走，整本就是一个可拖的物件。
                   它是一个 `tabIndex=0` 的普通元素，不是 `role="button"`——
                     它按下去没有"动作"，给个按钮的语义会让读屏念一个按了没反应的按钮；
                     左右方向键挪一格这件事由 `aria-label` 说清楚。
                   抓手那一枚只是视觉（`aria-hidden`）：鼠标上整本都能拖，
                     触摸上它靠 `touch-action: none` 把这一小片变成"拖的起点"，
                     这一件事对读屏没有意义，所以它不占一个可聚焦的位置。 */
                <div
                  className="shelf__book"
                  data-draggable="true"
                  tabIndex={0}
                  aria-label={`《${book.title}》，第 ${index + 1} 本，共 ${shown.length} 本：左右方向键挪动`}
                  onKeyDown={(event) => moveByKey(event, book.bookId, book.title)}
                >
                  <span className="shelf__grab" aria-hidden="true">
                    ⠿
                  </span>
                  {cover}
                </div>
              ) : (
                <Link className="shelf__book" href={`/reader/${book.bookId}`}>
                  {cover}
                </Link>
              )}

              {/* 分享那一颗：只给成品书，且只在非编辑模式出现。
                  ★ 编辑模式下那个角是「移除」，两颗叠在一起会变成"想点分享、结果删了" */}
              {!editing && book.status === 'published' && (
                <button
                  type="button"
                  className="shelf__share"
                  data-nodrag=""
                  data-shared={shareUntil[book.bookId] ? 'true' : undefined}
                  aria-label={`把《${book.title}》发给家人`}
                  title="发给家人（对方不用登录就能读）"
                  onClick={() => setSharing(book)}
                >
                  分享
                </button>
              )}

              {/* 接着写这本（2026-12-07，系列圣经）。只给成品书、非编辑模式——
                  与分享同一批：草稿还在改，从一本没定稿的书往下写，孩子会先读到
                  一个连家长都没认可的开头。
                  ★ 带过去的 `seriesId` 是**锚点**的书号：这一本自己如果是第 2 本，
                    它的 `seriesId` 指着第 1 本；如果它就是第 1 本（没有 `seriesId`），
                    锚点就是它自己。两者都因此落到同一个系列上。
                  ★ 文案是「接着写」而不是「接着写这本」：104px 的封面放得下三个字，
                    五个字会压到右上角那颗「分享」。完整句子在 `aria-label` / `title` 里。 */}
              {!editing && book.status === 'published' && (
                <Link
                  className="shelf__series"
                  data-nodrag=""
                  href={`/home?series=${encodeURIComponent(book.seriesId ?? book.bookId)}`}
                  aria-label={`接着《${book.title}》写下一本`}
                  title="接着这本写下一本：沿用它的世界和伙伴"
                >
                  接着写
                </Link>
              )}

              {editing && (
                /* 移除那一颗是真的按钮（`data-nodrag` 让拖动的 pointerdown 放过它）：
                   它点下去有动作，所以它该有按钮的语义与名字 */
                <button
                  type="button"
                  className="shelf__remove"
                  data-nodrag=""
                  aria-label={`移除《${book.title}》`}
                  onClick={() => askDeletion(book.bookId, book.title)}
                >
                  <span aria-hidden="true">✕</span>
                </button>
              )}
            </li>
          )
        })}

        {/* 末位那本"虚线书"就是这一屏唯一的入口。★ 它是**一本空书**而不是一颗按钮：
            摆在同一排里，它自己说明"这里还差一本"。
            ★ 编辑模式下**不渲染**：它是入口，不是书架上的一本书——
            摆在那儿会让人试着拖它，而它没有位置可言 */}
        {!editing && (
          <li className="shelf__slot">
            <Link className="shelf__book shelf__book--new" href="/home">
              <span className="shelf__cover shelf__cover--new">
                <span className="shelf__plus" aria-hidden="true">
                  ＋
                </span>
              </span>
              <span className="shelf__label">
                <span className="shelf__name">新建故事</span>
              </span>
            </Link>
          </li>
        )}
      </ul>

      {/* 确认框：**一句话**（用户："也不要写这么多，就一个确认是否删除，还是算了"）。
          它不再列"要失去什么"——预演那一步整个撤掉了，见 `lib/book-deletion.ts` 文件头。
          逐行的位置只在**删到一半失败**时出现（`failed` 非空），那时它是必须说的话 */}
      {confirming && (
        <section className="shelf__confirm" aria-label="确认删除" ref={confirmRef}>
          <p className="shelf__confirm-lead">删掉《{confirming.title}》？</p>
          <p className="shelf__confirm-warn">删了就找不回来了。</p>
          {failed && failed.length > 0 && (
            <ul className="shelf__places">
              {failed.map((one) => (
                <li key={one.place} data-failed="true">
                  <strong>{one.place}</strong>
                  <span className="shelf__place-no">没删干净</span>
                  <span className="shelf__place-note">{one.note ?? one.at}</span>
                  {one.failed ? <span className="shelf__place-note">（{one.failed}）</span> : null}
                </li>
              ))}
            </ul>
          )}
          <div className="shelf__confirm-actions">
            <button
              type="button"
              className="shelf__cancel"
              onClick={() => {
                setConfirming(null)
                setFailed(null)
                setError(null)
              }}
              disabled={busy}
            >
              算了
            </button>
            <button
              type="button"
              className="shelf__danger"
              onClick={() => void confirmDeletion(confirming.bookId)}
              disabled={busy}
            >
              {busy ? '正在删…' : '确认删掉'}
            </button>
          </div>
        </section>
      )}

      {/* 分享那张纸。★ 不挂 `router.refresh()`：这一屏只有一个小圆点的颜色变了，
          重读整排书会让人看见一次没必要的闪 */}
      {sharing && (
        <ShareDialog
          bookId={sharing.bookId}
          title={sharing.title}
          initialUntil={shareUntil[sharing.bookId] ?? null}
          branches={sharing.branches ?? null}
          onClose={() => setSharing(null)}
          onChanged={(bookId, until) => {
            setShareUntil((current) => {
              const next = { ...current }
              if (until === null) delete next[bookId]
              else next[bookId] = until
              return next
            })
          }}
        />
      )}

      {/* 一本都没有时给一句人话 + 一条能走的路。★ 不放"书架还空着"这种感慨：
          空态要回答的是"那我现在能干什么"，而那本虚线的新书已经是答案的一半 */}
      {books.length === 0 && (
        <p className="shelf__empty">
          还一本都没有。想先看看成品长什么样，可以
          <Link href={`/reader/${DEMO_BOOK_ID}`}>先读一本成品</Link>。
        </p>
      )}
    </main>
  )
}
