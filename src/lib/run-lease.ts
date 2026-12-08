/**
 * run-lease.ts —— 一本书这一轮"是谁在写"的租约：一个键、一个文件、一条心跳
 *
 * 为什么要有它（2026-12-08，国赛工单 4）
 *
 * 在这之前"这本书在跑"只记在**进程里**：`books-runtime.ts` 的 `globalThis` 集合，
 * 加上 `mcp/tools.ts` 自己的一个 `Map`。两个地方都只挡得住自己那个进程。而这本书
 * 现在有**两个**入口在写：浏览器那一侧的 Next 路由（整本 / 单页 / 重写一版）与
 * MCP server（`illustrate_book` / 新的两条写工具）——它们是两个 node 进程。
 * 两条路同时开跑的坏法很具体：一份日志被两轮事件交叉写入，后收尾的那一轮覆盖
 * `book.json`，而**额度会被扣两次**（两边各自在自己进程里看"没有人在跑"）。
 *
 * 三条决定：
 *
 * 1. **落成文件，不用锁库。** 两个进程在同一台机器上，同一个资产根；
 *    一个文件 + 原子创建就够了。多机部署是另一件事，那时要换的是这个 `LeaseStore`
 *    的实现（接口就是照着"将来能换"划的）。
 * 2. **占位用 `open(path,'wx')`（O_CREAT|O_EXCL），不是"先读再写"。** 后者在
 *    "读的时候没人、写的时候有人"那一瞬就会两方都以为占到了。EXCL 创建是内核保证的原子性。
 * 3. **接管用 `rename` 把旧锁挪走，不是 `unlink`。** 两个人同时判定同一把锁过期时，
 *    只有一个人挪得动它（另一个拿到 ENOENT），于是只有一个接管者会走到"重新创建"。
 *    挪走之后还要回头读一眼**挪的是不是刚才判定过期的那一把**：如果这中间别人已经
 *    接管并建了新锁，我们挪走的是他的活锁——那就还回去并让这一轮失败（对方的
 *    心跳也会发现它丢了锁，见 `createRunLeases` 里 `touch` 那一支）。
 *
 * ★ 仍然欠着的（写进 `docs/known-tradeoffs.md`，不假装解决了）：
 *   - 心跳停了 90 秒才会被接管。一个被接管的旧进程如果没死透又活过来，它手里那一轮
 *     已经写到一半，我们**不会**去打断它（打断一次出图比"可能写重一份"更贵）。
 *     所以接管的前提是"对方真的没了"，而这里只能量到"它 90 秒没说话"。
 *   - 时间是本机时钟（同一台机器，不涉及时钟漂移）。
 *   - 资产根不可写时退化成"进程内"，与没有这个文件之前一样——不因为锁文件写不进去
 *     就让整条出图路 500。那一档会在 stderr 上说一句（只此一次）。
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** 心跳间隔。★ 与 `LEASE_TTL_MS` 是咬合的两个数：TTL 是心跳的 9 倍 */
export const HEARTBEAT_MS = 10_000
/** 多久没心跳算"这个进程没了"。见文件头：它量的是沉默，不是死亡 */
export const LEASE_TTL_MS = 90_000

export type LeaseRecord = {
  /** 这一把的持有凭证。释放/心跳都要拿它比对——光凭键删文件会放掉别人的锁 */
  token: string
  pid: number
  /** `runKeyOf(userId, bookId)`。只给排障读，不参与判定 */
  key: string
  startedAt: number
  /** 最后一次心跳。TTL 就是按它算的 */
  touchedAt: number
}

/** 一枚还在生效的租约（`mine` = 本进程手里的那一把） */
export type LeaseInfo = LeaseRecord & { mine: boolean; ageMs: number }

/** 存储那一层。★ 注入的：`createRunLeases` 的判据因此可以用内存实现整条测一遍 */
export type LeaseStore = {
  /** 原子地占下这个键。占不到 = `null`（别人正持有，或这一轮被别人抢了） */
  tryAcquire: (record: LeaseRecord) => Promise<LeaseRecord | null>
  /** 心跳。`false` = 这个键已经不在我们手上了（过期被接管 / 文件被删） */
  touch: (key: string, token: string, at: number) => Promise<boolean>
  /** 放掉。令牌对不上就什么都不做（那已经不是我们的锁了） */
  release: (key: string, token: string) => Promise<void>
  /** 现在谁活着。没有 / 已过期 → `null` */
  peek: (key: string) => Promise<LeaseRecord | null>
}

type Clock = () => number

const alive = (record: LeaseRecord | null, now: number, ttlMs: number): LeaseRecord | null =>
  record !== null && now - record.touchedAt <= ttlMs ? record : null

/* ─────────────────── 内存实现（测试与"盘不可写"的退化档） ─────────────────── */

