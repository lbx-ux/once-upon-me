/**
 * books-runtime.ts —— 服务端这一侧"这本书现在有没有人在跑"的那本账
 *
 * 三样东西，都是 Route Handler 要用、而引擎不该知道的：
 *
 * 1. 资产根（`ASSET_ROOT`，缺省 `.out/web`）。引擎拿到的是 store，不是路径；
 *    路径这件事属于"这次跑在哪儿"，是运行时的决定。
 * 2. 在跑的这本书的租约。书号是"卡 + 主题指纹"（不含时间戳），
 *    所以同一份表单连点两次会写同一个目录：一份日志被两轮事件交叉写入，
 *    后跑的那轮还会把前一轮的 `book.json` 覆盖掉。挡法只有一个——按书号串起来。
 * 3. 一份书的存在性查询（`bookExists`），给重放的收尾帧用。
 *    它收的是 store（工单 16 起）：查的是"你这一片里有没有"，不是"盘上有没有"。
 *
 * ★ 2026-12-08 换过一次底：原来是 `globalThis` 上的一个 `Set`，只挡得住本进程。
 *    MCP server 是**另一个进程**（它也有自己的 `illustrate_book`），两边的账互相
 *    看不见——症状是"额度被扣了两次、书被两轮覆盖"，而两边的代码各自看都对。
 *    现在这本账落在磁盘上（`run-lease.ts`），两个进程看同一个文件。原来的
 *    `Set` 保留了一半作用：本进程手里的那几把记在 `createRunLeases` 里，
 *    `isRunning` 先看它、再看盘。
 *
 * 租约文件在资产根的 `.leases/` 下（不是用户那一片里）：它是**运行状态**，
 *   不是用户的资产——跟着用户片走的话，导出、备份、`check-family-data` 都会看见它。
 *   文件名是 `runKeyOf` 的摘要，所以两个人同一个书号不会互相挡（见 `runKeyOf`）。
 */

import { resolve, join } from 'node:path'
import { manifestPathOf } from './engine/index.ts'
import type { AssetStore } from './engine/providers/types.ts'
import {
  HEARTBEAT_MS,
  LEASE_TTL_MS,
  createFileLeaseStore,
  createRunLeases,
  type LeaseInfo,
  type RunLeases,
} from './run-lease.ts'

export { HEARTBEAT_MS, LEASE_TTL_MS }

export const DEFAULT_ASSET_ROOT = '.out/web'

/** 租约目录（资产根之下）。★ 点开头：一眼看得出它不是用户内容 */
export const LEASE_DIR = '.leases'

export function assetRoot(): string {
  const raw = process.env['ASSET_ROOT']?.trim()
  return resolve(raw && raw !== '' ? raw : DEFAULT_ASSET_ROOT)
}

const RUN_LEASES = Symbol.for('once-upon-me.run-leases')

type LeasesHost = typeof globalThis & { [RUN_LEASES]?: RunLeases }

/**
 * 进程级的那一个实例。用 `Symbol.for` 做键：同一个符号在整个进程里只有一个，
 * 哪怕这个模块被编译进了两份 bundle、被实例化了两次（dev 下每个 Route Handler
 * 各自编译、各自实例化，这是实测过的）。
 *
 * 目录收的是函数：`ASSET_ROOT` 每读一次都是当下的值（测试一个个换临时目录）。
 */
function runLeases(): RunLeases {
  const host = globalThis as LeasesHost
  host[RUN_LEASES] ??= createRunLeases(
    createFileLeaseStore(() => join(assetRoot(), LEASE_DIR)),
    {
      onError: (err: unknown) => {
        // 盘不可写：退化成进程内。说一句就够，不打断这一轮（见 `run-lease.ts` 文件头）
        const message = err instanceof Error ? err.message : String(err)
        process.stderr.write(`[run-lease] 租约文件不可写，退化成进程内：${message}\n`)
      },
    },
  )
  return host[RUN_LEASES]
}

/**
 * 给**另一个入口**造一份租约账（`mcp/server.mts` 用）。
 *
 * 为什么它不能直接用上面那个进程级实例：MCP 的 `--asset-root` 是入口自己从命令行
 *   解析出来的，**没有写回 `process.env`**（那条命令行属于客户端配置，不是这个进程
 *   的环境）。所以那边如果调 `assetRoot()`，拿到的是 `.out/web`，而它的 store 读的是
 *   命令行给的那个目录——两边的锁落在不同地方，症状与这次要修的洞一模一样：
 *   两个进程各自看"没有人在跑"，同一本书开画两次、额度扣两次。
 *
 * 收字符串而不是回调：入口已经把目录解析好了（`resolve(arg('asset-root') || assetRoot())`），
 *   再让它跟着 `ASSET_ROOT` 变，反而会与它自己那份 store 漂开。
 */
export function createDiskRunLeases(dir: string): RunLeases {
  return createRunLeases(createFileLeaseStore(dir), {
    onError: (err: unknown) => {
      const message = err instanceof Error ? err.message : String(err)
      process.stderr.write(`[run-lease] 租约文件不可写，退化成进程内：${message}\n`)
    },
  })
}

/**
 * 这本书这一轮的租约键。
 *
 * 为什么键里要带上是谁：书号是"卡 + 版 + 形态 + 主题"的指纹，
 *   既不含时间戳也不含账号（`bookIdOf` 那段）。所以两个账号给同名孩子
 *   配同一个主题，推出来是同一个书号。不带这一截的话，甲在跑的时候
 *   乙点"开一本"会收到 409「这本书正在生成中」——
 *   一句关于别人的、他看不见的那本书的拒绝。
 *   它不是第二份归属记录（归属只在磁盘的 `u/<id>/` 前缀上）：
 *   这是一把锁的名字，锁的名字里带主人是常态。
 */
export function runKeyOf(userId: string, bookId: string): string {
  return `${userId}/${bookId}`
}

/**
 * 拿这本书的租约。已经在跑就返回 false（调用方给一句人话，别静默排队）。
 *
 * 记得在 `finally` 里 `finishRun`：租约过期靠心跳，而心跳是在这个进程里跑的——
 * 进程活着、这一轮却提前返回了，不还租约的话，这本书要等到进程退出（心跳停）
 * 或者 90 秒 TTL 之后才放得出来。
 */
export async function tryStartRun(key: string): Promise<boolean> {
  return runLeases().acquire(key)
}

export async function finishRun(key: string): Promise<void> {
  await runLeases().release(key)
}

export async function isRunning(key: string): Promise<boolean> {
  return (await runLeases().peek(key)) !== null
}

/** 谁在跑（`book_status` 要说清"是不是本进程、从什么时候起"）。没有 → null */
export async function peekRun(key: string): Promise<LeaseInfo | null> {
  return runLeases().peek(key)
}

/**
 * 成品在不在。判据是清单文件（`book.json` 是最后写的那一件，见 runBook 的收尾顺序）。
 *
 * 2026-10-17（工单 16）：收 store，不收书号。原来它自己 `readFile(join(assetRoot(), …))`，
 *   也就是永远问"根上有没有这本"。加了归属之后那会坏在两处：
 *   `POST /api/books` 的 409「这个主题你已经有一本了」会变成"别人有过这个主题，所以你不许做"
 *   ——既是误伤，也是把别人的存在性泄漏给一个陌生人。
 *   改成走 store 之后这件事写不错：读者手上就是那一片。
 */
export async function bookExists(store: AssetStore, bookId: string): Promise<boolean> {
  return store.exists(manifestPathOf(bookId))
}
