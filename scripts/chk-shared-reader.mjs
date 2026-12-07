/**
 * chk-shared-reader.mjs —— 共读版阅读器的验收（工单 04 那张验收表，机械化）
 *
 * ```bash
 * node scripts/chk-shared-reader.mjs [http://127.0.0.1:3000] [.out/shared-reader.png]
 * ```
 *
 * 前置：盘上要有**两本共读版**的演示书（一本正常、一本缺一页图）。夹具这么造、跑完这么拆
 * （`public/demo/` 之外不进仓库）：
 *
 * ```bash
 * node scripts/mk-shared-fixture.mjs
 * node scripts/mk-shared-fixture.mjs --missing
 * node scripts/mk-shared-fixture.mjs --clean
 * ```
 *
 * ★ 为什么必须直连 CDP、不能只在预览面板里点：**那个面板把 rAF 冻住了**
 *   （`preview-pane-hidden-freezes-raf-and-transitions` 那条记过），于是翻页补间一步都不走、
 *   `settled` 永远为假、选择点永远不浮出来——而这一屏要验的恰好是"翻到选择点那一屏"。
 *   无头 Chrome 有真帧，所以下面每一条判据都是真跑出来的。
 *
 * 判据分两类，两类都**只有真做才会不同**：
 *
 * | 类   | 量什么                              | 错了会怎样                         |
 * | ---- | ----------------------------------- | ---------------------------------- |
 * | 网络 | 请求过的资产 URL 集合（`Network.*`） | 走不到的支被读出来 → 出现它的图/音  |
 * | 屏幕 | 底栏读数、正文、按下态、控件几何     | 两条支连着读 / 页码报成资产编号     |
 *
 * ★ 那本夹具的两支页号是**交错**的（a 支第 4 页、b 支第 5–6 页），所以"平铺顺序"
 *   `1,2,3,4,5,6` 与任何一条路都不同：走 b 支时 **page-4 一次都不许出现**。
 *   要是被读成"两支连着读"，network 里立刻多出 page-4.webp —— 那是活的证据，
 *   而它正是"阅读顺序必须是那条路"这条唯一能自动判别的地方。
 * ★ 两本夹具的页名是**一样**的，所以资产按书号分开收：混在一起"是谁请求的"就分不清了。
 *
 * ★ 音频**不会自己下**（`preload="none"`，按一下才播），所以"音频也没被请求"这条
 *   要**按一下朗读**才算数：不按的话两边都是零，那是一条没有判别力的断言。
 *
 * ★ 2026-10-20 追了一笔"这一按到底有没有真的去取音"：无头 Chrome 里媒体加载**偶发不启动**
 *   （13 趟 3 趟；控件收到了按、src 也对、命中测试/用户激活/可见性全是正常值，
 *   但 `loadstart` 一次都不来、`play()` 的 promise 一直不落地）。所以这一条改成
 *   **等网络**（不只看 `src`）、**至多按三下**，三下都不动就照实报「没量成·不算过」——
 *   读数、排除掉的四种原因、以及 `net::ERR_ABORTED` 为什么不算失败（媒体的两跳请求）
 *   都写在 `docs/known-tradeoffs.md` 的「手机横屏」那一节末尾。
 *
 * ★ 2026-10-20 加的判据 7b / 7c：**共读版的自动朗读**。7b 量的是"念到选择点停下、
 *   把提问与两个选项念完、选完接着念"这一趟的**次序与停车位置**（含那条活 bug 的反面：
 *   整趟一次都不许到封底）；7c 量的是**两档偏好互不干扰**（两个方向都量）。
 *   两者都要真帧、都要先清 `localStorage`——理由写在各自那一节里。
 */
