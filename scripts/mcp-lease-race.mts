/**
 * mcp-lease-race.mts —— 「两个进程只花一次」这条保证的量具（2026-12-08，国赛工单 4）
 *
 * 三格，越往后越接近那条出事的现场：
 *
 * | # | 怎么量 | 判据 | 量的是什么 |
 * | - | ------ | ---- | ---------- |
 * | 1 | 起**两个真进程**，同时对同一把键 `acquire` | 恰好一个 `HELD`、一个 `BUSY` | 文件锁本身（`open(…,'wx')`）在跨进程时成立 |
 * | 2 | 一个外部进程占着 `1/<书号>`，真 MCP server 调 `illustrate_book` | 拒；外部进程放掉之后再调 → 开工 | MCP 那一侧找的是**同一个文件**（目录与键都对），不是自己进程里那本账 |
 * | 3 | 两份 `createToolRuntime`、各持一份独立的磁盘租约账（等同两个进程的锁视图），并发调 `illustrate_book`，额度口是一个计数的假后端 | `spend` 恰好 1 次，另一次回「正在忙」 | 扣费那一行在锁**之后**：被挡的那条连 `spend` 都没发 |
 *
 * ★ 第 3 格为什么不是"两个真进程"：额度口在 server 里是按 `.env.local` 的账号
 *   现造的（`credit-port.ts`），外面塞不进一个计数替身。所以这一格在同一个进程里
 *   造**两份互不共享内存**的锁视图——锁的判定完全落在磁盘文件上（`run-lease.ts`），
 *   两份实例之间没有别的通路。第 1、2 格已经用真进程证明那份文件是跨进程的。
 * ★ 第 2 格是关键：如果 `--asset-root` 只改了 store、没改租约目录（这次修的洞），
 *   外部进程占着 `<root>/.leases` 时 server 会在**另一个目录**里拿到锁，
 *   于是照常开画——这一格当场红。
 *
 * ```bash
 * node scripts/mcp-lease-race.mts
 * node scripts/mcp-lease-race.mts --keep
 * ```
 */

import { spawn } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { createFileLeaseStore, createRunLeases } from '../src/lib/run-lease.ts'
import { createMemoryStore } from '../src/lib/engine/providers/stores.ts'
import { createToolRuntime } from '../src/lib/mcp/tools.ts'
import {
  STUB_CHILD,
  ensureStubCard,
  ensureStubChild,
  loadStubPlanJson,
  stubProviders,
} from '../src/lib/stub-fixture.ts'
import { runKeyOf } from '../src/lib/books-runtime.ts'

const OUT = resolve('.out/mcp-lease-race')
const PLAIN_LEASE = join(OUT, 'plain-lease')
const SERVER_ROOT = join(OUT, 'root')
const CREDIT_ROOT = join(OUT, 'credit')
const USER = '1'

/* ───────────── 子进程那一半：占住一把锁，等一会儿再放 ───────────── */

async function worker(): Promise<void> {
  const value = (name: string): string =>
    process.argv.find((one) => one.startsWith(`--${name}=`))?.slice(name.length + 3) ?? ''
  const dir = value('dir')
  const key = value('key')
  const ms = Number(value('ms') || '1000')
  const leases = createRunLeases(createFileLeaseStore(dir))
  const ok = await leases.acquire(key)
  process.stdout.write(ok ? 'HELD\n' : 'BUSY\n')
  await new Promise((done) => setTimeout(done, ms))
  if (ok) await leases.release(key)
  process.stdout.write('RELEASED\n')
}

/* ───────────── 主那一半 ───────────── */

type Json = Record<string, unknown>
type Received = {
  id: number | string | null
  method?: string
  params?: Json
  result?: Json
  error?: Json
}

class Client {
  private readonly child
  private buffer = ''
  private nextId = 1
  private readonly waiting = new Map<number, (message: Received) => void>()

  constructor(command: string, args: string[]) {
    this.child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk: string) => this.onData(chunk))
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) {
        if (line.trim() !== '') process.stdout.write(`  [server] ${line}\n`)
      }
    })
  }

  private onData(chunk: string): void {
    this.buffer += chunk
    for (let index = this.buffer.indexOf('\n'); index >= 0; index = this.buffer.indexOf('\n')) {
      const line = this.buffer.slice(0, index)
      this.buffer = this.buffer.slice(index + 1)
      if (line.trim() === '') continue
      const message = JSON.parse(line) as Received
      const id = message.id === null || message.id === undefined ? null : Number(message.id)
      if (id !== null && this.waiting.has(id)) {
        this.waiting.get(id)?.(message)
        this.waiting.delete(id)
      }
    }
  }

  request(method: string, params: Json = {}, timeoutMs = 120_000): Promise<Received> {
    const id = this.nextId
    this.nextId += 1
    return new Promise<Received>((done, fail) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        fail(new Error(`${method} 在 ${timeoutMs}ms 内没有回话`))
      }, timeoutMs)
      this.waiting.set(id, (message) => {
        clearTimeout(timer)
        done(message)
      })
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })
  }

  notify(method: string, params: Json = {}): void {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
  }

  stop(): void {
    this.child.stdin.end()
    this.child.kill()
  }
}

