// 模板库互斥的检查（#152 审查：重建与克隆没有互斥，多个 spec 同时启动时互相删模板库）。
//
// 放在集成项目里跑：这个检查要一条真实的 Postgres 连接才看得到建议锁和连接池回收。
// 没放进单元项目，是因为 CI 的 verify 在 up 之前跑，那时没有数据库；也没放进
// devenv test:devenv，是因为那条轨道 mock 掉引擎，碰不到真实的锁。
//
// 旧实现的两处根因各有用例：
// 1. 锁是经连接池拿的，连接空闲被回收后锁就丢了；
// 2. 克隆在锁外，模板库正被占用（重建期间迁移、播种都连着它）时克隆直接失败。
import { randomBytes } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import type { PrismaClient } from '../src/generated/client/client.js'
import {
  SANDBOX_PREFIX,
  TEMPLATE_DB,
  createSandbox,
  dropSandbox,
  ensureTemplate,
  openAdmin,
  openPrisma,
  provisionSandbox,
  withAdvisoryLock,
  withDatabase,
  withTemplateLock,
} from './fixture-db.js'

/** 只给本文件用的锁键，避开模板锁，别的 worker 不会来抢。 */
const PRIVATE_LOCK_KEY = 8_472_910_532
/** 把连接池的空闲回收调短：真实连接池十秒回收的同一机制，不用等十秒。 */
const RECYCLE_MS = 200

const base = process.env.DATABASE_URL
if (!base) throw new Error('DATABASE_URL 未设置')
const adminUrl = withDatabase(base, 'postgres')
const templateUrl = withDatabase(base, TEMPLATE_DB)
const observer = openAdmin()
const created: string[] = []

afterAll(async () => {
  for (const name of created) await dropSandbox(observer, name).catch(() => undefined)
  await observer.$disconnect()
})

describe('旧形态：锁经连接池拿', () => {
  it('连接被回收后锁就丢了', async () => {
    const pooled = openPrisma(adminUrl, { max: 1, idleTimeoutMillis: RECYCLE_MS })
    try {
      const pid = await backendPid(pooled)
      await pooled.$queryRawUnsafe(`SELECT pg_advisory_lock(${PRIVATE_LOCK_KEY})::text`)
      expect(await lockHeldBy(PRIVATE_LOCK_KEY, pid)).toBe(true)

      await sleep(RECYCLE_MS * 4)
      expect(await backendAlive(pid)).toBe(false)
      expect(await lockHeldBy(PRIVATE_LOCK_KEY, pid)).toBe(false)
    } finally {
      await pooled.$disconnect()
    }
  })
})