import { spawn } from 'node:child_process'
import { rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const args = process.argv.slice(2)
const positional = args.filter((item) => !item.startsWith('--'))
const flag = (name, fallback) => {
  const hit = args.find((item) => item.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const BASE = (positional[0] ?? 'http://127.0.0.1:3000').replace(/\/+$/, '')
const SHOT = positional[1] ?? null
const BOOK = flag('book', 'xzj-shared-verify')

/**
 * 视口（2026-10-19 移动端适配加的 `--w/--h`）。
 *
 * ★ 原来这一支**固定**在 1440×900：选择点那块控件的 `bottom` 是
 *   `clamp(20px, 12%, 96px)`，而那个 `12%` 的基准是**书的定位盒**——书一变，
 *   控件的位置就跟着变。手机横屏（844×390）书从 1120 宽压到 492 宽、改按高定尺寸，
 *   那一档专门在 `reader-book.css` §手机横屏 里覆盖了 `bottom`，
 *   所以"控件一行正文都没压住"这条判据必须在**那个视口下**再跑一遍。
 *   ★ 只跑 1440×900 的话，横屏那条覆盖写错了也照样全绿——这个脚本是唯一
 *     量得着它的地方（`chk-mobile.mjs` 量的是不溢 / 铺满 / 提示 / 滑动 / 触控目标，
 *     不看正文与控件的重叠）。
 *
 * ★ 用法：`node scripts/chk-shared-reader.mjs http://127.0.0.1:3363 --w=844 --h=390`
 *   窄视口连触屏一起开（`mobile: true` 只换 UA 与视口，**不开触屏**）。
 *   这一支里点按钮走的是 `element.click()`，触屏对它不是必须的 —— 但开着才说明
 *   "这一趟量的是手机那一档的版面"，而不是窗口恰好那么窄。
 */
const VW = Number(flag('w', '1440'))
const VH = Number(flag('h', '900'))
/** 缺图那一本：同一棵树，第 5 页的图没出成（见 `mk-shared-fixture.mjs --missing`） */
const MISSING_BOOK = flag('missing-book', 'xzj-shared-missing')
/**
 * 独读版那本演示书（`判据 7c` 用）。
 * ★ 那里量的是"共读版那条偏好**不许**影响独读版"，所以它必须是**真盘上的一本**
 *   ——只读一个键名不算证据，得看那本书的钮说的是什么。
 */
const SOLO_BOOK = flag('solo-book', 'xiaoyu-r1-4fe055c5723b')
const PORT = Number(flag('port', '9347'))
const CHROME = flag('chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe')
const PROFILE = resolve(dirname(fileURLToPath(import.meta.url)), '..', '.out', 'chrome-shared')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (label, ok, detail = '') => {
  results.push({ label, ok })
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` —— ${detail}` : ''}`)
}

/**
 * ★ **每次从干净的 profile 开始**（2026-10-18 加，工单 07 落地那天）。
 *
 * 这台阅读器现在会**记住孩子选了哪一支**（`lib/reading-path.ts`，`localStorage`），
 * 而 profile 是复用的——上一趟留下的 `'a'` 会让这一趟一开始就"已经选过"：
 * 选择点上已经按着一颗、`›` 也没被挡住，于是这个脚本里那些"第一次站上岔口"的
 * 判据从此**验的是另一件事，而它照样全绿**。跑一次的脚本不能依赖上一次的残留。
 */
await rm(PROFILE, { recursive: true, force: true })

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  '--no-first-run',
  '--no-default-browser-check',
  // 朗读那一按要真的去取音频：无头 Chrome 里"没人点过"的判断容易把播放拦掉
  '--autoplay-policy=no-user-gesture-required',
  `--user-data-dir=${PROFILE}`,
  `--window-size=${VW},${VH}`,
  'about:blank',
])

async function target() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
      const page = list.find((item) => item.type === 'page')
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch {
      /* 还没起来 */
    }
    await sleep(250)
  }
  throw new Error('Chrome 没起来')
}

const ws = new WebSocket(await target())
await new Promise((r) => (ws.onopen = r))

let id = 0
const pending = new Map()
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
}
const send = (method, params = {}) =>
  new Promise((resolve) => {
    id += 1
    pending.set(id, resolve)
    ws.send(JSON.stringify({ id, method, params }))
  })

const evaluate = async (expression) => {
  const res = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  })
  if (res.result?.exceptionDetails) return { __error: res.result.exceptionDetails.text }
  return res.result?.result?.value
}

/* ── 网络：只记这一本书的资产，逐条留下来（"一次都没被请求"要能指着看） ───────── */

/**
 * 请求过的资产，**按书分开收**。
 *
 * ★ **累计**（不复位）：判据是"到这一刻为止请求过哪些"，复位会把"早就取过"读成"没取"。
 * ★ 按书分开是必须的：两本夹具的页名一模一样（`page-5.webp`），混在一个数组里
 *   "到底是谁请求的"就分不出来了——而这两本书要判的恰好是同一批名字。
 */
const requestedByBook = new Map()
const mineOf = (bookId) => {
  if (!requestedByBook.has(bookId)) requestedByBook.set(bookId, [])
  return requestedByBook.get(bookId)
}
const urlOf = new Map()
/**
 * 资产的网络时间线（相对脚本启动的毫秒），只给**失败时的读数**用。
 * ★ 它存在的理由是一次真实的分歧：同一条"朗读要不要去取音"的判据，
 *   一会儿红一会儿绿。有时间线的那些读数一眼分得开三种形状 ——
 *   "压根没发请求" / "发了又被 ERR_ABORTED 掉、随后自己重发"（正常，见下面那条）/
 *   "发了、响应也回来了"。只报一个"取过：…"的集合，这三种长得一样。
 */
const t0 = Date.now()
const assetLog = []
const mark = (kind, tail) => {
  assetLog.push([Date.now() - t0, kind, String(tail).slice(0, 60)])
  if (assetLog.length > 60) assetLog.shift()
}
/** 404 / 断连的资产，带书号记下来（`Network.responseReceived` 只看得到状态码，看不到是哪本书） */
const failedAssets = []
/**
 * 这一趟碰过的 `/api/` 请求（方法 + 路径）。
 * ★ 它要判的是工单验收表那条"选完**零出图 / 零 TTS 调用**"：阅读器是**只读**的一屏，
 *   全程只该有 GET（`/api/auth/me` 那种），写接口（建书 / 出图 / 改故事 / 发布）**一次都不许碰**。
 *   判据取"到这一刻为止没出现过非 GET 的 `/api/` 请求"——只有真做（真跑了出图）才会不同。
 */
const apiCalls = []
const exceptions = []
/**
 * 非本机的请求（应该**一条都没有**）：这是"断网演示"那条判据的机械版——
 * 演示书走的是 `public/demo/` 里的静态字节，整条路上不该出现任何外部主机。
 */
const foreign = []
/** 别人正在存盘的证据：HMR 一存就整页重载，那会让这一趟的判据全部失真（共享工作区） */
const reloads = []
await send('Network.enable')
await send('Runtime.enable')
await send('Log.enable')

/* 视口（见文件头 `--w/--h` 那一段）：量的就是 `VW/VH`，`setDeviceMetricsOverride` 在下面 */
await send('Emulation.setDeviceMetricsOverride', {
  width: VW,
  height: VH,
  deviceScaleFactor: 1,
  mobile: VW <= 900,
})
if (VW <= 900)
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })

ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data)
  if (msg.method === 'Network.requestWillBeSent') {
    const { url, method } = msg.params.request
    urlOf.set(msg.params.requestId, url)
    for (const bookId of [BOOK, MISSING_BOOK]) {
      const marker = `/demo/books/${bookId}/`
      if (url.includes(marker)) {
        mineOf(bookId).push(url.slice(url.indexOf(marker) + marker.length))
        mark('req', url.slice(url.indexOf(marker) + marker.length))
      }
    }
    if (url.includes('/api/')) apiCalls.push(`${method} ${url.slice(url.indexOf('/api/'))}`)
    if (url.includes('hot-update.json')) reloads.push(url.split('/').pop())
    // ★ **只碰本机**（2026-10-18 加，工单 08 §二 的"断网演示"那条判据）：
    //   这一屏（以及整条演示路径）一个外部主机都不许问。`data:` / `blob:` 是本页自己
    //   造出来的，不算外部。★ 只有真做才会不同——挂一个 CDN 字体、一个外链 audio、
    //   或者把出图地址写成一个绝对 URL，这一条当场就红，而那正是"断网演示"会碎的地方。
    if (!url.startsWith(BASE) && !url.startsWith('data:') && !url.startsWith('blob:')) {
      foreign.push(url.slice(0, 120))
    }
  }
  if (msg.method === 'Network.responseReceived') {
    const { url, status } = msg.params.response
    if (url.includes('/demo/books/') && status >= 400) {
      failedAssets.push(`${status} ${url.replace(BASE, '')}`)
    }
  }
  if (msg.method === 'Network.loadingFailed') {
    /* ★ 2026-10-20 补：原来只记了"4xx/5xx 的响应"，而**断连 / 被取消的请求根本走不到
       `responseReceived`** —— 于是那条叫"404 / 断连"的判据只量得着 404。
       ★ 但 `net::ERR_ABORTED` **不算失败**：`<audio>` 取音是**两跳**的，量到过时间线
       `req@28516 → ERR_ABORTED@28559 → req@28565`（44ms 后自己重发一次，音照常响，
       `currentTime` 照常走）。那是媒体栈自己的探测/重取，把它记成"资产取失败"
       会让这条判据在**每一趟**都红。真要断连时 errorText 是别的（ERR_CONNECTION_RESET 之类）。 */
    const url = urlOf.get(msg.params.requestId) ?? ''
    if (url.includes('/demo/books/') && msg.params.errorText !== 'net::ERR_ABORTED') {
      failedAssets.push(`${msg.params.errorText} ${url.replace(BASE, '')}`)
      mark('fail', msg.params.errorText + ' ' + url.slice(url.indexOf('/demo/books/')))
    }
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const details = msg.params.exceptionDetails
    exceptions.push(`${details.text}｜${details.exception?.description?.split('\n')[0] ?? ''}`)
  }
})

/** 底栏那行读数**只有页码那一段**（`<span class="reader__total">` 是它的兄弟） */
const readout = () =>
  evaluate(`document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() ?? null`)
const assets = (book = BOOK) => [...new Set(mineOf(book))].sort()
const has = (name, book = BOOK) => mineOf(book).includes(name)

async function waitFor(expression, ms = 8000, step = 150) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (await evaluate(expression)) return true
    await sleep(step)
  }
  return false
}

/* ── 真鼠标点击：命中测试也一起过（不能只 `element.click()`）────────────────── */

async function clickAt(selector) {
  const box = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  })()`)
  if (!box) return false
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', {
      type,
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    })
  }
  return true
}

