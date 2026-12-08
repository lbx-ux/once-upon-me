/**
 * chk-offline-export.mjs —— 「一本书 = 一个能发出去的单文件」这一件的判据（2026-12-08）
 *
 * ```bash
 * node scripts/chk-offline-export.mjs --base=http://127.0.0.1:3311
 * node scripts/chk-offline-export.mjs --base=http://127.0.0.1:3311 --user=7 --book=<书号>
 * ```
 *
 * 量的是**导出来的那个 `.html` 本身**，不是在站上点没点得动：
 * 它在断网、没有服务器、没有账号的浏览器里能不能翻完全本。
 *
 * ── 判据 ─────────────────────────────────────────────────────────────────────
 *
 * | # | 量什么                                                       | 错了会怎样                                  |
 * | - | ------------------------------------------------------------ | ------------------------------------------- |
 * | 1 | 路由回 200、`text/html`、`Content-Disposition: attachment`   | 点链接只在浏览器里打开一屏，不是下载一个文件 |
 * | 2 | 产物里对外部地址的引用为 0                                   | 断网那一半打不开——而这正是这条功能存在的理由 |
 * | 3 | `OFFLINE_TOKENS` 与 `globals.css` 的 `:root` 逐字相等         | 配色改了、导出的书还留在旧色上              |
 * | 4 | 体积 < 10 MB                                                 | 发不出去                                    |
 * | 5 | 叶数 = 页数 + 1（数 `.ob__leaf`）                            | 书少一叶：封底翻不到，或最后一页缺一半      |
 * | 6 | 每张页图都是 `data:image`，而且真的能解码                     | 图在文件里是一串没人能解的字节              |
 * | 7 | 每一页的朗读都在（有录音时）                                  | 声音没进文件，断网就哑了                    |
 * | 8 | 离线打开、从封面翻到封底，读数依次是 封面 → 第 k 页 → 封底     | 翻不动、或页码错位                          |
 * | 9 | 翻页几何真的在动（第二叶的 `transform` 在 q=0 / q=1 不同，180°）| 烘出来的规则没生效，书像一叠纸              |
 * | 10| **空对照**：同一个浏览器、同样离线，站上那一页打不开           | 判据 8 就没有判别力（"离线能读"可能是碰巧）  |
 * | 11| **负判据**：把一个 `data:image` 换成 `http://` 之后，判据 2 变红 | 探针没有牙，判据 2 的 0 是假绿              |
 * | 12| 共读版：选择点那一页写出了问话与这一支的名字                  | 单文件里没有按钮，翻过去只剩一条路，没人知道选了哪条 |
 * | 13| 每一屏的文字都在面里（`.ob__text` 的上下边没爬出去）          | 正文压在书脊外，翻过去那一半是空的           |
 * | 14| 手机上（视口 375px、舞台 92vw）判据 8 / 13 再量一遍            | 桌面上好好的，手机上字爬出页面               |
 *
 * ★ 判据 2 的写法：`https?://`、`fetch(`、`<link`、`url(` 后不是 `data:` 四种命中都要是 0。
 *   不写成裸 `http`：base64 字母表里没有 `:`，所以 `https?://` 不可能撞上它的内容——
 *   而单写 `http` 会（四个字符都在字母表里），那样的探针会偶发地红，偶发地红的探针活不过第二次使用。
 * ★ 判据 11 与判据 2 用的是**同一个函数**（`externalRefs`）。另写一份"故意坏掉的检查"
 *   证不了真正的探针有牙。
 * ★ 判据 10 不是凑数：`file://` 在 Chrome 里本来就不走网络，"离线也能读"有一半是
 *   这个协议自带的；所以必须同时量一次"同一个浏览器、同样离线、站上那一页打不开"，
 *   判据 8 才有判别力。
 * ★ 判据 6 的"真的能解码"用 `new Image(); img.decode()`：CSS 背景图没有
 *   `naturalWidth` 可读，而"style 里有一串 data:"离"这张图是好的"还差一次解码。
 * ★ 判据 14 不是把 8 重跑一遍：舞台在 640px 以下换成 92vw、正文换一套字号与内边距
 *   （`cssOf` 的那条 `@media`），所以量的是**另一档布局**。CLAUDE.md 那条"手机那一档
 *   要单独量一遍"说的就是它——桌面上全绿、手机上字爬出页面，是这类页最常见的坏法。
 *   它用 `Emulation.setDeviceMetricsOverride` 改视口，不改用户代理：这里量的是版式，
 *   不是"手机会不会走那条分支"。
 *
 * ── 参数 ─────────────────────────────────────────────────────────────────────
 *
 * - `--base=`：dev server 地址，默认 `http://127.0.0.1:3311`（`.claude/launch.json`
 *   的 `session-isolated` 那一格）
 * - `--book=`：书号，默认仓库里那本预生成演示书（未登录也能导）
 * - `--user=`：给了就用机器上那把 `APP_JWT_SECRET` 自签一张会话票，导**你自己那一片**
 *   里的一本书（`--book` 要一起给）。不给就是匿名 + 演示书。
 * - `--out=`：产物落在哪儿，默认 `.out/offline-probe/book.html`
 * - `--pick=a|b`：共读版的一支
 */

