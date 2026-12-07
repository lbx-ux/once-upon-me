/**
 * mp3.ts —— 逐帧读懂一段 mp3，再只把音频帧拼起来
 *
 * 为什么要自己走一遍帧：一本书的朗读是一页一个文件，"整本听"要的是**一段**。
 * 拼接本身只是字节相加，难的是那两件不做就会坏掉的事：
 *
 * 1. 每一段前面可能挂着 ID3v2（百炼回的 TTS 产物就带，实测 81 字节 + 10 字节头，
 *    见 `mp3.test.ts`），末尾可能挂着 ID3v1。把这些标签原样拼进去，
 *    后面那几段的标签就落在音频流中间——解码器有的跳过、有的当噪声放出来，
 *    而"多一声咔哒"这种毛病没人会去查到标签头上去。
 * 2. 采样率 / 版本 / 层必须一致。不一致的两段拼起来，后一段的播放速度就变了
 *    （听感是"忽然变快变尖"），而文件头只描述第一段，播放器拦不住也报不出来。
 *    所以拼接之前要逐段核对，不一致就**拒绝并说清是哪一段**——这个模块
 *    不知道"第几段"对应哪一页，那件事由调用方（`audiobook.ts`）换算成人话。
 *
 * 时长为什么也要自己算：这些 TTS 产物**一个 Xing/Info 头都没有**
 *   （`.scratch/w3-shared-reading/issues/09-audio-range.md` 那份实测里 16 个全没有）。
 *   拼完之后浏览器只能按"文件大小 ÷ 比特率"估，CBR 时它准，VBR 时它不准。
 *   所以这里把帧数与时长算出来，让上层至少能把它交出去（下载的文件名、
 *   管理页的读数），而不是只能相信一个估出来的数。
 *
 * ★ 帧表的两个坑，`mp3-dur.py` 那一版踩过其中一个：
 *   · 每帧采样数随版本变：MPEG1 L3 是 1152，MPEG2/MPEG2.5 L3 是 576。写成固定
 *     1152 会让时长翻倍。
 *   · 采样率表**随版本分三张**，MPEG2 的 L3 是 22050/24000/16000，
 *     MPEG2.5 才是 11025/12000/8000。把这两张并成一张的症状与上一条一模一样
 *     （这一半的错正好抵掉那一半，时长看着对，帧数与采样率却都是错的）。
 *     实测那 9 段演示朗读是 MPEG2 L3 / 24000 Hz / 160 kbps / 单声道，
 *     头两段字节 `ff f3 e4 c4`（`mp3.test.ts` 把这一组读数钉住了）。
 *
 * 纯函数：没有磁盘、没有 React。Node 脚本与请求处理都用同一份。
 */

/* ═══════════════════════ 帧头 ═══════════════════════ */

export type Mp3Version = 1 | 2 | 2.5
export type Mp3Layer = 1 | 2 | 3

/** 一张能拼的音频流长什么样。★ 拼接的兼容判据就是这里前四样全等 */
export type Mp3Format = {
  version: Mp3Version
  layer: Mp3Layer
  sampleRate: number
  samplesPerFrame: number
}

export type Mp3FrameHeader = {
  format: Mp3Format
  /** kbps */
  bitrate: number
  /** 这一帧占多少字节（含填充位） */
  frameLength: number
  /** 1 = 单声道 */
  channels: number
}

/**
 * 比特率表，单位 kbps。键是「版本 + 层」，**MPEG2 与 MPEG2.5 共用同一张**
 * （ISO 11172-3 / 13818-3 的表格就是这样排的）。
 * 下标 0 是"自由格式"、15 是非法——两个都当"这一帧读不出来"。
 */
const BITRATES: Readonly<Record<string, readonly number[]>> = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}

/** 采样率表，按版本三张。★ 见文件头第二个坑：MPEG2 与 MPEG2.5 不是同一张 */
const SAMPLE_RATES: Readonly<Record<string, readonly number[]>> = {
  '1': [44100, 48000, 32000],
  '2': [22050, 24000, 16000],
  '2.5': [11025, 12000, 8000],
}