/** 翻到某一屏（等**页码那一段**变成它为止——补间走完才算到位，这不是 sleep 能代替的） */
async function flipTo(label, times = 4) {
  const seen = []
  for (let i = 0; i < times; i += 1) {
    const now = await readout()
    seen.push(now)
    if (now === label) return true
    await clickAt('[aria-label="下一页"]')
    if (
      await waitFor(
        `document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() === ${JSON.stringify(label)}`,
        5000,
      )
    )
      return true
  }
  console.log(`  （翻到 ${label} 没成，看到的是：${seen.join(' → ')}）`)
  return false
}

async function flipBack(times = 1) {
  for (let i = 0; i < times; i += 1) {
    const now = await readout()
    await clickAt('[aria-label="上一页"]')
    await waitFor(
      `document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() !== ${JSON.stringify(now)}`,
      5000,
    )
  }
}

/**
 * ★ 等"落定"（`data-on`）再点：控件浮出来的那 0.34s 里 `pointer-events: none`、
 *   `visibility: hidden` —— 补间没停就点，一发会点到看不见的东西上、静默落空
 *   （首页那条 visibility 注记的同一个机制）。"元素在 DOM 里"不等于"点得动"。
 */
async function waitSettled(ms = 5000) {
  return waitFor(`!!document.querySelector('.book-choice[data-on]')`, ms)
}

const key = async (name, code, vk) => {
  await send('Page.bringToFront')
  await send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key: name,
    code,
    windowsVirtualKeyCode: vk,
  })
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: name,
    code,
    windowsVirtualKeyCode: vk,
  })
}
/**
 * 按一个键，**并说清是走哪条路按到的**。
 *
 * ★ 无头窗口默认没有 OS 焦点，`Input.dispatchKeyEvent` 会静静地什么都没发生
 *   （而鼠标点击照样有效——所以"点击都过了"证明不了键盘那条路）。
 *   所以：先派真键，读数没动就退回**在元素上派发一个 `KeyboardEvent`**，
 *   并把用的是哪一条写进结果里——那两种证据的强度不一样，不能混着报。
 */
async function pressUntil(name, vk, changed, ms = 1500) {
  await key(name, name, vk)
  if (await waitFor(changed, ms, 150)) return '真键盘事件'
  await evaluate(
    `document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(name)}, code: ${JSON.stringify(name)}, bubbles: true, cancelable: true })) ?? null`,
  )
  if (await waitFor(changed, ms, 150)) return '元素上派发的合成事件（无头窗口没有 OS 焦点）'
  return null
}

/** 底栏上有哪些钮（朗读那一条要按得到，先看清它在不在、可不可按） */
const barButtons = () =>
  evaluate(
    `[...document.querySelectorAll('.reader__bar button')].map((b) => b.textContent + (b.disabled ? '(禁用)' : ''))`,
  )

await send('Page.enable')
await send('Page.navigate', { url: `${BASE}/reader/${BOOK}` })
await sleep(2500)

/* ── 判据 0：这一屏是 React 接管了的（SSR 的 HTML 里没有 `__reactProps$`）──────── */

const hydrated = await evaluate(
  `(() => { const el = document.querySelector('.reader__stage'); return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps$')) })()`,
)
check('React 已接管这一屏（不是一张静态纸）', hydrated === true)

/* ── 判据 1：还没选 —— 全表 6 页，屏幕上只有"到目前为止能读到的那些页" ─────────── */

const atCover = await evaluate(`(() => ({
  readout: document.querySelector('.reader__readout')?.textContent ?? null,
  total: document.querySelector('.reader__total')?.textContent ?? null,
  leaves: document.querySelectorAll('.reader__leaf').length,
}))()`)
check('封面：读数是「封面」', atCover.readout === '封面', JSON.stringify(atCover))
check(
  '封面：叶数 = 3 页 + 1（这条路走到选择点为止）',
  atCover.leaves === 4,
  `leaves=${atCover.leaves}`,
)
check(
  '没选之前不报"共多少页"（那个数取决于选哪支）',
  atCover.total === null,
  `total=${atCover.total}`,
)

/* ── 判据 2：翻到选择点那一屏，两颗按钮浮出来 ───────────────────────────────── */

const reached = await flipTo('第 3 页')
await waitFor(`!!document.querySelector('.book-choice[data-on]')`, 5000)
const choiceDom = await evaluate(`(() => {
  const box = document.querySelector('.book-choice')
  if (!box) return null
  const btns = [...box.querySelectorAll('.book-choice__btn')]
  const stage = document.querySelector('.reader__stage').getBoundingClientRect()
  const r = box.getBoundingClientRect()
  return {
    on: box.hasAttribute('data-on'),
    ask: box.querySelector('.book-choice__ask')?.textContent ?? null,
    labels: btns.map((b) => b.querySelector('.book-choice__label')?.textContent ?? null),
    arts: btns.map((b) => b.querySelector('.book-choice__art')?.getAttribute('src') ?? null),
    // ★ 有 src 不等于画得出来：404 的 img 是 naturalWidth === 0（碎图标）
    //（这段是塞在模板字符串里的，注释里不能写反引号）
    artLoaded: btns.map((b) => {
      const img = b.querySelector('.book-choice__art')
      return img ? img.complete && img.naturalWidth > 0 : null
    }),
    glyphs: btns.map((b) => b.querySelector('.book-choice__glyph')?.textContent ?? null),
    pressed: btns.map((b) => b.getAttribute('aria-pressed')),
    speak: box.querySelector('.book-choice__speak')?.textContent ?? null,
    insideStage: r.top >= stage.top - 1 && r.bottom <= stage.bottom + 1,
    box: { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) },
    stage: { top: Math.round(stage.top), bottom: Math.round(stage.bottom) },
  }
})()`)
check('翻到选择点那一屏', reached === true, `readout=${await readout()}`)
check(
  '★ 画面停住、两颗按钮**浮出来了**（`data-on` 只在落定之后才加）',
  choiceDom?.on === true,
  JSON.stringify(choiceDom?.on),
)
check('引导提问在按钮上方', choiceDom?.ask === '你想走哪一条？', `ask=${choiceDom?.ask}`)
check(
  '两颗按钮的文字 = 两个选项',
  JSON.stringify(choiceDom?.labels) === JSON.stringify(['恐龙的背', '小船的肚子']),
  JSON.stringify(choiceDom?.labels),
)
check(
  '★ 词表里有图的**真画出来了**（`naturalWidth > 0`），词表之外的露 emoji 兜底（不是碎图标）',
  choiceDom?.arts[0] === '/book/choice-dino.webp' &&
    choiceDom?.artLoaded[0] === true &&
    choiceDom?.arts[1] === null &&
    choiceDom?.glyphs[1] === '🛶',
  JSON.stringify({
    arts: choiceDom?.arts,
    artLoaded: choiceDom?.artLoaded,
    glyphs: choiceDom?.glyphs,
  }),
)
check(
  '三段音齐 → 给「念一遍」那颗钮',
  typeof choiceDom?.speak === 'string' && choiceDom.speak.includes('念一遍'),
  `speak=${choiceDom?.speak}`,
)
check(
  '★ 控件浮在**书的框内**（没跑到底栏上去，也没跑到书外面）',
  choiceDom?.insideStage === true,
  JSON.stringify({ box: choiceDom?.box, stage: choiceDom?.stage }),
)

