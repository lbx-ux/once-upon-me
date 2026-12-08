/**
 * offline-export.test.ts —— 锁住"发出去的那一本"的几条硬性质
 *
 * 这一组测的不是"好不好看"，是四件坏了以后没人会发现的事：
 *
 * 1. **叶数 = 页数 + 1，面序照 `readerFaces`**：少一叶就翻不到封底，
 *    左右对调就是中缝接不上——而这两件事在浏览器里只是"图有点怪"。
 * 2. **几何是从 `flip.ts` 烘出来的，不是另写的一套**：这里对每一个整数 q
 *    逐叶比 `flipState(q, leafCount)` 的角度与 z-index。哪天有人"顺手调一下导出的
 *    动画"，它会红——症状本来会是"网页里翻得对、发出去的那本翻页顺序不对"。
 * 3. **产物里没有外部地址**：图、音、样式、脚本全内联。`chk-offline-export.mjs`
 *    量的也是这一条，但那一支要起 dev server + Chrome；单测这一条在改代码时就红。
 * 4. **令牌快照与 `globals.css` 逐字相等**：单文件引不了 `globals.css`，
 *    所以颜色是烘进去的字面量——快照会漂，这几条断言是它的钉子。
 *    （`chk-offline-export.mjs` 比的是**产物**里那一份，这里比的是源码里这份常量；
 *    两者各管一头：这里管"改配色时忘了改快照"，那里管"忘了重导一次"。）
 */

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { flipState } from './flip.ts'
import {
  offlineBookHtml,
  OFFLINE_FALLBACK_WIDTH,
  OFFLINE_LIMIT_BYTES,
  OFFLINE_TOKENS,
  OFFLINE_WIDTH,
  type OfflineBook,
  type OfflinePage,
} from './offline-export.ts'

function page(pageNo: number, extra: Partial<OfflinePage> = {}): OfflinePage {
  return {
    pageNo,
    body: [`第 ${pageNo} 页的正文。`],
    image: `data:image/webp;base64,IMG${pageNo}`,
    audio: `data:audio/mpeg;base64,SND${pageNo}`,
    missing: false,
    ...extra,
  }
}

function bookOf(pages: OfflinePage[], extra: Partial<OfflineBook> = {}): OfflineBook {
  return {
    title: '小雨的第一天',
    branch: null,
    cover: 'data:image/webp;base64,COVER',
    pages,
    ...extra,
  }
}

/** 产物里数出现次数（`split` 比正则好读） */
function countOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1
}

describe('叶与面：页数 + 1，面序照 readerFaces', () => {
  it('3 页 → 4 叶；第一叶正面是封面，最后一叶背面是封底', () => {
    const html = offlineBookHtml(bookOf([page(1), page(2), page(3)]))
    expect(countOf(html, 'class="ob__leaf"')).toBe(4)
    expect(countOf(html, 'class="ob__cover"')).toBe(1)
    expect(countOf(html, 'class="ob__back"')).toBe(1)
  })

  it('读数是"封面"，`data-n` 是叶数、`data-q` 从 0 起', () => {
    const html = offlineBookHtml(bookOf([page(1), page(2), page(3)]))
    expect(html).toContain('data-q="0"')
    expect(html).toContain('data-n="4"')
    expect(html).toMatch(/class="ob__readout"[^>]*>封面</)
  })

  it('没有封面时照实说没有：`data-cover="plain"`，不拿第一页冒充', () => {
    const html = offlineBookHtml(bookOf([page(1)], { cover: null }))
    expect(html).toContain('data-cover="plain"')
    expect(countOf(html, 'COVER')).toBe(0)
  })

  it('某一页没做出来时留一块诚实的空，而不是一张碎图', () => {
    const html = offlineBookHtml(bookOf([page(1, { image: null, missing: true, audio: null })]))
    expect(html).toContain('这一页没做出来')
    expect(countOf(html, 'data:image/')).toBe(1) // 只剩封面那张
  })
})

