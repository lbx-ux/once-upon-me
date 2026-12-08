/**
 * run-lease.test.ts —— 两个进程「只有一个人能开画」这条保证的量具
 *
 * 这一组测的不是"能不能拿到锁"这一句话，而是四个**只会在真出事时才显形**的地方：
 *
 * 1. 同一把键第二个持有者拿不到。★ 两个 `createRunLeases` 实例共用一个 store，
 *    而不是同一个实例调两次——同一个实例有内存里的第一道短路（`held`），
 *    拿它当判据的话，盘上那一半根本量不到。
 * 2. 过了 TTL 能接管，而且**旧主人还回来时不许把新主人的锁删掉**（令牌对不上就什么都不做）。
 * 3. 心跳失败（锁被别人接管 / 文件被删）之后，本进程的账上要摘掉——
 *    不然 `book_status` 会一直说"是我在跑"，而它早就不在了。
 * 4. 盘不可写时退化成进程内：`acquire` 仍然成功，`onError` 只叫一次。
 *    ★ 这一条是刻意保留的坏法：锁是防重复，不是数据的家。
 * 5. 资产根换了之后新目录真的被建。`ensureDir` 的缓存按目录记，不按"建过一次"记——
 *    否则第二个根上 `open` 回 ENOENT，租约悄悄退化成进程内，而 `acquire` 照样回 true。
 *
 * 文件那一档用 `mkdtemp` 临时目录，不用仓库里的 `.out/web`：
 *   共用真实资产根的话，跑一次测试就会在那边留下几个租约文件（还是别人的书号）。
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  LEASE_TTL_MS,
  createFileLeaseStore,
  createMemoryLeaseStore,
  createRunLeases,
  leaseFileNameOf,
} from './run-lease.ts'

/** 心跳长到测试跑完也不会跳：这一组量的是占/放，不是心跳本身（那一条单独拨短） */
const NO_HEARTBEAT = 1_000_000

describe('内存 store：占、过期、放', () => {
  it('两本账共用一个 store：第二本拿不到，第一本放掉之后才拿得到', async () => {
    const store = createMemoryLeaseStore()
    const first = createRunLeases(store, { heartbeatMs: NO_HEARTBEAT })
    const second = createRunLeases(store, { heartbeatMs: NO_HEARTBEAT })

    expect(await first.acquire('1/book-a')).toBe(true)
    expect(await second.acquire('1/book-a')).toBe(false)
    // 不同的人同一个书号是两把锁（锁的名字里带主人，见 `runKeyOf`）
    expect(await second.acquire('2/book-a')).toBe(true)

    await first.release('1/book-a')
    expect(await second.acquire('1/book-a')).toBe(true)
  })

  it('90 秒没心跳才算没了：TTL 前一毫秒拿不到，过了就能接管', async () => {
    let at = 1_000
    const clock = (): number => at
    const store = createMemoryLeaseStore({ now: clock })
    const first = createRunLeases(store, { now: clock, heartbeatMs: NO_HEARTBEAT })
    const second = createRunLeases(store, { now: clock, heartbeatMs: NO_HEARTBEAT })

    expect(await first.acquire('k')).toBe(true)
    at += LEASE_TTL_MS
    expect(await second.acquire('k')).toBe(false)
    at += 1
    expect(await second.acquire('k')).toBe(true)
  })

  it('★ 心跳失败之后，本进程不再说"是我在跑"', async () => {
    const base = createMemoryLeaseStore()
    let touches = 0
    const store = {
      ...base,
      /** 每次心跳都回 false：等价于"这把锁已经被别人接管了" */
      async touch(): Promise<boolean> {
        touches += 1
        return false
      },
    }
    const leases = createRunLeases(store, { heartbeatMs: 5 })
    expect(await leases.acquire('k')).toBe(true)
    expect((await leases.peek('k'))?.mine).toBe(true)

    await vi.waitFor(async () => {
      // ★ 判据是 `mine` 翻成 false，不是 `peek` 变成 null：这一把在 store 上还活着
      //   （这个替身只是"心跳回话说不归你了"，并没有别人来接管）。
      //   写成 null 的话，测的其实是"锁消失了"，与这一条要量的那件事不是一件事。
      expect((await leases.peek('k'))?.mine).toBe(false)
    })
    expect(touches).toBeGreaterThan(0)
  })
})