function textOf(result: Received): string {
  const content = (result.result?.['content'] as Json[] | undefined) ?? []
  return content
    .filter((one) => one['type'] === 'text')
    .map((one) => String(one['text'] ?? ''))
    .join('\n')
}

/** 起一个占锁的子进程，等它说 HELD */
function hold(
  key: string,
  dir: string,
  ms: number,
): Promise<{
  held: boolean
  exited: Promise<void>
  child: ReturnType<typeof spawn>
}> {
  const child = spawn(
    'node',
    ['scripts/mcp-lease-race.mts', '--worker', `--dir=${dir}`, `--key=${key}`, `--ms=${ms}`],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  return new Promise((done, fail) => {
    let output = ''
    const timer = setTimeout(() => fail(new Error(`${key}：占锁进程 15 秒没说话`)), 15_000)
    child.stdout.on('data', (chunk: string) => {
      output += chunk
      if (output.includes('HELD') || output.includes('BUSY')) {
        clearTimeout(timer)
        const exited = new Promise<void>((finish) => child.on('exit', () => finish()))
        done({ held: output.includes('HELD'), exited, child })
      }
    })
  })
}

type Check = { name: string; ok: boolean; detail: string }
const checks: Check[] = []

function check(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail })
  process.stdout.write(`  ${ok ? '[过]' : '[不过]'} ${name}：${detail}\n`)
}

function memoryLog() {
  const books = new Map<string, unknown[]>()
  return {
    pathOf: (bookId: string) => `books/${bookId}/events.jsonl`,
    async truncate(bookId: string) {
      books.set(bookId, [])
    },
    async append(bookId: string, event: unknown) {
      books.set(bookId, [...(books.get(bookId) ?? []), event])
    },
    async read(bookId: string) {
      return { events: [...(books.get(bookId) ?? [])], skipped: 0 }
    },
    async exists(bookId: string) {
      return (books.get(bookId) ?? []).length > 0
    },
  }
}

