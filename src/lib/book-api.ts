/**
 * book-api.ts —— 创作流那一次 `POST /api/books` 的请求契约（纯函数）
 *
 * 单独一个文件的理由：它是"浏览器传进来的东西"与"引擎的入参"之间唯一的关口。
 * 把关的代码写在 Route Handler 里，就只能靠手工发请求去测；写在这里，
 * 它可以被测试钉住（工单 09 §二 第 6 条：表单契约测试先行）。
 *
 * 校验的判据来自引擎的领域类型，不另立一套：
 *   `ageBand` 必须落在 `AGE_BANDS` 里、`form` 必须落在 `BOOK_FORMS` 里——
 *   都是 import 过来判的。抄一份字面量进来，就是"两处定义迟早会漂"的最小样本
 *   （漂了以后的症状是：表单能选中的年龄档，引擎拒绝）。
 *
 * 校验失败一次报全部，不是遇到第一个就返回。填表的人宁可一次看到三条，
 *   也不愿意改一条、提交、再看到下一条。
 */

import {
  AGE_BANDS,
  BOOK_FORMS,
  isGender,
  type AgeBand,
  type BookForm,
  type ChildProfile,
} from './engine/index.ts'
import { voiceIdProblem } from './voices/id.ts'

/** 草稿 / 成品。★ 判据的那一份在 `engine/domain.ts`（`Book.status` + `isDraft`） */
export type BookStatus = 'draft' | 'published'

export const BOOK_STATUSES: readonly BookStatus[] = ['draft', 'published']

/** 表单能提供的、以及 ADR-0008 要求的那几项 */
export type CreateBookBody = {
  child: ChildProfile
  /** 角色卡按 id 引用，不是把卡塞进请求体：卡是资产（ADR-0007），不是表单字段 */
  cardId: string
  cardRevision?: number
  theme: string
  wish?: string
  form: BookForm
  pages?: number
  /**
   * 这一本用哪个音色朗读（工单 02）。
   *
   * 不填就是"这一本不配音"——不是"用默认音色"。这一点是刻意的：
   *   引擎那边碰到没有 `voiceId` 会发一条非致命 error 如实说"这本书没有朗读"
   *   （`engine/index.ts`），而默认音色是产品概念，不是引擎概念（那行注释的原话）。
   *
   * 这个字段曾经整条缺席：`CreateBookBody` 上没有它、`toBookBody()` 也不传，
   *   于是从界面做出来的每一本书，引擎收到的都是 `undefined`——
   *   一次朗读都没有过。加上它才是"接了"，在此之前那条线只是看着接上了。
   */
  voiceId?: string
  /**
   * 这一轮做出来的是一份草稿还是一本成品（工单 03）。
   * 不填 = 不写这个字段（见 `Book.status` 的迁移决定：缺省 = 成品）。
   */
  status?: BookStatus
  /**
   * 接着某一本写（2026-12-07）。值是**那本书的书号**，也就是这个系列的锚点。
   *
   * 不填 = 独立一本。填了 = 这一本是那个系列的第 2 本、第 3 本……
   *   "第几本"由服务端数（`series-store.ts` 的 `seriesOrderOf`），不由客户端报：
   *   客户端只知道它点了哪本书，而"这个系列现在到第几本"是盘上的事实。
   * ★ 它不参与书号指纹（`bookIdOf` 只看卡 / 版 / 形态 / 主题）：给同一本书续两次、
   *   换一个主题就是另一本，这与"同一个主题做不出第二本"那条 409 不冲突。
   */
  seriesId?: string
  /**
   * provider 模式由调用方声明，不许 fallback 出来（providers/types.ts 的原话）。
   * 界面永远传 live；脚本与演示可以传 offline。
   */
  mode?: 'live' | 'offline'
  /**
   * ★ 这里原来有 `env?: Record<string, string | undefined>`（ADR-0008：用户在表单里
   * 填的模型与密钥随请求上来）。2026-10-17 之后它**整条退场**（ADR-0009）：
   * 密钥由站长分配，只从服务端的 `process.env` 来（`lib/settings/server-env.ts`）。
   *
   * ★ 这个字段是**删掉**的，不是"留着不用"：一个还在契约里的 `env` 会让下一个人
   * 以为"也许浏览器真的能指定密钥"，而那条路正是这一轮要关掉的东西。
   * 顺带，请求体里少了它，网络面板上就再也搜不到密钥这两个字。
   */
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; problems: string[] }

