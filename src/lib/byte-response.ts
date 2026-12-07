/**
 * byte-response.ts —— 一段字节 → 一个认得 Range 的响应（资产出口与整本音频共用）
 *
 * 三条头各有一次学费，别拆开看：
 *
 * · `Content-Length`：不写它 Next 会走 `Transfer-Encoding: chunked`，浏览器连这一份
 *   多大都不知道——而 TTS 的 mp3 没有 Xing 头时，时长只有"读末尾"这一条路
 *   （`http-range.ts` 的文件头）。
 * · `Accept-Ranges`：告诉浏览器"可以来要某一段"。
 * · `Cache-Control`：`private` 不是保守，是这条 URL 的语义——访问要登录，
 *   而地址里不带用户。`public` 会让浏览器之外的共享缓存（CDN、反向代理）
 *   把甲的那一页发给乙。内容寻址的文件名（`ref.<指纹>.png`）可以长缓存，
 *   但只能留在"这一位用户"的缓存里；不带指纹的（清单、日志、整本音频）
 *   一律 `no-store`，那些会在同一路径上被改写。
 *
 * 2026-10-18 之前在 `/api/assets` 里，整本音频那条路由是第二个消费者
 *   （`/api/books/<id>/audiobook`）。抄一份过去就是两份会漂的 Range 语义，
 *   而漂了以后的症状是"一个播放器能拖、另一个不能"——所以搬到这里共用。
 */

import { parseRange } from './http-range.ts'

/** 扩展名 → Content-Type。★ 音频那几档是补的：漏了 mp3 会以 `application/octet-stream` 发出去 */
export function contentTypeOf(name: string): string {
  const ext = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : ''
  return ext === 'png'
    ? 'image/png'
    : ext === 'webp'
      ? 'image/webp'
      : ext === 'jpg' || ext === 'jpeg'
        ? 'image/jpeg'
        : ext === 'json'
          ? 'application/json; charset=utf-8'
          : ext === 'jsonl' || ext === 'txt'
            ? 'text/plain; charset=utf-8'
            : // ★ 音频这几档是补的：漏了它，朗读音频会以 `application/octet-stream`
              // 发出去，浏览器认不认全靠猜。顺带记一条同源的教训：百炼回的 content-type
              // 是 `audio/mpeg`（不含 "mp3" 三个字符），`stores.ts` 的 extensionOf
              // 在那里踩过一次。
              ext === 'mp3'
              ? 'audio/mpeg'
              : ext === 'm4a'
                ? 'audio/mp4'
                : ext === 'wav'
                  ? 'audio/wav'
                  : 'application/octet-stream'
}

/**
 * 200 / 206 / 416 三选一，`Range` 解析交给 `parseRange`。
 *
 * `extra`：额外要回的头（目前只有整本音频那条路由的 `Content-Disposition`）。
 *   只挂在 200/206 上：416 那份没有内容，挂一个"下载成某某文件名"是假话。
 */
export function byteResponse(
  bytes: Uint8Array,
  contentType: string,
  cacheable: boolean,
  rangeHeader: string | null,
  extra?: Readonly<Record<string, string>>,
): Response {
  const cache = cacheable ? 'private, max-age=31536000, immutable' : 'no-store'
  const size = bytes.byteLength
  const wanted = parseRange(rangeHeader, size)

  // 要不到那一段：416 + `bytes */size`，让浏览器知道这一份有多大
  if (wanted === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: {
        'Content-Range': `bytes */${size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': cache,
      },
    })
  }

  // 交出 ArrayBuffer 而不是 Uint8Array 视图：BodyInit 收 ArrayBuffer，
  // 而 Uint8Array<ArrayBufferLike> 在新版 TS 的 lib 里不再被接受
  const bodyOf = (part: Uint8Array): ArrayBuffer =>
    part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength) as ArrayBuffer

  if (wanted === null) {
    return new Response(bodyOf(bytes), {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(size),
        'Accept-Ranges': 'bytes',
        'Cache-Control': cache,
        ...extra,
      },
    })
  }

  const slice = bytes.subarray(wanted.start, wanted.end + 1)
  return new Response(bodyOf(slice), {
    status: 206,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(slice.byteLength),
      'Content-Range': `bytes ${wanted.start}-${wanted.end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': cache,
      ...extra,
    },
  })
}

/**
 * 中文文件名 → `Content-Disposition` 的值（RFC 6266 / 5987）。
 *
 * 两条都给：一条 ASCII 回退（老客户端只认 `filename=`），一条 `filename*`
 *   （UTF-8 百分号编码）。★ 编码要自己补三个字符：`encodeURIComponent` 不转
 *   `'`、`(`、`)`、`*`，而 `'` 是 ext-value 的分隔符，留着它整条头就废了。
 */
export function contentDispositionOf(name: string, fallback = 'audiobook.mp3'): string {
  const clean = name.replace(/[\\/\r\n"]/g, '').trim() || fallback
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_') || fallback
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}
