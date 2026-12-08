/**
 * mcp-write.mts —— 两条写工具走真协议的那条路（2026-12-08，国赛工单 4）
 *
 * 它起一个真的 `mcp/server.mts`（stub 档，不联网、不花钱），按 JSON-RPC 一路做下去：
 *
 * | # | 做什么 | 判据 |
 * | - | ------ | ---- |
 * | 1 | `plan_book` 编一版 | 拿得到书号与指纹 |
 * | 2 | `edit_page` 改第 1 页正文 | 回一条**新**指纹；`read_book` 读回来是新句子 |
 * | 3 | 拿**旧**指纹再改一次 | 拒（「已经被改过」），`read_book` 仍是新句子 |
 * | 4 | 改成一版越线的字（打火机） | 拒（内容闸门），盘上不动 |
 * | 5 | `illustrate_book` 画完 | `book_status` 说「已经画完」 |
 * | 6 | `rerun_illustration` 重画第 2 页 | 回「第 2 页重画完了」，指纹不变 |
 * | 7 | 拿旧指纹重画 | 拒，且说清"额度也没动" |
 *
 * ★ 判据落在**读回来的那一面**，不是返回的那句话：工具回「改好了」而已、
 *   盘上没动，这个脚本会红在第 2 步的 `read_book` 上。
 * ★ 这一档是替身：出图是仓库里的 5 张成图，秒级，不产生费用。
 *
 * ```bash
 * node scripts/mcp-write.mts
 * node scripts/mcp-write.mts --keep   # 留下资产根手工看
 * ```
 */

import { spawn } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { resolve } from 'node:path'

const ROOT = resolve('.out/mcp-write')
const USER = '1'
const CHILD = 'xiaolu'
const THEME = '改稿与重画探针'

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
  readonly notifications: Received[] = []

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
      } else {
        this.notifications.push(message)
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

/* 记账 */

type Check = { name: string; ok: boolean; detail: string }
const checks: Check[] = []

function check(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail })
  process.stdout.write(`  ${ok ? '[过]' : '[不过]'} ${name}：${detail}\n`)
}

function textOf(result: Received): string {
  const content = (result.result?.['content'] as Json[] | undefined) ?? []
  return content
    .filter((one) => one['type'] === 'text')
    .map((one) => String(one['text'] ?? ''))
    .join('\n')
}

function isError(result: Received): boolean {
  return result.result?.['isError'] === true
}

function digestOf(text: string): string {
  return /故事指纹：([0-9a-f]{12})/.exec(text)?.[1] ?? ''
}

function firstLine(text: string): string {
  return text.split('\n')[0] ?? ''
}

