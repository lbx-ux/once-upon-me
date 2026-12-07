/**
 * audiobook.ts —— "整本朗读"是哪些片段、按什么顺序
 *
 * 盘上的一本书是**一页一段**朗读。给孩子"只听"的那一件要把它们接成一条，
 * 于是这里回答的是唯一那个顺序问题。它与阅读器屏幕上那条路（`storyPath`）
 * 有一处**必须不一样**，而那一处正是这个文件存在的理由：
 *
 * · 屏幕上走到没选过的选择点就停（`storyPath` 的 doc 写了为什么：停下才有
 *   "画面停住，两个大按钮"那一屏）。停着的那条路**不是**一本书的朗读顺序。
 * · 导出的是"听一遍这本书"。共读版有两个结尾，所以是**两条**整本音频，
 *   一支一条；选择点那三段在两条里都有（孩子在那时听到的就是这三段），
 *   之后各走各的支。文件名用选项的 label（"去彩虹桥"），不是 a/b——
 *   家长下载下来要认得出这是什么。
 *
 * 三段的位置与顺序和 `reader-model.ts` 的 `choiceClipsOf` 是同一个：
 * 引导提问 → 选项 A → 选项 B（按钮的左右顺序）。两处各写一遍就是两份会漂的顺序，
 *   而漂了以后的症状是"整本音频里念的是右边那个选项，孩子按的却是左边"，
 *   没有任何闸门拦得住。所以这里的顺序跟着那句注释走，别单独发明一套。
 *
 * 纯函数：给它树、给它选的那一支，它交出片段清单或"还差一次选择"。
 * 文件系统、HTTP、React 都不在这里——请求处理与界面都拿同一份判断，
 * 于是"按钮亮着但点了 400"这种事不会发生。
 */

import type { ResolvedStory } from './book-source.ts'
import type { Book, Narration } from './engine/index.ts'

/** 与 `domain.ts` 的 `NARRATION_PARTS` 同一套写法：缺省是 `body` */
export type AudiobookPart = 'body' | 'prompt' | 'option-a' | 'option-b'

/** 孩子选的那一支。与 `reader-model.ts` 的 `Pick` 同一个值域 */
export type AudiobookPick = 'a' | 'b' | null

/** 一段朗读在书里的坐标。`pageNo` 是资产编号，不是阅读顺序（`domain.ts` 写过） */
export type AudiobookClip = {
  nodeId: string
  pageNo: number
  part: AudiobookPart
}

export type AudiobookPlan =
  /** 共读版还没选：一支一条整本音频，先把两条的名字交出去（界面拿它做两个链接） */
  | { kind: 'need-pick'; options: readonly [string, string] }
  /** `branch`：共读版选的那一支的名字（选项的 label）；独读版是 `null`。下载的文件名用它 */
  | { kind: 'ready'; clips: readonly AudiobookClip[]; branch: string | null }
  /**
   * 这一支上有几段没录。整本音频里不能留洞（那一段会变成静默，
   * 听起来像文件坏了），所以照实说"这一支不全"，并说清是哪些页。
   */
  | { kind: 'missing'; missing: readonly AudiobookClip[]; branch: string | null }
  | { kind: 'empty' }

/** 这一段的朗读地址；没录就是 `null`（`StoryView` 已经把 URL 算好了） */
function audioUrlOf(story: ResolvedStory, clip: AudiobookClip): string | null {
  const node = story.nodes.find((item) => item.nodeId === clip.nodeId)
  if (!node) return null
  switch (clip.part) {
    case 'body':
      return node.audioUrl
    case 'prompt':
      return node.choice?.promptAudioUrl ?? null
    case 'option-a':
      return node.choice?.options[0].audioUrl ?? null
    case 'option-b':
      return node.choice?.options[1].audioUrl ?? null
  }
}

/**
 * 读这条路要念的片段，按听感上的顺序。
 *
 * 选择点这一屏在两条支里都念同样的四段：正文 → 引导提问 → 选项 A → 选项 B。
 * ★ 选项 A / B 在选完之后**仍然念**：孩子当时听到的就是它们（屏幕上「念一遍」
 *   也还在），把没选的那一句从录音里剪掉，"整本"就与孩子听过的那一遍不是同一本了。
 */
export function audiobookPlan(story: ResolvedStory, pick: AudiobookPick): AudiobookPlan {
  const byId = new Map(story.nodes.map((node) => [node.nodeId, node]))
  const clips: AudiobookClip[] = []
  const seen = new Set<string>()
  let branchLabel: string | null = null
  let current = byId.get(story.rootId)

  while (current) {
    // 环在引擎写书时就被排除了（`buildTree` 只许向前引用），但盘上的 JSON 可能被手改过
    if (seen.has(current.nodeId)) break
    seen.add(current.nodeId)

    const node = current
    clips.push({ nodeId: node.nodeId, pageNo: node.pageNo, part: 'body' })

    if (node.choice) {
      // ★ 共读版没选：这一条路不是一本书的朗读顺序，而是"还没决定"——
      //   交回两条支的名字，让界面问孩子（或者让家长挑一条下载）
      if (story.form === 'shared' && pick === null) {
        return {
          kind: 'need-pick',
          options: [node.choice.options[0].label, node.choice.options[1].label],
        }
      }
      const branch = pick === 'b' ? 1 : 0
      branchLabel = node.choice.options[branch].label
      clips.push(
        { nodeId: node.nodeId, pageNo: node.pageNo, part: 'prompt' },
        { nodeId: node.nodeId, pageNo: node.pageNo, part: 'option-a' },
        { nodeId: node.nodeId, pageNo: node.pageNo, part: 'option-b' },
      )
      // `next` 的顺序 = 选项顺序（tree.ts 按 via=a/b 排过）：a 就是第 0 个
      current = byId.get(node.next[branch] ?? '')
      continue
    }
    current = byId.get(node.next[0] ?? '')
  }

  if (clips.length === 0) return { kind: 'empty' }
  const missing = clips.filter((clip) => audioUrlOf(story, clip) === null)
  return missing.length > 0
    ? { kind: 'missing', missing, branch: branchLabel }
    : { kind: 'ready', clips, branch: branchLabel }
}

/**
 * 片段 → 盘上的资产路径（`books/<id>/page-3-a1.mp3` 这一种）。
 *
 * 键是 `(pageNo, part)`，与 `book-source.ts` 的 `storyViewsOf` 同一个——
 *   一页最多四段，`part` 缺省是正文（盘上已有的书没有这个字段）。
 * 找不到就是 `null`：那说明清单与树对不上，调用方照实报"第几页缺朗读"。
 */
export function narrationAssetOf(book: Book, clip: AudiobookClip): string | null {
  const found: Narration | undefined = book.narrations.find(
    (item) => item.pageNo === clip.pageNo && (item.part ?? 'body') === clip.part,
  )
  return found ? found.asset.path : null
}

/** 给人看的一段名字，用在报错里："第 3 页的引导提问" */
export function describeClip(clip: AudiobookClip): string {
  const part =
    clip.part === 'body'
      ? '朗读'
      : clip.part === 'prompt'
        ? '引导提问'
        : clip.part === 'option-a'
          ? '选项 A'
          : '选项 B'
  return `第 ${clip.pageNo} 页的${part}`
}
