/**
 * offline-export.ts —— 一本书 → 一个能发出去的单文件（纯函数）
 *
 * 这个文件回答的是 `docs/business.md` §5.4 那一格：「从『我做好了』到
 * 『他在别处读到』之间没有路」。分享链接要对方连得上站；打印出去的是纸；
 * 整本 mp3 只剩声音。这里交出去的是**那一本书本身**：翻得动、有声音、
 * 断网双击就能读的一个 `.html`。
 *
 * 输入是一份已经算好的账（`OfflineBook`：图与音都已经是 data URI），
 * 输出是一个字符串。文件系统、HTTP、React 都不在这里——于是它能在测试里
 * 被逐条断言，也能被导出路由原样调用（同 `flip.ts` / `reader-model.ts`
 * 当初从组件里剥出来的理由）。
 *
 * ★ 翻页几何不复制一份。`lib/book/flip.ts` 在导出时被**烘成静态规则**：
 *   每一个整数 q 一整套（`.ob[data-q="k"] .ob__leaf:nth-child(i){…}`），
 *   运行时那颗脚本只做一件事——改 `data-q`。这样盘上只有一套几何：
 *   哪天 `flipState` 改了（比如叶模型的 z 区间），导出的书跟着变；
 *   复制一份的话，症状是"网页里翻得对、发出去的那本翻页顺序不对"，
 *   而没有任何闸门会去打开发出去的那一本。
 *
 * ★ 烘的是**整数 q**，不是连续量。阅读器里叶在 0→180° 之间逐帧插值，
 *   导出这一版不做拖拽、不做补间，只有"这一页"与"下一页"；
 *   翻的动作交给 CSS `transition`，中间角度由浏览器在两套终态之间插。
 *   代价照实说：导出这一版没有首页那种"纸在手里弯"的阴影（shade），
 *   而 `shade` 在整数 q 上本来就恒等于 0——它只在翻到一半时有值。
 *
 * ★ 颜色是**烘进去的字面量**，因为单文件不能引用 `globals.css`。
 *   这不是"令牌可以写死在组件里"那条约束的例外：它是令牌的一份快照，
 *   而快照会漂。所以 `scripts/chk-offline-export.mjs` 每次都会把这里
 *   `OFFLINE_TOKENS` 的每一格与 `globals.css` 的 `:root` 逐字比一遍，
 *   漂了就红——比人记得住。
 *
 * ★ 产物里不许有一个外部地址。图、音、样式、脚本全部内联；
 *   `chk-offline-export.mjs` 的判据是 `https?://` / `fetch(` / `<link` /
 *   `url(` 后不是 `data:` 的命中数都为 0。★ 判据不写成裸 `http`：
 *   base64 里随机出现 `http` 是可能的（四个字符都在字母表里），
 *   那样的探针会偶发地红，而偶发地红的探针活不过第二次使用。
 */

import { flipState } from './flip.ts'
import { leafCountOf, readoutOf, readerFaces, type ReaderFace } from './reader-model.ts'

/** 一页里需要烘进去的东西：图与音都已经是 data URI（没有就是 null，照实没有） */
export type OfflinePage = {
  /** 资产编号。给人看的页序由数组下标决定（共读版里两者不同，`readoutOf` 写过） */
  pageNo: number
  body: readonly string[]
  image: string | null
  audio: string | null
  missing: boolean
  /**
   * 这一页是选择点时，那句问话（`choice.prompt`）。没有就是没问。
   *
   * ★ 单文件里没有按钮可点：一支一个文件，选的是哪支在你下载的那一份上。
   *   于是这一页要**把问话与答案都写出来**（答案取 `OfflineBook.branch`），
   *   否则孩子读到"前方有两条路"，翻过去就只剩一条，没人知道那是被选中的那一条。
   */
  ask?: string | null
}

export type OfflineBook = {
  title: string
  /** 共读版选的是哪一支（选项的 label）。独读版是 null */
  branch: string | null
  cover: string | null
  pages: readonly OfflinePage[]
  /**
   * 降档说明。体积超过上限时路由会按 768 重导，并在尾页写明——
   * 不写的话，家长会以为"发出去的图怎么比站上糊"是出图那次的问题。
   */
  note?: string
}

/**
 * 令牌快照。键名与 `globals.css` 的 `:root` 同名，值必须**逐字相等**。
 * `chk-offline-export.mjs` 用这同一张表去比，改配色时漏改这里会红。
 */