export function createMemoryLeaseStore(options: { now?: Clock; ttlMs?: number } = {}): LeaseStore {
  const now = options.now ?? (() => Date.now())
  const ttlMs = options.ttlMs ?? LEASE_TTL_MS
  const held = new Map<string, LeaseRecord>()
  return {
    async tryAcquire(record) {
      const current = alive(held.get(record.key) ?? null, now(), ttlMs)
      if (current) return null
      held.set(record.key, record)
      return record
    },
    async touch(key, token, at) {
      const current = alive(held.get(key) ?? null, now(), ttlMs)
      if (!current || current.token !== token) return false
      held.set(key, { ...current, touchedAt: at })
      return true
    },
    async release(key, token) {
      if (held.get(key)?.token === token) held.delete(key)
    },
    async peek(key) {
      return alive(held.get(key) ?? null, now(), ttlMs)
    },
  }
}

/* ─────────────────── 文件实现（两个进程真正共用的那一份） ─────────────────── */

/**
 * 租约文件的名字。
 *
 * 键里带着 userId（`runKeyOf`），直接拿它当文件名会碰到 `/` 与各平台不认的字符；
 * 取摘要还顺带把"书号是用户可猜的"变成了"文件夹里看不出是谁的书"。长度取 24 位十六进制：
 * 同一台机器上撞一次的概率比磁盘坏掉还低，而名字短一点，出错信息里放得下。
 */
export function leaseFileNameOf(key: string): string {
  return `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.json`
}

export function createFileLeaseStore(
  /**
   * 目录。★ 收函数而不是字符串：资产根是**每次调用时**读的（`ASSET_ROOT` 在测试里
   * 一个个换临时目录），模块加载时定死的话，第二个测试写的是第一个测试的目录。
   */
  dir: string | (() => string),
  options: { now?: Clock; ttlMs?: number } = {},
): LeaseStore {
  const now = options.now ?? (() => Date.now())
  const ttlMs = options.ttlMs ?? LEASE_TTL_MS
  const dirOf = typeof dir === 'string' ? () => dir : dir

  /**
   * 目录建一次。`mkdir recursive` 本身是幂等的；缓存是为了不在每次心跳上打一次系统调用。
   * ★ 缓存要连**目录**一起记。只记一个 promise 的话，头一个目录建好之后，
   *   资产根换了（测试一个个换临时目录；生产上不会）新目录就永远没人建——
   *   `open` 回 ENOENT，租约悄悄退化成进程内，症状与完全没有锁时一模一样。
   *   实测：`pnpm vitest run` 里 9 条 `[run-lease] 租约文件不可写` 全是这么来的。
   * ★ 失败不缓存：这一轮盘不可写，下一轮可能就好了。
   */
  let ready: { dir: string; promise: Promise<void> } | null = null
  const ensureDir = (path: string): Promise<void> => {
    const dir = dirname(path)
    if (ready?.dir === dir) return ready.promise
    const promise = mkdir(dir, { recursive: true }).then(
      () => undefined,
      (err: unknown) => {
        if (ready?.promise === promise) ready = null
        throw err
      },
    )
    ready = { dir, promise }
    return promise
  }

  const pathOf = (key: string): string => join(dirOf(), leaseFileNameOf(key))

  async function readAt(path: string): Promise<LeaseRecord | null> {
    try {
      const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
      return asRecord(parsed)
    } catch {
      // 半截 JSON（进程正好在写的时候被杀）与"没有这个文件"是同一件事：读不出来
      return null
    }
  }

  /** 原子创建。★ 这一层不许吞掉 EEXIST 之外的错误：盘不可写要让上面那一层知道 */
  async function createExclusive(path: string, record: LeaseRecord): Promise<boolean> {
    let handle
    try {
      handle = await open(path, 'wx')
    } catch (err) {
      if (isCode(err, 'EEXIST')) return false
      throw err
    }
    try {
      await handle.writeFile(JSON.stringify(record))
    } finally {
      await handle.close()
    }
    return true
  }

  return {
    async tryAcquire(record) {
      const path = pathOf(record.key)
      await ensureDir(path)

      if (await createExclusive(path, record)) return record

      const existing = await readAt(path)
      // 读不出来：文件刚被释放，或者正好在读与写之间。再原子试一次，成不成都到此为止
      if (!existing) return (await createExclusive(path, record)) ? record : null
      if (alive(existing, now(), ttlMs)) return null

      /* 过期了。接管：把它原子地挪走——只有一个人挪得动（见文件头第 3 条） */
      const aside = `${path}.stale-${record.token}`
      try {
        await rename(path, aside)
      } catch {
        // 别人先挪走了 / 它正好被原来的主人释放了。这一轮不抢，让调用方去说"正在忙"
        return null
      }
      const moved = await readAt(aside)
      if (!moved || moved.token !== existing.token) {
        // ★ 挪走的是别人刚建的那把活锁（ABA）：还回去，这一轮不抢。
        //   还回去失败也没关系——对方的心跳会发现它丢了锁（`touch` 回 false）。
        await rename(aside, path).catch(() => undefined)
        return null
      }
      await rm(aside, { force: true }).catch(() => undefined)
      return (await createExclusive(path, record)) ? record : null
    },

    async touch(key, token, at) {
      const path = pathOf(key)
      const current = alive(await readAt(path), now(), ttlMs)
      if (!current || current.token !== token) return false
      // ★ 覆盖写而不是原地改：租约文件只有持有人自己写，读的人要么读到旧的、
      //   要么读到新的，不会读到半截——半截 JSON 的坏处见 `readAt`
      await createTmpThenRename(path, { ...current, touchedAt: at })
      return true
    },

    async release(key, token) {
      const path = pathOf(key)
      const current = await readAt(path)
      if (current?.token !== token) return
      await rm(path, { force: true }).catch(() => undefined)
    },

    async peek(key) {
      const path = pathOf(key)
      try {
        return alive(await readAt(path), now(), ttlMs)
      } catch {
        // 目录还不存在（这一本从没跑过）：没有租约，不是错误
        return null
      }
    },
  }
}