describe('几何：每个整数 q 一整套，角度与 z-index 都来自 flip.ts', () => {
  it('每一叶在每一个 q 上的 rotateY 与 z-index 都与 flipState 相同', () => {
    const pages = [page(1), page(2), page(3)]
    const html = offlineBookHtml(bookOf(pages))
    const leafCount = pages.length + 1
    for (let q = 0; q <= leafCount; q += 1) {
      const states = flipState(q, leafCount)
      states.forEach((state, leaf) => {
        const rule = `.ob[data-q="${q}"] .ob__leaf:nth-child(${leaf + 1}){transform:rotateY(${state.angle}deg);z-index:${state.zIndex}}`
        expect(html).toContain(rule)
      })
    }
  })

  it('合着时收半页、翻开后居中、读完再收——三种位移与阅读器同一条', () => {
    const pages = [page(1), page(2)]
    const html = offlineBookHtml(bookOf(pages))
    const n = pages.length + 1
    expect(html).toContain('.ob[data-q="0"] .ob__body{transform:translateX(calc(-1 * 25%))}')
    expect(html).toContain(`.ob[data-q="${n}"] .ob__body{transform:translateX(calc(-1 * -25%))}`)
    expect(html).toContain('.ob[data-q="1"] .ob__body{transform:translateX(calc(-1 * 0%))}')
  })

  it('正在翻的那一叶压过两摞，而这条规则写在状态规则之后（同权重时后写的那条赢）', () => {
    const html = offlineBookHtml(bookOf([page(1)]))
    const n = 2
    const mark = `.ob[data-q="${n}"] .ob__leaf:nth-child(${n}){z-index:99}`
    expect(html).toContain(mark)
    expect(html.indexOf(mark)).toBeGreaterThan(
      html.indexOf(`.ob[data-q="${n}"] .ob__leaf:nth-child(1)`),
    )
  })

  it('reduced-motion 下给的是静止终态（没有 transition），不是"不播"', () => {
    const html = offlineBookHtml(bookOf([page(1)]))
    expect(html).toMatch(
      /@media \(prefers-reduced-motion:reduce\)\{[^}]*\.ob__leaf\{transition:none\}/,
    )
  })
})