/**
 * ★ 控件不许压住正文那一页的字。
 * 判据用 **Range 逐行矩形**而不是 `<p>` 的盒子：`<p>` 是块级，盒子一直拉到内边距
 *   结束，而那半截是透明渐变——拿盒子量会把"没挡住字"误报成"挡住了"。
 * ★ 而且**只量当前这一面**：挂图窗口内邻居页的面也在 DOM 里，它们的 `<p>` 也量得出矩形
 *   （只是转开的叶），一起算就成了一条永远不会绿的判据。
 *   定位办法：当前页的左半是唯一带 `role="img"` 的那一面（右半 `aria-hidden`）。
 */
const occlusion = await evaluate(`(() => {
  const card = document.querySelector('.book-choice')
  if (!card) return null
  const cr = card.getBoundingClientRect()
  const face = document
    .querySelector('[role="img"][aria-label="第 3 页的插画"]')
    ?.closest('.reader__face')
  const hits = []
  for (const p of (face?.querySelectorAll('.reader__text p') ?? [])) {
    const range = document.createRange()
    range.selectNodeContents(p)
    for (const r of range.getClientRects()) {
      const ox = Math.min(r.right, cr.right) - Math.max(r.left, cr.left)
      const oy = Math.min(r.bottom, cr.bottom) - Math.max(r.top, cr.top)
      if (ox > 1 && oy > 1) hits.push({ line: p.textContent.slice(0, 6), w: Math.round(ox), h: Math.round(oy) })
    }
  }
  return { hits, measured: (face?.querySelectorAll('.reader__text p') ?? []).length }
})()`)
check(
  '★ 控件一行正文都没压住（只量当前这一面，逐行量）',
  occlusion?.hits.length === 0 && occlusion?.measured > 0,
  JSON.stringify(occlusion),
)

/* ── 判据 3：★ 到这一步为止，走不到的那一支资产**一次都没被请求** ─────────────── */

check(
  '★ 走到选择点为止：只取过前 3 页的图，a 支的 page-4 一次都没有',
  has('page-1.webp') &&
    has('page-2.webp') &&
    has('page-3.webp') &&
    !has('page-4.webp') &&
    !has('page-5.webp') &&
    !has('page-6.webp'),
  assets().join(', '),
)

/* ── 判据 3b：选择点那三段音**合成一句话念**（按一下才播）────────────────────── */

await clickAt('.book-choice__speak')
const spoke = await waitFor(
  `document.querySelector('.book-choice__speak')?.textContent?.includes('正在念') === true`,
  4000,
)
/**
 * ★ 三段是**顺着念**的（提问 → 选项 A → 选项 B），每一段都有几秒长，
 *   所以判据要等**第三段**被取过，不能等一秒就下结论——
 *   等待时长本身就是这条判据的一部分（首页那条"只对四分之一能响的控件"的教训）。
 */
await waitFor(
  `[...document.querySelectorAll('audio')].some((a) => a.src.includes('opt-b.mp3'))`,
  40000,
  400,
)
check(
  '「念一遍」真的把三段音都取来念（提问 + 两个选项，按顺序）',
  has('ask.mp3') && has('opt-a.mp3') && has('opt-b.mp3'),
  `${spoke ? '按钮切到了"正在念"' : '★ 按钮没切到"正在念"'}；取过：${
    assets()
      .filter((n) => n.endsWith('.mp3'))
      .join(', ') || '没有 mp3'
  }`,
)
// 念到一半就去翻页会让媒体请求被掐断（ERR_ABORTED），那不是"资产坏了"——先停下来
await evaluate(`document.querySelectorAll('audio').forEach((a) => a.pause())`)

/* ── 判据 4：选 b 支 —— 屏幕上是 b 支的正文，a 支一次都不出现 ───────────────── */

const pickAt = (index) =>
  evaluate(`(() => {
  const el = document.querySelectorAll('.book-choice__btn')[${index}]
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
})()`)

async function pick(index) {
  const box = await pickAt(index)
  if (!box) return false
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', {
      type,
      x: box.x,
      y: box.y,
      button: 'left',
      clickCount: 1,
    })
  }
  return true
}

await pick(1)
await waitFor(
  `document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() === '第 4 页'`,
  6000,
)
const afterB = await evaluate(`(() => ({
  readout: document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() ?? null,
  total: document.querySelector('.reader__total')?.textContent ?? null,
  body: [...document.querySelectorAll('.reader__text p')].map((p) => p.textContent ?? '').join(''),
}))()`)
check(
  '选 b → 翻到那一支的第一页（第 4 屏）',
  afterB.readout === '第 4 页',
  `readout=${afterB.readout}`,
)
check('屏幕上是 b 支的正文（不是 a 支的）', afterB.body.includes('小船那条路'), afterB.body)
check(
  '总数说清是**这条路**的页数（b 支 5 页）',
  afterB.total === ' · 这条路共 5 页',
  `total=${afterB.total}`,
)

// b 支第 5 屏的朗读：按一下，音频才会真的去取（`preload="none"`）
// ★ 第 5 **屏** = 资产第 **6** 页（b 支的页号是 1,2,3,5,6）——这一条差一正是
//   "路径序号 ≠ 资产编号"，拿它当判据比拿 page-5 更狠：写成同一个数就红
await flipTo('第 5 页', 3)
const bar = await barButtons()
/* ★ 这一按失败时先说清**点到了谁**：命中测试被谁截走（不然"点漏了"会被读成"没出声"） */
/* ★ 选择器必须限定到 `.reader__bar`：右上角浮层里那颗「▶ 自动朗读」也带
   `.reader__audio`，而且它在 DOM 里排在底栏之前（浮层是常驻 DOM、`hidden` 收起来
   的那一种）。不限定就量到一颗 `hidden` 的钮——矩形全零、`elementFromPoint` 落在
   文档左上角，读数看着像"被谁截走了"。2026-12-08 加浮层时踩的这个坑。 */
const audioHit = await evaluate(`(() => {
  const el = document.querySelector('.reader__bar .reader__audio')
  if (!el) return null
  const r = el.getBoundingClientRect()
  const top = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2))
  return { w: Math.round(r.width), h: Math.round(r.height), top: top ? (top.closest('button')?.className ?? top.className ?? top.tagName) : null, self: !!(top && el.contains(top)) }
})()`)
/* ★ 一并记下"环境那一半"：用户激活与页面可见性。
   2026-10-20 量过的那几种"控件收到了这一按却没去取音"里，这两样都是**正常值**
   （激活 true/true、`visible`、`focus` true）—— 也就是说那一种红不是它们引起的；
   留着这几行是为了下一次红的时候不用重推一遍。 */
const uaBefore = await evaluate(
  `({ sticky: navigator.userActivation.hasBeenActive, active: navigator.userActivation.isActive, vis: document.visibilityState, hidden: document.hidden, focus: document.hasFocus() })`,
)

/**
 * 按一下朗读，等音频真的**被取**（`preload="none"`，不按不会取）。
 *
 * ★ 为什么要等网络而不是等 `src`：`speak()` 是"先设 `src` 再 `play()`"，
 *   `src` 一设就变，而**取不取**是浏览器那一半说了算。判据要的是后者。
 * ★ 为什么允许按第二下：`play()` 的 promise 偶尔一直不落地（见下面那条注释——
 *   实测 13 趟里 3 趟），人遇到这种"按了没动静"会**再按一下**，探针照做。
 *   三下之后还是没有请求，就**照实报"没量成"**，不记成通过、也不诬告成产品红。
 */
