/**
 * make-booklist-wall-covers.mts —— 书单墙那一格的封面：出 768 宽的那一份
 *
 * ```bash
 * # 出全部 12 本（缺的补上，已有的重出一遍——它是派生物，重出一次不心疼）
 * node scripts/make-booklist-wall-covers.mts
 *
 * # 只看预算，不写盘（闸门那一档）
 * node scripts/make-booklist-wall-covers.mts --check
 * ```
 *
 * ## 为什么要有这一支
 *
 * 墙上一格的显示宽度是 212–277 CSS px（`booklist-wall.css` 的
 * `grid-template-columns: repeat(auto-fill, minmax(212px, 1fr))`，栏宽 1180），
 * 而 `cover.webp` 是 1024 宽——**2 倍屏只要 554，它给了 1024**。
 * `/booklist` 冷启动实测 3,477 KB，其中 3,232 KB 是 12 张封面：
 * 一张封面 130–150 KB，十二张就是 1.5 MB，而真正画进眼睛里的像素不到四分之一。
 *
 * 768 这一档是量出来的，不是拍的：**所有断点下都 ≥ 2 倍屏**
 * - 桌面 1180 栏宽 4 列 → 277 px ⇒ 2 倍 554 ≤ 768
 * - 桌面 1180 栏宽 5 列 → 217 px ⇒ 2 倍 434 ≤ 768
 * - 手机 390 单列     → 350 px ⇒ 2 倍 700 ≤ 768
 * 所以一份文件够用，不需要 `image-set()`：多给一份只会多一条要维护的路径。
 *
 * ## 谁用它，谁还留着 1024
 *
 * 墙（`listBooklist()`）用 768 这一份；阅读器（`readBooklistAssets()` 的 `cover`）
 * 仍用 1024 —— 那一页的封面铺满一屏，是给人看的正文，不是缩略图。
 * 两个消费者、两个尺寸，落在 `booklist-assets.ts` 一处判断。
 *
 * ## 为什么是脚本、不是运行期 `?w=`
 *
 * 与 `scripts/webp-siblings.mts` 同一条理由：`public/` 下的静态文件走不到
 * `/api/assets?w=`（Next 直接发盘上的字节，查询字符串它看不懂，挂上去会**静悄悄回原图**）。
 * 所以派生图在**导出时**就落盘，运行期只认"这个文件名在不在"。
 *
 * ★ 质量与 `thumbs.ts` 的 `THUMB_QUALITY` 同档（78）：两条路出的图不该看起来不一样。
 */

import { readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import sharp from 'sharp'

import { THUMB_QUALITY } from '../src/lib/thumbs.ts'

/** 墙那一档的宽度。理由见文件头那三条断点 */
const WALL_WIDTH = 768

/**
 * 单张预算。
 *
 * ★ 别拍一个"看起来体面"的数：这一档最初写的是 80 KB（`thumbs.ts` 表里 768 那行
 *   的实测值），而 12 张里 9 张过不去——那 73 KB 是**角色卡**（裁切过的单人像，
 *   大片纯色），而这 12 张是满幅水彩插画，细节密度不是一个量级。
 *   **有下限的指标配一个做不到的门槛，等于没有门槛**（`w1-bakeout-measurement-discipline`
 *   第五个实例）。所以按实测重标：最大 120 KB（dino），取 128 KB 留一点余量。
 *   它拦的是"编码设置被换掉"那一类回归——balloon 2026-10-21 那次是 1,713 KB，
 *   任何一档都会当场红。
 */
const WALL_BUDGET = 128 * 1024

const BOOKLIST_DIR = 'public/booklist'
const SOURCE = 'cover.webp'
const TARGET = `cover-${WALL_WIDTH}.webp`

const check = process.argv.includes('--check')

const keys = (await readdir(BOOKLIST_DIR, { withFileTypes: true }))
  .filter((item) => item.isDirectory())
  .map((item) => item.name)
  .sort()

console.log(`墙封面 ${WALL_WIDTH}px  q=${THUMB_QUALITY}  单张预算 ${WALL_BUDGET / 1024}KB`)
console.log(
  `${keys.length} 本  源=${BOOKLIST_DIR}/*/${SOURCE}${check ? '  （--check：不写盘）' : ''}\n`,
)

let srcTotal = 0
let outTotal = 0
const over = []
const missing = []

for (const key of keys) {
  const src = join(BOOKLIST_DIR, key, SOURCE)
  const dst = join(BOOKLIST_DIR, key, TARGET)
  try {
    await stat(src)
  } catch {
    missing.push(key)
    console.log(`  ${key.padEnd(8)} ——  没有 ${SOURCE}（还没出图，跳过）`)
    continue
  }

  const srcBytes = (await stat(src)).size
  srcTotal += srcBytes

  let outBytes
  let size
  if (check) {
    try {
      outBytes = (await stat(dst)).size
      const meta = await sharp(dst).metadata()
      size = `${meta.width}x${meta.height}`
    } catch {
      console.log(`  ${key.padEnd(8)} 缺 ${TARGET}——跑一次不带 --check 的`)
      over.push(key)
      continue
    }
  } else {
    // `withoutEnlargement`：源比档位还窄时按原样出（与 thumbs.ts / make-webp.py 同一条纪律）
    const blob = await sharp(src)
      .resize({ width: WALL_WIDTH, withoutEnlargement: true })
      // `effort: 6`：libwebp 压得最狠的那一档，与 `make-webp.py` 的 `method=6` 同一个旋钮。
      // ★ 2026-12-08 实测过省它的代价：不写 effort（=4），12 张合计 1.03 MB；
      //   写 6，0.97 MB——慢几秒换 6%，这里仍然值，因为它是构建期的一次性成本。
      .webp({ quality: THUMB_QUALITY, effort: 6 })
      .toBuffer()
    await writeFile(dst, blob)
    outBytes = blob.length
    const meta = await sharp(blob).metadata()
    size = `${meta.width}x${meta.height}`
  }

  outTotal += outBytes
  const flag = outBytes > WALL_BUDGET ? '  ← 超标' : ''
  if (outBytes > WALL_BUDGET) over.push(key)
  console.log(
    `  ${key.padEnd(8)} ${size.padEnd(10)} ` +
      `${(srcBytes / 1024).toFixed(0).padStart(4)} KB → ${(outBytes / 1024).toFixed(0).padStart(3)} KB` +
      `  （${(srcBytes / outBytes).toFixed(1)}×）${flag}`,
  )
}

console.log(
  `\n合计 ${(srcTotal / 1024 / 1024).toFixed(2)} MB → ${(outTotal / 1024 / 1024).toFixed(2)} MB` +
    `（省 ${((1 - outTotal / srcTotal) * 100).toFixed(0)}%，12 张墙封面）`,
)
if (missing.length > 0) console.log(`没出图的本：${missing.join('、')}`)
if (over.length > 0) {
  console.error(`\n✗ 超预算：${over.join('、')}`)
  process.exit(1)
}
