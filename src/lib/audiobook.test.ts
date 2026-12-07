/**
 * audiobook.test.ts —— "整本朗读"的顺序，以及它与屏幕上那条路唯一的不同
 *
 * 两条判据，都是"写错了没人会发现"的那种：
 *
 * 1. 顺序跟着树走，不跟页号走。共读版两支的页号可以交错（a 支 4、b 支 5–6），
 *    按页号排就会把走不到的那一支也念出来——而文件本身照样能播，听不出"多了一段"。
 * 2. 没选的那一支**不许**被悄悄选掉。共读版不带 pick 时必须回 `need-pick`，
 *    交出两条的名字；替它选一支等于替孩子做了那个决定。
 */

import { describe, expect, it } from 'vitest'

import { audiobookPlan, describeClip, narrationAssetOf, type AudiobookClip } from './audiobook.ts'
import { readerStory } from './book-source.ts'
import type { Book, Illustration, Narration, StoryNode } from './engine/index.ts'

function node(nodeId: string, pageNo: number, next: string[] = []): StoryNode {
  return {
    nodeId,
    pageNo,
    scene: 'x',
    body: [`第 ${pageNo} 页。`],
    imagePrompt: 'x',
    mood: 'calm',
    next,
    pathFromRoot: [nodeId],
  }
}

function choiceNode(nodeId: string, pageNo: number, next: [string, string]): StoryNode {
  return {
    ...node(nodeId, pageNo, next),
    choice: {
      prompt: '走哪一条？',
      options: [
        { iconKey: 'dino', emoji: '🦕', label: '恐龙的背', spoken: '走恐龙那边' },
        { iconKey: 'boat', emoji: '🛶', label: '小船的肚子', spoken: '走小船那边' },
      ],
    },
  }
}

function narration(pageNo: number, part?: Narration['part']): Narration {
  const suffix = part ? `-${part}` : ''
  return {
    pageNo,
    ...(part ? { part } : {}),
    voiceId: 'v1',
    textHash: `t${pageNo}${suffix}`,
    asset: {
      path: `books/b1/page-${pageNo}${suffix}-a1.mp3`,
      digest: `a${pageNo}${suffix}`,
      bytes: 100,
      mime: 'audio/mpeg',
    },
  }
}

function illustration(pageNo: number): Illustration {
  return {
    pageNo,
    attempt: 1,
    asset: {
      path: `books/b1/page-${pageNo}-a1.png`,
      digest: `d${pageNo}`,
      bytes: 10,
      mime: 'image/png',
    },
    provenance: { modelId: 'm', promptVersion: 'v', cardRevision: 1, generatedAt: 0 },
    needsHumanReview: false,
  }
}

function book(parts: {
  nodes: StoryNode[]
  narrations: Narration[]
  form: 'solo' | 'shared'
  /** 缺省取节点表第一个的 nodeId。★ 测"顺序跟着 `next` 走"那一组必须显式给 */
  rootId?: string
}): Book {
  return {
    bookId: 'b1',
    cardId: 'c1',
    cardRevision: 1,
    form: parts.form,
    tree: {
      form: parts.form,
      title: 'T',
      rootId: parts.rootId ?? parts.nodes[0]?.nodeId ?? 'n1',
      nodes: parts.nodes,
    },
    illustrations: parts.nodes.map((item) => illustration(item.pageNo)),
    errors: [],
    narrations: parts.narrations,
    createdAt: 0,
    stats: {} as Book['stats'],
  }
}

const urlOf = (path: string): string => `/api/assets/${path}`

/* 1 → 2 → 3（选择点）→ a 支 4 / b 支 5 → 6。页号交错，与 `book-source.test.ts` 那一组同形 */
const SHARED = book({
  form: 'shared',
  nodes: [
    node('n1', 1, ['n2']),
    node('n2', 2, ['n3']),
    choiceNode('n3', 3, ['n4', 'n5']),
    node('n4', 4),
    node('n5', 5, ['n6']),
    node('n6', 6),
  ],
  narrations: [
    narration(1),
    narration(2),
    narration(3),
    narration(3, 'prompt'),
    narration(3, 'option-a'),
    narration(3, 'option-b'),
    narration(4),
    narration(5),
    narration(6),
  ],
})

const sharedStory = readerStory(SHARED, urlOf)