describe('资产：图与音都在文件里，一个外部地址都没有', () => {
  it('每页的图与音各出现一次，声音表按页号对上', () => {
    const html = offlineBookHtml(bookOf([page(1), page(2)]))
    expect(html).toContain('IMG1')
    expect(html).toContain('IMG2')
    expect(html).toContain('"1":"data:audio/mpeg;base64,SND1"')
    expect(html).toContain('"2":"data:audio/mpeg;base64,SND2"')
  })

  /* ★ 2026-12-08：同一张图要出在**两片不同的叶**上（左半挂 L(k−1) 的背面，
   *   右半挂 L(k) 的正面）。各烘一份 data URI 的话整本书翻一倍——3 页的书
   *   实测 1,935,470 字节里有约四成是同一张图的第二份。所以写一次、挂两次。
   * ★ 这里数的是 class 而不是 `var(--art-N)`：2026-12-08 起图走类规则，
   *   因为自定义属性值超过约 2 MB 会被 Chromium 静默丢掉（见 offline-export.ts 的 ★★）。 */
  it('同一张页图只写一份 data URI，两片叶都挂着它', () => {
    const html = offlineBookHtml(bookOf([page(1), page(2)]))
    expect(countOf(html, 'data:image/webp;base64,IMG1')).toBe(1)
    expect(countOf(html, 'data:image/webp;base64,IMG2')).toBe(1)
    // 左半与右半各一次
    expect(countOf(html, 'class="ob__half ob__art-1"')).toBe(2)
    expect(countOf(html, 'class="ob__half ob__art-2"')).toBe(2)
  })

  it('★ 页图不进自定义属性：那一格有长度上限，超了会静默丢掉整条声明', () => {
    const html = offlineBookHtml(bookOf([page(1)]))
    expect(html).not.toContain('--art-')
  })

  it('★ :root 里只有令牌快照：布局量与资产不许混进去', () => {
    const html = offlineBookHtml(bookOf([page(1)]))
    const root = html.slice(html.indexOf(':root{'), html.indexOf('}', html.indexOf(':root{')))
    expect(root).not.toContain('--stage-w')
    expect(root).not.toContain('ob__art-')
    expect(html).toContain('--stage-w:min(1120px,96vw,108vh)')
  })

  it('没有录音的书不背一张空表：没有朗读钮，也没有 VOICE 条目', () => {
    const html = offlineBookHtml(bookOf([page(1, { audio: null }), page(2, { audio: null })]))
    // ★ 数 class 而不是裸 `ob__speak`：样式表里那颗圆钮的画法一直都在，它不是"这一页有朗读"的证据
    expect(countOf(html, 'class="ob__speak"')).toBe(0)
    expect(html).not.toMatch(/VOICE=\{[^}]*:/)
  })

  it('没有外链样式、没有 fetch、没有绝对地址', () => {
    const html = offlineBookHtml(bookOf([page(1)]))
    expect(html).not.toMatch(/https?:\/\//)
    expect(html).not.toMatch(/fetch\s*\(/)
    expect(html).not.toMatch(/<link\b/i)
    // `url(` 只许出现在 data: 上（引号可有可无，与 `chk-offline-export.mjs` 同一个写法）
    for (const match of html.matchAll(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/g)) {
      expect(match[2]).toMatch(/^data:/)
    }
  })

  it('上限与两档宽度是写在这里的三个常量（路由与判据脚本都读它们）', () => {
    expect(OFFLINE_LIMIT_BYTES).toBe(10 * 1024 * 1024)
    expect(OFFLINE_WIDTH).toBe(1024)
    expect(OFFLINE_FALLBACK_WIDTH).toBe(768)
  })
})

describe('文字：转义，以及那几行走在页面上的话', () => {
  it('书名里的尖括号与引号被转义，正文也是', () => {
    const html = offlineBookHtml(
      bookOf([page(1, { body: ['<b>粗</b> & "引号"'] })], {
        title: '<script>alert(1)</script>',
      }),
    )
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;b&gt;粗&lt;/b&gt; &amp; &quot;引号&quot;')
  })

  it('共读版那一支的名字进标题（下载下来的人要认得出这是哪一个结尾）', () => {
    const html = offlineBookHtml(bookOf([page(1)], { branch: '去彩虹桥' }))
    expect(html).toContain('<title>小雨的第一天 · 去彩虹桥 · 小主角</title>')
  })

  it('降档说明只出现在封底（不在封面抢眼，也不丢）', () => {
    const html = offlineBookHtml(bookOf([page(1)], { note: '图降到了 768 宽。' }))
    expect(html).toContain('class="ob__back-note">图降到了 768 宽。')
    expect(countOf(html, '图降到了 768 宽。')).toBe(1)
  })

  /* ★ 选择点（2026-12-08）：一支一个文件，于是那一页要自己说出"选了哪一支" */
  it('选择点那一页把问话与答案都写出来（单文件里没有按钮可点）', () => {
    const html = offlineBookHtml(
      bookOf([page(1), page(2, { ask: '该往哪边走？' })], { branch: '去彩虹桥' }),
    )
    expect(html).toContain('<p class="ob__ask">「该往哪边走？」</p>')
    expect(html).toContain('<p class="ob__picked">这一本走的是「去彩虹桥」</p>')
    // 只出一次：两半是同一页，右边再写一遍就是同一句话两遍
    expect(countOf(html, '该往哪边走？')).toBe(1)
  })

  it('没有支的名字时只写问话，不编一个答案出来', () => {
    const html = offlineBookHtml(bookOf([page(1, { ask: '该往哪边走？' })]))
    expect(html).toContain('该往哪边走？')
    expect(html).not.toContain('这一本走的是')
  })

  it('问话也被转义（它来自盘上的 JSON，不是我们写的常量）', () => {
    const html = offlineBookHtml(bookOf([page(1, { ask: '<img onerror=1>' })]))
    expect(html).not.toContain('<img onerror=1>')
    expect(html).toContain('&lt;img onerror=1&gt;')
  })

  it('封面那句「点右下角翻页」只有一个来源：两种封面共用同一句，靠样式区分深浅', () => {
    expect(offlineBookHtml(bookOf([page(1)]))).toContain('点右下角翻页')
    expect(offlineBookHtml(bookOf([page(1)], { cover: null }))).toContain('点右下角翻页')
  })
})

describe('令牌快照与 globals.css 的 :root 逐字相等', () => {
  it(`每一颗 ${Object.keys(OFFLINE_TOKENS).length} 都与真值相同`, async () => {
    const css = await readFile(resolve(process.cwd(), 'src/app/globals.css'), 'utf8')
    const truth = new Map<string, string>()
    for (const match of css.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
      if (!truth.has(match[1])) truth.set(match[1], match[2].trim().replace(/\s+/g, ' '))
    }
    for (const [name, value] of Object.entries(OFFLINE_TOKENS)) {
      expect(truth.get(name), `${name} 在 globals.css 里找不到`).toBeDefined()
      expect(truth.get(name), `${name} 与 globals.css 不一致`).toBe(value)
    }
  })
})