/** 每帧采样数。层 1 恒 384；层 2 恒 1152；层 3 只有 MPEG1 是 1152，MPEG2/2.5 是 576 */
function samplesPerFrameOf(version: Mp3Version, layer: Mp3Layer): number {
  if (layer === 1) return 384
  if (layer === 2) return 1152
  return version === 1 ? 1152 : 576
}

/** 版本位的两种写法：表用 `1` / `2` / `2.5`，帧头用 3 / 2 / 0 */
function versionOf(bits: number): Mp3Version | null {
  return bits === 3 ? 1 : bits === 2 ? 2 : bits === 0 ? 2.5 : null
}

/** 层位：3 → L1、2 → L2、1 → L3、0 → 保留 */
function layerOf(bits: number): Mp3Layer | null {
  return bits === 3 ? 1 : bits === 2 ? 2 : bits === 1 ? 3 : null
}

function bitrateTableKey(version: Mp3Version, layer: Mp3Layer): string {
  return `${version === 1 ? 1 : 2}-${layer}`
}

/**
 * 从一个偏移读 4 字节帧头。读不出来（不是同步字、保留位、自由/非法比特率）就回 `null`。
 * `offset + 4 > bytes.length` 也回 `null`——半截帧不算一帧。
 */
export function parseMp3FrameHeader(bytes: Uint8Array, offset: number): Mp3FrameHeader | null {
  if (offset < 0 || offset + 4 > bytes.length) return null
  const b0 = bytes[offset] ?? 0
  const b1 = bytes[offset + 1] ?? 0
  const b2 = bytes[offset + 2] ?? 0
  const b3 = bytes[offset + 3] ?? 0
  // 11 位同步字：第一字节全 1，第二字节高 3 位全 1
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null
  const version = versionOf((b1 >> 3) & 0x03)
  const layer = layerOf((b1 >> 1) & 0x03)
  if (version === null || layer === null) return null
  const bitrate = BITRATES[bitrateTableKey(version, layer)]?.[(b2 >> 4) & 0x0f] ?? 0
  const sampleRate = SAMPLE_RATES[String(version)]?.[(b2 >> 2) & 0x03] ?? 0
  if (bitrate === 0 || sampleRate === 0) return null
  const padding = (b2 >> 1) & 0x01
  const samplesPerFrame = samplesPerFrameOf(version, layer)
  // 层 1 的槽是 4 字节（12 个槽 × 4）；层 2/3 的公式就是"每帧的字节数"。两者都向下取整
  const frameLength =
    layer === 1
      ? (Math.floor((12 * bitrate * 1000) / sampleRate) + padding) * 4
      : Math.floor((samplesPerFrame / 8) * ((bitrate * 1000) / sampleRate)) + padding
  return {
    format: { version, layer, sampleRate, samplesPerFrame },
    bitrate,
    frameLength,
    channels: ((b3 >> 6) & 0x03) === 3 ? 1 : 2,
  }
}

/* ═══════════════════════ 整段 ═══════════════════════ */

/**
 * 一段音频流读出来的样子。
 *
 * `start` / `end` 是**帧区**在传入那一份字节里的下标（`[start, end)`）：
 * 前面剥掉 ID3v2、后面停在一帧的末尾。拼接只搬这一段。
 */
export type Mp3Inspection = {
  format: Mp3Format
  start: number
  end: number
  frames: number
  bitrate: number
  /**
   * 每一帧的比特率/采样率/版本/层都一样。
   * ★ 拼完之后文件没有 Xing 头，浏览器按"大小 ÷ 第一个 4 字节头里的比特率"估时长，
   *   所以这一条为真时时长显示是准的；为假时它会偏，文件本身照样能播。
   */
  constantBitrate: boolean
  /** 帧数 × 每帧采样 / 采样率。★ 数出来的，不是估的 */
  durationSeconds: number
  /** 第一帧里 Xing/Info 表声明的帧数。没有那个表就是 `null` */
  declaredFrames: number | null
}