const MAX_TAGS = 8

/**
 * 「人写的一句话」的上界。★ 2026-10-20 导出它，因为消费它的人从一个变成了四个。
 *
 * 原来是这一条路由内部的一个数，而同一类东西（家长手打的一句话）在别的入口
 * 各有各的数——`rerun-api.ts` 的 `MAX_FIX_NOTE`、`optimize` 那条的 `MAX_WISH`、
 * `rewrite` 那条的 `MAX_REVISE_NOTE`。`rerun-api.ts` 的文件头把这条规矩写得很清楚：
 * 「同一类东西（人写的一句话）不该因为走了另一个入口就换一套长度规矩」，
 * 而它自己就是被这个数催出来的。四个数写死四处，就是四次各自漂移的机会。
 * 所以"开书时的主题与 wish"与"改稿要求"现在共用这一个：它们的下界都是"一句话"，
 *   上界也就该是同一个。`rerun-api.ts` 的 `MAX_BODY`（一页正文）不并进来——
 *   那是另一种东西（一页绘本的字），它有自己的量级。
 */
export const MAX_TEXT = 200

/**
 * 系列号的形状（2026-12-07）。它同时是书号的形状——系列号就是锚点那本书的书号。
 *
 * ★ 必须校验，因为它会被拼进路径（`series-store.ts` 的 `biblePathOf`：
 *   `series/<id>/bible.json`），而 `..` 与斜杠会跑出用户那一片。
 *   与 `engine/index.ts` 的 `isBookId` 同一个形状，两处各有各的读者：
 *   那一条守的是 URL 里的书号，这一条守的是请求体。
 * ★ 上界 64 与 `schemas/series.ts` 的 `seriesBibleCodec` 对齐。两边对不上时，
 *   一条合法的请求会写出一份**读不回来**的圣经，而症状是"续集永远没有圣经"——
 *   一句在界面上完全看不出来的坏法。
 */
const SERIES_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function strList(value: unknown, problems: string[], label: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    problems.push(`${label}要是一个数组`)
    return []
  }
  const items = value.map(str).filter((item) => item !== '')
  if (items.length > MAX_TAGS) problems.push(`${label}最多 ${MAX_TAGS} 个，收到 ${items.length} 个`)
  return items.slice(0, MAX_TAGS)
}