/** 写临时文件再改名：读的人永远看不到半截。临时名带令牌，两个进程不会互相覆盖 */
async function createTmpThenRename(path: string, record: LeaseRecord): Promise<void> {
  const tmp = `${path}.${record.token}.tmp`
  const handle = await open(tmp, 'w')
  try {
    await handle.writeFile(JSON.stringify(record))
  } finally {
    await handle.close()
  }
  try {
    await rename(tmp, path)
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
}

function asRecord(raw: unknown): LeaseRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (typeof value['token'] !== 'string' || value['token'] === '') return null
  if (typeof value['key'] !== 'string') return null
  const pid = value['pid']
  const startedAt = value['startedAt']
  const touchedAt = value['touchedAt']
  if (typeof pid !== 'number' || typeof startedAt !== 'number') return null
  if (typeof touchedAt !== 'number' || !Number.isFinite(touchedAt)) return null
  return { token: value['token'], pid, key: value['key'], startedAt, touchedAt }
}

function isCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === code
}

/* ─────────────────── 上面那一层的用法：占、心跳、放 ─────────────────── */

/**
 * 路由与工具真正拿在手里的那个东西。
 *
 * `acquire` 成功之后自动开一条心跳（`heartbeatMs`），`release` 关掉它。心跳失败
 * （锁被别人接管 / 文件被删）时**这一轮不会被打断**——见文件头那段"仍然欠着的"。
 * 这里只把那一把从本进程的账上摘掉，好让 `book_status` 照实说"它已经不归我了"。
 */
export type RunLeases = {
  acquire: (key: string) => Promise<boolean>
  release: (key: string) => Promise<void>
  /** 谁在跑。本进程手里的那一把优先（不读盘）；否则读盘 */
  peek: (key: string) => Promise<LeaseInfo | null>
}

export function createRunLeases(
  store: LeaseStore,
  options: { now?: Clock; heartbeatMs?: number; onError?: (err: unknown) => void } = {},
): RunLeases {
  const now = options.now ?? (() => Date.now())
  const heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS
  /** 本进程手里的那几把：键 → 记录 + 心跳计时器 */
  const held = new Map<string, { record: LeaseRecord; timer: ReturnType<typeof setInterval> }>()

  const stop = (key: string): void => {
    const current = held.get(key)
    if (!current) return
    clearInterval(current.timer)
    held.delete(key)
  }

  return {
    async acquire(key) {
      // 本进程先挡一道：同一个键第二次 acquire 不该去碰盘（也不必等一次系统调用）
      if (held.has(key)) return false
      const at = now()
      const record: LeaseRecord = {
        token: randomUUID(),
        pid: process.pid,
        key,
        startedAt: at,
        touchedAt: at,
      }
      let acquired: LeaseRecord | null
      try {
        acquired = await store.tryAcquire(record)
      } catch (err) {
        /* ★ 盘不可写（只读部署、目录权限）：退化成进程内，与没有这个文件之前一样。
           不因为锁文件写不进去就让整条出图路 500——锁是防重复，不是数据的家。 */
        options.onError?.(err)
        acquired = record
      }
      if (!acquired) return false

      const timer = setInterval(() => {
        void store
          .touch(key, record.token, now())
          .then((ok) => {
            if (!ok) stop(key)
          })
          .catch(() => undefined)
      }, heartbeatMs)
      // ★ 不许让一条心跳把进程留住（脚本与 vitest 会在跑完之后挂在这里）
      timer.unref?.()
      held.set(key, { record, timer })
      return true
    },

    async release(key) {
      const current = held.get(key)
      if (!current) return
      stop(key)
      await store.release(key, current.record.token).catch(() => undefined)
    },

    async peek(key) {
      const mine = held.get(key)
      if (mine) {
        const at = now()
        return { ...mine.record, touchedAt: at, mine: true, ageMs: at - mine.record.startedAt }
      }
      try {
        const record = await store.peek(key)
        if (!record) return null
        const at = now()
        return { ...record, mine: false, ageMs: at - record.startedAt }
      } catch {
        return null
      }
    },
  }
}