export const OFFLINE_TOKENS = {
  '--paper': '#f4f8f9',
  '--page-paper': '#fbf7ef',
  '--page-paper-raised': '#fffdf7',
  '--ink-soft': '#1c1b22',
  '--ink-muted': '#6b6a74',
  '--accent': '#c2410c',
  '--accent-rgb': '194, 65, 12',
  '--dot': 'rgba(28, 28, 36, 0.18)',
  '--card-radius': '14px',
  '--font-serif': "Georgia, 'Songti SC', 'STSong', 'Noto Serif SC', 'SimSun', serif",
} as const

/** 一页 1024 宽（与阅读器同一档）。超过上限时降到这一档 */
export const OFFLINE_WIDTH = 1024
export const OFFLINE_FALLBACK_WIDTH = 768
/** "能当附件发出去"的那条线。超过就降档，并在尾页写明 */
export const OFFLINE_LIMIT_BYTES = 10 * 1024 * 1024

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch)
}

/** `style="background-image:url('…')"` 里那份 data URI。它只含 base64 字母表，不会带引号 */
function backgroundOf(dataUri: string | null): string {
  return dataUri ? ` style="background-image:url('${dataUri}')"` : ''
}

/**
 * 每一页的图只写一次：一条按页号命名的规则，两面（左半/右半）都挂着它。
 *
 * ★ 这不是省字节的小聪明，是这一层必须做的事：同一张图要出在**两片不同的叶**上
 *   （左半挂在 L(k−1) 的背面、右半挂在 L(k) 的正面），各烘一份 data URI 的话
 *   整本书的体积翻一倍——3 页的书实测 1.85 MB 里有约四成是同一张图的两份。
 *   写一次、挂两次，读的还是同一张图。
 *
 * ★★ 2026-12-08 从自定义属性（`.ob{--art-N:url(...)}` + `var()`）改成类规则 ——
 *   不是整理，是修一个**静默坏掉**的页面：Chromium 对**自定义属性值**有长度上限，
 *   超过就整条声明丢掉、也不报错。实测（`out/ui-audit` 那两支探针，headless
 *   Chrome 144）：
 *
 *   | 值长度 | 自定义属性 `--x` | 普通声明 `background-image` |
 *   | --- | --- | --- |
 *   | 1.4 MB base64 | 读得到 | 读得到 |
 *   | 2.8 MB base64 | **空字符串**（整条被丢） | 读得到 |
 *   | 4.3 MB base64 | **空字符串** | 读得到 |
 *
 *   而一张原尺寸 PNG 页图烘成 base64 恰好 4.3 MB —— 也就是"sharp 缩不动、回原图"
 *   那条兜底（见 `imageDataUri` 的 ★）一触发，那一页的插画在导出的文件里就是
 *   一片空白，页面上没有任何报错。类规则没有这个上限，兜底因此真的兜得住。
 *
 * 放在 `.ob` 旁边而不是 `:root`：`:root` 那一格是令牌快照，
 *   `chk-offline-export.mjs` 要拿它逐字与 `globals.css` 比，不该混进别的东西。
 */
function artRulesOf(book: OfflineBook): string {
  const lines = book.pages
    .filter((page) => page.image !== null && !page.missing)
    .map((page) => `.ob__art-${page.pageNo}{background-image:url('${page.image}')}`)
  return lines.join('\n')
}

/** 一叶：正面 + 背面。data URI 直接烘在 style 上，没有 `<img>`，不依赖加载顺序 */
function leafHtml(
  front: ReaderFace<OfflinePage>,
  back: ReaderFace<OfflinePage>,
  book: OfflineBook,
): string {
  return `<div class="ob__leaf">${faceHtml(front, 'front', book)}${faceHtml(back, 'back', book)}</div>`
}

function faceClass(side: 'front' | 'back'): string {
  return `ob__face ob__face--${side}`
}