async function tapAudioUntilFetched() {
  for (let tap = 0; tap < 3; tap += 1) {
    // 钮此刻写着"■ 停止"= 它自己以为在念，那么先按一下是**停**，再按一下才是"念"
    // ★ 限定到 `.reader__bar`（浮层那颗也叫 `.reader__audio`，且排在前面）
    const speaking = await evaluate(
      `document.querySelector('.reader__bar .reader__audio')?.textContent?.includes('■') ?? false`,
    )
    if (speaking) await clickAt('.reader__bar .reader__audio')
    await clickAt('.reader__bar .reader__audio')
    mark('MARK', '按下朗读')
    const until = Date.now() + 3000
    while (Date.now() < until && !has('page-6.mp3')) await sleep(150)
    if (has('page-6.mp3')) return true
  }
  return false
}

const fetched = await tapAudioUntilFetched()
const after = await evaluate(`(() => {
  const b = document.querySelector('.reader__bar .reader__audio')
  const a = document.querySelector('audio')
  return {
    label: b ? b.textContent + (b.disabled ? '(禁用)' : '') : null,
    ua: { sticky: navigator.userActivation.hasBeenActive, active: navigator.userActivation.isActive, vis: document.visibilityState, hidden: document.hidden },
    audio: a ? { src: a.getAttribute('src'), paused: a.paused, readyState: a.readyState, networkState: a.networkState, err: a.error ? a.error.code : null } : null,
    note: document.querySelector('.reader__meta--note')?.textContent ?? null,
  }
})()`)
const bAssets = assets()
/** 这一条的量法：只有**真的去取了那一页的音**，上面那句"a 支一次都没被请求"才有判别力 */
const readings =
  `底栏=${JSON.stringify(bar)}；按前激活=${JSON.stringify(uaBefore)}；命中=${JSON.stringify(audioHit)}；` +
  `按完=${JSON.stringify(after)}；时间线=${JSON.stringify(assetLog.slice(-8))}；取过：${bAssets.join(', ')}`
if (!fetched) {
  console.log(
    `· 没量成（**不算过**）：按了三下，朗读那一页的音一条请求都没发 —— 无头里的媒体加载偶发不启动。${readings}`,
  )
} else {
  check(
    '★★ a 支的图与音频**一次都没被请求**（选 b 支、"念一遍"、再念一页之后都没有）',
    has('page-6.webp') && !has('page-4.webp') && !has('page-4.mp3'),
    readings,
  )
}

/* ── 判据 5：回翻 → 按下态还在 → 改选 a 支 ──────────────────────────────────── */

await flipBack(2)
await waitSettled()
const back = await evaluate(`(() => ({
  readout: document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() ?? null,
  pressed: [...document.querySelectorAll('.book-choice__btn')].map((b) => b.getAttribute('aria-pressed')),
}))()`)
check('回翻到选择点那一屏', back.readout === '第 3 页', `readout=${back.readout}`)
check(
  '★ 按下态还在（刚才选的是 b 支）——"往回翻，按下态还在、可以改选"',
  back.pressed[0] === 'false' && back.pressed[1] === 'true',
  JSON.stringify(back.pressed),
)

await pick(0)
await waitFor(
  `document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() === '第 4 页'`,
  6000,
)
const afterA = await evaluate(`(() => ({
  readout: document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() ?? null,
  total: document.querySelector('.reader__total')?.textContent ?? null,
  body: [...document.querySelectorAll('.reader__text p')].map((p) => p.textContent ?? '').join(''),
}))()`)
check('★ 改选 a 支：屏幕上换成 a 支的正文', afterA.body.includes('山脊'), afterA.body)
check('a 支这条路共 4 页', afterA.total === ' · 这条路共 4 页', `total=${afterA.total}`)
check('改选之后 a 支的图也取到了（真的换了那条路）', has('page-4.webp'), assets().join(', '))

/* ── 判据 6：键盘。容器内翻页；焦点在按钮上时 ← → 只换选项，不翻页 ────────────── */

await flipBack(1)
await waitSettled()
await evaluate(`document.querySelector('.reader__stage').focus()`)
const beforeKey = await readout()
const keyRoute = await pressUntil(
  'ArrowRight',
  39,
  `document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() !== ${JSON.stringify(beforeKey)}`,
)
const afterKey = await readout()
check(
  '焦点在舞台上：→ 翻页',
  afterKey !== beforeKey,
  `${beforeKey} → ${afterKey}（${keyRoute ?? '★ 两条路都没动'}）`,
)
await flipBack(1)
await waitSettled()

/**
 * 焦点在第几颗按钮上。
 * ★ 判据用**下标**不用 `aria-pressed`：改选过之后"按着哪一颗"与"焦点在哪一颗"是两件事，
 *   拿按下态当焦点的判据会在"选过第一颗"那种情形下静默地恒真（第一版就是这么假过的）。
 */
const focusIndex = () =>
  evaluate(`[...document.querySelectorAll('.book-choice__btn')].indexOf(document.activeElement)`)

await evaluate(`document.querySelectorAll('.book-choice__btn')[0].focus()`)
const focusBefore = await focusIndex()
const focusRoute = await pressUntil(
  'ArrowRight',
  39,
  `[...document.querySelectorAll('.book-choice__btn')].indexOf(document.activeElement) === 1`,
)
const focusAfter = await focusIndex()
check(
  '焦点在第一颗上：→ 走到第二颗（原生 button + 这一层补的 ← →）',
  focusBefore === 0 && focusAfter === 1,
  `${focusBefore} → ${focusAfter}（${focusRoute ?? '★ 没动'}）`,
)
await pressUntil(
  'ArrowLeft',
  37,
  `[...document.querySelectorAll('.book-choice__btn')].indexOf(document.activeElement) === 0`,
)
check('焦点在第二颗上：← 走回第一颗', (await focusIndex()) === 0)

const readoutBeforeKey = await readout()
await pressUntil(
  'ArrowLeft',
  37,
  `document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() !== ${JSON.stringify(readoutBeforeKey)}`,
  1200,
)
const readoutAfterKey = await readout()
check(
  '★ 焦点在按钮上时 ← → **一次都不翻页**（控件不在舞台子树里，事件到不了它）',
  readoutBeforeKey === readoutAfterKey,
  `${readoutBeforeKey} → ${readoutAfterKey}`,
)

/* ── 判据 7：截图 + 干净的控制台 ───────────────────────────────────────────── */

if (SHOT) {
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  await writeFile(resolve(SHOT), Buffer.from(shot.result.data, 'base64'))
  console.log(`\n截图：${resolve(SHOT)}`)
}
check('没有 JS 异常', exceptions.length === 0, exceptions.slice(0, 3).join(' | '))
/** 按书号筛：下面还要读缺图那一本，它的 404 是**另一条判据**（而且它一条都不许有） */
const badOf = (bookId) => failedAssets.filter((item) => item.includes(`/demo/books/${bookId}/`))
check(
  '这本书自己的资产没有一条取失败（404 / 断连）',
  badOf(BOOK).length === 0,
  badOf(BOOK).slice(0, 3).join(' | ') +
    '｜page-6 的时间线=' +
    JSON.stringify(assetLog.filter((e) => e[1] === 'MARK' || e[2].includes('page-6.mp3'))),
)

