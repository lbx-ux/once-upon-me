/**
 * series.ts —— 系列圣经的线格式（模型输出 + 盘上那一份）
 *
 * 与 `story.ts` 同一条分工：schema 管形状，`engine/series.ts` 管语义
 * （名字里有没有红线字、够不够长到能被校验）。分成两个文件不是洁癖——
 * 线格式会被"提取"（一次文本调用）与"读盘"（`series/<id>/bible.json`）两个
 * 来路共用，而语义只该有一处。
 *
 * 字段少是刻意的。圣经越厚，第 2 本的提示词就越像一份设定集，
 * 而模型的注意力会被它吸走——这个产品要的是"上一本里的那个小伙伴还在"，
 * 不是"一本小说的世界观文档"。
 */

import { array, object, string, type Codec } from './schema.ts'

export type SeriesBibleData = {
  seriesId: string
  world: string
  characters: { name: string; note: string }[]
}

const characterCodec: Codec<{ name: string; note: string }> = object<{
  name: string
  note: string
}>({
  // 2–6 字：1 字的词在正文里到处都是（见 `engine/series.ts` 的 `SERIES_NAME_MIN`）
  name: string({ min: 2, max: 6 }),
  // `note` 允许空串：模型说不出这个人是谁时，名字仍然有用
  note: string({ max: 60 }),
})

export const seriesBibleCodec: Codec<SeriesBibleData> = object<SeriesBibleData>({
  seriesId: string({ min: 1, max: 64 }),
  world: string({ max: 120 }),
  characters: array(characterCodec, { min: 1, max: 4 }),
})

/** 提取那一步的线格式：模型只回答"有哪些人、世界是什么样"，`seriesId` 由调用方补 */
export const seriesExtractionCodec: Codec<{
  world: string
  characters: { name: string; note: string }[]
}> = object({
  world: string({ max: 120 }),
  characters: array(characterCodec, { min: 0, max: 6 }),
})
