'use client'

/**
 * ReaderBook —— 独读版阅读器（工单 06）。一页一图一句，从封面翻到封底。
 * 几何整块搬 `components/book/flip.ts`（纯函数，当初就是为这一屏留的），一份不改。
 *
 * 与首页第二屏那本演示书的同与不同
 *
 * 同：叶模型完全一样——一张 3:2 的舞台、每半幅 3:4、叶绕书脊 rotateY、`--book-x` 在合着时
 * 25%、翻开时 0、纸感靠 shade = sin(θ)；而且一页 = 一个跨页 = 一张 3:2 的图：左半挂上一叶的
 * 背面、右半挂下一叶的正面（`openingOf` 就是这条的推论），同一张图挂两次、靠
 * background-position 各取一半，正文只跟左半走。
 * 这条是 2026-10-15 改对的，之前的形状是错的：每一面装的是一整页（方图在上、正文在下），
 * 于是翻开一屏是左右各一张不同的图——那不是绘本，是"一页图配一页字"两页并排，而产品要的是
 * 一张横图在书脊处切开、画面连着、左页叠正文。值得记一笔的是改这一处没动几何：`flip.ts`
 * 一个字没改，错的从来不是翻页几何，是"每一面装什么"。
 *
 * 不同：① 驱动量不是滚动，是翻页动作（点、滑、键盘、页码）；② 没有选择点、没有刻度盘；
 * ③ 末尾多一个合着态——翻到头时全部叶都在左边，`--book-x` 要反向挪半幅（-25%）才让封底
 * 落在正中，首页只有开头一个合着态。
 *
 * 2026-10-18 晚：这一屏只剩底图与书（与书单那台同一次改动，用户：「把书籍四周的仿真书效果
 * 删掉吧，只有背景就行」）。删掉的是桌上的暖光 `.reader__light`、书底下的两层接触影、
 * 书页内侧的明暗 `.reader__shade`。于是上面那句"纸感靠 shade = sin(θ)"只对首页第二屏成立
 * ——`flip.ts` 照旧交出 `shade`，这一屏不再渲染它（翻页看不到纸张厚度是取舍）。这一台没有
 * 染色层可删：它当初就没做（没有离线色表）。
 *
 * 三条刻意的约定，每条对应一次会真发生的事
 *
 * 1. 键盘只在容器上接（`onKeyDown` + `tabIndex`），不在 `window` 上。首页那个已知 bug 就是
 *    `window` 上无条件接键——书滚出屏幕照样翻页。新页面不许复制那个形状
 *    （docs/known-tradeoffs.md）。
 * 2. 图片按窗口挂载：只给离当前跨页（opening）不超过一页的面挂 `background-image`。一张出图
 *    是 1536×1024 的 PNG（三兆多），20 页全挂上就是几十兆——那不是"慢一点"，是首屏根本进不去
 *    （#12 的 LCP）。左右半是同一张图、同一个 URL，浏览器只下一次，这也是"半页不切成两个
 *    文件"的一半理由（另一半在 flip.ts：切了之后 3:2 与 3:4 的比例就没人替你咬住了）。
 * 3. 缺口有缺口的样子：没有图的那一页显示一张"这一页没做出来"的纸，不留裂图、不留空框。
 *    它只出在左半（正文所在的那半），右半照实是一张白纸——那一页确实什么都没有。
 *
 * 共读版（2026-10-18）：同一台阅读器，形态是入参
 *
 * "一个引擎、两种形态"落到这一屏就是一个组件：ADR-0006 的原话是"`form` 是入参不是两个入口
 * 函数，UI 那边不许出现 `runSoloBook()` / `runSharedBook()` 这种分裂"。两台阅读器的坏处是
 * 具体的——`use-narration.ts` 的文件头为"两份抄件迟早漂成两个脾气"付过一次学费。
 * 所以这一屏多出来的东西只有四样：① 阅读顺序是那条路（`storyPath`）而不是页号，这一条整块
 * 在 `reader-model.ts` 里；② 选择点那一屏：画面停住、两颗大按钮（图 + 字 + 语音双通道）；
 * ③ 没选之前 `›` 被挡住（`maxLeafOf`），因为"不选也能往下翻"会让共读版退化成独读版加一页；
 * ④ 上次选了哪一支记得住（工单 07，`lib/reading-path.ts`）——存的是那一个字，不是整条路。
 * 而 `flip.ts` 的几何、面表、叶数、挂图窗口、朗读那一套一个字都没改：它们本来就是"一屏一页"
 * 的机器，共读版换掉的只是"喂给它哪些页"。
 *
 * 朗读（2026-10-17 起由 `use-narration.ts` 提供，两个入口）：底栏那颗只管当前这一页，
 * 点一下念、念完就停；右上角耳机浮层里那颗是自动朗读——按一次，从这一屏往后一页页
 * 自己念、念完自己翻，人一翻页它就停下（"翻页就停"那条规矩没变，只是多了一种走法）。
 * ★ 2026-12-08 之前"从哪儿起念"是设置里「阅读偏好」二选一的；用户把那一节删了，
 *   要的是阅读器里自己有两个入口——一个管这一页、一个管整本。于是两个都在这一屏上，
 *   设置弹窗里那两节连同 `lib/reading-prefs.ts` 一起没了。
 *
 * 2026-10-20：自动朗读在共读版上多一段路——走到还拦着路的选择点就停下来，把提问与
 * 两个选项念给孩子听，选完那一支接着念（规则整段在 `use-narration.ts` 的文件头）。
 * 要停的那一屏由 `stopAt` 告诉 hook，而它唯一的来源是 `blocked`（`reader-model.ts`
 * 的 `maxLeafOf` 用的是同一个判断），
 * 所以"能按 › 翻过去"与"这一趟会停在哪儿"永远是同一件事的两个说法。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flipState } from '@/components/book/flip.ts'
import { audiobookPlan } from '@/lib/audiobook.ts'
import { loadPick, savePick } from '@/lib/reading-path.ts'
import { speechFailureText, spokenPickOf, type SpeechFailure } from '@/lib/speech.ts'
import { useReadingLog } from '@/lib/use-reading-log.ts'
import { useReaderPaper } from '@/lib/use-reading-prefs.ts'
import { useSpeechInput } from '@/lib/use-speech.ts'
import {
  choiceClipsOf,
  choiceScreenOf,
  leafCountOf,
  maxLeafOf,
  openingOf,
  pathPages,
  readoutOf,
  readerFaces,
  showsText,
  storyPath,
  type Pick,
  type ReaderFace,
} from './reader-model.ts'
import FullscreenButton from './FullscreenButton.tsx'
import { useNarration } from './use-narration.ts'
import { useSwipeTurn } from './use-swipe-turn.ts'
import type { ResolvedStory, StoryChoiceView } from '@/lib/book-source.ts'

/** 每帧朝目标插值的系数。比首页第二屏的 0.12 略快：这一屏是"点一下就翻" */
const SMOOTHING = 0.16
/** 离当前跨页超过这么多页的面就不挂图（见文件头第 2 条） */
const IMAGE_WINDOW = 1.6

export type ReaderBookProps = {
  bookId: string
  title: string
  /** 封面图。null = 这本书没有封面（仓库里那本预生成的演示书就是），照实只出书名 */
  coverUrl: string | null
  /**
   * 这本书的形状与每一页的视图（`resolved.story`）。
   * 拿它而不是 `resolved.pages`：后者是"按页号排的全表"，共读版要的是那条路。
   */
  story: ResolvedStory
  source: 'runtime' | 'demo'
  /**
   * 拼到运行期资产地址后面的查询串（不带 `?`）。分享页传 `share=<票>`——
   * 整本音频那一条是浏览器匿名取的，与图、朗读走同一条认人口径。
   * 缺省 = 不拼（自己的书只有会话那一层）。
   */
  assetQuery?: string
}

