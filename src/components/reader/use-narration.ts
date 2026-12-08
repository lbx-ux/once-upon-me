'use client'

/**
 * use-narration.ts —— 两个翻页阅读器共用的朗读那一套
 *
 * 起因是"第三份抄件"。`ReaderBook`（`/reader/[bookId]`）与 `BooklistReader`
 * （灵感书单那本样书）里各有一份 `speaking` / `audioFailed` / `audioRef` /
 * `stopSpeaking` / `toggleSpeaking` / `<audio onEnded onError>`，逐行几乎一样；
 * 而「自动朗读」要往这套逻辑里再加一条会自己往前走的链。
 * 再各抄一遍，两条链迟早漂成两个脾气——同一个产品里两个阅读器的朗读钮
 * 一个能自动翻一个不能，读起来像两个团队做的（`Dialog.tsx` 文件头为同一件事
 * 写过"两套关闭规矩"那笔账）。
 *
 * 屏序号是这一层的单位：第 k 屏（1-based）。封面是 `0`，封底是 `screenCount + 1`
 *   （叶数 = 屏数 + 1，见 `reader-model.ts` 的 `leafCountOf`）。
 *   "第几页"是两个阅读器各自的展示口径（`/reader` 报"第 N 页"、样书报"第 a–b 页"），
 *   由组件自己换算——所以 `audioFailed` 报出来的也是屏序号。
 *
 * 自动朗读那一趟的四条规则
 *
 * 1. 按一下才开始，而且按下那一刻就决定从哪儿念：在某一页上 = 从这一页往后念；
 *    在封面或封底上 = 从第 1 页念起（`autoCueOf` 的两个端点，那两屏不是页，
 *    自动朗读在它们上面没有别的可做）。
 *    为什么不"进阅读器就自己念"（用户 2026-10-17 拍板时否掉的那条）：
 *      浏览器不允许页面在没人点过的情况下出声，直接输网址进来的那种
 *      十有八九会被拦掉，而拦掉的样子与"这本书没有朗读"一模一样——
 *      一个说不清自己为什么没响的控件，证的是这一页想证的反面。
 * 2. 人翻页 = 人接管，这一趟就地结束（`takeOver()`）。这条与两个阅读器里
 *    原本就写着的那句"翻页就停：朗读是『这一页的』"是同一条，只是现在多了一种
 *    走法——所以 ‹ › 永远说一不二，"按了 › 又自己翻回来"那种事不会发生。
 * 3. 声音跟着"翻到位的那一屏"走（`settled`）。补间跑着的时候不起声音：
 *    不然孩子听见的是下一页的字、眼睛还停在上一页（翻页要 0.6 秒上下）。
 * 4. 共读版：走到还拦着路的选择点就停下来（2026-10-20，用户要的那条）。
 *    这一屏的正文念完不往下翻，接着念选择点的三段（引导提问 → 选项 A → 选项 B），
 *    然后停在这儿等孩子选；选完那一支接着念下去（`continueAfterPick()`）。
 *    走到这里才知道要停：`stopAt` 是组件给的那一屏，而"这一屏还拦着路"
 *      （`reader-model.ts` 的 `blocked`）是它唯一的来源。选过之后这一屏就是一页
 *      普通的页，自动朗读照常念过去——没有要决定的事，就不该停。
 *    按选择点那两颗按钮不是"人翻页"（规则 2 说的是 ‹ › 与滑动），
 *      所以它停的是声音，不是这一趟。
 *
 * 两条防守，都是"不加就会以最难看的方式坏掉"：
 * · 音频读不出来 → 把这一趟关掉。不关的话 `onEnded` 永远不来，
 *   这一屏就卡在"开着、却没声"，而界面上没有任何东西在说它卡住了。
 * · 正在念的那一屏不重放。这条链的依赖里有几个每次渲染都会换身份的东西，
 *   少了这一句，一次无关的 re-render 就会把进度拽回 0 秒（听感是一次结巴）。
 *
 * 选择点那三段走的是同一个 `<audio>`（2026-10-20）。
 *   原先它们住在 `ChoicePoint` 自己那份里，可自动朗读也要念这三段——两个元素
 *   就有两条互不知道的播放链（一处按了停，另一处还在响），而这一屏的声音本来就
 *   只有一个出处。所以搬运过来，`speaking`（正文）与 `clipStep`（选项）的互斥
 *   由三个入口把关：`speak` / `toggleChoice` / `stop`。
 *
 * ★ 2026-10-30（「只听」播放条）加的是**同一趟链**的三个旋钮，不是第二条链：
 *   `playAll()` 与自动朗读那颗钮开的是同一个 `autoOn`，倍速与睡眠定时都写在这一个
 *   `<audio>` 上。理由就是上面那一句——两个元素就有两条互不知情的播放链。
 *
 * ★ 2026-12-08：自动朗读**只留一个入口**，去掉"阅读偏好"那一层。
 *   用户把设置里「独读版 / 共读版 · 自动朗读」两节删了，要求"阅读器里再加一个
 *   自动朗读"。于是这里没有 `mode` 了：底栏那颗钮永远只管当前这一页，
 *   浮层里那颗钮永远管整本（`playAll`）。从前它们靠 `mode` 二选一，而两条路的
 *   `onEnded` 判据是"这一趟开着没有"（`autoOn`），不是偏好——这一版把这句
 *   写成真的。旧键 `xiaozhujue.reader.turn(.shared)` 不再有人读：偏好没了，
 *   按一次才走的那条越走越窄的路只剩按钮自己。
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

import { autoCueOf } from '@/lib/book/reader-model.ts'

export type NarrationOptions = {
  /** 第 k 屏（1-based）的朗读地址，长度 = 屏数；封面与封底不在内。`null` = 这一屏没录 */
  urls: readonly (string | null)[]
  /** 落定后当前那一屏：`0` = 封面，`urls.length + 1` = 封底 */
  opening: number
  /** 补间停下了没有。★ 声音要等页翻到位再起（规则 3） */
  settled: boolean
  /** 翻到第 k 屏。只有自动朗读这一趟会调它——手动翻页走组件自己那条 `turn()` */
  goTo: (opening: number) => void
  /**
   * 这一屏选择点的三段：引导提问 → 选项 A → 选项 B（`reader-model.ts` 的
   * `choiceClipsOf` 给的就是它）。`null` = 这一屏没有选择点（独读版恒为 `null`）。
   * ★ 它管的是"这一屏有没有那三段可念"，与下面"要不要停在这儿"是两件事：
   *   选过之后回到选择点，那三段仍然能按一下念一遍，只是不该再拦住这一趟。
   */
  choiceClips?: readonly (string | null)[] | null
  /**
   * 这一趟要停在这一屏等孩子选（`null` = 一路念到底）。
   * 只有"还拦着那个选择点"的一屏才算（规则 4）：组件的 `blocked` 是它唯一的来源。
   */
  stopAt?: number | null
  /**
   * 系统那层媒体面板（锁屏、耳机线控、车机）上显示的书名。
   * 不给就不设 `mediaSession`——"只听"这一条在这几个地方最有用，而那边只显示
   *   这个字符串，没有它就只有浏览器自己猜的域名与文件名。
   */
  mediaTitle?: string
}