describe('audiobookPlan · 共读版', () => {
  it('没选过：不替孩子选，交出两条的名字', () => {
    expect(audiobookPlan(sharedStory, null)).toEqual({
      kind: 'need-pick',
      options: ['恐龙的背', '小船的肚子'],
    })
  })

  it('选 b：1 → 2 → 3（正文 → 提问 → A → B）→ 5 → 6，**没有第 4 页**', () => {
    const plan = audiobookPlan(sharedStory, 'b')
    expect(plan.kind).toBe('ready')
    if (plan.kind !== 'ready') return
    expect(plan.clips.map((clip) => `${clip.pageNo}:${clip.part}`)).toEqual([
      '1:body',
      '2:body',
      '3:body',
      '3:prompt',
      '3:option-a',
      '3:option-b',
      '5:body',
      '6:body',
    ])
    // 文件名要认得出这是哪一支：选项的 label，不是 a/b
    expect(plan.branch).toBe('小船的肚子')
  })

  it('选 a：走另一头，第 5、6 页一段都不在', () => {
    const plan = audiobookPlan(sharedStory, 'a')
    expect(plan.kind).toBe('ready')
    if (plan.kind !== 'ready') return
    expect(plan.clips.map((clip) => clip.pageNo)).toEqual([1, 2, 3, 3, 3, 3, 4])
    expect(plan.branch).toBe('恐龙的背')
  })

  it('两支的音频是两份文件：同一条路之外的页一段都不重合', () => {
    const a = audiobookPlan(sharedStory, 'a')
    const b = audiobookPlan(sharedStory, 'b')
    if (a.kind !== 'ready' || b.kind !== 'ready') throw new Error('fixture 不齐')
    const onlyB = b.clips.filter(
      (clip) => !a.clips.some((other) => other.pageNo === clip.pageNo && other.part === clip.part),
    )
    expect(onlyB.map((clip) => clip.pageNo)).toEqual([5, 6])
  })

  it('这一支有一段没录：说清是哪一段，不是"整本不行"', () => {
    const withoutB = book({
      form: 'shared',
      nodes: [...SHARED.tree.nodes],
      narrations: SHARED.narrations.filter(
        (item) => !(item.pageNo === 3 && item.part === 'option-b'),
      ),
    })
    const story = readerStory(withoutB, urlOf)
    const plan = audiobookPlan(story, 'b')
    expect(plan.kind).toBe('missing')
    if (plan.kind !== 'missing') return
    expect(plan.missing.map(describeClip)).toEqual(['第 3 页的选项 B'])
  })
})

describe('audiobookPlan · 独读版', () => {
  it('顺序跟着 next 走，不跟着节点表的数组顺序走', () => {
    // 表里排成 3、1、2；路是 1 → 2 → 3
    const shuffled = book({
      form: 'solo',
      rootId: 'n1',
      nodes: [node('n3', 3), node('n1', 1, ['n2']), node('n2', 2, ['n3'])],
      narrations: [narration(1), narration(2), narration(3)],
    })
    const plan = audiobookPlan(readerStory(shuffled, urlOf), null)
    expect(plan.kind).toBe('ready')
    if (plan.kind !== 'ready') return
    expect(plan.clips.map((clip) => clip.pageNo)).toEqual([1, 2, 3])
    expect(plan.clips.every((clip) => clip.part === 'body')).toBe(true)
    expect(plan.branch).toBeNull()
  })

  it('整本没有朗读：missing 报的是每一页，不是 ready', () => {
    const silent = book({
      form: 'solo',
      nodes: [node('n1', 1, ['n2']), node('n2', 2)],
      narrations: [],
    })
    const plan = audiobookPlan(readerStory(silent, urlOf), null)
    expect(plan.kind).toBe('missing')
    if (plan.kind !== 'missing') return
    expect(plan.missing.map((clip) => clip.pageNo)).toEqual([1, 2])
  })
})

describe('narrationAssetOf', () => {
  it('(页号, 段) → 盘上的路径；没有 part 的那条就是正文', () => {
    expect(narrationAssetOf(SHARED, { nodeId: 'n3', pageNo: 3, part: 'body' })).toBe(
      'books/b1/page-3-a1.mp3',
    )
    expect(narrationAssetOf(SHARED, { nodeId: 'n3', pageNo: 3, part: 'option-b' })).toBe(
      'books/b1/page-3-option-b-a1.mp3',
    )
  })

  it('清单里没有那一段：null（交给调用方说"第几页缺朗读"）', () => {
    const withoutB = book({
      form: 'shared',
      nodes: [...SHARED.tree.nodes],
      narrations: SHARED.narrations.filter(
        (item) => !(item.pageNo === 3 && item.part === 'option-b'),
      ),
    })
    expect(narrationAssetOf(withoutB, { nodeId: 'n3', pageNo: 3, part: 'option-b' })).toBeNull()
  })
})

describe('describeClip', () => {
  it('四段各有各的说法', () => {
    const clip = (part: AudiobookClip['part']): string =>
      describeClip({ nodeId: 'n1', pageNo: 7, part })
    expect([clip('body'), clip('prompt'), clip('option-a'), clip('option-b')]).toEqual([
      '第 7 页的朗读',
      '第 7 页的引导提问',
      '第 7 页的选项 A',
      '第 7 页的选项 B',
    ])
  })
})