function faceHtml(
  face: ReaderFace<OfflinePage>,
  side: 'front' | 'back',
  book: OfflineBook,
): string {
  if (face.kind === 'cover') {
    return (
      `<div class="${faceClass(side)}"${backgroundOf(book.cover)}>` +
      `<div class="ob__cover"><h1 class="ob__title">${escapeHtml(book.title)}</h1></div>` +
      `<p class="ob__hint">点右下角翻页</p>` +
      `</div>`
    )
  }
  if (face.kind === 'back') {
    const note = book.note ? `<p class="ob__back-note">${escapeHtml(book.note)}</p>` : ''
    return (
      `<div class="${faceClass(side)}">` +
      `<div class="ob__back"><p class="ob__back-line">读完啦</p>` +
      `<p class="ob__back-sub">每一页，都是同一个他。</p>${note}</div>` +
      `</div>`
    )
  }
  const { page, half } = face
  // 左半与右半是同一张图的两半：`background-size:200% 100%` + 各取一边
  const halfAttrs =
    half === 'left' ? ` role="img" aria-label="第 ${page.pageNo} 页的插画"` : ` aria-hidden="true"`
  const artHtml = page.missing
    ? half === 'left'
      ? `<div class="ob__missing"><span class="ob__missing-no">第 ${page.pageNo} 页</span><span>这一页没做出来</span></div>`
      : ''
    : `<div class="ob__half ob__art-${page.pageNo}" data-half="${half}"${halfAttrs}></div>`
  // 选择点那一页：问话与"这一本走的是哪一支"都写出来（单文件里没有按钮可点）
  const askHtml =
    half === 'left' && page.ask
      ? `<p class="ob__ask">「${escapeHtml(page.ask)}」</p>` +
        (book.branch ? `<p class="ob__picked">这一本走的是「${escapeHtml(book.branch)}」</p>` : '')
      : ''
  const textLines = page.body.map((line) => `<p>${escapeHtml(line)}</p>`)
  const textHtml =
    half === 'left' && (textLines.length > 0 || askHtml !== '')
      ? `<div class="ob__text">${textLines.join('')}${askHtml}</div>`
      : ''
  // 朗读那颗只出在左半：两半是同一页，右边再放一颗就是同一句话两个按钮
  const speakHtml =
    half === 'left' && page.audio
      ? `<button type="button" class="ob__speak" data-page="${page.pageNo}" aria-label="朗读第 ${page.pageNo} 页">▶</button>`
      : ''
  return `<div class="${faceClass(side)}">${artHtml}${textHtml}${speakHtml}</div>`
}

/**
 * 烘好的状态规则：每个整数 q 一整套。
 *
 * z-index 与角度都来自同一个 `flipState`（盘上唯一那套几何），所以这里
 * 没有一行是"另外推"的。两个端点（封面 / 封底）也在其中：q=0 时所有叶平放、
 * 只有封面那一面朝外；q=N 时全部翻完、封底朝外。
 */
function stateCss(leafCount: number): string {
  const lines: string[] = []
  for (let q = 0; q <= leafCount; q += 1) {
    const states = flipState(q, leafCount)
    // 书身的横向位移与阅读器同一个数：合着时向左收半页，翻开后居中，读完向右收
    const shift = q === 0 ? '25%' : q === leafCount ? '-25%' : '0%'
    lines.push(`.ob[data-q="${q}"] .ob__body{transform:translateX(calc(-1 * ${shift}))}`)
    states.forEach((state, leaf) => {
      lines.push(
        `.ob[data-q="${q}"] .ob__leaf:nth-child(${leaf + 1})` +
          `{transform:rotateY(${state.angle}deg);z-index:${state.zIndex}}`,
      )
    })
  }
  // 正在翻的那一叶要压过两摞（`flip.ts` 的 TURNING_Z 管连续量，这里管两套终态之间）。
  // 规则写在状态规则之后：同权重时后写的那条赢，这是 CSS 的优先级规则，不是巧合。
  for (let q = 0; q <= leafCount; q += 1) {
    if (q > 0) lines.push(`.ob[data-q="${q}"] .ob__leaf:nth-child(${q}){z-index:99}`)
    if (q < leafCount) lines.push(`.ob[data-q="${q}"] .ob__leaf:nth-child(${q + 1}){z-index:99}`)
  }
  return lines.join('\n')
}