/* ── 判据 7b：阅读器里的自动朗读（2026-12-08）────────────────────────────────
 *
 * 用户把设置里「独读版 / 共读版 · 自动朗读」两节删了，要求"阅读器里再加一个
 * 自动朗读"。现在两个入口的分工写死：
 *   · 底栏那颗（`.reader__bar .reader__audio`）永远只管**当前这一页**——
 *     点一下念、念完就停，页由人翻；
 *   · 右上角浮层里那颗（`.reader__listen-play`）是**自动朗读**——按一次，
 *     从这一屏往后一页页自己念、念完自己翻。
 * 这一条**只有真做才会不同**的地方有四处，四处都量：
 *   ① 底栏那颗读作「▶ 朗读」（不再跟着什么偏好变）；
 *   ② 浮层那颗读作「▶ 自动朗读」，按下去之后两处都变成「■ 停止」
 *      （两颗钮开的是同一个 `autoOn`，不是两条播放链）；
 *   ③ `currentSrc` 的**次序**（正文三页 → 提问 → 选项 A → 选项 B，一个不少、顺序不错）；
 *   ④ 走完那三段之后**停在第 3 页**：底栏还是第 3 页、整趟**一次都没到封底**
 *      （2026-10-20 之前这里一路翻过选择点到「读完啦」——`maxLeafOf` 挡的是 `›`
 *      那颗钮，挡不住这条链，而那正是这个功能要修的活 bug）。
 *
 * ★ 选择器一个都不能省：`.reader__audio` 现在**两颗钮都有**（底栏那颗与浮层里
 *   那颗），而浮层在 DOM 里靠前——写 `.reader__audio` 读到的是浮层那颗，
 *   "底栏是不是手动"这条判据就永远绿在错误的元素上。
 * ★ 这一节必须真帧（不能在预览面板里点）：自动朗读那条链要 `settled` 为真，
 *   而那个面板隐藏时把 rAF 冻住了（文件头那条）。
 * ★ 音频会把整趟拖到分钟级：探针把 `playbackRate` 提到 8 倍**压缩等待**——
 *   压的是时间，不是行为（没有一条判据在读时长，判的是次序与停车的位置）。
 * ★ 进度条那三张读数都不是判据的**唯一**来源：网络那一栏（`page-4.*` 没被取过）
 *   与 DOM 那两栏（底栏、按钮）各自独立，错一个地方不会三栏一起绿。
 */

await send('Emulation.setEmulatedMedia', { features: [] })
await send('Page.navigate', { url: `${BASE}/reader/${BOOK}` })
await sleep(2000)

/** 这一节里**新**取过的资产。★ `mineOf` 是累计的：前面几节在这本书上早就取过 page-4 了 */
const freshFrom = mineOf(BOOK).length
const freshAssets = () => [...new Set(mineOf(BOOK).slice(freshFrom))].sort()

/**
 * ★ 前提要先弄干净：**整个 `localStorage` 清掉**——前面几节在这本书上选过 a、
 *   又改选过 b，那个"已经选过"会让路径直接走通、选择点不再拦路，于是这一趟
 *   **根本不会停**，而屏幕上照样好看（"第 3 页 + ■ 停止"）。
 *   清掉之后这本书才是"第一次站上岔口"。
 */
await evaluate(`localStorage.clear()`)
await send('Page.navigate', { url: `${BASE}/reader/${BOOK}` })
await sleep(2500)

const barButton = () =>
  evaluate(`document.querySelector('.reader__bar .reader__audio')?.textContent ?? null`)
const panelButton = () =>
  evaluate(`document.querySelector('.reader__listen-play')?.textContent ?? null`)
const noteText = () =>
  evaluate(`document.querySelector('.reader__meta--note')?.textContent ?? null`)

const audioCount = await evaluate(`document.querySelectorAll('audio').length`)
check(
  '★ 这一屏只剩**一个** `<audio>`（正文与选择点那三段走同一条链）',
  audioCount === 1,
  `audio 元素 ${audioCount} 个`,
)
check(
  '★ 底栏那颗是手动的那一颗：封面上一进来就读作「▶ 朗读」',
  (await barButton()) === '▶ 朗读',
  `底栏=${await barButton()}`,
)

// 打开浮层，再按里面那颗 —— 自动朗读的唯一入口
await clickAt('.reader__listen-toggle')
await sleep(300)
check(
  '★ 浮层里那颗才是自动朗读（「▶ 自动朗读」）',
  (await panelButton()) === '▶ 自动朗读',
  `浮层=${await panelButton()}`,
)

/** 一次采样：顺带把语速提到 8 倍（同一个元素，换源之后 `defaultPlaybackRate` 才留得住） */
const snap = () =>
  evaluate(`(() => {
    const a = document.querySelector('audio')
    if (a && a.playbackRate !== 8) { a.playbackRate = 8; a.defaultPlaybackRate = 8 }
    return {
      src: a?.src ? a.src.split('/').pop() : null,
      playing: !!a && !a.paused && a.currentTime > 0,
      // ★ ended 才是"这一段真的念完了"：只看 paused 会把**刚换源、还没起播**
      //   那一瞬也读成"念完了"（第一版就是这么假过的：它在最后一段的**开头**就判定
      //   "停住了"，于是"停住"与"小字说清了为什么"两条都绿在一个还没念完的时刻上）
      //   ※ 塞进模板字符串里的注释**不能有反引号**——有的话报错指向的不是真错处
      ended: a?.ended === true,
      readout: document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() ?? null,
      bar: document.querySelector('.reader__bar .reader__audio')?.textContent ?? null,
      panel: document.querySelector('.reader__listen-play')?.textContent ?? null,
      note: document.querySelector('.reader__meta--note')?.textContent ?? null,
    }
  })()`)

const timeline = []
const record = async () => {
  const now = await snap()
  const last = timeline[timeline.length - 1]
  if (
    !last ||
    last.src !== now.src ||
    last.readout !== now.readout ||
    last.playing !== now.playing ||
    last.ended !== now.ended
  )
    timeline.push({ at: Date.now(), ...now })
  return now
}

// 在封面上按一下浮层那颗 = 从第 1 页念起（规则 1 的两个端点之一）
await clickAt('.reader__listen-play')
const deadline = Date.now() + 90000
let parked = false
while (Date.now() < deadline) {
  const now = await record()
  // 停车的判据是**三件一起**：最后一段**念完了**、还开着（两颗钮仍是「■ 停止」）、
  // 而且底栏没有离开选择点那一屏
  if (
    now.src?.includes('opt-b.mp3') &&
    now.ended &&
    now.bar === '■ 停止' &&
    now.panel === '■ 停止' &&
    now.readout === '第 3 页'
  ) {
    parked = true
    break
  }
  await sleep(120)
}

/** 换过源的次序（连着的重复压掉；封面那一帧还没有 src） */
const seq = []
for (const item of timeline) if (item.src && item.src !== seq[seq.length - 1]) seq.push(item.src)
const expected = ['page-1.mp3', 'page-2.mp3', 'page-3.mp3', 'ask.mp3', 'opt-a.mp3', 'opt-b.mp3']

