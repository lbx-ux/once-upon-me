/**
 * rag-child.test.ts —— 检索按孩子分池（2026-12-07）
 *
 * 一个家长账号下可以有好几个孩子（`ChildProfile` 是复数，孩子墙上就是这么排的）。
 * 老的边界只到 `owner = u/<userId>`，于是一个 6 岁的和 3 岁的孩子共用一个池子——
 * 老二开书时，老大书里的句子被当作"这个孩子写过的"送进提示词。
 * 那不是隐私泄露（同一个家），但它是一件错的参考：那些句子写的是另一个孩子。
 *
 * 这一份只测一件事：**知道是哪个孩子在开书时，另一个孩子的书一条都取不到**。
 * 判据写成硬否定（不是"少了"，是"一条都没有"），因为"少一点"会在真语料上
 * 被 top-k 与阈值盖过去，读起来像是正常现象。
 *
 * ★ 不知道是谁的那一档（脚本、测试、只报了 owner 的调用方）保持老行为：
 *   不收窄。收窄需要这一格，而这一格缺席时我们没有权利替它猜一个孩子。
 */

import { describe, expect, it } from 'vitest'

import { createMemoryStore } from '../engine/providers/stores.ts'
import { storyPathOf, type StoryDraft } from '../story-draft.ts'
import { buildRagIndex } from './corpus.ts'
import { createPlanRetriever, ownChunksOf } from './load.ts'

/** 一本写完故事的书。`childId` 缺省 = 2026-12-07 之前落盘的那一种 */
function draftOf(input: {
  bookId: string
  title: string
  childId?: string
  pages: readonly string[]
}): StoryDraft {
  return {
    bookId: input.bookId,
    input: {
      child: {
        ...(input.childId === undefined ? {} : { childId: input.childId }),
        name: '小乐',
        nameReading: 'xiǎo lè',
        ageBand: '4-6',
        gender: 'girl',
        lookTags: [],
        interestTags: [],
      } as StoryDraft['input']['child'],
      cardId: 'card-1',
      cardRevision: 1,
      theme: 'cloud',
      form: 'solo',
    },
    doc: {
      title: input.title,
      nodes: input.pages.map((line) => ({
        scene: '',
        body: [line],
        imagePrompt: '窗外的云',
        mood: 'wonder',
      })),
    },
    provenance: { modelId: 'fake', promptVersion: 'story-plan@v7', attempts: 1 },
    planMs: 10,
    createdAt: 1,
  }
}

/** 一份只有一条样书条目的种子索引（这一份不测种子，测的是自家那侧的边界） */
const SEED = buildRagIndex(
  [
    {
      id: 'library/cloud#s1',
      kind: 'spread',
      owner: 'library',
      ageBand: '4-6',
      theme: 'cloud',
      form: '*',
      text: '云在变\n天上有一朵云，正在慢慢地变形状。',
      source: '样书《小飞看见的那朵云》第 2 跨页 · 云在变',
    },
  ],
  0,
)

/** 两个孩子的书：老大的两本、老二的一本。老二那本里有一个只属于他的东西 */
async function storeWithTwoKids() {
  const store = createMemoryStore()
  await store.putJson({
    path: storyPathOf('bk_a1'),
    value: draftOf({
      bookId: 'bk_a1',
      title: '老大的陀螺',
      childId: 'c_a',
      pages: ['老大把陀螺抽得转个不停。', '陀螺在客厅地板上转了很久。'],
    }),
  })
  await store.putJson({
    path: storyPathOf('bk_a2'),
    value: draftOf({
      bookId: 'bk_a2',
      title: '老大的第二次',
      childId: 'c_a',
      pages: ['老大又拿出那个陀螺。'],
    }),
  })
  await store.putJson({
    path: storyPathOf('bk_b1'),
    value: draftOf({
      bookId: 'bk_b1',
      title: '老二的雪橇',
      childId: 'c_b',
      pages: ['老二坐着雪橇从坡上滑下来。', '雪橇停在雪堆旁边。', '老二抱着雪橇回家了。'],
    }),
  })
  return store
}

const input = {
  childName: '小乐',
  nameReading: 'xiǎo lè',
  ageBand: '4-6' as const,
  interestTags: ['雪橇'],
  lookTags: [],
  theme: 'cloud',
  wish: '雪橇从坡上滑下来',
  form: 'solo' as const,
  pages: 3,
}