/**
 * 朗读钮长什么样、说了什么。★ 算在 hook 里而不是各组件里：三台阅读器各推一遍
 * 就是三份会漂的文案（`aria-label` 尤其容易漂，而它是读屏唯一的入口）。
 * 组件只管把 class 名套上去。
 */
export type NarrationButton = {
  label: string
  ariaLabel: string
  pressed: boolean
  /** "这一屏没录"时是禁用；但整本那一趟开着时永远可按（那一颗要能停） */
  disabled: boolean
}

export type Narration = {
  audioRef: RefObject<HTMLAudioElement | null>
  /** 判据 ①：只要有一屏没有朗读，控件就不出现（工单 08 §一） */
  fullyNarrated: boolean
  /** 正在念第几屏（`null` = 没在念）。★ 它属于"你正看着的那一屏" */
  speaking: number | null
  /** 读不出来的那一屏。要说出来，不许静默没声（判据 ②） */
  audioFailed: number | null
  /** 自动朗读这一趟开着没有 */
  autoOn: boolean
  button: NarrationButton
  /** 朗读钮按下去 */
  toggle: () => void
  /** 人翻页了 —— 叫它（规则 2） */
  takeOver: () => void
  /** 挂到 `<audio onEnded>` 上 */
  onEnded: () => void
  /** 挂到 `<audio onError>` 上 */
  onError: () => void
  /** 选择点的三段正在念（那颗「念一遍」按钮的文案用） */
  choiceSpeaking: boolean
  /** 这三段齐了没有。缺一段那颗按钮就换成一行小字（与判据 ① 同一条纪律） */
  choiceCanSpeak: boolean
  /** 「念一遍」按下去：念 / 停。★ 自动朗读走到选择点也走它 */
  toggleChoice: () => void
  /** 这一趟停在选择点上，等孩子选（规则 4） */
  awaitingPick: boolean
  /** 孩子选了哪一支 —— 停声，但这一趟继续（规则 4 末一条） */
  continueAfterPick: () => void

  /* ── 「只听」播放条（2026-10-30）────────────────────────────────────────
   * 这一条不是自动朗读的替身：它开的是**同一趟链**（同一个 `autoOn`），
   * 差别在"从哪儿起"与它带的三个旋钮。底栏那颗朗读钮永远只管当前一屏，
   * 而躺下来的人要的是整本——所以它不读别的，一律从当前这一屏往后念。
   *   （2026-12-08 之前这是靠"阅读偏好"分出来的；偏好删了，分工也就不需要
   *   一句话来解释了。）
   */

  /**
   * 只听 / 停。★ 已经在念就停，没在念就整本连播（封面与封底上按 = 从第 1 页起，
   * 规则 1 的两个端点在这里原样成立）。
   */
  playAll: () => void
  /** 把声音停掉、这一趟也结束。`takeOver` 与它只差"人翻页了"那一个语境 */
  stopAll: () => void
  /** 这一趟开着没有。★ 界面上「■ 停止」跟着它，不跟着偏好 */
  chainOn: boolean
  /** 倍速：0.8 / 1 / 1.2 / 1.5（`playbackRate`，不改音高） */
  rate: number
  setRate: (rate: number) => void
  /** 睡眠定时：分钟数，`null` = 关。到点停声 */
  sleepMinutes: number | null
  setSleepMinutes: (minutes: number | null) => void
}