function cssOf(book: OfflineBook): string {
  const t = OFFLINE_TOKENS
  const leafCount = leafCountOf(book.pages)
  return `
:root{
  --paper:${t['--paper']};--page-paper:${t['--page-paper']};
  --page-paper-raised:${t['--page-paper-raised']};
  --ink-soft:${t['--ink-soft']};--ink-muted:${t['--ink-muted']};
  --accent:${t['--accent']};--accent-rgb:${t['--accent-rgb']};
  --dot:${t['--dot']};--card-radius:${t['--card-radius']};
  --font-serif:${t['--font-serif']};
}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{
  min-height:100vh;background:var(--paper);color:var(--ink-soft);
  display:flex;align-items:center;justify-content:center;
  font-family:var(--font-serif);
  padding:24px 0 96px;
}
/*
 * ★ --stage-w 在 .ob 上、每页的图在 .ob__art-N 上，都不进 :root：
 *   :root 那一格是令牌快照，chk-offline-export.mjs 要拿它逐字与 globals.css 比；
 *   混进导出自己的布局量与资产，判据就会对着一堆"globals 里没有这一颗"报红。
 */
.ob{width:100%;display:flex;flex-direction:column;align-items:center;gap:18px;--stage-w:min(1120px,96vw,108vh)}
${artRulesOf(book)}
.ob__stage{
  position:relative;width:var(--stage-w);aspect-ratio:3/2;
  perspective:2400px;touch-action:pan-y;
}
.ob__body{
  position:absolute;inset:0;transform-style:preserve-3d;
  transition:transform .55s cubic-bezier(.25,.7,.3,1);
}
.ob__leaf{
  position:absolute;left:50%;top:0;width:50%;height:100%;
  transform-origin:left center;transform-style:preserve-3d;
  transition:transform .55s cubic-bezier(.25,.7,.3,1);
}
.ob__face{
  position:absolute;inset:0;overflow:hidden;backface-visibility:hidden;
  border-radius:2px;background-color:var(--page-paper);
  background-repeat:no-repeat;background-position:50% 50%;background-size:cover;
}
.ob__face--back{transform:rotateY(180deg)}
.ob__half{
  position:absolute;inset:0;background-repeat:no-repeat;
  background-position:50% 50%;background-size:cover;
}
.ob__half[data-half='left']{background-size:200% 100%;background-position:0 0}
.ob__half[data-half='right']{background-size:200% 100%;background-position:100% 0}
.ob__text{
  position:absolute;left:0;bottom:0;max-width:74%;
  padding:12% 8% 7% 9%;
  background:linear-gradient(to top,
    rgba(255,253,247,.94) 0%,rgba(255,253,247,.8) 46%,rgba(255,253,247,0) 100%);
}
.ob__text p{
  margin:0;font-family:var(--font-serif);
  font-size:clamp(13px,1.5vh,19px);line-height:1.7;color:var(--ink-soft);
}
/* 选择点那一页的两行补充：问话与"这一支叫什么"（.ob__text p 的权重更高，所以要带前缀） */
.ob__text .ob__ask{
  margin:.45em 0 0;font-size:clamp(12px,1.35vh,16px);line-height:1.55;color:var(--ink-muted);
}
.ob__text .ob__picked{
  margin:.3em 0 0;font-size:clamp(11px,1.2vh,14px);line-height:1.5;color:var(--accent);
}
.ob__missing{
  position:absolute;inset:12% 10% 34%;display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:8px;
  border:1px dashed var(--dot);border-radius:var(--card-radius);
  color:var(--ink-muted);font-size:14px;
}
.ob__missing-no{font-size:12px;letter-spacing:.08em}
.ob__cover,.ob__back{
  position:absolute;inset:0;display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:10px;padding:10%;
  text-align:center;
  background:linear-gradient(160deg,rgba(var(--accent-rgb),.08),rgba(30,22,12,.03));
}
.ob[data-cover='image'] .ob__cover{
  justify-content:flex-start;padding:9% 10%;
  background:linear-gradient(to bottom,
    rgba(255,253,247,.93) 0%,rgba(255,253,247,.66) 30%,rgba(255,253,247,0) 62%);
}
.ob__title{font-family:var(--font-serif);font-size:clamp(18px,2.6vh,30px);margin:0;line-height:1.4}
.ob__hint{
  position:absolute;left:0;right:0;bottom:4%;margin:0;text-align:center;
  font-size:12px;color:var(--ink-muted);
}
.ob[data-cover='image'] .ob__hint{color:var(--ink-soft)}
.ob__back-line{font-family:var(--font-serif);font-size:clamp(16px,2.2vh,24px);margin:0}
.ob__back-sub{margin:0;font-size:13px;color:var(--ink-muted)}
.ob__back-note{margin:8px 0 0;font-size:12px;color:var(--ink-muted);max-width:32ch}
.ob__speak{
  position:absolute;right:6%;bottom:5%;width:44px;height:44px;border-radius:50%;
  border:1px solid rgba(var(--accent-rgb),.35);background:rgba(255,253,247,.92);
  color:var(--accent);font-size:15px;line-height:1;cursor:pointer;
}
.ob__speak[data-on]{background:var(--accent);color:#fffdf7}
.ob__bar{
  display:flex;align-items:center;gap:18px;font-family:system-ui,sans-serif;
}
.ob__btn{
  width:44px;height:44px;border-radius:50%;border:1px solid var(--dot);
  background:var(--page-paper);color:var(--ink-soft);font-size:22px;line-height:1;
  cursor:pointer;
}
.ob__btn:disabled{opacity:.35;cursor:default}
.ob__readout{margin:0;min-width:5em;text-align:center;font-size:14px;color:var(--ink-muted)}
@media (max-width:640px){
  .ob{--stage-w:92vw}
  .ob__text{max-width:88%;padding:10% 6% 6% 7%}
  .ob__text p{font-size:12px;line-height:1.6}
}
@media (prefers-reduced-motion:reduce){
  .ob__body,.ob__leaf{transition:none}
}
/* ── 烘好的状态规则（由 lib/book/flip.ts 现算，改一个会同时改两处） ── */
${stateCss(leafCount)}
`.trim()
}

