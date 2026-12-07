/**
 * series.ts —— 系列圣经：同一系列的第 2 本、第 3 本，配角得还是那几个人
 *
 * 解决的问题很具体：家长做完第一本，第二本换一个主题，模型会把上一本里那个
 * 「树洞里的小松鼠朵朵」忘得干干净净——它手上只有这一本的请求，没有上一本的记忆。
 * 于是"系列"只剩下书架上一个名字，孩子读到的却是两本互不相干的书。
 *
 * 这一层的产物是一份**圣经**（`SeriesBible`）：一句话的世界设定 + 几个有名字的配角。
 * 它从第一本的故事表里提取（`series-extract.ts`），写进 `series/<id>/bible.json`，
 * 第二本开编时作为提示词里的一段送进去（`prompts/series-bible.ts` 的 `seriesBlock`）。
 *
 * ★ 圣经里只放**有名字的配角**，不放主角。主角每本书都是这个孩子自己
 *   （`ChildProfile` + 角色卡），把他写进圣经等于让模型用第三人称给他起一个名字，
 *   而正文里的主角一直用"你"/"他"——两套称呼在同一页上会打架。
 *
 * ★ 名字能不能被机械校验？能，而且只校验一件事：**这个名字在正文里出现过**。
 *   "他性格没有变"是模型判的，"名字还在"是 `includes` 判的。只收后者：
 *   提示词里一句模型做不到的约束，症状不是它报错，是它按自己的理解编，
 *   而界面上看不出来（同 `prompts/story-plan.ts` 文件头那条纪律）。
 *
 * ★ 两次接不上就退回独立一本（`SERIES_ATTEMPTS`）。理由不是"两次够了"，
 *   而是**重试的代价是一整本书**：多试一次就是多一次二十页的文本调用。
 *   而这一版故事已经过了 Schema / 树形 / 内容审核三道闸——它是一本好书，
 *   只是不是这个系列的续集。把它当作独立一本交出去，比让家长看到"生成失败"诚实。
 */

import type { StoryTree } from './domain.ts'
import type { ParseFailure } from '../schemas/schema.ts'
import { seriesBibleCodec } from '../schemas/series.ts'

/** 一个配角。`note` 是给模型的说明（"住在树洞里的小松鼠"），不参与校验 */
export type SeriesCharacter = {
  name: string
  note: string
}

/**
 * 系列圣经。
 *
 * `seriesId` 不由模型给：它是书的归属，与 `bookIdOf` 一样由调用方决定。
 * 模型只回答"上一本里有哪些人、世界是什么样"，回答不了"这两本书算不算一个系列"。
 */
export type SeriesBible = {
  seriesId: string
  /** 一句话的世界设定。★ 它是暗线，不是正文里的旁白 */
  world: string
  characters: readonly SeriesCharacter[]
}

/**
 * 调用方交给规划的那一份：这一本属于哪个系列、排第几、手上有没有圣经。
 *
 * 三个字段绑在一起，是因为它们永远一起出现：第 1 本没有圣经（`bible` 缺席），
 * 第 2 本起有；而"这一本是第几本"只在有系列时才有意义。
 * `bible` 缺席**不等于**失败：提取不到合格配角的那本系列就是没有圣经，
 * 之后的续集照常编，只是没有这条约束（见 `bibleFromExtraction`）。
 */
export type SeriesRequest = {
  id: string
  order: number
  bible?: SeriesBible
}

/** 一次检查里漏掉的那个人 */
export type SeriesMiss = { name: string; note: string }

/**
 * 这一版故事与圣经的对照结果。进 `PlanOutcome` → `story.json` 的 provenance：
 * 家长问"第二本为什么不像第一本"时，答案在这里。
 */
export type SeriesOutcome = {
  seriesId: string
  /** 这一本是系列里的第几本（1 起） */
  order: number
  /**
   * `kept` = 名字都接上了；`degraded` = 试了 `SERIES_ATTEMPTS` 次仍有名字没出现，
   * 已按独立一本交付（书本身是好的）。
   */
  status: 'kept' | 'degraded'
  /** 最终这一版里没出现的人。`kept` 时是空数组 */
  misses: readonly SeriesMiss[]
  /** 为这条约束一共检查了几版（1 = 一版就接上） */
  checks: number
}

/**
 * 系列约束最多试几版。**不是**重试次数上限：超了不抛错，退回独立一本。
 *
 * 2 这个数配的是一次"20 页重写"的价钱。第 1 版接不上最常见的成因是
 * 模型把名字改了（"朵朵"写成"小松鼠"），第二版带上具体名字通常就够了；
 * 再试第三次时，更可能的情况是这份圣经本身与这一本的主题打架
 * （上一本的配角在这本的故事里确实没有位置），多试一次也不会更好。
 */
