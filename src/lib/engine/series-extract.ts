/**
 * series-extract.ts —— 从一本写完的故事里提取系列圣经（一次文本调用）
 *
 * 位置：第 1 本的故事表落进 `story.json` 之后、`POST /api/books` 关流之前。
 * 它是**可选的**：提取不到合格配角（`bibleFromExtraction` 回 `null`）或模型两次都没给出
 * 合法 JSON，回的就是 `null`——这个系列没有圣经，之后的续集照常编成独立一本。
 * 不让它失败整本书，与检索那一段同一条理由：它是一段可选的参考材料，不是书的前提。
 *
 * ★ 不在 `planStory` 的重试循环里。提取发生在"故事已经写好"之后，
 *   它的失败不该触发一次 20 页的重写——那会为了一个配角名把整本书再生成一遍。
 *
 * ★ 温度 0.2，不是 0.8。这一步是"抄录"不是"创作"：同一本书两次提取应该得到同一份名单，
 *   而 0.8 会让它每次多编或少编一个只在 `scene` 里出现过的人。
 */

import {
  SERIES_BIBLE_VERSION,
  seriesExtractSystem,
  seriesExtractUser,
} from '../prompts/series-bible.ts'
import { formatFailures, parseWith } from '../schemas/schema.ts'
import { seriesExtractionCodec } from '../schemas/series.ts'
import { LEXICON_CLAUSES } from '../rag/review-corpus.ts'
import { bibleFromExtraction, type SeriesBible } from './series.ts'
import type { StoryTree } from './domain.ts'
import type { TextGenerator } from './providers/types.ts'

/**
 * 名字里出现这几个字就不要它。与 `prompts/story-plan.ts` 的 `SINGLE_CHAR_WORDS`
 * 同源（都从 `LEXICON_CLAUSES` 现取），但用途相反：那一段是告诉模型别看写，
 * 这里是告诉提取器"这个名字下一本用不了"。
 */
const BANNED_NAME_CHARS: readonly string[] = LEXICON_CLAUSES.flatMap(
  (clause) => clause.lexicon ?? [],
).filter((word) => [...word].length === 1)

/** 提取最多试两次。它比故事表便宜得多（一本书的正文进、几个名字出），两次够了 */
export const DEFAULT_EXTRACT_ATTEMPTS = 2

export type SeriesExtractOutcome = {
  /** `null` = 这一本没有一个能接住的配角（或两次都没给出合法 JSON） */
  bible: SeriesBible | null
  attempts: number
  /** 逐次失败原因。`bible !== null` 时也可能非空（第一次失败、第二次成了） */
  failures: readonly string[]
  promptVersion: string
}

export async function extractSeriesBible(input: {
  seriesId: string
  tree: StoryTree
  text: TextGenerator
  maxAttempts?: number
}): Promise<SeriesExtractOutcome> {
  const maxAttempts = input.maxAttempts ?? DEFAULT_EXTRACT_ATTEMPTS
  const failures: string[] = []
  const request = {
    system: seriesExtractSystem(),
    user: seriesExtractUser(input.tree),
    jsonSchema: seriesExtractionCodec.describe(),
    temperature: 0.2,
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const response = await input.text.complete(request)
    const parsed = parseWith(seriesExtractionCodec, response.text)
    if (!parsed.ok) {
      failures.push(`第 ${attempt} 次：提取结果不是合法的 JSON\n${formatFailures(parsed.failures)}`)
      continue
    }
    const bible = bibleFromExtraction({
      seriesId: input.seriesId,
      world: parsed.value.world,
      characters: parsed.value.characters,
      bannedChars: BANNED_NAME_CHARS,
    })
    // 空名单不是失败：这一本没有一个能被续集接住的配角（理由写在
    // `prompts/series-bible.ts` 的提取段里）。不再重试——重试只会让它编一个人出来。
    return { bible, attempts: attempt, failures, promptVersion: SERIES_BIBLE_VERSION }
  }

  return { bible: null, attempts: maxAttempts, failures, promptVersion: SERIES_BIBLE_VERSION }
}