export function parseCreateBody(raw: unknown): ParseResult<CreateBookBody> {
  const problems: string[] = []
  const body = asRecord(raw)
  if (!body) return { ok: false, problems: ['请求体要是一个 JSON 对象'] }

  const childRaw = asRecord(body['child'])
  if (!childRaw) problems.push('缺 child（孩子是谁这一步没填完）')

  const name = str(childRaw?.['name'])
  if (!name) problems.push('孩子的名字没填')
  else if (name.length > 20) problems.push('孩子的名字太长了（20 字以内）')

  // 读音是必填：产品定义 Step 1 说"读错家长第一秒就发现"（多音字）
  const nameReading = str(childRaw?.['nameReading'])
  if (!nameReading) problems.push('名字的读音没确认')

  const ageBandRaw = str(childRaw?.['ageBand'])
  const ageBand = AGE_BANDS.find((item) => item === ageBandRaw)
  if (!ageBand) problems.push(`年龄档要是 ${AGE_BANDS.join(' / ')} 之一`)

  const childId = str(childRaw?.['childId']) || slugOf(name)
  if (!childId) problems.push('childId 缺失（表单层要生成它：中文名推不出 slug，这里不替它编一个）')

  const formRaw = str(body['form'])
  const form = BOOK_FORMS.find((item) => item === formRaw)
  if (!form) problems.push(`形态要是 ${BOOK_FORMS.join(' / ')} 之一`)

  const cardId = str(body['cardId'])
  if (!cardId) problems.push('没选角色卡')

  const theme = str(body['theme'])
  if (!theme) problems.push('主题没选（或者自由输入的那一句是空的）')
  else if (theme.length > MAX_TEXT) problems.push('主题太长了（200 字以内）')

  const wish = str(body['wish'])
  if (wish.length > MAX_TEXT) problems.push('"想让他得到什么"太长了（200 字以内）')

  const pagesRaw = body['pages']
  let pages: number | undefined
  if (pagesRaw !== undefined && pagesRaw !== null && pagesRaw !== '') {
    const value = Number(pagesRaw)
    // 上界取 30：产品定义的独读版是 20 页，留一点余量给实验；
    // 下界取 3：两页成不了一本书，而"一本书至少三页"是引擎那边的形状决定的
    if (!Number.isInteger(value) || value < 3 || value > 30) {
      problems.push('页数要是 3 到 30 之间的整数')
    } else pages = value
  }

  const modeRaw = str(body['mode'])
  let mode: 'live' | 'offline' | undefined
  if (modeRaw) {
    if (modeRaw !== 'live' && modeRaw !== 'offline') problems.push('mode 只能是 live / offline')
    else mode = modeRaw
  }

  // 音色 id 是厂商侧的一个标识（`longjielidou_v3.6`、或克隆来的 voice_id）。
  // ★ 这条判据 2026-10-18 从"64 字以内"改成了 `lib/voices/id.ts` 里那一条，
  //    起因是用户报「选自己生成的声音就报错」——量下来克隆出来的 id 是 68 字
  //    （厂商把 `qwen-audio-3.0-tts-flash` + prefix + 32 位随机拼起来了），
  //    而那 64 是当初猜的。长度与字符集两条判据、以及那次测量的完整记录都在那个文件里。
  //    ★ 它会被原样送去 TTS：判漏了报回来的错是"音色不存在"，与真正的问题隔着两层。
  const voiceId = str(body['voiceId'])
  const voiceIdIssue = voiceIdProblem(voiceId)
  if (voiceIdIssue) problems.push(voiceIdIssue)

  const statusRaw = str(body['status'])
  const status = BOOK_STATUSES.find((item) => item === statusRaw)
  if (statusRaw && !status) problems.push(`status 只能是 ${BOOK_STATUSES.join(' / ')} 之一`)

  /* 系列号（2026-12-07）。空串 = 独立一本，与"不传"是同一件事——
     与 `wish` / `voiceId` 那几格同一条写法：传一个空串进去，
     引擎那边"没填"与"填了个空的"就分不开了 */
  const seriesId = str(body['seriesId'])
  if (seriesId && !SERIES_ID_SHAPE.test(seriesId)) {
    problems.push('seriesId 只能是字母、数字、下划线、连字符（1–64 个）')
  }

  const lookTags = strList(childRaw?.['lookTags'], problems, '外貌标签')
  const interestTags = strList(childRaw?.['interestTags'], problems, '爱好标签')
  /**
   * 性别（2026-10-16 补）。★ 可选，与 `ChildProfile.gender` 一致：没填是一个合法状态
   * （老档案、示例孩子都没有这一栏），那时称号退回按外貌标签推。
   *
   * ★ 它为什么必须进这张表：这个字段决定逐页 prompt 里的那个称呼
   *   （小男孩 / 小女孩），而称呼决定模型画男孩还是画女孩。
   *   原来 `toBookBody` 根本不送它——用户在界面上选的那一档，跑到引擎那边就不见了，
   *   于是"我提供给你的是男孩子，生成出来有男孩有女孩子"。
   */
  const genderRaw = str(childRaw?.['gender'])
  const gender = isGender(genderRaw) ? genderRaw : undefined
  if (genderRaw && !gender) problems.push('性别只能是 boy / girl（不填就是没选）')

  if (problems.length > 0) return { ok: false, problems }

  return {
    ok: true,
    value: {
      child: {
        childId,
        name,
        nameReading,
        ageBand: ageBand as AgeBand,
        ...(gender ? { gender } : {}),
        lookTags,
        interestTags,
      },
      cardId,
      ...(typeof body['cardRevision'] === 'number'
        ? { cardRevision: body['cardRevision'] as number }
        : {}),
      theme,
      ...(wish ? { wish } : {}),
      form: form as BookForm,
      ...(pages !== undefined ? { pages } : {}),
      ...(voiceId ? { voiceId } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(seriesId ? { seriesId } : {}),
      ...(mode !== undefined ? { mode } : {}),
    },
  }
}

/**
 * 名字 → childId。
 *
 * 中文名推不出像样的 slug，所以这条只是兜底：真正的 childId 由表单层生成
 *   （它知道这是第几个孩子）。兜底返回空串让上面的校验报错，比编一个
 *   `child-<时间戳>` 更好——时间戳会让同一个孩子每提交一次就多一个身份，
 *   而"跨书复用同一张卡"正是这个产品的主张之一。
 */
function slugOf(name: string): string {
  return /^[a-zA-Z0-9_-]+$/.test(name) ? name.toLowerCase() : ''
}