describe('新形态：专用连接持锁，重建与克隆都在锁内', () => {
  it('临界区里别的连接池回收连接，这把锁还在', async () => {
    // 默认参数的连接池：空闲十秒回收。锁若还是经它拿，这一段里锁就丢了。
    const pooled = openPrisma(adminUrl)
    try {
      const recycled = await backendPid(pooled)
      await withAdvisoryLock(PRIVATE_LOCK_KEY, async () => {
        const holder = await lockHolder(PRIVATE_LOCK_KEY)
        await waitUntil(async () => !(await backendAlive(recycled)))
        expect(await lockHeldBy(PRIVATE_LOCK_KEY, holder)).toBe(true)
      })
      expect(await lockHolder(PRIVATE_LOCK_KEY)).toBe(0)
    } finally {
      await pooled.$disconnect()
    }
  }, 60_000)

  it('后来者排队：临界区期间拿不到锁，结束后才拿到', async () => {
    const contender = openPrisma(adminUrl, { max: 1 })
    const events: string[] = []
    let pending: Promise<unknown> | undefined
    try {
      await withAdvisoryLock(PRIVATE_LOCK_KEY, async () => {
        events.push('first-in')
        pending = contender
          .$queryRawUnsafe(`SELECT pg_advisory_lock(${PRIVATE_LOCK_KEY})::text`)
          .then(() => events.push('contender-in'))
        void pending.catch(() => undefined)
        await sleep(300)
        expect(events).toEqual(['first-in'])
        events.push('first-out')
      })
      // 临界区结束、锁已放出：后来者这时才拿得到。
      await pending
      expect(events).toEqual(['first-in', 'first-out', 'contender-in'])
    } finally {
      await contender.$disconnect()
    }
  })

  it('模板库正被占用时锁外的克隆失败；provisionSandbox 等锁，锁释放后克隆成功', async () => {
    const nameA = sandboxName()
    const nameB = sandboxName()
    const nameC = sandboxName()
    created.push(nameA, nameC)
    const admin = openAdmin()
    const waiting = openAdmin()
    const unlocked = openAdmin()
    const opened = deferred()
    const checked = deferred()
    let templateConnection: ReturnType<typeof openPrisma> | undefined
    try {
      const first = withTemplateLock(async () => {
        await ensureTemplate(admin)
        // 重建期间迁移、播种都连着模板库。这里用一条连接占住它，直到锁外的克隆撞完。
        templateConnection = openPrisma(templateUrl, { max: 1 })
        await templateConnection.$queryRawUnsafe(`SELECT 1`)
        opened.resolve()
        await checked.promise
        await templateConnection.$disconnect()
        templateConnection = undefined
        await createSandbox(admin, nameA)
      })
      await opened.promise
      const third = provisionSandbox(waiting, nameC)
      // 旧形态的克隆不在锁里：直接撞上「模板库正被别的连接占用」。
      await expect(createSandbox(unlocked, nameB)).rejects.toThrow(/being accessed by other users|55006/)
      expect(await databaseExists(nameB)).toBe(false)
      checked.resolve()
      await Promise.all([first, third])
      expect(await databaseExists(nameA)).toBe(true)
      expect(await databaseExists(nameC)).toBe(true)
    } finally {
      checked.resolve()
      await templateConnection?.$disconnect()
      await admin.$disconnect()
      await waiting.$disconnect()
      await unlocked.$disconnect()
    }
  }, 60_000)

  it('六个 worker 同时要沙箱，全部拿到各自的库', async () => {
    const admins = Array.from({ length: 6 }, () => openAdmin())
    const names = admins.map(() => sandboxName())
    created.push(...names)
    try {
      await Promise.all(admins.map((admin, index) => provisionSandbox(admin, sandboxNameOf(names, index))))
      for (const name of names) expect(await databaseExists(name)).toBe(true)
    } finally {
      await Promise.all(admins.map((admin) => admin.$disconnect()))
    }
  }, 60_000)
})

function sandboxName(): string {
  return `${SANDBOX_PREFIX}${randomBytes(6).toString('hex')}`
}

function sandboxNameOf(names: readonly string[], index: number): string {
  const name = names[index]
  if (name === undefined) throw new Error('沙箱库名缺失')
  return name
}

/** 一条查询恰好回一行时取这一行。 */
function only<T>(rows: T[]): T {
  expect(rows).toHaveLength(1)
  const [row] = rows
  if (row === undefined) throw new Error('查询没有返回这一行')
  return row
}

async function backendPid(client: PrismaClient): Promise<number> {
  return only(await client.$queryRawUnsafe<{ pid: number }[]>(`SELECT pg_backend_pid()::int AS pid`)).pid
}

/** 当前持有这把锁的连接；没有持有者时是 0。 */
async function lockHolder(key: number): Promise<number> {
  const rows = await observer.$queryRawUnsafe<{ pid: number }[]>(
    `SELECT pid::int AS pid FROM pg_locks
      WHERE locktype = 'advisory' AND granted
        AND classid::bigint = (${key} >> 32) AND objid::bigint = (${key} & 4294967295)`,
  )
  expect(rows.length).toBeLessThanOrEqual(1)
  return rows[0]?.pid ?? 0
}

async function lockHeldBy(key: number, pid: number): Promise<boolean> {
  const rows = await observer.$queryRawUnsafe<{ held: boolean }[]>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks
        WHERE locktype = 'advisory' AND granted AND pid = ${pid}
          AND classid::bigint = (${key} >> 32) AND objid::bigint = (${key} & 4294967295)
     ) AS held`,
  )
  return only(rows).held
}

async function backendAlive(pid: number): Promise<boolean> {
  const rows = await observer.$queryRawUnsafe<{ alive: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE pid = ${pid}) AS alive`,
  )
  return only(rows).alive
}

async function databaseExists(name: string): Promise<boolean> {
  const rows = await observer.$queryRawUnsafe<{ exists: boolean }[]>(
    `SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${name}') AS exists`,
  )
  return only(rows).exists
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 轮询到条件成立；超过时限就让它自己失败。 */
async function waitUntil(condition: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (await condition()) return
    await sleep(500)
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