import { spawn } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { readEnv } from './env.mts'

const argv = process.argv.slice(2)
const flag = (name, fallback = null) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const BASE = (flag('base', 'http://127.0.0.1:3311') ?? '').replace(/\/$/, '')
const BOOK = flag('book', 'xiaoyu-r1-4fe055c5723b')
const USER = flag('user', '')
const PICK = flag('pick', '')
const OUT = resolve(flag('out', '.out/offline-probe/book.html'))
const PORT = Number(flag('port', '9378'))
const CHROME = flag('chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PROFILE = resolve(ROOT, '.out', 'chrome-offline-export')
const LIMIT_BYTES = 10 * 1024 * 1024

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (label, ok, detail = '') => {
  results.push({ label, ok })
  console.log(`${ok ? '✓' : '✗'} ${label}${detail ? ` —— ${detail}` : ''}`)
}

/**
 * 产物里对外部地址的引用。判据 2 与判据 11（负判据）用的是**这一个**函数。
 *
 * 三种要数：
 * · `https?://`——一个绝对地址；
 * · `fetch(`——脚本里去取东西（data URI 不需要 fetch）；
 * · `<link`——外链样式表/字体；
 * · `url(` 后面不是 `data:`——CSS 里指向别处。
 * ★ 不数 `<script src>`：这份产物里没有第二种 script，多一条只会让探针更吵。
 */
function externalRefs(html) {
  const hits = []
  for (const match of html.matchAll(/https?:\/\//g)) hits.push(`绝对地址：${match[0]}`)
  for (const match of html.matchAll(/fetch\s*\(/g)) hits.push(`fetch：${match[0]}`)
  for (const match of html.matchAll(/<link\b/gi)) hits.push(`<link：${match[0]}`)
  for (const match of html.matchAll(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/g)) {
    if (!match[2].startsWith('data:')) hits.push(`外部 url()：${match[2].slice(0, 60)}`)
  }
  return hits
}

/* ── ① 取那个文件 ─────────────────────────────────────────────────────────── */

await mkdir(dirname(OUT), { recursive: true })

const params = new URLSearchParams()
if (PICK) params.set('pick', PICK)
const url = `${BASE}/api/books/${encodeURIComponent(BOOK)}/export${params.size ? `?${params}` : ''}`

/** 自签会话票。算法与 `src/lib/auth/session.ts` 的 `verifyToken` 逐字同一种 */
async function sessionCookie(userId) {
  const secret = (await readEnv()).APP_JWT_SECRET
  if (!secret) throw new Error('.env.local 里没有 APP_JWT_SECRET，签不了会话票')
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const header = b64({ alg: 'HS256', typ: 'JWT' })
  const payload = b64({
    sub: userId,
    acc: 'offline-probe',
    role: 'user',
    scope: 'session',
    exp: Math.floor(Date.now() / 1000) + 3600,
  })
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url')
  return `${header}.${payload}.${signature}`
}

const response = await fetch(url, {
  headers: USER ? { cookie: `xzj_session=${await sessionCookie(USER)}` } : {},
})
const html = await response.text()

check(
  `路由回 200 且是 HTML 附件（读到 ${response.status}）`,
  response.ok &&
    (response.headers.get('content-type') ?? '').startsWith('text/html') &&
    (response.headers.get('content-disposition') ?? '').startsWith('attachment'),
  `${response.headers.get('content-type')} · ${response.headers.get('content-disposition') ?? '（没有 Content-Disposition）'}`,
)
if (!response.ok) {
  console.error(html.slice(0, 400))
  process.exit(1)
}

await writeFile(OUT, html)
const bytes = (await stat(OUT)).size

/* ── ② 静态判据 ───────────────────────────────────────────────────────────── */

const refs = externalRefs(html)
check(
  '产物里没有外部地址（绝对地址 / fetch / link / 非 data 的 url() 都是 0）',
  refs.length === 0,
  refs.slice(0, 3).join('；') || '0 处',
)

/** `globals.css` 里那颗令牌的值（`[^;]+` 到分号，注释在分号之后/之外） */
async function globalsTokens() {
  const css = await readFile(resolve(ROOT, 'src/app/globals.css'), 'utf8')
  const found = new Map()
  for (const match of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    const name = match[1]
    const value = match[2].trim().replace(/\s+/g, ' ')
    if (!found.has(name)) found.set(name, value)
  }
  return found
}

/**
 * 导出的那一份快照（`OFFLINE_TOKENS`）。★ 从产物里读，不 import 模块：
 *   这一支要量的正是"发出去的那一份写着什么"，而不是"源码里写着什么"。
 *   两者的区别是"忘了重导一次"——那正是这条判据要抓的东西。
 */
function snapshotTokens(source) {
  const body = source.split(':root{')[1] ?? ''
  const block = body.slice(0, body.indexOf('}'))
  const found = new Map()
  for (const match of block.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    found.set(match[1], match[2].trim().replace(/\s+/g, ' '))
  }
  return found
}

const real = await globalsTokens()
const snap = snapshotTokens(html)
const drifted = []
for (const [name, value] of snap) {
  const truth = real.get(name)
  // 单引号 vs 双引号不是漂移：CSS 里两种写法等价，这里只在"连引号都一样"时才算过
  if (truth === undefined || truth !== value)
    drifted.push(`${name}：产物「${value}」 vs globals「${truth ?? '（没有这颗）'}」`)
}
check(
  `令牌快照与 globals.css 逐字相等（${snap.size} 颗）`,
  snap.size > 0 && drifted.length === 0,
  drifted.slice(0, 2).join('；') || '全部一致',
)

check(
  `体积 ${(bytes / 1024 / 1024).toFixed(2)} MB（上限 10 MB）`,
  bytes < LIMIT_BYTES,
  `${bytes} 字节`,
)

/**
 * 这本书该有几页、几张图、几段录音 —— 从盘上的清单数，不从 HTML 推。
 * 页数走"每条叶路径的最长那条"（与 `library.ts` 的 `readPages` 同一个口径），
 * 图与录音按清单里真的有的那几条数。
 */
async function expectedOf() {
  const candidates = USER
    ? [resolve(ROOT, `.out/web/u/${USER}/books/${BOOK}/book.json`)]
    : [resolve(ROOT, 'public/demo/books', BOOK, 'book.json')]
  for (const path of candidates) {
    try {
      return JSON.parse(await readFile(path, 'utf8'))
    } catch {
      /* 下一处 */
    }
  }
  return null
}

const manifest = await expectedOf()
const leafCount = (html.match(/class="ob__leaf"/g) ?? []).length
const images = (html.match(/data:image\//g) ?? []).length
const sounds = (html.match(/data:audio\//g) ?? []).length

/**
 * 这一支走到的节点（独读版就是全部）。
 *
 * ★ 共读版的清单里躺着**两支**的图与音（这本 6 页、2 条支各 2 页），而导出的
 *   一个文件只装 **一支**（4 页）。不按支过滤的话，判据会拿 6 去比 4，
 *   红得像是漏了图——2026-12-08 第一次量共读版就是这么红的，错在期望数，不在产物。
 */
function nodesOnBranch(manifest) {
  const nodes = manifest.tree?.nodes ?? []
  if (manifest.form !== 'shared' || !PICK) return nodes
  const fork = nodes.find((node) => node.choice)
  if (!fork) return nodes
  const children = nodes.filter((node) => {
    const path = node.pathFromRoot ?? []
    // 直接孩子：路径里倒数第二段就是分岔那一页
    return path.length >= 2 && path[path.length - 2] === fork.nodeId
  })
  const chosen = children[PICK === 'b' ? 1 : 0]
  if (!chosen) return nodes
  // 这一支 = 分岔页之前的那条脊 + 分岔之后走到结尾的那些页。
  // ★ 只按"路径含 chosen"筛会漏掉主干（n1、n2）——那两页也是要装进文件的。
  const spine = new Set([...(chosen.pathFromRoot ?? []), chosen.nodeId])
  return nodes.filter((node) => {
    const path = node.pathFromRoot ?? []
    return path.includes(chosen.nodeId) || path.every((id) => spine.has(id))
  })
}

if (manifest) {
  const onBranch = nodesOnBranch(manifest)
  const pageNos = new Set(onBranch.map((node) => node.pageNo))
  // ★ `pathFromRoot` 含自己（`computePaths` 就是这么填的）：别再 +1，
  //   那不是"少一页"，是量具在数自己多出来的那一格。
  // 页数取**这一支**里最长的那条：两条支不一样长是常态（`buildTree` 只要求差 ≤ 1）。
  const pathEnds = onBranch.map((node) => (node.pathFromRoot ?? []).length).filter((len) => len > 0)
  const pageCount = pathEnds.length > 0 ? Math.max(...pathEnds) : onBranch.length
  const failed = new Set((manifest.errors ?? []).map((one) => one.pageNo))
  const pageImages = (manifest.illustrations ?? []).filter(
    (one) => pageNos.has(one.pageNo) && !failed.has(one.pageNo),
  ).length
  // 封面那张也是 data:image（没有封面时就不该有）
  const expectedImages = pageImages + (manifest.cover ? 1 : 0)
  const expectedSounds = (manifest.narrations ?? []).filter(
    (one) => pageNos.has(one.pageNo) && (one.part ?? 'body') === 'body',
  ).length
  check(`叶数 = 页数 + 1（期望 ${pageCount + 1}，数到 ${leafCount}）`, leafCount === pageCount + 1)
  check(
    `每张页图都在文件里（期望 ${pageImages} 张页图${manifest.cover ? ' + 1 张封面' : ''}，读到 ${images}）`,
    images === expectedImages,
    '同一张图挂在两叶上不算两张：产物里只该有一条 data:image',
  )
  check(
    `每段正文朗读都在文件里（期望 ${expectedSounds}，读到 ${sounds}）`,
    sounds === expectedSounds,
  )

  /**
   * 共读版的选择点：文件里没有按钮，于是那一页必须自己说出"问的是什么、这一支叫什么"。
   * 不写的话孩子读到"前面有两条路"，翻过去只剩一条，没人知道那是被选中的那一条。
   */
  if (manifest.form === 'shared' && PICK) {
    const fork = (manifest.tree?.nodes ?? []).find((node) => node.choice)
    const option = fork?.choice?.options?.[PICK === 'b' ? 1 : 0]
    const prompt = fork?.choice?.prompt
    const picked = `这一本走的是「${option?.label ?? ''}」`
    check(
      '选择点那一页写出了问话与这一支的名字',
      Boolean(prompt) && html.includes(prompt) && Boolean(option?.label) && html.includes(picked),
      prompt ? `${prompt} / ${picked}` : '清单里找不到选择点',
    )
  }
} else {
  check(`清单读不到（${BOOK}），页数/图/音的期望数没法算`, false, '—— 按"没测成"记，不记成通过')
}

/* ── ③ 负判据：探针有牙吗 ─────────────────────────────────────────────────── */

/**
 * 把一个 `data:image` 换成 `http://127.0.0.1:1/x.webp`，看判据 2 会不会红。
 * 换必须发生在**一张真图**那一处：没有图可换时这一条本身就不成立（记成没测成）。
 */
const firstImage = /data:image\/[a-z]+;base64,[A-Za-z0-9+/=]+/.exec(html)
if (firstImage?.index !== undefined) {
  const broken =
    html.slice(0, firstImage.index) +
    'http://127.0.0.1:1/x.webp' +
    html.slice(firstImage.index + firstImage[0].length)
  const brokenHits = externalRefs(broken)
  check(
    '负判据：把一个 data:image 换成 http:// 之后，判据 2 会红',
    brokenHits.length > 0,
    brokenHits.slice(0, 2).join('；'),
  )
} else {
  check('负判据：产物里没有 data:image 可换，这一条没测成', false)
}

/* ── ④ 浏览器：离线打开它 ─────────────────────────────────────────────────── */

await rm(PROFILE, { recursive: true, force: true })
const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  '--no-first-run',
  '--no-default-browser-check',
  `--user-data-dir=${PROFILE}`,
  '--window-size=1440,900',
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
  new Promise((done) => {
    id += 1
    pending.set(id, done)
    ws.send(JSON.stringify({ id, method, params }))
  })

const evaluate = async (expression, params = {}) => {
  const res = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    ...params,
  })
  const ex = res.result?.exceptionDetails
  if (ex) throw new Error(`页面里报错：${ex.text} ${ex.exception?.description ?? ''}`)
  return res.result?.result?.value
}

await send('Page.enable')
await send('Runtime.enable')
await send('Network.enable')
// 断网：`file://` 不走网络，但站上那一页（空对照）会立刻失败
await send('Network.emulateNetworkConditions', {
  offline: true,
  latency: 0,
  downloadThroughput: 0,
  uploadThroughput: 0,
})

const fileUrl = `file:///${OUT.replace(/\\/g, '/')}`
const navigated = await send('Page.navigate', { url: fileUrl })
check(
  '离线打开导出的文件（file://）',
  navigated.result?.errorText === undefined,
  navigated.result?.errorText ?? fileUrl,
)

/** 等它把书立起来，并且第一张图真的解码出来（两张 3:2 的跨页图在 sharp 那里是 webp） */
let ready = false
for (let i = 0; i < 80; i += 1) {
  ready = await evaluate(`(() => {
    const root = document.getElementById('ob')
    if (!root || !document.querySelector('.ob__leaf')) return false
    return document.querySelectorAll('.ob__leaf').length > 1
  })()`)
  if (ready) break
  await sleep(150)
}
check('文件在离线状态下立起了这本书（叶子都在）', ready === true)

/**
 * 这一屏某一处压着的那一面是谁——`elementsFromPoint` 比 `elementFromPoint` 更能看出层叠。
 *
 * ★ 取两点而不是正中一点：`x = 50%` 正好是书脊，两只叶的交界，落点取决于亚像素，
 *   量出来的东西会时好时坏。0.30 与 0.70 各取一点，落在两半的中间，稳。
 *   ★ 别取 0.25 / 0.75：合着的书整本被挪到正中（`translateX(-25%)`），舞台的
 *   0.25 正好压在挪过去之后书身的外沿上，量到的是底色不是封面。
 */
const faceAt = (fraction) => `(() => {
  const stage = document.querySelector('.ob__stage').getBoundingClientRect()
  const x = stage.left + stage.width * ${fraction}
  const y = stage.top + stage.height / 2
  const hit = document.elementsFromPoint(x, y).find((el) => el.classList?.contains('ob__face'))
  if (!hit) return 'none'
  if (hit.querySelector('.ob__cover')) return 'cover'
  if (hit.querySelector('.ob__back')) return 'back'
  return hit.querySelector('.ob__half') ? 'art' : 'empty'
})()`
const faceLeft = faceAt(0.3)
const faceRight = faceAt(0.7)

const readout = `document.querySelector('.ob__readout').textContent`
const clickNext = `document.querySelector('[data-nav="1"]').click()`

/**
 * 左边那一页的文字块有没有爬出页面。
 *
 * ★ 这条是给"选择点那一页"加的：它在正文下面多出两行（问话 + 这一支的名字），
 *   而 `.ob__text` 是绝对定位、底边固定的——字多了只能往**上**长，长过面高就被裁掉。
 *   裁掉的是问话，而这一屏的全部意义就是那句问话。
 */
const textFits = `(() => {
  const stage = document.querySelector('.ob__stage').getBoundingClientRect()
  const hit = document.elementsFromPoint(stage.left + stage.width * 0.3, stage.top + stage.height / 2)
    .find((el) => el.classList?.contains('ob__face'))
  if (!hit) return true
  const box = hit.querySelector('.ob__text')
  if (!box) return true
  const face = hit.getBoundingClientRect()
  const self = box.getBoundingClientRect()
  return self.top >= face.top - 0.5 && self.bottom <= face.bottom + 0.5
})()`

const states = []
const snapshot = async () => ({
  q: await evaluate(`document.getElementById('ob').getAttribute('data-q')`),
  left: await evaluate(faceLeft),
  right: await evaluate(faceRight),
  text: await evaluate(readout),
  fits: await evaluate(textFits),
})
states.push(await snapshot())
const stepCount = Number(await evaluate(`document.getElementById('ob').getAttribute('data-n')`))
for (let q = 1; q <= stepCount; q += 1) {
  await evaluate(clickNext)
  await sleep(650) // 0.55s 的翻页 transition，等它停
  states.push(await snapshot())
}

const labels = states.map((one) => `${one.q}:${one.left}+${one.right}/${one.text}`)
check(
  '封面那一屏两边看到的都是封面',
  states[0]?.q === '0' && states[0]?.left === 'cover' && states[0]?.right === 'cover',
  labels[0] ?? '（没有初始状态）',
)
check(
  '每一页那一屏两边都是页图（不是封面、不是空白）',
  states.slice(1, -1).every((one) => one.left === 'art' && one.right === 'art'),
  labels.slice(1, -1).join(' · '),
)
check(
  `「›」按 ${stepCount} 次到封底（读到 ${states.at(-1)?.text}）`,
  states.at(-1)?.left === 'back' &&
    states.at(-1)?.right === 'back' &&
    states.at(-1)?.text === '封底',
  labels.at(-1) ?? '',
)
check(
  '读数依次是 封面 → 第 k 页 → 封底',
  states[0]?.text === '封面' &&
    states.slice(1, -1).every((one, index) => one.text === `第 ${index + 1} 页`) &&
    states.at(-1)?.text === '封底',
  labels.join(' · '),
)
check(
  '每一屏的文字都没爬出页面（.ob__text 的上下边都在面里）',
  states.every((one) => one.fits === true),
  states.map((one) => `${one.q}:${one.fits ? 'ok' : '溢出'}`).join(' '),
)

/* ── 手机那一档单独量一遍 ─────────────────────────────────────────────────────
 * `--stage-w` 在 640px 以下是另一个值（92vw），文字块的字号也换了档；
 * 桌面那一屏量到的东西不能替手机说话。这一遍直接改 data-q（不点按钮），
 * 因为它要量的是**版式**，不是按钮。 */
await send('Emulation.setDeviceMetricsOverride', {
  width: 375,
  height: 740,
  deviceScaleFactor: 2,
  mobile: true,
})
await send('Page.navigate', { url: fileUrl })
for (let i = 0; i < 80; i += 1) {
  const loaded = await evaluate(`Boolean(document.querySelector('.ob__leaf'))`)
  if (loaded) break
  await sleep(150)
}
const mobile = await evaluate(`(async () => {
  const root = document.getElementById('ob')
  const n = Number(root.dataset.n)
  const bad = []
  const faces = []
  const at = (stage, fraction) => {
    const hit = document.elementsFromPoint(stage.left + stage.width * fraction, stage.top + stage.height / 2)
      .find((el) => el.classList?.contains('ob__face'))
    if (!hit) return { name: 'none', hit: null }
    if (hit.querySelector('.ob__cover')) return { name: 'cover', hit }
    if (hit.querySelector('.ob__back')) return { name: 'back', hit }
    return { name: hit.querySelector('.ob__half') ? 'art' : 'empty', hit }
  }
  for (let q = 0; q <= n; q += 1) {
    root.setAttribute('data-q', String(q))
    await new Promise((r) => setTimeout(r, 650))
    const stage = document.querySelector('.ob__stage').getBoundingClientRect()
    const left = at(stage, 0.3)
    const right = at(stage, 0.7)
    faces.push(q + ':' + left.name + '+' + right.name)
    const box = left.hit && left.hit.querySelector('.ob__text')
    if (box) {
      const face = left.hit.getBoundingClientRect()
      const self = box.getBoundingClientRect()
      if (self.top < face.top - 0.5 || self.bottom > face.bottom + 0.5) bad.push('q=' + q)
    }
  }
  return { bad, faces, width: innerWidth, stage: document.querySelector('.ob__stage').getBoundingClientRect().width }
})()`)
check(
  `手机上（视口 ${mobile?.width}px、舞台 ${Math.round(mobile?.stage ?? 0)}px）版式没散：每一屏都对、文字没爬出页面`,
  mobile?.bad.length === 0 &&
    mobile?.faces[0] === '0:cover+cover' &&
    mobile?.faces.slice(1, -1).every((one) => one.endsWith(':art+art')),
  [...(mobile?.faces ?? []), ...(mobile?.bad ?? [])].join(' · '),
)
await send('Emulation.clearDeviceMetricsOverride')

/*
 * 几何真的在动：q=0 → q=1 翻的是**第 0 叶**（`flipState` 里 q ∈ (i, i+1) ⟺ 第 i 叶正在翻），
 * 也就是 `:nth-child(1)`。★ 别拿第二叶去量：它在 q=0 与 q=1 上都是 0°，
 * 读到"两次数一样"会被误判成"规则没生效"——那次红的就是量具自己。
 */
const angles = await evaluate(`(async () => {
  const leaf = document.querySelectorAll('.ob__leaf')[0]
  const root = document.getElementById('ob')
  const read = () => getComputedStyle(leaf).transform
  root.setAttribute('data-q', '0')
  await new Promise((r) => setTimeout(r, 650))
  const at0 = read()
  root.setAttribute('data-q', '1')
  await new Promise((r) => setTimeout(r, 650))
  const at1 = read()
  return { at0, at1 }
})()`)
check(
  '翻页几何真的在动（第 0 叶：q=0 与 q=1 的 transform 不同）',
  angles.at0 !== angles.at1,
  `${angles.at0} → ${angles.at1}`,
)
// rotateY(180°) 的矩阵是 matrix3d(-1,0,0,0, 0,1,0,0, 0,0,-1,0, 0,0,0,1)；共面时退回 matrix(-1,0,0,1,0,0)
check(
  '第 0 叶在 q=1 上是 180°（封面翻过去了）',
  /matrix3?d?\(\s*-1/.test(angles.at1) || angles.at1.startsWith('matrix(-1'),
  angles.at1,
)

/* 图真的能解码：CSS 背景图没有 naturalWidth，拿同一串 data URI 塞进 Image() 解一次
 *
 * ★ 读的是**算完的值**（`getComputedStyle(...).backgroundImage`），不是 style 属性：
 *   页图为了只写一份 data URI 走的是 `.ob__art-N` 那条类规则，
 *   元素自己的 style 属性里什么都没有。读属性那一版会永远报"没有 data:image"。
 * ★ 2026-12-08 这条判据真抓到过一次：图当时走的是自定义属性（`var(--art-N)`），
 *   而 Chromium 对自定义属性值有长度上限，一张原尺寸 PNG 的 base64（4.3 MB）
 *   整条被丢掉，那一页的插画在导出的文件里是空白、控制台一声不响。
 *   所以这条判据留着——它守的不是"图字节在不在文件里"，是"浏览器真的认了它"。 */
const decoded = await evaluate(`(async () => {
  const el = document.querySelector('.ob__half')
  if (!el) return { ok: false, why: '页面上没有 .ob__half' }
  const style = getComputedStyle(el).backgroundImage
  const match = style.match(/url\\(["']?(data:image\\/[^"')]+)/)
  if (!match) return { ok: false, why: '算完的背景图里没有 data:image' }
  const img = new Image()
  img.src = match[1]
  try { await img.decode() } catch { return { ok: false, why: '解码失败' } }
  return { ok: img.naturalWidth > 0, width: img.naturalWidth, height: img.naturalHeight }
})()`)
check(
  '页图能解码（拿同一串 data URI 塞进 Image() 解了一次）',
  decoded?.ok === true,
  decoded?.width ? `${decoded.width}×${decoded.height}` : (decoded?.why ?? ''),
)

/* 声音：点一次朗读那颗，`<audio>` 应当拿到 data: 地址并开始解码
 *
 * ★ `userGesture: true` 不能省：`element.click()` 是脚本合成的点击，Chrome 的
 *   自动播放策略把它当"没有用户手势"，`play()` 会被静默拒掉——于是量到的是
 *   "3 秒内没开始解码"，看着像文件里没有声音。这条路第一次就是这么红的。 */
const voice = await evaluate(
  `(async () => {
  const speak = document.querySelector('.ob__speak')
  if (!speak) return { ok: false, why: '这一页没有朗读按钮（这本书可能没有录音）' }
  speak.click()
  const audio = document.getElementById('ob-voice')
  const started = Date.now()
  while (Date.now() - started < 3000) {
    if (audio.currentSrc.startsWith('data:audio/') && (audio.readyState >= 1 || audio.duration > 0)) {
      return { ok: true, src: 'data:', readyState: audio.readyState, duration: audio.duration }
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  return { ok: false, why: '3 秒内没开始解码', src: audio.currentSrc.slice(0, 24), readyState: audio.readyState }
})()`,
  { userGesture: true },
)
check(
  '点一次朗读就到 data: 音频并开始解码（断网也有声）',
  voice?.ok === true,
  voice?.ok
    ? `readyState=${voice.readyState} · ${Number.isFinite(voice.duration) ? `${voice.duration.toFixed(2)}s` : '时长没给'}`
    : (voice?.why ?? ''),
)

/* ── ⑤ 空对照：同一个浏览器、同样离线，站上那一页打不开 ───────────────────── */

const control = await send('Page.navigate', { url: `${BASE}/reader/${encodeURIComponent(BOOK)}` })
check(
  '空对照：同样离线打开站上那一页，打不开（所以判据「离线能读」有判别力）',
  control.result?.errorText?.includes('ERR_INTERNET_DISCONNECTED') === true,
  control.result?.errorText ?? '—— 它居然打开了？那这条对照没有判别力',
)

ws.close()
chrome.kill()

const failed = results.filter((one) => !one.ok)
console.log(`\n${results.length - failed.length} / ${results.length} 通过 · 产物在 ${OUT}`)
process.exit(failed.length === 0 ? 0 : 1)
