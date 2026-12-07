/**
 * series-bible.ts —— 系列圣经的两副面孔：怎么提取，怎么用回去
 *
 * 两段话回答的是同一个问题的两端：
 *
 * - `seriesExtractSystem/User`：拿一本已经写好的故事，让模型说出"下一本还能接着用
 *   的那两样东西"——一句话的世界，和几个**有名字的配角**。
 * - `seriesBlock`：把那份圣经拼成提示词里的一段，塞进第 2 本、第 3 本的开场。
 *
 * 为什么提取只要两样东西，不要人物小传、不要时间线：圣经越长，续集提示词里
 * 与这一本主题无关的字就越多，而模型的注意力是有限的。这个产品要的是
 * 「上一本那个小伙伴还在」，不是一份设定集。
 *
 * ★ 提示词里每一条约束都必须是机械判得动的，或者模型真做得到的。
 *   文本里能机械判的只有一件：**名字在正文里出现过**（`engine/series.ts` 的
 *   `seriesViolations`）。所以这一段把"名字一个字都不要改"写成硬约束，
 *   而"他还是那个性格"只能写成请求——两句话的分量不一样，措辞里看得出区别。
 */

import { seriesExtractionCodec } from '../schemas/series.ts'
import type { StoryTree } from '../engine/domain.ts'
import type { SeriesBible } from '../engine/series.ts'

/**
 * 版本号。改文案就 +1——提取结果是资产（`series/<id>/bible.json`），
 * 而"这份圣经是哪一版提示词整理的"要能回答，与故事表那条是同一个理由。
 */
export const SERIES_BIBLE_VERSION = 'series-bible@v1'

/** 提取那一步的 system。输出形状写在系统提示词里（与 `storyPlanSystem` 同一条分法） */
export function seriesExtractSystem(): string {
  return [
    '你是绘本系列的设定整理员。给你一本已经写完的绘本，你只做一件事：',
    '把**下一本还能接着用**的东西记下来，好让同一个孩子读第二本时认出老朋友。',
    '',
    '只记两样：',
    '1. world：一句话的世界（这本书发生在哪里、什么季节、世界有什么特别的规则），≤40 字。',
    '2. characters：除主角以外、**有名字**、在正文里出现两次以上的角色 / 动物 / 伙伴 / 宠物。',
    '   - 主角不记：每本书的主角都是听故事的那个孩子，把他写进来会让续集用第三人称称呼他。',
    '   - 没名字的不记：「那只松鼠」「老船长」不算，下一本没法用同一个名字接住它。',
    '   - 只出现一次的不记：下一本接不住一个只露过一面的人。',
    '   - 每人一句 note（≤20 字）：他是谁、和主角什么关系。不要编正文里没有的设定。',
    '   - 一个都没有就交空数组——空数组是合法答案，不要为了填满而编人。',
    '',
    '严格按下述结构输出 JSON，不要寒暄、不要解释、不要围栏之外再加字：',
    JSON.stringify(seriesExtractionCodec.describe()),
  ].join('\n')
}

/**
 * 提取那一步的 user：书名 + 每一页的正文。
 *
 * 给 `scene` 不给？不给。`scene` 是给插画与审核看的，里面可能出现正文里没有的名字
 * （"画面上远处有一只松鼠"），而圣经的准入写的是"正文里出现两次"。
 * 只看正文，提取与校验用的是同一把尺子。
 */
export function seriesExtractUser(tree: StoryTree): string {
  const pages = tree.nodes.map((node) => `第 ${node.pageNo} 页：${node.body.join(' ')}`).join('\n')
  return [`书名：${tree.title}`, '', '正文：', pages].join('\n')
}

/**
 * 圣经 → 第 2 本开场的那一段。没有系列、或手上一份圣经都没有时回空串，
 * `bookIntroLines` 直接不拼（与检索那一段"空结果整段不出现"同一条纪律）。
 *
 * ★ "每人至少出现一次"是这一段里唯一的硬约束，也是 `seriesViolations` 判的那一条。
 *   后面那句"没有出场的理由也要露一次面"是在教它**怎么满足**这条约束：
 *   不给例子的话，模型会为了满足它硬塞一场戏（三个配角轮流和主角打招呼），
 *   那比漏掉一个名字更难看。
 *
 * ★ 明确写"这一本的主题不变"。不写的话，注入了上一本的世界之后，
 *   模型容易把续集写成"同一本书再讲一遍"——而家长要的是新主题 + 老朋友。
 */
export function seriesBlock(input: { order: number; bible: SeriesBible }): string {
  const { order, bible } = input
  const characters = bible.characters
    .map((character) =>
      character.note === '' ? `- ${character.name}` : `- ${character.name}：${character.note}`,
    )
    .join('\n')
  return [
    `【这一本是系列里的第 ${order} 本：上一本的世界要接着用】`,
    bible.world === '' ? '' : `世界：${bible.world}`,
    '上一本里出现过的伙伴（**名字一个字都不要改**，每人至少在一页正文里出现一次）：',
    characters,
    '这是**连续性**，不是这一本的主题：故事仍然围绕上面那个主题展开，写一个新的故事。',
    '某个人在这一本里没有出场的理由时，也要让他露一次面（一句话就够）——',
    '不要换名字、不要把他换成新角色、也不要为了让他出场硬加一场戏。',
    '他是什么性格、和主角怎么相处，尽量与上一本一致；实在拿不准就少写他的戏，只保住名字。',
    '',
  ]
    .filter(Boolean)
    .join('\n')
}
