/**
 * mp3.test.ts —— 帧解析那两张表，与"只拼音频帧"这一条
 *
 * 真文件那一组用的是仓库里那本演示书（`public/demo/books/xiaoyu-r1-6ca00a33b4d7`）
 * 的 9 段朗读：它们是真实 TTS 产物（ID3v2 + MPEG2 L3 / 24 kHz / 160 kbps / 单声道），
 * 而"整本 mp3"这条功能能不能成立，全看解出来的是不是这一组数。
 * 读数怎么得到的：`ff f3 e4 c4` 逐位拆（版本位 2、层位 1、比特率下标 14、
 * 采样率下标 1），再用"帧长 480 字节 × 506 帧 = 242880"去对文件大小
 * （242971 - 91 字节 ID3 = 242880，一字节不差）。
 *
 * 合成帧那一组管的是负面判据：格式不一致要拒绝、读不出来要报"第几段"。
 * 这两条只在"厂商换了采样率"或"文件坏了"时走到，而那时人被一句
 * "拼不了"甩在 400 上——所以它得说清是哪一段、差在哪儿。
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import {
  concatMp3,
  describeMp3Format,
  inspectMp3,
  parseMp3FrameHeader,
  type Mp3Format,
} from './mp3.ts'

const DEMO = join(process.cwd(), 'public', 'demo', 'books', 'xiaoyu-r1-6ca00a33b4d7')

const CLIPS = [
  'page-1-a1.mp3',
  'page-2-a1.mp3',
  'page-2-prompt-a1.mp3',
  'page-2-opt-a-a1.mp3',
  'page-2-opt-b-a1.mp3',
  'page-3-a1.mp3',
  'page-4-a1.mp3',
  'page-5-a1.mp3',
  'page-6-a1.mp3',
] as const

async function readClip(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(DEMO, name)))
}

/**
 * 造一帧：4 字节头 + 按帧长补齐的零。负面判据要"只在某一位上不同"的两帧，
 * 拿真文件去改字节反而更容易看错改的是哪一位。
 */
function syntheticFrame(opts: {
  versionBits: number
  layerBits: number
  bitrateIndex: number
  rateIndex: number
}): Uint8Array {
  const { versionBits, layerBits, bitrateIndex, rateIndex } = opts
  const header = new Uint8Array([
    0xff,
    0xe0 | (versionBits << 3) | (layerBits << 1) | 0x01,
    (bitrateIndex << 4) | (rateIndex << 2),
    0xc0, // 单声道
  ])
  const parsed = parseMp3FrameHeader(header, 0)
  if (!parsed) throw new Error('合成帧头读不出来，先把测试里的位写对')
  const frame = new Uint8Array(parsed.frameLength)
  frame.set(header, 0)
  return frame
}

/** `ff f3 e4 c4` 那一组：MPEG2、层 3、160 kbps、24000 Hz */
function demoFrame(): Uint8Array {
  return syntheticFrame({ versionBits: 2, layerBits: 1, bitrateIndex: 14, rateIndex: 1 })
}

describe('parseMp3FrameHeader', () => {
  it('演示书那一段的头读成 MPEG2 L3 / 24 kHz / 160 kbps / 单声道 / 480 字节', async () => {
    const bytes = await readClip('page-1-a1.mp3')
    // 81 字节的 ID3v2 数据 + 10 字节头 = 91
    const header = parseMp3FrameHeader(bytes, 91)
    expect(header).not.toBeNull()
    expect(header?.format).toEqual({
      version: 2,
      layer: 3,
      sampleRate: 24000,
      samplesPerFrame: 576,
    })
    expect(header?.bitrate).toBe(160)
    expect(header?.frameLength).toBe(480)
    expect(header?.channels).toBe(1)
  })

  it('不是同步字、保留版本、自由比特率都回 null', () => {
    expect(parseMp3FrameHeader(new Uint8Array([0x00, 0x00, 0x00, 0x00]), 0)).toBeNull()
    // 版本位 1 是保留值
    expect(parseMp3FrameHeader(demoFrame().subarray(0, 4), 0)).not.toBeNull()
    const reservedVersion = new Uint8Array([0xff, 0xe0 | (1 << 3) | (1 << 1), 0xe4, 0xc0])
    expect(parseMp3FrameHeader(reservedVersion, 0)).toBeNull()
    // 比特率下标 0 = 自由格式
    const freeBitrate = new Uint8Array([0xff, 0xe0 | (2 << 3) | (1 << 1), 0x04, 0xc0])
    expect(parseMp3FrameHeader(freeBitrate, 0)).toBeNull()
    // 采样率下标 3 = 保留
    const reservedRate = new Uint8Array([0xff, 0xe0 | (2 << 3) | (1 << 1), 0xec, 0xc0])
    expect(parseMp3FrameHeader(reservedRate, 0)).toBeNull()
  })
})