describe('文件 store：两个进程真正共用的那一份', () => {
  let dir = ''

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'xzj-lease-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('文件名是键的摘要（书号与用户号都不该出现在目录里）', () => {
    expect(leaseFileNameOf('1/kid-x-7c1f0a9b2d34')).toMatch(/^[0-9a-f]{24}\.json$/)
    expect(leaseFileNameOf('1/book-a')).not.toBe(leaseFileNameOf('2/book-a'))
  })

  it('两个实例、同一个目录：第二个拿不到；放掉之后拿得到', async () => {
    const first = createRunLeases(createFileLeaseStore(dir), { heartbeatMs: NO_HEARTBEAT })
    const second = createRunLeases(createFileLeaseStore(dir), { heartbeatMs: NO_HEARTBEAT })

    expect(await first.acquire('1/book-a')).toBe(true)
    expect(await second.acquire('1/book-a')).toBe(false)

    // 盘上真的有一个文件，而且写的是"谁"（pid / token）
    const raw = JSON.parse(await readFile(join(dir, leaseFileNameOf('1/book-a')), 'utf8')) as {
      key: string
      pid: number
      token: string
    }
    expect(raw.key).toBe('1/book-a')
    expect(raw.pid).toBe(process.pid)
    expect(raw.token.length).toBeGreaterThan(0)

    await first.release('1/book-a')
    expect(await second.acquire('1/book-a')).toBe(true)
  })

  it('★ 资产根换了（store 收的是目录函数）：新目录真的建了，不许退化成进程内', async () => {
    const other = await mkdtemp(join(tmpdir(), 'xzj-lease-other-'))
    const errors: unknown[] = []
    try {
      let current = dir
      const leases = createRunLeases(
        createFileLeaseStore(() => current),
        {
          heartbeatMs: NO_HEARTBEAT,
          onError: (err) => errors.push(err),
        },
      )
      expect(await leases.acquire('1/book-a')).toBe(true)
      await leases.release('1/book-a')

      // 换资产根：等价于 `ASSET_ROOT` 在测试之间换了目录（进程级的 store 见过两个根）
      current = other
      expect(await leases.acquire('1/book-a')).toBe(true)
      expect(errors).toEqual([])
      // ★ 判据落在盘上：第二个目录里真有那把锁。退化成进程内的话这里什么都没有，
      //   而 `acquire` 照样回 true——只看返回值这条会全绿（2026-12-08 实测过一次）
      const raw = JSON.parse(await readFile(join(other, leaseFileNameOf('1/book-a')), 'utf8')) as {
        key: string
      }
      expect(raw.key).toBe('1/book-a')
      await leases.release('1/book-a')
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  })

  it('★ 过期后接管；旧主人的 release 删不掉新主人的锁', async () => {
    let at = 1_000
    const clock = (): number => at
    const storeA = createFileLeaseStore(dir, { now: clock })
    const storeB = createFileLeaseStore(dir, { now: clock })
    const first = createRunLeases(storeA, { now: clock, heartbeatMs: NO_HEARTBEAT })
    const second = createRunLeases(storeB, { now: clock, heartbeatMs: NO_HEARTBEAT })

    expect(await first.acquire('1/book-a')).toBe(true)
    const oldToken = (
      JSON.parse(await readFile(join(dir, leaseFileNameOf('1/book-a')), 'utf8')) as {
        token: string
      }
    ).token

    at += LEASE_TTL_MS + 1
    expect(await second.acquire('1/book-a')).toBe(true)

    const newToken = (
      JSON.parse(await readFile(join(dir, leaseFileNameOf('1/book-a')), 'utf8')) as {
        token: string
      }
    ).token
    expect(newToken).not.toBe(oldToken)

    // 旧主人回头说"我放掉了"：令牌对不上，什么都不做
    await first.release('1/book-a')
    expect((await second.peek('1/book-a'))?.mine).toBe(true)

    // 旧主人的心跳同样回 false（`touch` 只认自己那把的令牌）
    expect(await storeA.touch('1/book-a', oldToken, at)).toBe(false)
  })

  it('盘不可写 → 退化成进程内，acquire 仍然成功，onError 叫得到', async () => {
    // 把一个**文件**当目录用：`mkdir` 会 ENOTDIR
    const blocker = join(dir, 'not-a-dir')
    await writeFile(blocker, '')
    const errors: unknown[] = []
    const leases = createRunLeases(createFileLeaseStore(blocker), {
      heartbeatMs: NO_HEARTBEAT,
      onError: (err) => errors.push(err),
    })

    expect(await leases.acquire('1/book-a')).toBe(true)
    expect(errors.length).toBeGreaterThan(0)
    expect((await leases.peek('1/book-a'))?.mine).toBe(true)
    await leases.release('1/book-a')
  })
})