check(
  '★★ 自动朗读的次序：正文三页 → 提问 → 选项 A → 选项 B（一个不少、顺序不错）',
  JSON.stringify(seq) === JSON.stringify(expected),
  seq.join(' → ') || '★ 一次都没换过源',
)
check(
  '★ 六段**每一段都真的响了**（不是只换了个 src —— 播放被拦下时会停在原地）',
  expected.every((name) => timeline.some((item) => item.src === name && item.playing)),
  `响过的：${[...new Set(timeline.filter((i) => i.playing).map((i) => i.src))].join(', ')}`,
)
check(
  '★ 走完那三段**停在第 3 页**（选择点那一屏，没有往下翻）',
  parked === true && timeline[timeline.length - 1]?.readout === '第 3 页',
  `parked=${parked}；最后一帧 ${JSON.stringify(timeline[timeline.length - 1])}`,
)
check(
  '★★ 整趟**一次都没到封底**（这个功能要修的就是这里：以前会一路翻到「读完啦」）',
  !timeline.some((item) => item.readout === '封底'),
  [...new Set(timeline.map((item) => item.readout))].join(' → '),
)
check(
  '停在选择点上时，正文下面那行小字说清了为什么没声',
  // 小字是 React 渲染出来的，所以给它一个短窗口（真没渲染出来就是红的，不是"再等等"）
  (await waitFor(
    `(document.querySelector('.reader__meta--note')?.textContent ?? '').includes('停在选择点上')`,
    3000,
    120,
  )) === true,
  `note=${await noteText()}`,
)

// ★ "停了"不等于"卡住了"：再等 3 秒（与每一段音频差不多的量级），页与声音都不许动，
//   而且**仍然停在那个状态上**——只判"没动"的话，"一路念到封底之后同样没动"也是绿的
//   （第一次跑就是这样：它在那条被证伪的路上照样通过）
const stillBefore = await record()
await sleep(3000)
const stillAfter = await record()
check(
  '★ 停了就是停了：再等 3 秒，页与声音都没动、也仍然停在选择点上',
  stillBefore.src === stillAfter.src &&
    stillBefore.readout === stillAfter.readout &&
    stillAfter.playing === false &&
    stillAfter.readout === '第 3 页' &&
    stillAfter.note?.includes('停在选择点上') === true,
  `${stillBefore.src} / ${stillBefore.readout} → ${stillAfter.src} / ${stillAfter.readout}；note=${stillAfter.note}`,
)

await pick(1)
const resumed = await waitFor(
  `(() => { const a = document.querySelector('audio'); return !!a && a.src.includes('page-5.mp3') && !a.paused })()`,
  20000,
  200,
)
check(
  '★★ 选完 b 支**接着念**：起来的是 b 支那一页的音（page-5.mp3），不用再按一次',
  resumed === true,
  `底栏=${await barButton()}；底栏读数=${await readout()}`,
)
check(
  '★ 念的是**那一支**：a 支的 page-4.* 在自动这一趟里一次都没被请求',
  !freshAssets().some((name) => name.startsWith('page-4.')),
  `这一趟取过：${freshAssets().join(', ') || '什么都没取'}`,
)

// 人翻页仍然说一不二（规则 2 没有被共读版那条新路推翻）
await clickAt('[aria-label="下一页"]')
await sleep(700)
const tookOver = await record()
await sleep(2500)
const afterTakeover = await record()
check(
  '★ 人翻页仍然一票否决：声音停、这一趟结束（两颗钮都回到各自的「▶ …」）、不再自己念下去',
  tookOver.bar === '▶ 朗读' &&
    tookOver.panel === '▶ 自动朗读' &&
    afterTakeover.playing === false &&
    afterTakeover.src === tookOver.src,
  `${JSON.stringify(tookOver)} → ${JSON.stringify(afterTakeover)}`,
)

/* ── 判据 7c：旧偏好键**再也不被读**（2026-12-08 删了偏好那一层）──────────────
 * 判据故意写成"把两个旧键都设成 auto，界面不许有任何变化"：
 *   · 底栏那颗仍然是「▶ 朗读」（它永远只管这一页）；
 *   · 浮层那颗仍然是「▶ 自动朗读」（它管整本，但只在按下去之后）。
 * 两个方向都量，因为两种接错法长得不一样：又有人把旧键读了回来（设置里那个
 *   开关早删了，读它就成了没有入口的暗开关），或者底栏那颗偷偷变成了自动。
 * ★ 判据不许写成"比删之前好"——半修的读数看起来就像修好了；这里要的是**一点都没变**。 */

await evaluate(`localStorage.clear()`)
await evaluate(`localStorage.setItem('xiaozhujue.reader.turn', 'auto')`)
await evaluate(`localStorage.setItem('xiaozhujue.reader.turn.shared', 'auto')`)
await send('Page.navigate', { url: `${BASE}/reader/${BOOK}` })
await sleep(2500)
await clickAt('.reader__listen-toggle')
await sleep(300)
check(
  '★ 旧键全是 auto 也不生效（共读版这本书）：底栏仍是「▶ 朗读」、浮层仍是「▶ 自动朗读」',
  (await barButton()) === '▶ 朗读' && (await panelButton()) === '▶ 自动朗读',
  `底栏=${await barButton()}；浮层=${await panelButton()}`,
)

await send('Page.navigate', { url: `${BASE}/reader/${SOLO_BOOK}` })
await sleep(2500)
check(
  '★ 反过来（独读版那本书）：同一个旧键同样没人读，底栏仍是「▶ 朗读」',
  (await barButton()) === '▶ 朗读',
  `底栏=${await barButton()}`,
)

// 收工：偏好清干净，下面两节按老口径（手动）跑
await evaluate(`localStorage.clear()`)

/* ── 判据 8：静止模式（`prefers-reduced-motion`）——控件在场、有静止终态 ───────── */

await send('Emulation.setEmulatedMedia', {
  features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
})
await send('Page.navigate', { url: `${BASE}/reader/${BOOK}` })
await sleep(2500)
console.log(
  `  （静止模式重进：${await evaluate(`document.querySelector('.reader')?.getAttribute('data-motion') ?? '★ 这一屏没渲染出来'`)}）`,
)
const stillReached = await flipTo('第 3 页')
const still = await waitFor(`!!document.querySelector('.book-choice[data-on]')`, 5000)
const stillDom = await evaluate(`(() => {
  const box = document.querySelector('.book-choice')
  if (!box) return null
  const cs = getComputedStyle(box)
  const stage = document.querySelector('.reader__stage').getBoundingClientRect()
  const r = box.getBoundingClientRect()
  return {
    reduced: document.querySelector('.reader')?.getAttribute('data-motion') ?? null,
    position: cs.position,
    transition: cs.transitionDuration,
    visible: cs.visibility,
    opacity: cs.opacity,
    centered: Math.abs(r.left + r.width / 2 - (stage.left + stage.width / 2)) < 2,
    inStage: r.top >= stage.top - 1 && r.bottom <= stage.bottom + 1,
  }
})()`)
check(
  '静止模式：这一屏认得出自己是静止模式（`data-motion="reduced"`）',
  stillDom?.reduced === 'reduced',
  JSON.stringify(stillDom?.reduced),
)
check(
  '静止模式：选择点**在场**（不是"不播动画就不出现"）',
  still === true &&
    stillReached === true &&
    stillDom?.visible === 'visible' &&
    stillDom?.opacity === '1',
  JSON.stringify({ visible: stillDom?.visible, opacity: stillDom?.opacity }),
)
check(
  '★ 静止模式：仍然浮在书上、仍然居中（首页那套"回到文档流"在这里被推翻掉了）',
  stillDom?.position === 'absolute' && stillDom?.centered === true && stillDom?.inStage === true,
  JSON.stringify({
    position: stillDom?.position,
    centered: stillDom?.centered,
    inStage: stillDom?.inStage,
  }),
)
check(
  '静止模式：没有过渡（终态是直接到的，不是"少了一点动画"）',
  stillDom?.transition === '0s',
  `transition=${stillDom?.transition}`,
)