/** ID3v2 头是 `ID3` + 2 版本字节 + 1 标志 + 4 字节 syncsafe 长度（不含这 10 字节本身） */
function id3v2End(bytes: Uint8Array): number {
  if (bytes.length < 10) return 0
  if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return 0 // 'ID3'
  const size =
    ((bytes[6] ?? 0) & 0x7f) * 0x200000 +
    ((bytes[7] ?? 0) & 0x7f) * 0x4000 +
    ((bytes[8] ?? 0) & 0x7f) * 0x80 +
    ((bytes[9] ?? 0) & 0x7f)
  const end = 10 + size
  // 头部说了一个比文件还长的长度：坏文件。当作没有标签，从头扫
  return end <= bytes.length ? end : 0
}

/**
 * 读一段 mp3：剥掉 ID3v2、逐帧走到最后、把帧区与格式交出来。
 * 一帧都读不出来就回 `null`（比如传进来的是一张图）。
 */
export function inspectMp3(bytes: Uint8Array): Mp3Inspection | null {
  let i = id3v2End(bytes)
  let start = -1
  let end = -1
  let frames = 0
  let first: Mp3FrameHeader | null = null
  let constantBitrate = true
  let declaredFrames: number | null = null

  while (i + 4 <= bytes.length) {
    const header = parseMp3FrameHeader(bytes, i)
    if (!header) {
      // 同步字对不上：往后找一格。★ 帧长算对了的话这一支只在"标签/垃圾字节"上走到，
      //   而它也保证一帧坏掉不会把整段判死（照实说"少了几帧"比"读不出来"有用）
      i += 1
      continue
    }
    if (frames === 0) {
      first = header
      start = i
      declaredFrames = xingFramesOf(bytes, i)
    } else if (
      header.bitrate !== first?.bitrate ||
      header.format.sampleRate !== first?.format.sampleRate ||
      header.format.version !== first?.format.version ||
      header.format.layer !== first?.format.layer
    ) {
      constantBitrate = false
    }
    frames += 1
    // 帧长至少 4 字节（坏文件里可能出现 0，加 1 会原地打转）
    i += Math.max(header.frameLength, 4)
    end = Math.min(i, bytes.length)
  }

  if (!first || start < 0 || frames === 0) return null
  const durationSeconds = (frames * first.format.samplesPerFrame) / first.format.sampleRate
  return {
    format: first.format,
    start,
    end,
    frames,
    bitrate: first.bitrate,
    constantBitrate,
    durationSeconds,
    declaredFrames,
  }
}

/**
 * 第一帧里那张 Xing/Info 表说了多少帧（没有就是 `null`）。
 *
 * 表在帧头之后最多两百来字节内（层 3 的 side info 之后）。找不到、或者 flags
 * 第一位没置（说明表里没写帧数）都回 `null`——"声明了 0 帧"与"没声明"是两件事，
 * 而这里只回答后者。
 */
function xingFramesOf(bytes: Uint8Array, frameStart: number): number | null {
  const from = frameStart + 4
  const to = Math.min(bytes.length, from + 200)
  for (let at = from; at + 8 <= to; at += 1) {
    const isXing =
      bytes[at] === 0x58 &&
      bytes[at + 1] === 0x69 &&
      bytes[at + 2] === 0x6e &&
      bytes[at + 3] === 0x67
    const isInfo =
      bytes[at] === 0x49 &&
      bytes[at + 1] === 0x6e &&
      bytes[at + 2] === 0x66 &&
      bytes[at + 3] === 0x6f
    if (!isXing && !isInfo) continue
    const flags =
      ((bytes[at + 4] ?? 0) << 24) |
      ((bytes[at + 5] ?? 0) << 16) |
      ((bytes[at + 6] ?? 0) << 8) |
      (bytes[at + 7] ?? 0)
    if ((flags & 0x01) === 0) return null
    if (at + 12 > to) return null
    return (
      ((bytes[at + 8] ?? 0) << 24) |
      ((bytes[at + 9] ?? 0) << 16) |
      ((bytes[at + 10] ?? 0) << 8) |
      (bytes[at + 11] ?? 0)
    )
  }
  return null
}