/** 两栏里所有取到的 chunk id（正反一起看——漏在反例那栏同样是错的） */
function idsOf(pair: Awaited<ReturnType<ReturnType<typeof createPlanRetriever>>>): string[] {
  return [...pair.pair.examples, ...pair.pair.avoids].map((hit) => hit.chunk.id)
}

describe('ownChunksOf：孩子这一格从草稿里读出来', () => {
  it('草稿里有 childId → 每一条 chunk 都带上它', async () => {
    const chunks = await ownChunksOf(await storeWithTwoKids(), 'u/12')
    expect(chunks.filter((chunk) => chunk.id.startsWith('u/12/books/bk_b1'))).toHaveLength(3)
    for (const chunk of chunks) {
      expect(chunk.childId).toBe(chunk.id.includes('bk_b1') ? 'c_b' : 'c_a')
    }
  })

  it('★ 老草稿没有 childId → 那一条也没有（不补一个默认值）', async () => {
    const store = createMemoryStore()
    await store.putJson({
      path: storyPathOf('bk_legacy'),
      value: draftOf({
        bookId: 'bk_legacy',
        title: '很早以前的那本',
        pages: ['很早就写过的一页。'],
      }),
    })
    const chunks = await ownChunksOf(store, 'u/12')
    expect(chunks).toHaveLength(1)
    expect('childId' in (chunks[0] ?? {})).toBe(false)
  })
})

describe('检索：另一个孩子的书一条都取不到', () => {
  it('★ 老二开书：老大那两本（4 页）一条都不在结果里', async () => {
    const retriever = createPlanRetriever({
      store: await storeWithTwoKids(),
      owner: 'u/12',
      seed: SEED,
      k: 10,
      minScore: 0,
      narrowedMinScore: 0,
    })
    const result = await retriever({ ...input, childId: 'c_b' })
    const ids = idsOf(result)

    expect(ids.some((id) => id.includes('bk_a1'))).toBe(false)
    expect(ids.some((id) => id.includes('bk_a2'))).toBe(false)
    // 他自己的那本取得到，而且是三页都在
    expect(ids.filter((id) => id.includes('bk_b1'))).toHaveLength(3)
    // 样书不属于任何孩子，照常准入
    expect(ids).toContain('library/cloud#s1')
    // 检索确实跑了（而不是"没跑成但看起来像没取到"）
    expect(result.corpusVersion).not.toBeNull()
  })

  it('同一个孩子就取得到：老大的书还在他自己的池子里', async () => {
    const retriever = createPlanRetriever({
      store: await storeWithTwoKids(),
      owner: 'u/12',
      seed: SEED,
      k: 10,
      minScore: 0,
      narrowedMinScore: 0,
    })
    const result = await retriever({ ...input, childId: 'c_a' })
    const ids = idsOf(result)

    expect(ids.filter((id) => id.includes('bk_a1'))).toHaveLength(2)
    expect(ids.filter((id) => id.includes('bk_a2'))).toHaveLength(1)
    expect(ids.some((id) => id.includes('bk_b1'))).toBe(false)
    expect(result.corpusVersion).not.toBeNull()
  })

  it('没人说是哪个孩子（脚本 / 测试那一档）：不收窄，与这一天之前相同', async () => {
    const retriever = createPlanRetriever({
      store: await storeWithTwoKids(),
      owner: 'u/12',
      seed: SEED,
      k: 10,
      minScore: 0,
      narrowedMinScore: 0,
    })
    const ids = idsOf(await retriever(input))
    expect(ids.some((id) => id.includes('bk_a1'))).toBe(true)
    expect(ids.some((id) => id.includes('bk_b1'))).toBe(true)
  })

  it('★ 认不出是谁的老书：在这个孩子名下取不到（收严的方向只有一个）', async () => {
    const store = await storeWithTwoKids()
    await store.putJson({
      path: storyPathOf('bk_legacy'),
      value: draftOf({
        bookId: 'bk_legacy',
        title: '很早以前的那本',
        pages: ['很早就写过的一页。'],
      }),
    })
    const retriever = createPlanRetriever({
      store,
      owner: 'u/12',
      seed: SEED,
      k: 10,
      minScore: 0,
      narrowedMinScore: 0,
    })
    const ids = idsOf(await retriever({ ...input, childId: 'c_b' }))
    expect(ids.some((id) => id.includes('bk_legacy'))).toBe(false)
  })
})