export const SERIES_ATTEMPTS = 2

/** 圣经里最多留几个人。四个已经够撑起一个"世界"，再多会把正文挤成点名册 */
export const SERIES_CHARACTER_LIMIT = 4

/** 名字的最短长度。一个字的"人"没法校验——正文里到处都有它，`includes` 恒真 */
export const SERIES_NAME_MIN = 2
/** 名字的最长长度。再长就不是名字，是一句话 */
export const SERIES_NAME_MAX = 6

/**
 * 这一版故事里，圣经上的哪几个名字没出现。
 *
 * 判据只看**正文**（`body`）。`scene` 是给插画与审核看的、不印在页上——
 * 一个只活在 `scene` 里的名字，孩子一次都听不到，那不叫接上了。
 * 书名也不算：书名 ≤8 字，塞进一个配角名只会让书名读起来像人名。
 *
 * ★ 逐字包含，不做模糊匹配。`includes` 对前后多一个字的说法是宽容的——
 *   「小朵朵」里原样有「朵朵」，算接上，而这正是孩子平时听到的称呼；
 *   反过来，名字被改写、拆开（正文里只剩「小朵」）就不算，那时孩子听到的已经不是那个人了。
 *   不做更聪明的匹配（同音、儿化、拆分），理由同上：它的边界我们说不清，
 *   而一个说不清的判据会让"这本书是不是续集"变成一个可以争论的问题。
 *   宁可让提示词把名字原样抄回去。
 */
export function seriesViolations(tree: StoryTree, bible: SeriesBible): SeriesMiss[] {
  const text = tree.nodes.map((node) => node.body.join('\n')).join('\n')
  return bible.characters
    .filter((character) => !text.includes(character.name))
    .map((character) => ({ name: character.name, note: character.note }))
}

/**
 * 从盘上 / 请求体里读回来的圣经 → 能用的那一份。读不成就是 `null`。
 *
 * 与 `story-draft.ts` 的 `readStory` 同一条纪律：盘上那一份可能是旧的、
 * 手改坏的、或来自一个更早的版本，"读不出来"不该让开一本书的请求 500。
 * 调用方拿到 `null` 就当作"这个系列没有圣经"，第 2 本退回独立一本——
 * 那是**照实没有**，不是静默降级（书仍然是好书，只是没有续集的约束）。
 */
export function parseSeriesBible(raw: unknown): SeriesBible | null {
  const parsed = seriesBibleCodec.parse(raw, 'bible')
  return parsed.ok ? parsed.value : null
}

/** 校验失败的那几行，给日志与测试看。为什么不是抛错：见 `parseSeriesBible` */
export function seriesBibleProblems(raw: unknown): readonly ParseFailure[] {
  const parsed = seriesBibleCodec.parse(raw, 'bible')
  return parsed.ok ? [] : parsed.failures
}

/**
 * 提取出来的一张表 → 圣经。`null` = 这一本没有一个合格的配角。
 *
 * 三道筛子，每一道都对应一次会坏掉的东西：
 *
 * 1. **名字长度 2–6 字**：一个字的词在正文里到处都是，`includes` 恒真，
 *    这条约束等于没写（同 `prompts/story-plan.ts` 里单字红词那段：单字要单独点名，
 *    因为它太常见）。
 * 2. **名字不能含红线单字**：一个叫「小血」的配角会让之后**每一本**续集
 *    在内容审核那里被拦下——而家长看到的是"这个故事不安全"，不是"这个名字有问题"。
 *    宁可在提取这一步就不要它。
 * 3. **去重**：模型偶尔会把同一个人写两遍（"朵朵"与"朵朵"），校验没问题，
 *    但提示词里会出现两行一样的字。
 */
export function bibleFromExtraction(input: {
  seriesId: string
  world: string
  characters: readonly { name: string; note: string }[]
  bannedChars: readonly string[]
}): SeriesBible | null {
  const seen = new Set<string>()
  const characters: SeriesCharacter[] = []
  for (const character of input.characters) {
    const name = character.name.trim()
    if (name.length < SERIES_NAME_MIN || name.length > SERIES_NAME_MAX) continue
    if (input.bannedChars.some((char) => name.includes(char))) continue
    if (seen.has(name)) continue
    seen.add(name)
    characters.push({ name, note: character.note.trim() })
    if (characters.length >= SERIES_CHARACTER_LIMIT) break
  }
  if (characters.length === 0) return null
  return { seriesId: input.seriesId, world: input.world.trim(), characters }
}