/* ── 判据 9：缺图那一页仍走兜底纸（`Book.errors` 那条路在共读版里不受影响）────────
 *
 * 工单 04 验收表里那条「缺图那一页仍走兜底纸」。这一条**只有真做才会不同**的地方在
 * 两处，两处都量：
 *   ① 屏幕上出的是那张写清"这一页没做出来"的纸（不是裂图、不是空白页）；
 *   ② ★ 那次请求**根本没发生过**——模型说了这一页缺图，阅读器就不该去取一张死图。
 *      夹具把 `illustrations` 里第 5 页那一项**留着**（申报了没出成）而盘上没有那个文件，
 *      所以"要是它去取了"就会 404 落在 `failedAssets` 里 —— 两条判据互相独立。
 * ★ 顺带钉死"路径序号 ≠ 资产编号"：底栏报**第 4 页**（b 支第 4 屏），
 *   而那张纸上印的是**第 5 页**（资产编号）。一个屏幕上是两个不同的号。
 * ★ 音是**另一条轴**：这一页没图但配上了音，朗读钮照旧可用、照旧取得动 page-5.mp3
 *   （"音缺了这一页照样能读"与"图缺了这一页没法读"是两件事，不许合并）。
 */

await send('Emulation.setEmulatedMedia', { features: [] })
await send('Page.navigate', { url: `${BASE}/reader/${MISSING_BOOK}` })
await sleep(2500)
await flipTo('第 3 页')
await waitSettled()
await pick(1)
await waitFor(
  `document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() === '第 4 页'`,
  6000,
)
const missingDom = await evaluate(`(() => {
  const paper = document.querySelector('.reader__missing')
  const r = paper?.getBoundingClientRect() ?? null
  // ★ 正文**只量这一面**：挂图窗口内邻居页的面也在 DOM 里（转开的叶），
  //   全页取会把"这一页的正文没了"读成绿的（遮挡那条判据踩过同一个坑）
  const face = paper?.closest('.reader__face')
  return {
    readout: document.querySelector('.reader__readout')?.firstChild?.textContent?.trim() ?? null,
    total: document.querySelector('.reader__total')?.textContent ?? null,
    paper: paper ? paper.textContent : null,
    onScreen: !!r && r.width > 0 && r.height > 0,
    body: [...(face?.querySelectorAll('.reader__text p') ?? [])].map((p) => p.textContent ?? '').join(''),
    // ★ 底栏那颗（选择器限到 .reader__bar）：浮层那颗不带 disabled，
    //   量到它这条判据就恒真了（它是"整本开着"时才该按的那一颗）
    audio: document.querySelector('.reader__bar .reader__audio')?.disabled === false,
  }
})()`)
check(
  '★ 缺图那一页：兜底纸在场，写清"这一页没做出来"（不是裂图、不是空白页）',
  missingDom?.onScreen === true && (missingDom?.paper ?? '').includes('没做出来'),
  JSON.stringify({ paper: missingDom?.paper, onScreen: missingDom?.onScreen }),
)
check(
  '★ 同一屏上两个号不同：底栏报**第 4 屏**（这条路），纸上印的是**第 5 页**（资产编号）',
  missingDom?.readout === '第 4 页' && (missingDom?.paper ?? '').includes(`第 ${5} 页`),
  JSON.stringify({ readout: missingDom?.readout, paper: missingDom?.paper }),
)
check(
  '缺图那一页的正文照旧读得到（缺的是画，不是这一页；只量这一面）',
  (missingDom?.body ?? '').includes('小船那条路') && (missingDom?.body ?? '').length < 40,
  JSON.stringify({ 这一面的正文: missingDom?.body }),
)
check(
  '★★ 那张死图**一次都没被请求**（模型说它缺，就不该去取；取了一定 404）',
  !has('page-5.webp', MISSING_BOOK) && badOf(MISSING_BOOK).length === 0,
  `取过：${assets(MISSING_BOOK).join(', ') || '什么都没取'}；失败：${badOf(MISSING_BOOK).join(' | ') || '无'}`,
)
await clickAt('.reader__bar .reader__audio')
const heardMissing = await waitFor(
  `[...document.querySelectorAll('audio')].some((a) => a.src.includes('page-5.mp3'))`,
  6000,
)
check(
  '★ 缺图 ≠ 缺音：这一页配上了音，朗读钮照旧可用、照旧取得到 page-5.mp3',
  missingDom?.audio === true && heardMissing === true,
  JSON.stringify({ 钮可用: missingDom?.audio, 取到音: heardMissing }),
)
await evaluate(`document.querySelectorAll('audio').forEach((a) => a.pause())`)
if (SHOT) {
  // 第二张图落在同一目录：兜底纸长什么样，值得留一张（`…-choice.png` / `…-missing.png`）
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  const path = resolve(SHOT.replace(/\.png$/, '') + '-missing.png')
  await writeFile(path, Buffer.from(shot.result.data, 'base64'))
  console.log(`缺图那一页的截图：${path}`)
}

/* ── 判据 10：选完**零出图 / 零 TTS 调用**（整趟只看，不只看选的那一下）────────── */

const apiWrites = apiCalls.filter((call) => !call.startsWith('GET '))
check(
  '★★ 阅读器全程只做 GET：建书 / 出图 / 改故事 / 发布那些写接口**一次都没被碰**',
  apiWrites.length === 0,
  `这一趟的 /api/ 请求：${apiCalls.length} 条${apiWrites.length ? `，其中写操作 ${apiWrites.join(' | ')}` : '，全是 GET'}`,
)

/* ── 判据 11：整条路上一个外部主机都没问（工单 08 §二 的"断网演示"） ───────────── */

check(
  '★★ 从头到尾只请求本机：演示这本书的字节全在盘上（断网也读得了）',
  foreign.length === 0,
  foreign.length ? `问到过外面：${[...new Set(foreign)].join(' | ')}` : '外部主机 0 次',
)

/* ── 收口 ──────────────────────────────────────────────────────────────────── */

const failed = results.filter((item) => !item.ok)
console.log(`\n${results.length - failed.length}/${results.length} 条通过`)
if (reloads.length > 0) {
  console.log(
    `★ 这一趟期间发生了 ${reloads.length} 次 HMR —— 有别的会话在存盘，共享工作区里这会让页面整页重载，`,
  )
  console.log('  上面那些"元素不在了"的失败要先按这一条排除。')
}
chrome.kill()
process.exit(failed.length === 0 ? 0 : 1)