describe('inspectMp3', () => {
  it('剥掉 ID3v2，逐帧走完整段：506 帧 / 12.144 秒 / 一字节不剩', async () => {
    const bytes = await readClip('page-1-a1.mp3')
    const info = inspectMp3(bytes)
    expect(info).not.toBeNull()
    expect(info?.start).toBe(91)
    expect(info?.end).toBe(bytes.byteLength)
    expect(info?.frames).toBe(506)
    // 506 × 576 / 24000 = 12.144
    expect(info?.durationSeconds).toBeCloseTo(12.144, 3)
    expect(info?.constantBitrate).toBe(true)
    // 这 9 段一个 Xing/Info 头都没有（`http-range.ts` 文件头记的就是这件事）
    expect(info?.declaredFrames).toBeNull()
  })

  it('合成帧：Xing 表声明 999 帧时照实读出来', () => {
    const frame = demoFrame()
    // 帧头之后放 'Info' + flags=1 + 999……真文件里表在 side info 之后，
    // 这一条只验"找得到并且只认第一位"，不验它该在第几字节
    frame.set([0x49, 0x6e, 0x66, 0x6f, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x03, 0xe7], 10)
    const info = inspectMp3(frame)
    expect(info?.frames).toBe(1)
    expect(info?.declaredFrames).toBe(999)
  })

  it('一帧都读不出来就回 null（比如传进来的是一张图）', () => {
    expect(inspectMp3(new Uint8Array(0))).toBeNull()
    expect(inspectMp3(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull()
  })

  it('演示书那 9 段是同一个格式——拼接的前提', async () => {
    const formats = await Promise.all(
      CLIPS.map(async (name) => {
        const info = inspectMp3(await readClip(name))
        expect(info, name).not.toBeNull()
        return info?.format as Mp3Format
      }),
    )
    for (const format of formats) expect(format).toEqual(formats[0])
  })
})

describe('concatMp3', () => {
  it('拼 4 段选择点的音：帧数、时长、字节都是相加，ID3 不进结果', async () => {
    const names = [
      'page-2-a1.mp3',
      'page-2-prompt-a1.mp3',
      'page-2-opt-a-a1.mp3',
      'page-2-opt-b-a1.mp3',
    ]
    const clips = await Promise.all(names.map(readClip))
    const each = clips.map((clip) => inspectMp3(clip))
    for (const info of each) expect(info).not.toBeNull()

    const result = concatMp3(clips)
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const frames = each.reduce((sum, info) => sum + (info?.frames ?? 0), 0)
    const audioBytes = each.reduce((sum, info) => sum + ((info?.end ?? 0) - (info?.start ?? 0)), 0)
    const tagBytes = each.reduce(
      (sum, info, i) => sum + (info?.start ?? 0) + (clips[i]?.byteLength ?? 0) - (info?.end ?? 0),
      0,
    )

    expect(result.frames).toBe(frames)
    expect(result.bytes.byteLength).toBe(audioBytes)
    // 4 段各带 91 字节 ID3：拼起来比"直接字节相加"少这么多
    expect(result.bytes.byteLength).toBe(
      clips.reduce((sum, clip) => sum + clip.byteLength, 0) - tagBytes,
    )
    expect(tagBytes).toBeGreaterThan(0)
    expect(result.durationSeconds).toBeCloseTo((frames * 576) / 24000, 3)
    expect(result.constantBitrate).toBe(true)
    // 结果的第一帧就在 0：标签一个都没搬进来
    expect(parseMp3FrameHeader(result.bytes, 0)?.format).toEqual(result.format)
  })

  it('格式不一致：拒绝，并说清是第几段、差在哪儿', () => {
    const a = demoFrame()
    // 24 kHz → 22.05 kHz（版本还是 MPEG2、层还是 3）
    const b = syntheticFrame({ versionBits: 2, layerBits: 1, bitrateIndex: 14, rateIndex: 0 })
    const result = concatMp3([a, b])
    expect(result.kind).toBe('mismatch')
    if (result.kind !== 'mismatch') return
    expect(result.index).toBe(1)
    expect(result.expected.sampleRate).toBe(24000)
    expect(result.actual.sampleRate).toBe(22050)
    expect(describeMp3Format(result.expected)).toBe('MPEG2 Layer III · 24000 Hz')
  })

  it('层不一致也算不一致（同样的字节拼起来会变速）', () => {
    const a = demoFrame()
    const b = syntheticFrame({ versionBits: 2, layerBits: 2, bitrateIndex: 14, rateIndex: 1 })
    expect(concatMp3([a, b]).kind).toBe('mismatch')
  })

  it('第 2 段读不出来时报的是第 2 段，不是"整本不行"', () => {
    const result = concatMp3([demoFrame(), new Uint8Array([0, 1, 2, 3])])
    expect(result).toEqual({ kind: 'unreadable', index: 1 })
  })

  it('一段都没有：empty', () => {
    expect(concatMp3([])).toEqual({ kind: 'empty' })
  })

  it('多帧连在一起时逐帧走，不会被帧内的假同步字带偏', () => {
    // 帧内填 0xFF 0xE0：如果按"见同步就起一帧"走，这里会数出多余帧
    const frame = demoFrame()
    frame.fill(0xff, 4)
    frame.fill(0xe0, 5)
    const result = concatMp3([frame, frame, frame])
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.frames).toBe(3)
    expect(result.bytes.byteLength).toBe(frame.byteLength * 3)
  })
})