async function main(): Promise<void> {
  const keep = process.argv.includes('--keep')
  if (!keep) await rm(OUT, { recursive: true, force: true })
  await mkdir(PLAIN_LEASE, { recursive: true })
  await mkdir(SERVER_ROOT, { recursive: true })
  await mkdir(CREDIT_ROOT, { recursive: true })

  /* ── 第 1 格：两个真进程抢同一把 ── */
  process.stdout.write('\n① 两个真进程同时 acquire 同一把键\n')
  const [left, right] = await Promise.all([
    hold('race/probe', PLAIN_LEASE, 900),
    hold('race/probe', PLAIN_LEASE, 900),
  ])
  const winners = [left, right].filter((one) => one.held).length
  check('恰好一个拿到', winners === 1, `拿到的是 ${winners} 个（HELD/BUSY 各一才是对的）`)
  await Promise.all([left.exited, right.exited])

  /* ── 第 2 格：外部进程占着，真 server 要拒 ── */
  process.stdout.write('\n② 外部进程占着同一本书，MCP server 调 illustrate_book\n')
  const client = new Client('node', [
    'mcp/server.mts',
    `--user=${USER}`,
    '--mode=stub',
    `--asset-root=${SERVER_ROOT}`,
  ])
  try {
    await client.request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'mcp-lease-race.mts', version: '1.0.0' },
    })
    client.notify('notifications/initialized')
    const planned = await client.request(
      'tools/call',
      { name: 'plan_book', arguments: { child: 'xiaolu', theme: '租约探针' } },
      300_000,
    )
    const bookId = /书号 (\S+?)，/.exec(textOf(planned))?.[1] ?? ''
    check('先编一版拿到书号', bookId !== '', bookId)

    const holder = await hold(runKeyOf(USER, bookId), join(SERVER_ROOT, '.leases'), 4_000)
    check('外部进程占住了这本书的锁', holder.held, `键 ${runKeyOf(USER, bookId)}`)

    const refused = await client.request('tools/call', {
      name: 'illustrate_book',
      arguments: { bookId },
    })
    check(
      '★ server 拒（同一个文件才拒得出来）',
      refused.result?.['isError'] === true && /正在画|正在忙/.test(textOf(refused)),
      textOf(refused).split('\n')[0] ?? '',
    )

    // 先等它放掉：kill 掉的话是"进程没了"，不是"放掉了"（两条路都对，但这里要量后者）
    await holder.exited
    const started = await client.request('tools/call', {
      name: 'illustrate_book',
      arguments: { bookId },
    })
    check(
      '放掉之后再调 → 开工',
      textOf(started).includes('开工了'),
      textOf(started).split('\n')[0] ?? '',
    )
  } finally {
    client.stop()
  }

  /* ── 第 3 格：两份 runtime 并发，额度只扣一次 ── */
  process.stdout.write('\n③ 两份 runtime（各持一份磁盘租约账）并发开画\n')
  const store = createMemoryStore()
  const now = Date.now()
  await ensureStubChild(store, { now })
  const card = await ensureStubCard(store, { now })
  const planJson = await loadStubPlanJson()
  const stub = stubProviders(planJson)
  const providers = async () => ({
    mode: 'offline' as const,
    text: stub.text,
    image: stub.image,
    vision: null,
    voice: null,
    store,
  })

  const children = async () => [
    {
      profile: { ...STUB_CHILD, schemaVersion: 1, createdAt: now, updatedAt: now },
      source: 'runtime' as const,
      card: { cardId: card.cardId, revision: card.revision },
    },
  ]

  const spends: string[] = []
  const refunds: string[] = []
  const credits = {
    async spend(bookId: string) {
      spends.push(bookId)
      return { ok: true as const, data: { balance: 0 } }
    },
    async refund(bookId: string) {
      refunds.push(bookId)
      return { ok: true as const, data: { balance: 1 } }
    },
  }
  const log = memoryLog()
  /** 两份互不共享内存的锁视图：只有磁盘文件通着 */
  const leasesA = createRunLeases(createFileLeaseStore(join(CREDIT_ROOT, '.leases')))
  const leasesB = createRunLeases(createFileLeaseStore(join(CREDIT_ROOT, '.leases')))

  const planner = createToolRuntime({
    children,
    userId: USER,
    leases: leasesA,
    store,
    log,
    mode: 'stub',
    providers,
    credits,
    now: () => now,
  })
  const planned = await planner.call({
    name: 'plan_book',
    args: { child: STUB_CHILD.childId, theme: '扣费探针' },
    notify: () => undefined,
  })
  const bookId = /书号 (\S+?)，/.exec(planned.text)?.[1] ?? ''
  check('（第 3 格的）故事编好了', bookId !== '', bookId)

  const runtimeOf = (leases: ReturnType<typeof createRunLeases>) =>
    createToolRuntime({
      children,
      userId: USER,
      leases,
      store,
      log,
      mode: 'live',
      providers,
      credits,
      now: () => now,
    })

  const [first, second] = await Promise.all([
    runtimeOf(leasesA).call({
      name: 'illustrate_book',
      args: { bookId },
      notify: () => undefined,
    }),
    runtimeOf(leasesB).call({
      name: 'illustrate_book',
      args: { bookId },
      notify: () => undefined,
    }),
  ])
  const startedCount = [first, second].filter((one) => one.text.includes('开工了')).length
  const busyCount = [first, second].filter(
    (one) => one.isError === true && /正在画|正在忙/.test(one.text),
  ).length
  const bookIdOfSpends = spends.slice()

  // 等这一轮画完：判据要落在"磁盘上的这一本"，不是"返回了开工了"
  const until = Date.now() + 30_000
  while (Date.now() < until) {
    if (await store.exists(`books/${bookId}/book.json`)) break
    await new Promise((done) => setTimeout(done, 20))
  }
  check(
    '★ 只开了一条：一条「开工了」、一条「正在忙」',
    startedCount === 1 && busyCount === 1,
    `开工 ${startedCount} · 忙 ${busyCount}`,
  )
  check('★ 额度只扣了一次', bookIdOfSpends.length === 1, `spend 调用 ${bookIdOfSpends.length} 次`)
  check(
    '这一本真的画完了（判据不在返回的话里）',
    await store.exists(`books/${bookId}/book.json`),
    `books/${bookId}/book.json`,
  )

  const failed = checks.filter((one) => !one.ok)
  process.stdout.write(
    `\n${checks.length - failed.length}/${checks.length} 条过` +
      (failed.length > 0 ? `，不过的是：${failed.map((one) => one.name).join('、')}` : '') +
      `\n落点：${OUT}\n`,
  )
  process.exitCode = failed.length > 0 ? 1 : 0
}

const isWorker = process.argv.includes('--worker')
const run = isWorker ? worker() : main()
run.catch((err: unknown) => {
  process.stderr.write(
    `探针自己炸了：${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  )
  process.exitCode = 1
})