async function main(): Promise<void> {
  const keep = process.argv.includes('--keep')
  if (!keep) await rm(ROOT, { recursive: true, force: true })
  await mkdir(ROOT, { recursive: true })

  const client = new Client('node', [
    'mcp/server.mts',
    `--user=${USER}`,
    '--mode=stub',
    `--asset-root=${ROOT}`,
  ])

  try {
    await client.request('initialize', {
      protocolVersion: '2025-06-18',
      clientInfo: { name: 'mcp-write.mts', version: '1.0.0' },
    })
    client.notify('notifications/initialized')

    process.stdout.write('\n① plan_book\n')
    const planned = await client.request(
      'tools/call',
      { name: 'plan_book', arguments: { child: CHILD, theme: THEME } },
      300_000,
    )
    const bookId = /书号 (\S+?)，/.exec(textOf(planned))?.[1] ?? ''
    check('编出一版', bookId !== '' && !isError(planned), firstLine(textOf(planned)))

    const read0 = await client.request('tools/call', {
      name: 'read_book',
      arguments: { bookId },
    })
    const digest0 = digestOf(textOf(read0))
    check('read_book 打得出一版指纹', digest0 !== '', digest0)

    process.stdout.write('\n② edit_page：改第 1 页正文\n')
    const edited = await client.request('tools/call', {
      name: 'edit_page',
      arguments: {
        bookId,
        pageNo: 1,
        expectedStoryDigest: digest0,
        body: ['雨停了，窗帘上只剩一滴水。'],
      },
    })
    const editedText = textOf(edited)
    const digest1 = /新指纹：([0-9a-f]{12})/.exec(editedText)?.[1] ?? ''
    check(
      '改成功，回了一条新指纹',
      !isError(edited) && digest1 !== '' && digest1 !== digest0,
      firstLine(editedText),
    )

    const read1 = await client.request('tools/call', {
      name: 'read_book',
      arguments: { bookId },
    })
    check(
      '★ 读回来就是新句子（判据在盘上，不在返回的那句话里）',
      textOf(read1).includes('雨停了，窗帘上只剩一滴水。') && digestOf(textOf(read1)) === digest1,
      digestOf(textOf(read1)),
    )

    process.stdout.write('\n③ 拿旧指纹再改一次（要拒）\n')
    const stale = await client.request('tools/call', {
      name: 'edit_page',
      arguments: {
        bookId,
        pageNo: 1,
        expectedStoryDigest: digest0,
        body: ['拿旧稿覆盖一句。'],
      },
    })
    const read2 = await client.request('tools/call', {
      name: 'read_book',
      arguments: { bookId },
    })
    check(
      '拒，而且盘上仍是刚才那句',
      isError(stale) &&
        textOf(stale).includes('已经被改过') &&
        textOf(read2).includes('雨停了，窗帘上只剩一滴水。') &&
        !textOf(read2).includes('拿旧稿覆盖一句。'),
      firstLine(textOf(stale)),
    )

    process.stdout.write('\n④ 越线的字（要拒）\n')
    const blocked = await client.request('tools/call', {
      name: 'edit_page',
      arguments: {
        bookId,
        pageNo: 1,
        expectedStoryDigest: digest1,
        body: ['他掏出打火机，点燃了窗帘。'],
      },
    })
    const read3 = await client.request('tools/call', {
      name: 'read_book',
      arguments: { bookId },
    })
    check(
      '拒（内容闸门），盘上一个字都没动',
      isError(blocked) &&
        textOf(blocked).includes('没过内容闸门') &&
        digestOf(textOf(read3)) === digest1,
      firstLine(textOf(blocked)),
    )

    process.stdout.write('\n⑤ illustrate_book（stub，等它画完）\n')
    const started = await client.request('tools/call', {
      name: 'illustrate_book',
      arguments: { bookId },
    })
    check('立刻返回「开工了」', textOf(started).includes('开工了'), firstLine(textOf(started)))

    const deadline = Date.now() + 180_000
    let status = ''
    while (Date.now() < deadline) {
      const one = await client.request('tools/call', {
        name: 'book_status',
        arguments: { bookId },
      })
      status = textOf(one)
      if (status.includes('已经画完')) break
      await new Promise((done) => setTimeout(done, 500))
    }
    check('等到画完', status.includes('已经画完'), firstLine(status))

    const drawnRead = await client.request('tools/call', {
      name: 'read_book',
      arguments: { bookId },
    })
    const drawnDigest = digestOf(textOf(drawnRead))
    check('画完之后指纹没变', drawnDigest === digest1, drawnDigest)

    process.stdout.write('\n⑥ rerun_illustration：重画第 2 页\n')
    const rerun = await client.request(
      'tools/call',
      {
        name: 'rerun_illustration',
        arguments: {
          bookId,
          pageNo: 2,
          expectedStoryDigest: drawnDigest,
          fixNote: '恐龙画得太凶了',
        },
      },
      300_000,
    )
    check(
      '重画完了，故事指纹不动',
      !isError(rerun) &&
        textOf(rerun).includes('第 2 页重画完了') &&
        textOf(rerun).includes(drawnDigest),
      firstLine(textOf(rerun)),
    )

    process.stdout.write('\n⑦ 拿错指纹重画（要拒）\n')
    const rerunStale = await client.request('tools/call', {
      name: 'rerun_illustration',
      arguments: { bookId, pageNo: 2, expectedStoryDigest: '000000000000' },
    })
    check(
      '拒，并说清额度也没动',
      isError(rerunStale) && textOf(rerunStale).includes('额度也没动'),
      firstLine(textOf(rerunStale)),
    )
  } finally {
    client.stop()
  }

  const failed = checks.filter((one) => !one.ok)
  process.stdout.write(
    `\n${checks.length - failed.length}/${checks.length} 条过` +
      (failed.length > 0 ? `，不过的是：${failed.map((one) => one.name).join('、')}` : '') +
      `\n资产根：${ROOT}\n`,
  )
  process.exitCode = failed.length > 0 ? 1 : 0
}

main().catch((err: unknown) => {
  process.stderr.write(
    `探针自己炸了：${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  )
  process.exitCode = 1
})