export function useNarration({
  urls,
  opening,
  settled,
  goTo,
  choiceClips = null,
  stopAt = null,
  mediaTitle,
}: NarrationOptions): Narration {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [speaking, setSpeaking] = useState<number | null>(null)
  const [audioFailed, setAudioFailed] = useState<number | null>(null)
  const [autoOn, setAutoOn] = useState(false)
  /** 选择点那三段念到第几段（`null` = 没在念）。★ 与 `speaking` 互斥 */
  const [clipStep, setClipStep] = useState<number | null>(null)
  /** 这一趟停在选择点上等孩子选。★ 它守着"念过的那一屏不再重念"（规则 4） */
  const [awaitingPick, setAwaitingPick] = useState(false)
  /**
   * 倍速。★ 真正的值是 `rateRef`，state 只给界面看：`speak` / `playClip` 是
   *   `useCallback`，把它们依赖到 state 上会让每换一次倍速整条链换一次身份
   *   （自动朗读那条 effect 跟着重跑一遍，正在念的这一屏会被判成"还没念"）。
   */
  const rateRef = useRef(1)
  const [rate, setRateState] = useState(1)
  const [sleepMinutes, setSleepMinutesState] = useState<number | null>(null)

  const screenCount = urls.length
  const fullyNarrated = screenCount > 0 && urls.every((url) => url !== null)
  /** 落定的这一屏有得念（封面与封底没有，没录的那一屏也没有） */
  const canSpeak = opening >= 1 && opening <= screenCount && (urls[opening - 1] ?? null) !== null
  const choiceCanSpeak =
    choiceClips !== null && choiceClips.length > 0 && choiceClips.every((url) => url !== null)

  /**
   * 把所有声音停掉。★ 这是唯一的"停声"（人翻页、按停、选完一支都走它）：
   * 正文与选择点共用同一个 `<audio>`，少清一个 state 就会留下"界面说在念、
   * 其实早停了"或反过来的那种假象。
   */
  const stop = useCallback(() => {
    const el = audioRef.current
    if (el) {
      el.pause()
      el.currentTime = 0
    }
    setSpeaking(null)
    setClipStep(null)
  }, [])

  /**
   * 停声，这一趟也结束。★ 与 `stop()` 的区别是它连"链"一起关：
   * 只停声的话，链发现当前这一屏还没念会立刻把它重新念起来（听感是"按了停又自己响了"）。
   */
  const stopAll = useCallback(() => {
    setAutoOn(false)
    setAwaitingPick(false)
    stop()
  }, [stop])

  /**
   * 念第 k 屏。
   * ★ 换屏必须重设 `src`：不重设就会从上一屏的播放位置接着放
   *   （症状是"点了没声"，因为上一段已经放完了）。
   * ★ 它顺手把 `clipStep` 清掉：同一个元素上两种声音不能并存（见文件头末段）。
   */
  const speak = useCallback(
    (screen: number) => {
      const el = audioRef.current
      const url = urls[screen - 1] ?? null
      if (!el || !url) return
      el.src = url
      // 换 src 不会丢 playbackRate，但重设一次是"这一次起播就用这个速度"的明文保证
      el.playbackRate = rateRef.current
      setAudioFailed(null)
      setClipStep(null)
      // `play()` 返回 promise；被浏览器拦下或文件读不到时它会 reject。
      //   不接住的话控制台一条 unhandled rejection，而界面上什么都没发生——
      //   正是判据 ② 要挡的那种"静默没声"。
      //   自动朗读里起不来就把这一趟停掉：这一屏不会再有 `onEnded`，
      //     不关就是"开着却没声"地卡在这儿（与下面 `onError` 同一条）。
      void el.play().catch(() => {
        setAudioFailed(screen)
        setAutoOn(false)
      })
      setSpeaking(screen)
    },
    [urls],
  )

  /** 离开这一屏时把声音停掉。不然翻到别的页面，书还在念 */
  useEffect(() => () => audioRef.current?.pause(), [])

  /* 选择点那三段（规则 4） */

  /**
   * 念选择点三段里的第 `step` 段。
   * 起不来的处理与 `speak` 的后半条不同：这里不关这一趟——这一趟已经停在
   *   选择点上了（家长就在旁边），关掉它反而让人以为自动朗读坏了。停声、就地等着选。
   * `awaitingPick` 只在自动这一趟里置位：手动按一下念一遍、读不出来就只是回到
   *   安静（那颗钮还在，可以再按一次），"正在等孩子选"这句话在那时是不成立的。
   */
  const playClip = useCallback(
    (step: number) => {
      const el = audioRef.current
      const url = choiceClips?.[step] ?? null
      if (!el || !url) {
        setClipStep(null)
        return
      }
      el.src = url
      el.playbackRate = rateRef.current
      setAudioFailed(null)
      setSpeaking(null)
      void el.play().catch(() => {
        setClipStep(null)
        setAwaitingPick(autoOn)
      })
      setClipStep(step)
    },
    [choiceClips, autoOn],
  )

  /* 自动朗读：声音跟着"翻到位的那一屏"走（规则 1、3、4） */

  useEffect(() => {
    if (!autoOn || !settled) return
    const cue = autoCueOf(opening, screenCount)
    if (cue.kind === 'begin') {
      // 封面。★ 翻到第 1 屏就返回：翻页要花几百毫秒，这一帧起声音是抢跑
      goTo(1)
      return
    }
    if (cue.kind === 'done') {
      // 封底：这些字念完了
      setAutoOn(false)
      return
    }
    // ★ 停在这一屏等孩子选：正文与选项都念过了，不许再重念一遍
    if (awaitingPick && cue.screen === stopAt) return
    // 选项那三段正念着：让位给它（同一个 `<audio>`，谁先起谁说了算）
    if (clipStep !== null) return
    // 正在念的那一屏不重放（见文件头那条防守）
    if (speaking === cue.screen) return
    if ((urls[cue.screen - 1] ?? null) === null) {
      // 判据 ① 挡住了这种书，所以这里到不了；到得了说明数据变了，照实停下
      setAutoOn(false)
      return
    }
    speak(cue.screen)
  }, [
    autoOn,
    settled,
    opening,
    screenCount,
    goTo,
    awaitingPick,
    stopAt,
    clipStep,
    speaking,
    urls,
    speak,
  ])

  /* 「只听」的三个旋钮（2026-10-30）。它们都作用在同一个 `<audio>` 与同一个 `autoOn` 上 */

  /** 倍速。`playbackRate` 只改速度、不改音高（浏览器默认 preservePitch） */
  const setRate = useCallback((value: number) => {
    rateRef.current = value
    setRateState(value)
    const el = audioRef.current
    if (el) el.playbackRate = value
  }, [])

  const setSleepMinutes = useCallback((minutes: number | null) => {
    setSleepMinutesState(minutes)
  }, [])

  /**
   * 整本连播 / 停（界面上的「▶ 自动朗读」）。★ 这条链唯一的入口：
   * 底栏那颗钮只管当前这一页，要"念完"的人是按这里。
   * 封面与封底上按 = 从第 1 页起（规则 1 的两个端点，这里原样成立）。
   */
  const playAll = useCallback(() => {
    if (autoOn) {
      stopAll()
      return
    }
    if (autoCueOf(opening, screenCount).kind !== 'speak') goTo(1)
    // 停在选择点上再按一次 = 从这一屏重念一遍（与 `toggle` 那条守卫同一个理由）
    setAwaitingPick(false)
    setAutoOn(true)
  }, [autoOn, opening, screenCount, goTo, stopAll])

  /**
   * 睡眠定时：到点停声。★ 用 `setTimeout` 而不是在 `onEnded` 里减时间：
   *   一页两三分钟，按页减的误差就是"多听了一整页"；而这一条要的是墙上的钟。
   * 到点之后自己复位成"关"——留着数字会让人以为又续了一轮。
   */
  useEffect(() => {
    if (sleepMinutes === null) return
    const timer = setTimeout(() => {
      setSleepMinutesState(null)
      stopAll()
    }, sleepMinutes * 60_000)
    return () => clearTimeout(timer)
  }, [sleepMinutes, stopAll])

  /**
   * 锁屏 / 耳机线控 / 车机上的那层媒体面板。★ 只设元数据与三个动作，
   * 播放仍然走同一个 `<audio>` —— 这里不做第二条播放链。
   * 设不上就设不上（老浏览器没有 `mediaSession`、个别 action 不支持）：
   * `<audio>` 自己那套面板照样能用，一个装饰性的元数据不该把整页弄崩。
   */
  useEffect(() => {
    if (!mediaTitle || typeof window === 'undefined' || !('mediaSession' in navigator)) return
    const session = navigator.mediaSession
    const handlers: MediaSessionAction[] = ['play', 'pause', 'stop']
    try {
      if (typeof MediaMetadata !== 'undefined') {
        session.metadata = new MediaMetadata({
          title: mediaTitle,
          artist: '小主角',
          album: mediaTitle,
        })
      }
      session.setActionHandler('play', () => {
        if (!autoOn) playAll()
      })
      session.setActionHandler('pause', () => stopAll())
      session.setActionHandler('stop', () => stopAll())
    } catch {
      return
    }
    return () => {
      try {
        for (const action of handlers) session.setActionHandler(action, null)
      } catch {
        // 同上：清不掉也不会留下第二条链，浏览器在离开这一页时会自己收走
      }
    }
  }, [mediaTitle, autoOn, playAll, stopAll])

  /**
   * 朗读 / 停。★ 永远只管当前这一页（整本那条入口是 `playAll`）。
   * 这一趟（`autoOn`）开着时它停的是**整趟**：只停声的话，那条链发现这一页
   * 还没念会立刻重新念起来（"按了停又自己响了"）。
   */
  const toggle = useCallback(() => {
    if (autoOn) {
      stopAll()
      return
    }
    if (!canSpeak) return
    if (speaking === opening) stop()
    else speak(opening)
  }, [autoOn, canSpeak, opening, speaking, stop, stopAll, speak])

  /** 人翻页了：停声、这一趟结束（规则 2） */
  const takeOver = useCallback(() => {
    stopAll()
  }, [stopAll])

  /**
   * 孩子按下选择点上的某一支（`ReaderBook.pickVia` 调它）。
   *
   * 停声，但不关这一趟——它与 `takeOver()` 就差这一处，而这一处正是共读版
   *   自动朗读的定义："选完接着念"（规则 4）。按那颗按钮不是"人翻页"，
   *   `ReaderBook.pickVia` 的文件头为同一件事写过一遍。
   */
  const continueAfterPick = useCallback(() => {
    stop()
    setAwaitingPick(false)
  }, [stop])

  /** 「念一遍」那颗按钮。★ 自动朗读走到选择点时也调它（经由 `playClip`） */
  const toggleChoice = useCallback(() => {
    if (clipStep !== null) {
      stop()
      return
    }
    if (!choiceCanSpeak) return
    playClip(0)
  }, [clipStep, choiceCanSpeak, playClip, stop])

  /**
   * 一段念完了。手动：回到安静就完事（"念完就停"是这一屏一直以来的规矩）；
   * 自动：往下翻一屏，剩下的交给上面那条 effect。
   * 最后一屏念完就是"翻到封底"，于是那条 effect 判到 `done`，自己收工。
   * 选择点那三段与正文共用这一个处理器：谁在念由 `clipStep` 分（文件头末段）。
   */
  const onEnded = useCallback(() => {
    if (clipStep !== null) {
      const next = clipStep + 1
      if (next < (choiceClips?.length ?? 0)) {
        playClip(next)
        return
      }
      setClipStep(null)
      // 只有自动朗读这一趟才"等"：手动按一下念一遍，念完就安静下来，页由人翻
      if (autoOn) setAwaitingPick(true)
      return
    }

    setSpeaking(null)
    if (!autoOn) return

    /**
     * ★ 到选择点了：正文念完不再往下翻（规则 4）。
     *   2026-10-20 之前这里是 `goTo(opening + 1)`，而在共读版没选之前那等于
     *   一路翻过选择点、直接到「读完啦」——`maxLeafOf` 挡的是 `›` 那颗钮，
     *   挡不住这条链。所以那本共读版演示书按自动朗读会"选都没选就读完了"。
     */
    if (stopAt !== null && opening === stopAt) {
      if (choiceCanSpeak) playClip(0)
      // 这一屏的选项没录全（那行小字已经说了"念给孩子听吧"）：正文念完就停在这儿
      else setAwaitingPick(true)
      return
    }
    goTo(opening + 1)
  }, [clipStep, choiceClips, playClip, autoOn, stopAt, opening, choiceCanSpeak, goTo])

  /**
   * 音频读不出来。★ 除了记下"是哪一屏"，还要把自动朗读停掉：
   * 不关的话 `onEnded` 永远不来，这一趟就卡在"开着却没声"——而界面上
   * 没有任何东西在说它卡住了（判据 ② 要的就是不让这种沉默发生）。
   * 选项那三段走的是同一个元素，但它自己那条链里已经接住了（`playClip` 的 catch）。
   */
  const onError = useCallback(() => {
    if (clipStep !== null) {
      setClipStep(null)
      setAwaitingPick(autoOn)
      return
    }
    if (speaking !== null) setAudioFailed(speaking)
    setSpeaking(null)
    setAutoOn(false)
  }, [clipStep, autoOn, speaking])

  /**
   * 底栏那颗钮。链开着（`autoOn`）时它读作「■ 停止」——按下去停的是整趟
   * （`toggle` 那条守卫）；没开时是老样子：念当前这一页 / 停。
   */
  const playing = autoOn || speaking === opening
  const button: NarrationButton = {
    label: playing ? '■ 停止' : '▶ 朗读',
    ariaLabel: autoOn
      ? '停止朗读'
      : canSpeak
        ? speaking === opening
          ? '停止朗读这一页'
          : '朗读这一页'
        : '封面与封底没有朗读',
    pressed: playing,
    // 链开着时永远可按（那一下要能停）；没开时封面封底与没录的那一屏禁用
    disabled: !canSpeak && !autoOn,
  }

  return {
    audioRef,
    fullyNarrated,
    speaking,
    audioFailed,
    autoOn,
    button,
    toggle,
    takeOver,
    onEnded,
    onError,
    choiceSpeaking: clipStep !== null,
    choiceCanSpeak,
    toggleChoice,
    awaitingPick,
    continueAfterPick,
    playAll,
    stopAll,
    chainOn: autoOn,
    rate,
    setRate,
    sleepMinutes,
    setSleepMinutes,
  }
}