/** 给人看的一句话，用在"拼不到一起"的那条报错里 */
export function describeMp3Format(format: Mp3Format): string {
  const version = format.version === 1 ? 'MPEG1' : format.version === 2 ? 'MPEG2' : 'MPEG2.5'
  return `${version} Layer ${['I', 'II', 'III'][format.layer - 1]} · ${format.sampleRate} Hz`
}

/* ═══════════════════════ 拼接 ═══════════════════════ */

export type Mp3ConcatResult =
  | {
      kind: 'ok'
      bytes: Uint8Array
      format: Mp3Format
      frames: number
      durationSeconds: number
      constantBitrate: boolean
    }
  /**
   * 第 `index` 段一帧都读不出来（0-based）。上层用它去说"第几页的朗读读不出来"。
   * ★ "读不出来"与"格式不一样"分开报：前者是文件坏了，后者是配置/厂商变了，
   *   处置不一样（一个重录，一个改设置）。
   */
  | { kind: 'unreadable'; index: number }
  | { kind: 'mismatch'; index: number; expected: Mp3Format; actual: Mp3Format }
  | { kind: 'empty' }

/**
 * 把几段 mp3 的**音频帧**首尾相接拼成一段。
 *
 * 只搬帧区：ID3v2 与 ID3v1 一律不进结果（理由见文件头第 1 条）。
 * 采样率 / 版本 / 层不一致就拒绝（第 2 条）。比特率可以不齐——它是逐帧的属性，
 * 拼起来照样能播，只是浏览器估的总时长会偏，结果里 `constantBitrate` 会照实说。
 *
 * ★ 不生成 Xing 头：给它造一个，得凭空拿一帧出来放（`Xing` 表本身就在某一帧的
 *   ancillary 区里），而"把一段真音频改成空帧"是在拿内容换一个元数据字段。
 *   我们的产物是 CBR，浏览器"大小 ÷ 比特率"算出来的时长是准的（`mp3.test.ts`
 *   把这一点钉在演示书那 9 段上），所以不换。
 */
export function concatMp3(clips: readonly Uint8Array[]): Mp3ConcatResult {
  if (clips.length === 0) return { kind: 'empty' }

  const parts: Uint8Array[] = []
  let first: Mp3Inspection | null = null
  let frames = 0
  let total = 0
  let constantBitrate = true

  for (let index = 0; index < clips.length; index += 1) {
    const inspection = inspectMp3(clips[index] ?? new Uint8Array())
    if (!inspection) return { kind: 'unreadable', index }
    if (!first) {
      first = inspection
    } else if (
      inspection.format.sampleRate !== first.format.sampleRate ||
      inspection.format.version !== first.format.version ||
      inspection.format.layer !== first.format.layer
    ) {
      return { kind: 'mismatch', index, expected: first.format, actual: inspection.format }
    }
    if (!inspection.constantBitrate || inspection.bitrate !== first.bitrate) constantBitrate = false
    const part = (clips[index] as Uint8Array).subarray(inspection.start, inspection.end)
    parts.push(part)
    frames += inspection.frames
    total += part.byteLength
  }

  // 一模一样地拼起来：先算总长再拷一遍。`set` 一次拷一段，比逐字节快一个量级
  const bytes = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.byteLength
  }
  const format = (first as Mp3Inspection).format
  return {
    kind: 'ok',
    bytes,
    format,
    frames,
    durationSeconds: (frames * format.samplesPerFrame) / format.sampleRate,
    constantBitrate,
  }
}
