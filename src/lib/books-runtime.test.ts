/**
 * books-runtime.test.ts —— 生成租约的键（2026-10-20 正确性通读时补的）
 *
 * 这本账挡的是"同一本书两轮同时跑"（一份日志被两轮事件交叉写入、后跑的把
 * `book.json` 覆盖掉）。它挡得对不对，全看键：
 *
 * - 键里少了 userId：甲在跑这本书时，乙点「开一本」会收到 409
 *   「这本书正在生成中」——一句关于别人的、他看不见的那本书的拒绝。
 *   这正是 `runKeyOf` 那段注释记下的那个 bug（书号是"卡 + 主题 + 形态"的指纹，
 *   不含账号，所以两个账号给同名孩子配同一个主题会推出同一个书号）。
 * - 键里多了别的东西（比如时间戳）：两次点击各拿一把锁，谁也挡不住谁，
 *   而并发保护那几行看上去完全正确。
 *
 * 两条都不靠读代码看得出来（症状都长得像"正常"），所以钉在这里。
 *
 * ★ 2026-12-08：这本账从"进程内的一个 Set"换成了磁盘上的租约文件（`run-lease.ts`），
 *   于是这一组用例多了两件要钉的事：① 每一次都要 `await`；② 资产根要指到一个临时
 *   目录，不然这个测试会往仓库的 `.out/web/.leases/` 里写文件，而且那份文件会活到
 *   下一次跑（TTL 90 秒）——症状是"第一次跑绿、第二次跑红"。
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { isRunning, finishRun, runKeyOf, tryStartRun } from './books-runtime.ts'

let root = ''
let previous: string | undefined

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'once-run-lease-'))
  previous = process.env['ASSET_ROOT']
  process.env['ASSET_ROOT'] = root
})

afterAll(async () => {
  if (previous === undefined) delete process.env['ASSET_ROOT']
  else process.env['ASSET_ROOT'] = previous
  await rm(root, { recursive: true, force: true })
})

describe('生成租约', () => {
  it('同一个人的同一本书：挡住第二次', async () => {
    const key = runKeyOf('1', 'kid-ab-9f2c1a4b7e30')
    expect(await tryStartRun(key)).toBe(true)
    expect(await tryStartRun(key)).toBe(false)
    await finishRun(key)
    expect(await isRunning(key)).toBe(false)
  })

  it('★ 租约键按人分开：甲在跑，乙不受影响（工单 16 那条）', async () => {
    const book = 'kid-ab-9f2c1a4b7e30'
    const mine = runKeyOf('1', book)
    const theirs = runKeyOf('7', book)
    expect(mine).not.toBe(theirs)

    expect(await tryStartRun(mine)).toBe(true)
    expect(await tryStartRun(theirs)).toBe(true)

    // ★ 放掉自己那把不许把别人那把也放掉（`finishRun` 删的是一个键，不是"整本"）
    await finishRun(mine)
    expect(await isRunning(mine)).toBe(false)
    expect(await isRunning(theirs)).toBe(true)
    await finishRun(theirs)
  })

  it('键里真的带着是谁（不是只有书号）', () => {
    expect(runKeyOf('1', 'bk')).toBe('1/bk')
    expect(runKeyOf('1', 'bk')).not.toBe('bk')
  })
})