export default function ReaderBook({
  bookId,
  title,
  coverUrl,
  story,
  source,
  assetQuery,
}: ReaderBookProps) {
  /**
   * 页模型（面表、叶数、opening、页码）全在 `reader-model.ts` 里，这个组件只负责画。
   * 抽出去的理由写在那个文件头：那次返工错的不是几何，是"每一面装什么"，
   *   而那种错闸门抓不到——所以它得是一条能被断言的关系，不是散在 JSX 里的写法。
   */
  /* ── 路径：共读版多出来的那一样 ────────────────────────────────────────────
   * `pick` 是"孩子选了哪一支"。★ 它落盘（工单 07）：同一本书第二天再翻开，
   * 上次选的那一支还在——按下态还在，往下翻走的也是那一支。
   * 落的是这一个值（不是整条路径：路径由树推得出来，存两份就是两个真相），
   * 家是 `lib/reading-path.ts`（`localStorage`，与阅读记录同一族）。
   * 独读版没有选择点，`pick` 永远是 null，下面那一路就是恒等式。
   *
   * ★ 初值一律 null，挂载之后才读盘。这一条是必须的：服务端渲染那一趟
   *   读不到 `localStorage`，首屏 HTML 只能是"没选过"；把初值写成"读得到就读"的
   *   样子，客户端第一次渲染就与那份 HTML 不一致（hydration 报错）。
   *   推理与代价与 `use-reading-prefs.ts` 文件头那一条相同，而这里的代价更小：
   *   选择点在好几屏之后，读盘那一瞬的替换孩子根本看不见。
   */
  const [pick, setPick] = useState<Pick>(null)
  useEffect(() => {
    setPick(loadPick(bookId))
  }, [bookId])
  const path = useMemo(() => storyPath(story, pick), [story, pick])
  const pages = useMemo(() => pathPages(path), [path])
  const leafCount = leafCountOf(pages)

  const [qTarget, setQTarget] = useState(0)
  const [q, setQ] = useState(0)
  const [reduced, setReduced] = useState(false)
  const stageRef = useRef<HTMLDivElement>(null)

  /* ── 朗读 ────────────────────────────────────────────────────────────────
   * 那一套（`speaking` / `audioFailed` / 音频元素 / 自动朗读那条链）整块在
   * `use-narration.ts` 里，与灵感书单那本样书共用同一份——理由写在那儿的文件头。
   * 这一层只提供两样它算不出来的东西：当前是第几屏（落定的那个），以及怎么翻页。
   */

  /** §桌面那一层铺哪张底图。与书单那台同一个偏好（两台是同一张桌子） */
  const { paper } = useReaderPaper()
  /**
   * 补间落定后的那一屏：`0` = 封面，`leafCount` = 封底。
   * 取 `Math.round(q)` 而不是 `readout.page`：后者在封面与封底都给 `null`，
   *   而自动朗读必须分得清这两端（一头是"从头念"，一头是"念完了"）。
   */
  const opening = Math.round(q)
  /** 页翻到位了没有。★ 是个布尔，所以 60fps 的 `q` 不会把它抖成每帧都变 */
  const settled = Math.abs(q - qTarget) < 0.02

  /**
   * 面表。★ 它跟着路径走（`pages`），所以选完之后翻了页、面表也跟着变长了——
   * 这正是"共读版没有第二台阅读器"那句话在代码里的样子。
   */
  const faces = useMemo<ReaderFace[]>(() => readerFaces(pages), [pages])

  /* ── 选择点 ────────────────────────────────────────────────────────────────
   * 几件事都从这一处派生，别在 JSX 里各算一遍：
   *  · `choice` —— 这一屏该浮出的选择点（不是那一屏就是 null）
   *  · `choiceClips` —— 这一屏要念的三段（提问 → A → B）
   *  · `blocked` —— 前面没路了，而拦住它的是还没选过的那个选择点
   *  · `maxTarget` —— `›` 能翻到的上界（`blocked` 时封底那一片叶不给）
   *  · `stopAt` —— 自动朗读要停在哪一屏等孩子选（与 `blocked` 同源，见下面）
   */
  const choice = useMemo(() => choiceScreenOf(path, opening), [path, opening])
  /**
   * 这一屏的选择点要念的三段（引导提问 → 选项 A → 选项 B）。`null` = 这一屏没有。
   * ★ 与"要不要停在这儿"是两件事：选过之后回到这一屏，那三段照样能按一下念一遍
   *   （那颗「🔊 念一遍」还在），只是不该再拦住自动朗读那一趟。
   */
  const choiceClips = useMemo(() => (choice ? choiceClipsOf(choice) : null), [choice])
  /**
   * 前面没路了，而拦住它的是还没选过的那个选择点。
   * 判据就一句：这条路的最后一屏是个选择点——`storyPath` 在没选时停在选择点上，
   * 于是"路走到了头"与"有个岔口在等"是同一件事。独读版与选过的共读版都为 false
   * （它们的路以叶子收尾），所以这一条也不改独读版的量程。
   */
  const blocked = useMemo(
    () => pick === null && (path[path.length - 1]?.choice ?? null) !== null,
    [pick, path],
  )
  const maxTarget = maxLeafOf(pages, blocked)

  /**
   * 自动朗读这一趟要停在哪一屏等孩子选（`null` = 一路念到底）。
   * 判据只有一条：这一屏还拦着路——`storyPath` 走到没选过的选择点就停下，
   *   所以那时路的最后一屏恰好就是那个选择点，于是它就是 `pages.length`。
   * 选过之后（昨天选过的也算）它为 `null`：那一屏就是一页普通的页，没有要决定的事。
   */
  const stopAt = blocked ? pages.length : null

  /** 第 k 屏的朗读（封面与封底不在内）。`useMemo`：不然每次渲染换一个新数组，
   *  hook 里那条链的依赖会跟着换身份，白跑一遍
   */
  const narrationUrls = useMemo(() => pages.map((page) => page.audioUrl), [pages])

  const narration = useNarration({
    urls: narrationUrls,
    opening,
    settled,
    // 直接把 `setQTarget` 递进去：它的身份是稳定的，而这条链会拿它当依赖。
    //   包一层匿名函数也能跑，但那个函数每次渲染都是新的，链就会每次渲染都重跑
    goTo: setQTarget,
    choiceClips,
    stopAt,
    // 锁屏 / 耳机线控那层媒体面板上的书名（只有「只听」这一条最需要它）
    mediaTitle: title,
  })
  // `takeOver` 单独取出来：它自己是稳定的（`useCallback` 包着），而 `narration`
  //   这个对象每次渲染都是新的——`turn` 依赖前者才不会每次渲染都换身份
  const { takeOver, continueAfterPick } = narration

  /* 静止模式：读一次、订阅一次。reduced 下不跑补间，直接落在目标上 */

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduced(media.matches)
    const onChange = (event: MediaQueryListEvent): void => setReduced(event.matches)
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  /** 当前显示到的那一叶。★ 补间读它，不读 state：把副作用写进 setState 的更新函数里，
   *  严格模式下会起两条 rAF 链，而清理函数只知道其中一条——实测那会变成"翻页越来越快"
   */
  const qRef = useRef(0)

  /**
   * 手指拖动期间直接写 q（2026-10-19 移动端适配）。
   * 这是跟手的全部机制：补间那条链是"朝 `qTarget` 插值"，而拖动要的是"手到哪儿
   *   画面到哪儿"，所以拖动期间绕开它、直接写；松手再把它交回去（见 `use-swipe-turn.ts`
   *   文件头末尾那条契约）。两个写者同时写同一个 q 就是画面抖。
   */
  const writeQ = useCallback((value: number) => {
    qRef.current = value
    setQ(value)
  }, [])

  /* ── 手指跟手翻页 ──────────────────────────────────────────────────────────
   * 整套在 `use-swipe-turn.ts` 里，与书单那台共用同一份 —— 理由写在那儿的
   * 文件头："会漂成两个脾气的是行为，不是长相"。这一层只交三样它算不出来的东西：
   * 舞台（量宽度的基准）、上界（`maxTarget`，见 `reader-model.ts`）、
   * 以及"人已经在翻页了，朗读停下"。
   */
  const swipe = useSwipeTurn({
    stageRef,
    qRef,
    write: writeQ,
    // 直接递 `setQTarget`：它的身份是稳定的（与 `goTo` 那条同一个理由）
    settle: setQTarget,
    maxTarget,
    onTakeOver: takeOver,
  })
  const { dragging } = swipe

  /* 补间：朝 qTarget 插值。reduced 下直接跳（不是"不翻页"，是"不播动画"） */

  useEffect(() => {
    /* 手指正按着的时候不起这条链（见上面那条契约）：它和拖动都在写 q。
       拖动一开始 `dragging` 变真，这个 effect 重跑 → 清理函数把旧的那条 rAF 掐掉；
       松手后 `dragging` 变回假，effect 再跑一遍，带着新的 `qTarget` 从当前的 q
       平滑收尾 —— 所以落定那一下仍然是补间，不是硬切。 */
    if (dragging) return
    if (reduced) {
      qRef.current = qTarget
      setQ(qTarget)
      return
    }
    let raf = 0
    let last = performance.now()
    const frame = (now: number): void => {
      const dt = Math.min(64, now - last)
      last = now
      const next = qRef.current + (qTarget - qRef.current) * Math.min(1, (dt / 16) * SMOOTHING)
      if (Math.abs(qTarget - next) < 0.002) {
        qRef.current = qTarget
        setQ(qTarget)
        return
      }
      qRef.current = next
      setQ(next)
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [qTarget, reduced, dragging])

  const turn = useCallback(
    (delta: number) => {
      // 翻页就停，这一条从第一天就在，自动朗读也没有把它推翻——
      //   只是现在有两种情形都落到它身上：
      //   · 手动模式下点“朗读”念着这一页，翻走了（念的是上一页的字，是错的）
      //   · 自动朗读这一趟正在念，人自己翻了一页 → 人接管，这一趟结束
      //     （`takeOver()` 里那一句注释有为什么不是"声音跟着新页继续念"）
      //   自动朗读自己往下翻不走这里：它走 `use-narration.ts` 里的 `goTo`，
      //     否则每念完一页都会把自己关掉。
      // 调的是解构出来那个 `takeOver`（身份稳定），不是 `narration.takeOver`：
      //   后者挂在每次渲染都新建的对象上，会让这个 `useCallback` 白写
      takeOver()
      /**
       * 上界是 `maxTarget` 不是 `leafCount`（2026-10-18）：共读版没选之前，
       *   封底那一片叶不给——一路点 `›` 翻到最后一屏「读完啦」而孩子一次都没选过，
       *   等于把共读版做成了独读版加一页。理由整段在 `reader-model.ts` 的 `maxLeafOf`。
       */
      setQTarget((current) => Math.min(maxTarget, Math.max(0, current + delta)))
    },
    [maxTarget, takeOver],
  )

  /**
   * 孩子按下了某一颗按钮。
   *
   * 三件事按顺序：**落下按下态 → 记住这一支 → 翻到那一支的第一页
   * （`pick` 一变，整条路跟着变）**。
   *
   * 翻页走 `setQTarget` 而不是 `turn(1)`：`turn` 每次都会 `takeOver()`（人翻页 = 人接管），
   *   而在选择点上按按钮本来就不是"人翻页"——它是这一屏该做的事。
   *   走 `turn` 的话，按完按钮自动朗读会被莫名其妙地关掉。
   *   2026-10-20：连停声这一件事也换成了 `continueAfterPick()`——它停的是声音，
   *     不关这一趟。共读版的自动朗读是"念到选择点停下、选完接着念"（`use-narration.ts`
   *     规则 4），而"选完"这一步正好落在这里；走 `takeOver()` 的话，孩子选完，
   *     剩下半本书就不会自己念了。
   * 按下态与路径是同一个 state 的两个投影（`pick`）：先落下再翻页，
   *   那一帧里按下态就在了，所以看不到"翻过去之后才亮起来"的闪。
   * `savePick` 是"孩子选了哪一支"唯一的写盘处（工单 07）——所以那个值只有一个
   *   来源。改选走的也是这里（覆盖），没有第二条路会去写它。
   */
  const pickVia = useCallback(
    (via: 'a' | 'b') => {
      continueAfterPick()
      setPick(via)
      savePick(bookId, via)
      // 翻到那一支的第一页。`pick` 一变，`path` 就长了一截，所以 `current + 1` 是新路里的下一页
      setQTarget((current) => current + 1)
    },
    [bookId, continueAfterPick],
  )

  /**
   * 焦点在容器里时，左右键与空格翻页。不在 window 上接（见文件头第 1 条）。
   *
   * 这里不写"焦点在按钮上就让路"那一类守卫（2026-10-18 删掉过一次）：
   *   舞台里根本没有按钮——选择点那两颗与朗读钮都刻意挂在舞台之外
   *   （见下面那个定位盒与 `ChoicePoint` 的注释）。所以那类守卫是死代码，
   *   而一条永远不会命中的守卫比没有更糟：它的注释会让人以为舞台里真有按钮。
   *   真正的机制是"控件不在这个子树里，事件就到不了这儿"——那是结构，不是判断。
   */
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === ' ') {
        event.preventDefault()
        turn(1)
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault()
        turn(-1)
      } else if (event.key === 'Home') {
        event.preventDefault()
        // 与 turn() 同一条：翻页就停（2026-10-22 审查）。直接 setQTarget 的话，
        // 自动朗读会继续念旧页，念完还按旧页号再翻一次——屏幕与声音各走各的。
        takeOver()
        setQTarget(0)
      } else if (event.key === 'End') {
        event.preventDefault()
        takeOver()
        setQTarget(maxTarget)
      }
    },
    [turn, maxTarget, takeOver],
  )

  /* ── 触摸滑动 ────────────────────────────────────────────────────────
   * 2026-10-19：这一段原来住在这里（"划 44px 松手才翻一页"），现在整块搬去
   * `use-swipe-turn.ts` 并改成跟手——两台阅读器共用同一份，理由在那儿的文件头。
   * 这里不再留半截：翻页手势只有那一个来源。
   */

  const states = useMemo(() => flipState(q, leafCount), [q, leafCount])

  /* 页码：当前"看着的那一页" */

  /**
   * 一屏就是一页：翻开的那一屏 = 第 near 页，所以不再是"左页几、右页几"——
   * 一屏里那两半本来就属于同一页（同一张图）。
   *
   * `page` 是 `number | null`，不是拿 0 / `pages.length` 当哨兵：封底那个哨兵值
   *   恰好等于最后一页的页码，于是"看着封底"会被下游读成"在第 P 页"——
   *   朗读按钮亮着、`useReadingLog` 把停在封底的时间记成又读了一页。
   *   这一屏改页模型时一起修掉（推理与断言见 `reader-model.ts`）。
   */
  const readout = useMemo(() => readoutOf(q, pages), [q, pages])

  /**
   * 底栏那个总数（工单 04 §三）。
   *
   * 共读版说的是「这条路共 N 页」，不是「共 N 页」：这个数取决于孩子选了哪一支
   *   （两支允许差 1 页，`tree.ts` 的判据），而整棵树比它长。不加这三个字的症状是
   *   家长拿它当整本页数，然后问"书里那几页去哪儿了"。
   * ★ 独读版不加：那里没有第二条路，加了反而像在说还有别的走法。
   */
  const totalNote =
    story.form === 'shared' ? `这条路共 ${pages.length} 页` : `共 ${pages.length} 页`

  /** 这一个 opening 的面挂不挂图（见文件头第 2 条） */
  const inWindow = useCallback((opening: number) => Math.abs(opening - q) <= IMAGE_WINDOW, [q])

  /**
   * 书脊的横向偏移。首页那套是「合着时 25%、翻开时 0」，让右半幅落在正中；
   * 阅读器多一个末尾的合着态：q 到头时全部叶都翻到了左边，封底落在左半幅，
   * 所以要往反方向挪半幅（-25%）才落在正中——否则封底那一屏的右半幅是空白纸，
   * 看着像"书没合上"。两个端点在视觉上因此是对称的。
   */
  const bookX = q < 0.5 ? '25%' : q > leafCount - 0.5 ? '-25%' : '0%'

  /* 朗读：当前页是哪一页，以及"没有朗读"这件事怎么被说出来 */

  // 阅读记录（工单 05）：只算页面可见的时长，翻页才算"读过"。规则见 use-reading-log.ts
  useReadingLog(bookId, readout.page)
  const narratedCount = pages.filter((page) => page.audioUrl !== null).length

  /**
   * 出错的那一屏换算成页码。
   * hook 报的是屏序号（第几屏），这里要的是这一页印的页号——两者只在页号
   *   恰好连续时才相等，而"恰好"不是这一条的依据（共读版的页号会跳）。
   */
  const failedPageNo =
    narration.audioFailed === null
      ? null
      : (pages[narration.audioFailed - 1]?.pageNo ?? narration.audioFailed)

  /**
   * 没有朗读控件时，说清为什么。放在这行小字里，因为那正是"这本书怎么了"
   * 该出现的地方（首页那条教训：宁可整节不做，也不要一个骗人的控件）。
   */
  const narrationNote =
    failedPageNo !== null
      ? `第 ${failedPageNo} 页的朗读没加载出来（音频读不到，这一页请自己念）`
      : narratedCount === 0
        ? '这本书没有朗读'
        : narratedCount < pages.length
          ? `这本书只有 ${narratedCount}/${pages.length} 页有朗读，所以没有给朗读控件——只对几页能响的按钮，证的是反面`
          : null

  /**
   * 「只听」播放条（2026-10-30）。
   *
   * 这不是第二条播放链：那颗钮开的就是上面那条 `autoOn`（理由在
   * `use-narration.ts` 文件头）。这里只多算三样它算不出来的东西：
   * 正在念第几页、这一本书怎么下载、以及哪种情况下连下载都不该给。
   *
   * 下载链接由 `audiobookPlan` 决定，不由界面自己猜：
   * · 共读版没选过 → **两个**链接，一支一个（不替孩子选）；
   * · 选过 / 独读版 → 一个链接，文件名里带那一支的名字（服务端给 `Content-Disposition`）；
   * · 这一支还有段落没录 → 不给链接，说清还差几段——拼出来会是一段静默，
   *   听起来像文件坏了，而"哪一页缺"这句话就没人说得出来了。
   */
  const audiobook = useMemo(
    () => audiobookPlan(story, story.form === 'shared' ? pick : null),
    [story, pick],
  )

  const downloads = useMemo(() => {
    // 判据 ① 没过的书整条播放条都不出现（见下面 JSX 外那圈条件），这里再挡一次
    if (!narration.fullyNarrated) return []
    const base = `/api/books/${encodeURIComponent(bookId)}/audiobook`
    const hrefOf = (branch?: 'a' | 'b'): string => {
      const params = new URLSearchParams(assetQuery ?? '')
      if (branch) params.set('pick', branch)
      const qs = params.toString()
      return qs ? `${base}?${qs}` : base
    }
    if (audiobook.kind === 'ready') {
      return [
        {
          href: hrefOf(story.form === 'shared' ? (pick ?? undefined) : undefined),
          label: audiobook.branch ? `整本 · ${audiobook.branch}` : '整本',
        },
      ]
    }
    if (audiobook.kind === 'need-pick') {
      return [
        { href: hrefOf('a'), label: audiobook.options[0] },
        { href: hrefOf('b'), label: audiobook.options[1] },
      ]
    }
    return []
  }, [audiobook, assetQuery, bookId, narration.fullyNarrated, pick, story.form])

  /** 播放条上那行小字：在念第几页 / 停在选择点。★ 屏序号换回印刷页号，与 `failedPageNo` 同一条 */
  const listenNow =
    narration.chainOn && narration.awaitingPick
      ? '停在选择点上，选完接着念'
      : narration.chainOn && narration.speaking !== null
        ? `正在念第 ${pages[narration.speaking - 1]?.pageNo ?? narration.speaking} 页`
        : null

  /** 整本拼不成时的那一句（与上面 `downloads` 同一件事实的另一种说法） */
  const listenNote =
    narration.fullyNarrated && audiobook.kind === 'missing'
      ? `整本音频还差 ${audiobook.missing.length} 段朗读，拼起来会是一段静默`
      : null

  /**
   * 「整本朗读」那一格的开关（2026-12-08）。
   *
   * 2026-12-08 之前它是书下面一条常驻的横条（播放 / 倍速 / 定时 / 下载四件并排），
   * 用户看了一眼说"这些东西不应该放到下面，要不然乱乱的，就放到右上角吧，
   * 外面再弄一个统一的按钮"。于是四件收进一颗耳机钮后面的浮层：
   *   关上时页面上只多一颗 44px 的圆钮；按下才展开，再按一下、按 Esc、
   *   或者点面板外面都收起。
   * 只加"开 / 关"这一层状态，四件控件本身与 `use-narration.ts` 一个字没动 ——
   *   它们仍然写在那一条 `autoOn` 链上，这里没有第二条播放链（文件头那条铁律）。
   */
  const [listenOpen, setListenOpen] = useState(false)
  const listenWrapRef = useRef<HTMLDivElement>(null)
  const listenToggleRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!listenOpen) return
    const onKey = (event: KeyboardEvent): void => {
      // 里面的自绘下拉先接住 Esc（它 `preventDefault` 了）：一次 Esc 只收一层
      if (event.key !== 'Escape' || event.defaultPrevented) return
      setListenOpen(false)
      listenToggleRef.current?.focus()
    }
    const onDown = (event: PointerEvent): void => {
      const wrap = listenWrapRef.current
      if (wrap && event.target instanceof Node && !wrap.contains(event.target)) {
        setListenOpen(false)
      }
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown)
    }
  }, [listenOpen])

  /**
   * 自动朗读开着时多说一句"怎么停"。
   * 这一屏没有侧栏（`(studio)` 路由组之外）——但 2026-12-08 起偏好那一层已经删了：
   *   能停它的两颗钮都在这一屏上（底栏那颗与浮层里那颗，都读作「■ 停止」），
   *   所以这句只说"按一下就停"，不再指路去设置。
   * 出错那一条优先（`narrationNote === null` 是前提）：那时"自动朗读开着"
   *   已经不成立了——上面那条链读到音频读不出来就把这一趟停掉了。
   * 2026-10-20 加了一档：停在选择点上时改说为什么没声了。那一刻这一趟确实
   *   开着（钮还是「■ 停止」），可书不再往下走——不说明白，家长会以为它卡住了。
   */
  const autoNote =
    narration.chainOn && narrationNote === null
      ? narration.awaitingPick
        ? '停在选择点上：选完一支，剩下的接着念。'
        : '自动朗读开着（念完一页自己翻）。按「■ 停止」就停。'
      : null

  return (
    <section
      className="reader"
      data-motion={reduced ? 'reduced' : 'full'}
      /* 有封面图 / 没有封面图，是两种版式（书名叠在图上 / 书名就是那一面）。
         写在 DOM 上而不是 CSS 里判断："这张图在不在"是数据说的事，样式不该去猜 */
      data-cover={coverUrl ? 'image' : 'plain'}
      data-source={source}
      aria-label={`${title} · 阅读器`}
    >
      {/* §桌面那层底图（`reader-book.css`）。`fixed; inset: 0` —— 铺的是**整块视口**
          （与书单那台同一个改法、同一个理由）。
          ★ 上面那行「← 回…」在 `.reader-page` 里，够不到这个 div，所以它靠自己
            `position: relative` 站到底图上面（`globals.css`）。
          与书单那台是同一层、**同一个偏好**（用户挑哪张两台一起换），
          只是这一屏不做染色（理由在 CSS 里）。
          纯装饰，对辅助技术整块隐藏。 */}
      <div
        className="reader__desk"
        data-paper={paper.key}
        style={
          paper.url
            ? ({ ['--reader-paper' as string]: `url(${paper.url})` } as React.CSSProperties)
            : undefined
        }
        aria-hidden="true"
      />

      {/* ── 「整本朗读」那一颗（2026-12-08）─────────────────────────────────
          一颗耳机圆钮，按下展开浮层；浮层里是自动朗读 / 停、正在念第几页、倍速、
          睡眠定时与整本 mp3 下载。它**不是第二条播放链**：那颗钮开的是
          `use-narration.ts` 里的 `autoOn`，倍速与定时都写在这一个 `<audio>` 上。
          ★ 2026-12-08：自动朗读只剩这一个入口（设置里「阅读偏好」那两节删了）——
            从前它靠偏好决定底栏那颗钮"管一页还是管整本"，现在分工写死了：
            底栏管这一页，这里管整本。

          三条判断：
          1. 判据 ① 照旧：这本书有一屏没录，整颗钮都不出现。只对几页能响的
             播放条，证的是这一页想证的反面。
          2. 共读版没选过时给**两个**下载链接（一支一个），不替孩子选；
             选过之后只剩这一支那一个。
          3. 它放在 `.reader__stage` 之外（与朗读钮同一条理由：舞台的键要与
             控件的键互不干扰），而且**默认收着**：2026-12-08 之前它是书下面
             一条常驻横条，用户说"乱乱的"，改成右上角一颗钮 + 浮层。
          ★ 浮层是 `position: absolute`、`z-index` 在内容之上：它张开时会盖住
            书的一角，这是"按需弹出"的正常样子（不是常驻控件，判据 2 量的是
            关着的那一面）。所以 DOM 顺序照样在舞台之前 —— Tab 从这颗钮进去。 */}
      {narration.fullyNarrated && (
        <div className="reader__listen-wrap" ref={listenWrapRef}>
          <button
            type="button"
            ref={listenToggleRef}
            className="reader__listen-toggle"
            onClick={() => setListenOpen((open) => !open)}
            aria-expanded={listenOpen}
            aria-controls="reader-listen-panel"
            aria-label="整本朗读与下载"
            data-playing={narration.chainOn ? 'true' : 'false'}
          >
            {/* 耳机：这一屏的图标都是内联 SVG（照 `FullscreenButton` 那条约定，
                不引图标库）。意思由 `aria-label` 说全。 */}
            <svg
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M3.5 11.5v-1a6.5 6.5 0 0 1 13 0v1" />
              <rect x="2.8" y="10" width="4" height="6.4" rx="2" />
              <rect x="13.2" y="10" width="4" height="6.4" rx="2" />
            </svg>
          </button>
          <div
            className="reader__listen"
            id="reader-listen-panel"
            role="group"
            aria-label="整本朗读"
            hidden={!listenOpen}
          >
            <button
              type="button"
              className="reader__audio reader__listen-play"
              onClick={narration.playAll}
              aria-pressed={narration.chainOn}
              data-testid="reader-listen"
              aria-label={
                narration.chainOn
                  ? '停止自动朗读'
                  : opening >= 1 && opening <= pages.length
                    ? '从这一页开始自动朗读'
                    : '从第一页开始自动朗读'
              }
            >
              {narration.chainOn ? '■ 停止' : '▶ 自动朗读'}
            </button>
            {listenNow && (
              <span className="reader__listen-now" aria-live="polite">
                {listenNow}
              </span>
            )}
            {/* 两颗自绘下拉（2026-12-08）。原生 `<select>` 的弹层由操作系统画
                （Windows 上是蓝底白字那一套），与本页的纸感对不上——用户指着
                它说"这个下拉框美化一些"。 */}
            <ListenSelect
              label="倍速"
              value={String(narration.rate)}
              options={RATE_OPTIONS}
              onChange={(next) => narration.setRate(Number(next))}
            />
            <ListenSelect
              label="定时"
              value={narration.sleepMinutes === null ? '' : String(narration.sleepMinutes)}
              options={SLEEP_OPTIONS}
              onChange={(next) => narration.setSleepMinutes(next === '' ? null : Number(next))}
            />
            {downloads.map((item) => (
              /* `download` 只是给浏览器一个提示，真正的文件名由服务端的
                 `Content-Disposition` 给（书名 + 那一支的名字）。
                 2026-12-08 第二轮：原先它是两行强调色文字（"⬇ 借小木凳"），
                 用户圈着它们说"这两个美化一下"——那时它长得像两行正文，
                 看不出是能按的。现在是一行一块：下载图标 + 名字 + 右端 mp3。
                 ★ 图标是内联 SVG、不在文字里（照 `FullscreenButton` 那条约定）：
                   一个"⬇"字在两种字体下是两种宽度，而且读屏会把它念出来。 */
              <a
                key={item.href}
                className="reader__listen-dl"
                href={item.href}
                download
                aria-label={`下载${item.label}（mp3）`}
              >
                <svg
                  className="reader__listen-dl-icon"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M10 3v9" />
                  <path d="M6.3 8.6 10 12.3l3.7-3.7" />
                  <path d="M4 15.5h12" />
                </svg>
                <span className="reader__listen-dl-name">{item.label}</span>
                <span className="reader__listen-dl-kind" aria-hidden="true">
                  mp3
                </span>
              </a>
            ))}
            {listenNote && <span className="reader__listen-note">{listenNote}</span>}
          </div>
        </div>
      )}

      {/* ── 舞台 + 选择点 ────────────────────────────────────────────────────
          这两个共用一层定位盒，理由只有一条：**选择点要浮在书上、但不能进舞台**。

          · 它得有个"书有多高"的定位基准才能浮到书的下沿，而那个尺寸只有舞台有；
          · 它**不能**进 `.reader__stage`：舞台是滑动手势与键盘翻页（容器级 onKeyDown）
            的容器。控件落在里面，空格既激活按钮又翻页、在按钮上横扫一下还会翻页；
          · 它更不能进 `.reader__book`：那一支是 3D 旋转的叶，控件跟进去会跟着转、点不准
            （朗读钮放底栏是同一条）。

          所以这一层 div 是**纯几何**的：没有事件、没有样式之外的职责。
          ★ 于是"键盘：容器内翻页、容器外一点不翻"这条验收是**结构保证**的，
            不是靠 `onKeyDown` 里判 `event.target` 是不是按钮——那条守卫删掉了，
            理由写在 `onKeyDown` 上面。 */}
      <div className="reader__stagewrap">
        <div
          className="reader__stage"
          ref={stageRef}
          tabIndex={0}
          role="group"
          aria-label="绘本翻页区（方向键或空格翻页）"
          onKeyDown={onKeyDown}
          /* 手指跟手翻页那四个处理器整块来自 `use-swipe-turn.ts`
             （`onTouchCancel` 也要接：来电、系统手势打断时不接住的话，
             画面会停在半翻的那一帧上）。 */
          onTouchStart={swipe.onTouchStart}
          onTouchMove={swipe.onTouchMove}
          onTouchEnd={swipe.onTouchEnd}
          onTouchCancel={swipe.onTouchCancel}
          data-testid="reader-stage"
        >
          {/* 舞台宽 = 2 × 页宽（3:4 的一页）。--book-x 是首页那套，只是多了一个末尾的合着态 */}
          <div className="reader__book" style={{ ['--book-x' as string]: bookX }}>
            {Array.from({ length: leafCount }, (_, leaf) => {
              const state = states[leaf]
              if (!state) return null
              const front = faces[leaf * 2]
              const back = faces[leaf * 2 + 1]
              return (
                <div
                  key={leaf}
                  className="reader__leaf"
                  style={{
                    ['--leaf-angle' as string]: `${state.angle}deg`,
                    ['--leaf-z' as string]: String(state.zIndex),
                  }}
                >
                  {front && (
                    <FaceView
                      face={front}
                      side="front"
                      show={inWindow(openingOf(leaf * 2))}
                      bookTitle={title}
                      coverUrl={coverUrl}
                    />
                  )}
                  {back && (
                    <FaceView
                      face={back}
                      side="back"
                      show={inWindow(openingOf(leaf * 2 + 1))}
                      bookTitle={title}
                      coverUrl={coverUrl}
                    />
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* DOM 顺序在底栏之前，所以 Tab 的顺序是「舞台 → 两颗按钮 → 底栏」，
            与眼睛看到的上下关系一致。它自己的开关在 `ChoicePoint` 里（`data-on`）。 */}
        {choice && (
          <ChoicePoint
            choice={choice}
            pressed={pick}
            settled={settled}
            onPick={pickVia}
            /* 那三段的播放权在 `use-narration.ts` 里（2026-10-20 搬过去）：自动朗读
               走到选择点也要念它，而这一屏的声音只能有一个出处。这一层只把三样它
               算不出来的东西递进去——正在念没有、三段齐了没有、按下去干什么。 */
            speaking={narration.choiceSpeaking}
            canSpeak={narration.choiceCanSpeak}
            onToggleSpeak={narration.toggleChoice}
          />
        )}
      </div>

      <div className="reader__bar">
        <button
          type="button"
          /* 两颗翻页钮带明确的修饰类（`--prev` / `--next`），不是靠 `:first-of-type`：
             手机横屏那一档要把它们分别摆进左右两条页边（`reader-book.css` §手机横屏），
             而"第几个孩子"这种写法在朗读钮缺席（这一本没录朗读）那天会静悄悄地错位。 */
          className="reader__btn reader__btn--prev"
          onClick={() => turn(-1)}
          disabled={qTarget === 0}
          aria-label="上一页"
        >
          ‹
        </button>
        <p className="reader__readout" aria-live="polite">
          {readout.label}
          {/* ★ "共多少页"在共读版里**没选之前不报**（2026-10-18）。
              它取决于孩子选哪一条路，而两支的页数还可能差 1 页（那是判据允许的）——
              没选就报一个数，报的是猜的。`blocked` 正好就是"站在没选过的选择点上"，
              于是条件就是它取反：独读版与选过的共读版都照报。 */}
          {!blocked && <span className="reader__total"> · {totalNote}</span>}
        </p>
        {/* ★ 朗读按钮放在**底栏**，不是书页上：书页是 3D 旋转的叶，
            半翻状态下按钮会跟着转、点不准；而且它一旦落在 `.reader__stage` 里，
            空格键会**同时**触发它和舞台的翻页处理器（舞台的 onKeyDown 是容器级的）。
            底栏在舞台之外，这两个问题都不存在。
            ★ 文案、禁用态与 `aria-label` 来自 `use-narration.ts`：自动/手动两条路
            各有一套说法，而另一台阅读器（灵感书单那本样书）用的是**同一份** */}
        {narration.fullyNarrated && (
          <button
            type="button"
            className="reader__audio"
            onClick={narration.toggle}
            disabled={narration.button.disabled}
            aria-pressed={narration.button.pressed}
            aria-label={narration.button.ariaLabel}
          >
            {narration.button.label}
          </button>
        )}
        <button
          type="button"
          className="reader__btn reader__btn--next"
          onClick={() => turn(1)}
          /* 上界是 `maxTarget`：共读版没选之前，`›` 在这一屏就是按不动的
             （"不选也能往下翻"会让共读版退化成独读版加一页，见 `maxLeafOf`） */
          disabled={qTarget >= maxTarget}
          aria-label="下一页"
        >
          ›
        </button>
        {/* 全屏那一颗（只解决"手机横屏时地址栏吃掉的那一条"）。
            它自己不写版面：摆哪儿由 `fullscreen-button.css` 说了算，
            横屏时这一档的网格里正好是右上那一格。 */}
        <FullscreenButton />
      </div>

      <div className="reader__progress" aria-hidden="true">
        <i style={{ width: `${leafCount === 0 ? 100 : (q / leafCount) * 100}%` }} />
      </div>

      {/* 朗读音频。`preload="none"`：一本 20 页的书就是两三兆，别在打开阅读器时全拉下来 */}
      <audio
        ref={narration.audioRef}
        preload="none"
        aria-hidden="true"
        onEnded={narration.onEnded}
        onError={narration.onError}
      />

      {/* 说明行。2026-12-08 删掉了原先进来那行「书号 · 这一轮生成的 / 预生成演示书」：
          用户指着它说"这一轮生成的就不要写了，删除吧"——它是排障用的一行，
          而排障已经从别处拿得到书号（标签页标题、URL、书架）。下面这两句留着：
          它们是**有实义**的说明（朗读怎么了、自动朗读开着），该占的地方照占。 */}
      {narrationNote && <p className="reader__meta reader__meta--note">{narrationNote}</p>}
      {autoNote && <p className="reader__meta reader__meta--note">{autoNote}</p>}
    </section>
  )
}

/* 「只听」浮层里的两个自绘下拉（2026-12-08） */

type ListenOption = { value: string; label: string }

const RATE_OPTIONS: ListenOption[] = [
  { value: '0.8', label: '0.8×' },
  { value: '1', label: '1×' },
  { value: '1.2', label: '1.2×' },
  { value: '1.5', label: '1.5×' },
]

const SLEEP_OPTIONS: ListenOption[] = [
  { value: '', label: '不定时' },
  { value: '15', label: '15 分钟' },
  { value: '30', label: '30 分钟' },
  { value: '60', label: '60 分钟' },
]

type ListenSelectProps = {
  /** 这一格是什么（"倍速" / "定时"）。可见，也是读屏念的名字 */
  label: string
  value: string
  options: readonly ListenOption[]
  onChange: (value: string) => void
}

/**
 * 自绘下拉：一颗药丸触发器 + 一个 `role="listbox"` 的选项列。
 *
 * 为什么不用原生 `<select>`：弹层由操作系统画（Windows 上是蓝底白字那一套），
 *   与本页的纸感对不上——用户 2026-12-08 指着它说"这个下拉框美化一些"。
 * 为什么选项列**在文档流里**而不是绝对定位：浮层自己有 `overflow-y: auto`，
 *   绝对定位的下拉会被它裁掉一半；展开时把下面的行往下推，浮层不够高时自己滚。
 *
 * 键盘：触发器上 ↓/↑ 打开；选项上 ↓/↑/Home/End 走焦点，Enter/空格选中，
 *   Esc 收起。★ Esc 要 `stopPropagation`：不拦的话 `ReaderBook` 挂在 document
 *   上的那条 Esc 会把整个浮层一起关掉，人要重开一次才回到这一格。
 */
function ListenSelect({ label, value, options, onChange }: ListenSelectProps) {
  const [open, setOpen] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const current = options.find((option) => option.value === value) ?? options[0]

  /** 打开时焦点落在当前那一项上：键盘与读屏都从"现在是哪个"开始 */
  useEffect(() => {
    if (!open) return
    const list = listRef.current
    const target =
      list?.querySelector<HTMLElement>('[aria-selected="true"]') ??
      list?.querySelector<HTMLElement>('[role="option"]')
    target?.focus()
    /**
     * ★ 聚焦只把**那一项**露出来，不保证整列露出来。
     *   2026-12-08 在 844×390（手机横屏那一档）量到：浮层 `max-height` 只有 272px，
     *   倍速那一列 192px 高、从 y=227 展开到 419，而浮层的下沿在 382——
     *   最后一项「1.5×」落在浮层外 37px、视口外 29px：看得见一半，点不到，
     *   也没有任何东西提示"这里能滚"。而横屏正是手机上读这本书的主姿势。
     *   所以整列自己走到可见处：列（192）比浮层视口（272）矮，一定放得下。
     *   竖屏 390×844 时浮层不滚（`scrollHeight === clientHeight === 486`），这行是空操作。
     */
    list?.scrollIntoView({ block: 'nearest' })
  }, [open])

  /** 点外面收起（与浮层那条同一条规矩） */
  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent): void => {
      if (
        rowRef.current &&
        event.target instanceof Node &&
        !rowRef.current.contains(event.target)
      ) {
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onDown)
    return () => document.removeEventListener('pointerdown', onDown)
  }, [open])

  /** 收起并把焦点还回触发器（键盘选完、按 Esc 都走它） */
  const close = (): void => {
    setOpen(false)
    buttonRef.current?.focus()
  }

  const choose = (next: string): void => {
    onChange(next)
    close()
  }

  const onListKeyDown = (event: React.KeyboardEvent<HTMLUListElement>): void => {
    if (event.key === 'Escape') {
      /**
       * ★ 光 `stopPropagation()` 拦不住浮层：`ReaderBook` 那条 Esc 挂在 `document`
       *   上，而 React 的事件监听也在 `document`（Next 这一版拿整个文档做 hydration
       *   容器）。同一个节点上的两个监听，`stopPropagation` 管不着另一个——
       *   2026-12-08 量到的症状是"按一下 Esc，下拉没了、浮层也没了"。
       *   所以这里另外 `preventDefault()`，浮层那条改成看 `defaultPrevented` 让路。
       *   两层一起写是刻意的：`stopPropagation` 管真冒泡到别处的监听，
       *   `preventDefault` 管同一个节点上的那一条。
       */
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'Tab') {
      // 焦点要去别处了：这一列跟着收起，但不抢焦点
      setOpen(false)
      return
    }
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [],
    )
    const index = items.indexOf(document.activeElement as HTMLElement)
    const focusAt = (next: number): void => items[(next + items.length) % items.length]?.focus()
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      focusAt(index + 1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      focusAt(index - 1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      focusAt(0)
    } else if (event.key === 'End') {
      event.preventDefault()
      focusAt(items.length - 1)
    }
  }

  return (
    <div className="reader__lisel" ref={rowRef}>
      <span className="reader__lisel-label">{label}</span>
      <button
        type="button"
        ref={buttonRef}
        className="reader__lisel-btn"
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(true)
          }
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}：${current.label}`}
      >
        {current.label}
        {/* 折角箭头：展开时翻 180°（纯装饰；`prefers-reduced-motion` 下撤掉过渡，
            终态与展开后一致） */}
        <svg
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M2.5 4.5 6 8l3.5-3.5" />
        </svg>
      </button>
      {open && (
        <ul
          ref={listRef}
          className="reader__lisel-list"
          role="listbox"
          aria-label={label}
          onKeyDown={onListKeyDown}
        >
          {options.map((option) => (
            <li
              key={option.value}
              className="reader__lisel-opt"
              role="option"
              aria-selected={option.value === value}
              tabIndex={-1}
              onClick={() => choose(option.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  choose(option.value)
                }
              }}
            >
              <span>{option.label}</span>
              {option.value === value && (
                <span className="reader__lisel-tick" aria-hidden="true">
                  ✓
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/* 每一面 */

/**
 * 一面 = 一个半页。图挂在面的背景上（不是 `<img>`），因为要的就是
 * "同一张图挂两次、各取一半"——`data-half` 让样式表决定取哪半（见 css 那段）。
 */
function FaceView({
  face,
  side,
  show,
  bookTitle,
  coverUrl,
}: {
  face: ReaderFace
  side: 'front' | 'back'
  show: boolean
  bookTitle: string
  coverUrl: string | null
}) {
  if (face.kind === 'cover') {
    return (
      <div
        className={`reader__face reader__face--${side}`}
        style={coverUrl ? { backgroundImage: `url(${coverUrl})` } : undefined}
      >
        <div className="reader__cover">
          <h1 className="reader__title">{bookTitle}</h1>
        </div>
        <p className="reader__hint">用 → ← 或点右下角翻页</p>
      </div>
    )
  }

  if (face.kind === 'back') {
    return (
      <div className={`reader__face reader__face--${side}`}>
        <div className="reader__back">
          <p className="reader__back-line">读完啦</p>
          <p className="reader__back-sub">每一页，都是同一个他。</p>
        </div>
      </div>
    )
  }

  const { page, half } = face
  const art =
    !page.missing && show && page.imageUrl
      ? { backgroundImage: `url(${page.imageUrl})` }
      : undefined
  return (
    <div className={`reader__face reader__face--${side}`}>
      {!page.missing && (
        // 图单独一层，而不是挂在 `.reader__face` 上：`role="img"` 会把子树整个
        // 从辅助技术里摘掉，挂在外层就把同一面里的正文也一起摘了。
        // 只有左半报出这一页的插画，右半 `aria-hidden`：两半是同一张图，
        //   两边都报，屏读会把同一页念两遍。
        <div
          className="reader__half"
          data-half={half}
          style={art}
          {...(half === 'left'
            ? { role: 'img' as const, 'aria-label': `第 ${page.pageNo} 页的插画` }
            : { 'aria-hidden': true as const })}
        />
      )}
      {page.missing && half === 'left' && (
        // 缺图这一页的兜底：一张写清"为什么这里没有画"的纸，不是裂图。
        // 只出在左半：两半都出就是同一句话说两遍（一屏里并排两个虚线框），
        //   而右半照实是一张白纸——那一页确实什么都没有
        <div className="reader__missing">
          <span className="reader__missing-no">第 {page.pageNo} 页</span>
          <span>这一页没做出来</span>
        </div>
      )}
      {/* 正文只跟**左半**走（判据在 `reader-model.ts` 的 `showsText`），位置与出图时
          那条"左下方留出干净区"的构图约束对齐（见 css） */}
      {showsText(face) && (
        <div className="reader__text">
          {page.body.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}
    </div>
  )
}

/* 选择点 */

/**
 * 选择点上语音那一颗的临时状态。
 * `'unclear'` 是"听清了、但没听出左右"，其余都是浏览器自己报的失败。
 * ★ 不把失败压成一个"没听清"：下一步不一样——没听见是再说一次，没权限是去开麦，
 *   连不上是换键盘（`speech.ts` 的 `speechFailureText` 每种一句）。
 */
type VoiceHint = 'unclear' | SpeechFailure

function voiceHintLabel(hint: VoiceHint | null): string {
  if (hint === null) return '用嘴说'
  if (hint === 'unclear') return '没听清'
  if (hint === 'not-allowed' || hint === 'audio-capture' || hint === 'unsupported')
    return '没法开麦'
  if (hint === 'no-speech') return '没听见'
  return '语音没通'
}

function voiceHintText(hint: VoiceHint | null): string {
  if (hint === null) return ''
  // 'unclear' 没有对应的浏览器错误码，这一句是这一层自己的
  if (hint === 'unclear') return '没听清，再点一次'
  return speechFailureText(hint)
}

/**
 * 选择点那一屏：画面停住，浮出两颗大按钮（产品定义原话）。
 *
 * 五条判断，每条都对着一个具体的坏法：
 *
 * 1. 两颗按钮是那朵云自己的小画，不是系统 emoji——emoji 是扁平高饱和的 clip-art，
 *    与水彩是两套画法（docs/known-tradeoffs.md 那条判据的第三次应用）。图标没到位时 emoji 是兜底：
 *    `alt=""` 的 `<img>` 在 404 时什么都不画，所以兜底会正好露出来，不留碎图标。
 * 2. `settled` 到了才浮出来：翻页补间还没停就把控件亮起来，孩子会看着两颗按钮
 *    在转着的纸上飘（朗读也是同一条规矩，见 `use-narration.ts` 规则 3）。
 * 3. 关着的时候写 `visibility: hidden`（在 CSS 里）：`opacity: 0` 不会把东西
 *    从辅助技术与点击里去掉——封面那一屏会照着把两个选项念一遍。
 * 4. 三段音频合成一句话念（提问 → 选项 A → 选项 B），按一下才念。
 *    不做"浮出来就自己念"：浏览器不允许页面在没人点过的情况下出声，
 *    而拦掉的样子与"这本书没有朗读"一模一样（`use-narration.ts` 规则 1 的同一条）。
 *    三段里缺任何一段就不给这颗按钮，并且说清为什么——只对两个选项能响的按钮，
 *    证的是反面（首页那条拆掉的播放条）。
 *    2026-10-20：播放那三段的东西整块搬去了 `use-narration.ts`
 *      （自动朗读走到选择点也要念它，而这一屏的声音只能有一个出处）。
 *      这一层因此收三样 prop：正在念没有、三段齐了没有、按下去干什么——
 *      按钮的文案、位置、`aria-label` 一个字没变。
 * 5. 键盘：两颗按钮是原生 `<button>`，所以 Tab 到、Enter/空格选中全是浏览器
 *    自己的行为，没有一处 `preventDefault`；只在这一层里补一条 ← →（在一颗上按
 *    → 走到另一颗），那是 `radiogroup` 的习惯而 `<button>` 不给。
 *    这一层不在 `.reader__stage` 里，所以这些键不会被翻页抢走——反过来说，
 *      "容器的翻页键与控件的键互不干扰"是靠位置保证的，挪进舞台就没了。
 */

function ChoicePoint({
  choice,
  pressed,
  settled,
  onPick,
  speaking,
  canSpeak,
  onToggleSpeak,
}: {
  choice: StoryChoiceView
  /** 孩子已经选过的那一支（没选过是 null）。选过再回翻时用它还原按下态 */
  pressed: Pick
  settled: boolean
  onPick: (via: 'a' | 'b') => void
  /** 那三段正念着（`use-narration.ts` 的 `choiceSpeaking`） */
  speaking: boolean
  /** 三段齐了没有（缺一段就换成一行小字，见上面第 4 条） */
  canSpeak: boolean
  onToggleSpeak: () => void
}) {
  const rowRef = useRef<HTMLDivElement>(null)

  /**
   * 用嘴选（2026-10-30）。
   *
   * 产品前提是"孩子不识字"，而今天的选择点仍然要用手点。3–8 岁孩子的真实动作是
   * 嘴比手快，所以这一屏多一条通道：说「左边」或「右边」，与按钮走同一个 `onPick`。
   *
   * 五条判断，每条都对应一个具体的坏法：
   *
   * 1. **只在按下按钮之后开麦，不自动听。** 这一屏一出现，自动朗读正在念提问与
   *    两个选项（`use-narration`），自动开的麦会把那段 TTS 当成孩子在说话——
   *    最先被"听"到的永远是机器自己。所以入口是一颗按钮，按一下才听。
   * 2. **一次只听 6 秒**（`maxMs`）。孩子的答案是两三个字，6 秒是"说完之后还等
   *    一会儿"的长度；再长就会录进旁边的电视声与大人说话。
   * 3. **不认"这个 / 那个"**，只认方位与序数（理由在 `speech.ts` 文件头 1）。
   *    判不出来说"没听清"，而不是猜一边——猜错的代价是孩子被带进另一条支。
   * 4. **失败不改主路径**：按钮一直在，声音这条路不通时孩子照样用手点。
   *    失败文案分两档（没听清 / 没法开麦），因为下一步不同：一个再说一次，
   *    一个去开权限。
   * 5. **结果落进同一个 `onPick`**：这里不新开一条"语音专用"的选择路径，
   *    否则按下态、翻页、落盘（`savePick`）会有两份实现，而它们必须一模一样。
   */
  const [voiceHint, setVoiceHint] = useState<VoiceHint | null>(null)
  const hintTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearHintTimer = useCallback(() => {
    if (hintTimer.current !== null) {
      clearTimeout(hintTimer.current)
      hintTimer.current = null
    }
  }, [])

  /* 离开这一屏（翻开下一页、切书）时把那个 3 秒的提示计时器一起收掉 */
  useEffect(() => clearHintTimer, [clearHintTimer])

  const showHint = useCallback(
    (hint: VoiceHint) => {
      setVoiceHint(hint)
      clearHintTimer()
      hintTimer.current = setTimeout(() => setVoiceHint(null), 3200)
    },
    [clearHintTimer],
  )

  const speech = useSpeechInput({
    maxMs: 6000,
    onFinal: (text) => {
      const side = spokenPickOf(text)
      if (side) {
        setVoiceHint(null)
        onPick(side)
        return
      }
      // 听清了、但它不是"左 / 右 / 第一 / 第二"里的任何一个
      showHint('unclear')
    },
    onFail: (reason) => {
      // 用户自己取消（点停 / 切页）不说一句话
      if (reason === 'aborted') return
      // ★ 原样把浏览器给的那一种交出去：没权限、没听见、连不上，下一步不是同一件事
      showHint(reason)
    },
  })

  const voiceLabel = speech.listening ? '在听…' : voiceHintLabel(voiceHint)

  /** 读屏要念的那一句。★ 光靠按钮文字变化，读屏不会主动说（按钮不是 status） */
  const voiceStatus = speech.listening ? '正在听，说「左边」或「右边」' : voiceHintText(voiceHint)

  /**
   * ← → 在两颗按钮之间走。
   *
   * 用 `document.activeElement` 而不是自己养一个"当前是第几颗"的 state：焦点是浏览器
   *   的事实，另存一份就是两个真相，而它们一定会漂（鼠标点完第二颗、state 还停在第一颗）。
   * 焦点不在这两颗上的时候什么都不做：那时按 → 不该被这一层吃掉。
   */
  const onRowKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const buttons = Array.from(rowRef.current?.querySelectorAll('button') ?? [])
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (at < 0) return
    event.preventDefault()
    const delta = event.key === 'ArrowRight' ? 1 : -1
    buttons[(at + delta + buttons.length) % buttons.length]?.focus()
  }

  return (
    <div className="book-choice" data-on={settled || undefined} role="group" aria-label="选择点">
      <p className="book-choice__ask">{choice.prompt}</p>
      <div className="book-choice__row" ref={rowRef} onKeyDown={onRowKeyDown}>
        {choice.options.map((option, index) => {
          const via: 'a' | 'b' = index === 0 ? 'a' : 'b'
          return (
            <button
              key={via}
              type="button"
              className="book-choice__btn"
              aria-pressed={pressed === via}
              onClick={() => onPick(via)}
            >
              <span className="book-choice__icon">
                <span className="book-choice__glyph" aria-hidden="true">
                  {option.emoji}
                </span>
                {/* 与首页那两枚同一条判断：不加 `loading="lazy"`——一枚约 2.6KB，
                    省不下什么，而懒加载会把它拖到这一屏快露出来时才取。
                    ★ 地址只可能来自 `iconUrlOf`，词表之外它给的是 null，
                      所以下面那个 `&&` 不是"可能 404 的图先挂着"，是"有图才画"。 */}
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {option.iconUrl && <img className="book-choice__art" src={option.iconUrl} alt="" />}
              </span>
              <span className="book-choice__label">{option.label}</span>
            </button>
          )
        })}
      </div>
      {/* 「念一遍」与「用嘴说」并排：两者都是"帮孩子做这一次选择"的辅助通道，
          不是选项本身。★ 包成一行而不是各占一行：这一块浮在书的下沿上，多一行
          就多压一点画面（`reader-book.css` 那条约 25×7px 的重叠判据盯着这件事）。 */}
      <div className="book-choice__acts">
        {canSpeak ? (
          <button
            type="button"
            className="book-choice__speak"
            onClick={onToggleSpeak}
            aria-label={speaking ? '停下' : '念一遍这两个选项'}
          >
            {speaking ? '正在念…（点一下停下）' : '🔊 念一遍'}
          </button>
        ) : (
          <p className="book-choice__note">这一页的选项没有朗读，念给孩子听吧</p>
        )}
        {/* ★ `supported === null`（还没到浏览器上）时什么都不画：SSR 与首帧必须
            是同一份 DOM，否则 hydrate 会 mismatch。按钮晚一帧出现，没有人看得出来 */}
        {speech.supported === true && (
          <button
            type="button"
            className="book-choice__voice"
            data-state={speech.listening ? 'listening' : 'idle'}
            data-hint={voiceHint ?? undefined}
            onClick={() => {
              if (speech.listening) {
                // ★ 这一屏的"停下"是**取消**，不是"把听到的交出去"：孩子可能只是
                //   随手戳了一下，而一次误触不该替他选中一支。真正的提交只发生在
                //   浏览器自己 `end`（说完 6 秒到点）那一次。
                speech.cancel()
                setVoiceHint(null)
                return
              }
              setVoiceHint(null)
              // ★ 自动朗读还在念选项的话先停下：麦就在这一屏上，它会把 TTS 当成
              //   孩子在说话（文件头第 1 条说的是"别自动听"，这里是同一个理由的
              //   手动版本——按下麦克风那一刻，这一屏必须安静）。
              if (speaking) onToggleSpeak()
              speech.start()
            }}
            aria-label={
              speech.listening
                ? '正在听，说「左边」或「右边」，点一下取消'
                : '用嘴说：点一下，然后说「左边」或「右边」'
            }
            title={
              speech.listening
                ? '正在听…说完会自动停；点一下是取消这一次'
                : '用嘴说：点一下，然后说「左边」或「右边」'
            }
          >
            <svg className="book-choice__voice-icon" viewBox="0 0 24 24" aria-hidden="true">
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5.5 10.5a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
            </svg>
            <span>{voiceLabel}</span>
          </button>
        )}
      </div>

      {/* 状态说给读屏。★ 视觉上已经由按钮文字承担了（在听 / 没听清 / 没法开麦），
          这里只补"读屏不会主动念按钮变化"这一条 */}
      <span className="book-choice__status" role="status">
        {voiceStatus}
      </span>
    </div>
  )
}