function scriptOf(book: OfflineBook): string {
  const voices = book.pages
    .filter((page) => page.audio !== null)
    .map((page) => `"${page.pageNo}":"${page.audio}"`)
    .join(',')
  const leafCount = leafCountOf(book.pages)
  // 声音那一段只在有录音时才有：一本没配音的书不该背一张空表
  return `(function(){
  var root=document.getElementById('ob'),n=${leafCount},q=0;
  var voice=document.getElementById('ob-voice');
  var readout=root.querySelector('.ob__readout');
  var prev=root.querySelector('[data-nav="-1"]'),next=root.querySelector('[data-nav="1"]');
  var VOICE={${voices}};
  function stop(){
    if(!voice)return;
    voice.pause();voice.removeAttribute('src');
    var on=root.querySelector('.ob__speak[data-on]');if(on)on.removeAttribute('data-on');
  }
  function set(d){
    q=Math.max(0,Math.min(n,d));root.setAttribute('data-q',String(q));
    readout.textContent=q===0?'封面':q===n?'封底':'第 '+q+' 页';
    prev.disabled=q===0;next.disabled=q===n;stop();
  }
  prev.addEventListener('click',function(){set(q-1)});
  next.addEventListener('click',function(){set(q+1)});
  document.addEventListener('keydown',function(e){
    if(e.key==='ArrowRight')set(q+1);
    if(e.key==='ArrowLeft')set(q-1);
  });
  var x0=null;
  root.addEventListener('touchstart',function(e){x0=e.touches[0]?e.touches[0].clientX:null},{passive:true});
  root.addEventListener('touchend',function(e){
    if(x0===null||!e.changedTouches[0])return;
    var dx=e.changedTouches[0].clientX-x0;x0=null;
    if(Math.abs(dx)<40)return;set(dx<0?q+1:q-1);
  },{passive:true});
  if(voice){
    root.addEventListener('click',function(e){
      var b=e.target.closest('.ob__speak');if(!b)return;
      if(b.hasAttribute('data-on')){stop();return}
      stop();voice.src=VOICE[b.getAttribute('data-page')];voice.play();
      b.setAttribute('data-on','');
    });
    voice.addEventListener('ended',stop);
  }
  ${book.pages.some((page) => page.audio !== null) ? '' : '// 这一本没有录音：朗读按钮不渲染，声音那一段只剩翻页'}
  set(0);
})();`
}

/** 一本书 → 那个 `.html`。纯字符串拼接，不碰磁盘 */
export function offlineBookHtml(book: OfflineBook): string {
  const pages = book.pages
  const faces = readerFaces(pages)
  const leafCount = leafCountOf(pages)
  const leaves: string[] = []
  for (let leaf = 0; leaf < leafCount; leaf += 1) {
    const front = faces[leaf * 2]
    const back = faces[leaf * 2 + 1]
    if (!front || !back) continue
    leaves.push(leafHtml(front, back, book))
  }
  const readout = readoutOf(0, pages).label
  const branch = book.branch ? ` · ${escapeHtml(book.branch)}` : ''
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(book.title)}${branch} · 小主角</title>
<style>
${cssOf(book)}
</style>
</head>
<body>
<main class="ob" id="ob" data-q="0" data-n="${leafCount}" data-cover="${book.cover ? 'image' : 'plain'}" aria-label="${escapeHtml(book.title)}">
<div class="ob__stage">
<div class="ob__body">
${leaves.join('\n')}
</div>
</div>
<div class="ob__bar">
<button type="button" class="ob__btn" data-nav="-1" aria-label="上一页">‹</button>
<p class="ob__readout" aria-live="polite">${readout}</p>
<button type="button" class="ob__btn" data-nav="1" aria-label="下一页">›</button>
</div>
</main>
<audio id="ob-voice" preload="none"></audio>
<script>
${scriptOf(book)}
</script>
</body>
</html>
`
}
