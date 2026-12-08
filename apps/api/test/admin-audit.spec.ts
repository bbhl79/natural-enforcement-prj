// 审计查询与导出（#170，规格 §17、§20、§22）。
// 查询走真实路由。断言按本测试的前缀和时间窗过滤，不清理共享审计表。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { Redis } from 'ioredis'
import type { INestApplication } from '@nestjs/common'
import { createApp } from '../src/bootstrap.js'
import { createTempDatabase, migrateDatabase, openPrisma } from './seed-harness.js'
import { CountingAuditFailure } from '../src/auth/audit-failure.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { fixtures } from './fixture-ledger.js'

const TEMP_PASSWORD = 'Temp-Admin-Pass1!'

// 本文件造的临时用户、角色、组织用完即删；审计行只追加，删不掉。
afterAll(async () => {
  await fixtures.cleanup()
})

describe('审计管理员查询审计记录', () => {
  it('按时间窗、操作者、目标、事件类型和是否成功返回一页，并写下这次查询', async () => {
    const issuedAt = 1_700_300_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const prefix = `t170-${user.loginName}`
      const inside = new Date(issuedAt - 60_000)
      const outside = new Date(issuedAt - 3_600_000)
      const kept = await insertAudit(app, {
        occurredAt: inside,
        eventType: `${prefix}.kept`,
        success: true,
        actorLogin: `${prefix}-actor`,
        actorDisplay: `${prefix}-操作者`,
        targetLogin: `${prefix}-target`,
        targetDisplay: `${prefix}-目标`,
        sourceNote: `${prefix}-来源`,
        beforeSnapshot: { note: `${prefix}-before` },
        afterSnapshot: { note: `${prefix}-after` },
      })
      await insertAudit(app, {
        occurredAt: inside,
        eventType: `${prefix}.other-event`,
        success: true,
        actorLogin: `${prefix}-actor`,
        actorDisplay: `${prefix}-操作者`,
        targetLogin: `${prefix}-target`,
        targetDisplay: `${prefix}-目标`,
      })
      await insertAudit(app, {
        occurredAt: outside,
        eventType: `${prefix}.kept`,
        success: true,
        actorLogin: `${prefix}-actor`,
        targetLogin: `${prefix}-target`,
      })

      const queried = await getAudit(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        operator: `${prefix}-actor`,
        target: `${prefix}-target`,
        eventType: `${prefix}.kept`,
        success: 'true',
      })
      expect(queried.status).toBe(200)
      const body = (await queried.json()) as {
        records?: Array<{
          occurredAt: string
          eventType: string
          success: boolean
          actorLogin: string | null
          actorDisplay: string | null
          targetLogin: string | null
          targetDisplay: string | null
          sourceNote: string | null
          beforeSnapshot: unknown
          afterSnapshot: unknown
        }>
      }
      expect(body.records).toEqual([
        {
          occurredAt: inside.toISOString(),
          eventType: `${prefix}.kept`,
          success: true,
          actorLogin: `${prefix}-actor`,
          actorDisplay: `${prefix}-操作者`,
          targetLogin: `${prefix}-target`,
          targetDisplay: `${prefix}-目标`,
          sourceNote: `${prefix}-来源`,
          beforeSnapshot: { note: `${prefix}-before` },
          afterSnapshot: { note: `${prefix}-after` },
        },
      ])

      const written = await app.get(PrismaService).auditRecord.findFirst({
        where: {
          occurredAt: { gte: new Date(issuedAt) },
          eventType: 'audit.queried',
          success: true,
          actorLogin: user.loginName,
          actorDisplay: `临时${user.loginName}`,
        },
      })
      expect(written).toBeTruthy()
      expect(JSON.stringify(written)).not.toContain(kept.id)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('系统管理员的令牌查询审计被拒绝，响应不带 STEP_UP_REQUIRED，也不写下这次查询', async () => {
    const issuedAt = 1_700_300_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const prefix = `t170-${user.loginName}`
      await insertAudit(app, {
        occurredAt: new Date(issuedAt - 60_000),
        eventType: `${prefix}.hidden`,
        success: true,
        actorLogin: `${prefix}-actor`,
        targetLogin: `${prefix}-target`,
      })
      const denied = await getAudit(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        eventType: `${prefix}.hidden`,
      })
      expect(denied.status).toBe(403)
      const body = (await denied.json()) as { code?: string }
      expect(body.code).not.toBe('STEP_UP_REQUIRED')
      expect(JSON.stringify(body)).not.toContain(`${prefix}.hidden`)
      const written = await app.get(PrismaService).auditRecord.findFirst({
        where: { eventType: 'audit.queried', actorLogin: user.loginName },
      })
      expect(written).toBeNull()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('这次查询自己的审计写不进去时不返回记录', async () => {
    const issuedAt = 1_700_300_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const prefix = `t170-${user.loginName}`
      await insertAudit(app, {
        occurredAt: new Date(issuedAt - 60_000),
        eventType: `${prefix}.withheld`,
        success: true,
        actorLogin: `${prefix}-actor`,
        targetLogin: `${prefix}-target`,
      })
      audit.arm(1)
      const withheld = await getAudit(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        eventType: `${prefix}.withheld`,
      })
      expect(withheld.status).not.toBe(200)
      expect(await withheld.text()).not.toContain(`${prefix}.withheld`)
      const written = await app.get(PrismaService).auditRecord.findFirst({
        where: { eventType: 'audit.queried', actorLogin: user.loginName },
      })
      expect(written).toBeNull()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('查询审计把最后活动时间往后拨，打开免问窗口不拨', async () => {
    const issuedAt = 1_700_300_350_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const later = issuedAt + 60_000
      clock.set({ epochMs: later })

      const queried = await getAudit(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(later).toISOString(),
      })
      expect(queried.status).toBe(200)
      const touched = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id, revokedAt: null },
        select: { lastActivityAt: true },
      })
      expect(touched.lastActivityAt.getTime()).toBe(later)

      const openedAt = later + 4 * 60 * 1000
      clock.set({ epochMs: openedAt })
      const refreshed = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${session.refreshToken}`,
        },
        body: JSON.stringify({ portal: 'admin' }),
      })
      expect(refreshed.status).toBe(200)
      const freshToken = ((await refreshed.json()) as { accessToken?: string }).accessToken ?? ''
      const opened = await postStepUp(baseUrl, freshToken, totpCode(user.secret, totpStep(openedAt)))
      expect(opened.status).toBe(200)
      const still = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id, revokedAt: null },
        select: { lastActivityAt: true },
      })
      expect(still.lastActivityAt.getTime()).toBe(later)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('一页最多一百条，快照里没有口令、令牌、动态口令种子和恢复码', async () => {
    const issuedAt = 1_700_300_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const prefix = `t170-${user.loginName}`
      for (let index = 0; index < 101; index += 1) {
        await insertAudit(app, {
          occurredAt: new Date(issuedAt - 120_000 + index * 1000),
          eventType: `${prefix}.page`,
          success: true,
          actorLogin: `${prefix}-actor`,
          targetLogin: `${prefix}-target`,
          beforeSnapshot: {
            password: 'plain-password',
            token: 'access-token',
            totpSecret: 'totp-seed',
            recoveryCode: 'recovery-plain',
            kept: `${prefix}-kept`,
          },
          afterSnapshot: {
            passwordHash: 'argon-hash',
            refreshHash: 'refresh-hash',
            note: `${prefix}-after`,
          },
        })
      }
      const queried = await getAudit(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 130_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        eventType: `${prefix}.page`,
      })
      expect(queried.status).toBe(200)
      const body = (await queried.json()) as {
        records: Array<{ beforeSnapshot: Record<string, unknown> | null; afterSnapshot: Record<string, unknown> | null }>
      }
      expect(body.records).toHaveLength(100)
      const text = JSON.stringify(body)
      expect(text).not.toContain('plain-password')
      expect(text).not.toContain('access-token')
      expect(text).not.toContain('totp-seed')
      expect(text).not.toContain('recovery-plain')
      expect(text).not.toContain('argon-hash')
      expect(text).not.toContain('refresh-hash')
      expect(body.records[0]?.beforeSnapshot).toEqual({ kept: `${prefix}-kept` })
      expect(body.records[0]?.afterSnapshot).toEqual({ note: `${prefix}-after` })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('导出审计记录要过免问窗口', () => {
  it('窗口未开时返回 403，code 为 STEP_UP_REQUIRED，响应不是 JSONL 文件', async () => {
    const issuedAt = 1_700_300_500_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const prefix = `t170-${user.loginName}`
      await insertAudit(app, {
        occurredAt: new Date(issuedAt - 60_000),
        eventType: `${prefix}.export-closed`,
        success: true,
        actorLogin: `${prefix}-actor`,
        targetLogin: `${prefix}-target`,
      })
      const closed = await postExport(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        eventType: `${prefix}.export-closed`,
      })
      expect(closed.status).toBe(403)
      const body = (await closed.json()) as { code?: string }
      expect(body).toMatchObject({ statusCode: 403, code: 'STEP_UP_REQUIRED' })
      expect(JSON.stringify(body)).not.toContain(`${prefix}.export-closed`)
      expect(closed.headers.get('content-type') ?? '').not.toContain('ndjson')
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('窗口开着时按同一筛选流式返回 JSONL，快照不含口令，并写下这次导出', async () => {
    const issuedAt = 1_700_300_600_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const prefix = `t170-${user.loginName}`
      const occurredAt = new Date(issuedAt - 60_000)
      await insertAudit(app, {
        occurredAt,
        eventType: `${prefix}.export-open`,
        success: true,
        actorLogin: `${prefix}-actor`,
        actorDisplay: `${prefix}-操作者`,
        targetLogin: `${prefix}-target`,
        targetDisplay: `${prefix}-目标`,
        sourceNote: `${prefix}-来源`,
        beforeSnapshot: { password: 'plain-password', kept: `${prefix}-kept` },
        afterSnapshot: { note: `${prefix}-after` },
      })
      const exported = await postExport(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        operator: `${prefix}-actor`,
        target: `${prefix}-target`,
        eventType: `${prefix}.export-open`,
        success: 'true',
      })
      expect(exported.status).toBe(200)
      expect(exported.headers.get('content-type') ?? '').toContain('application/x-ndjson')
      const text = await exported.text()
      expect(text).not.toContain('plain-password')
      expect(text.trim().split('\n')).toEqual([
        JSON.stringify({
          occurredAt: occurredAt.toISOString(),
          eventType: `${prefix}.export-open`,
          success: true,
          actorLogin: `${prefix}-actor`,
          actorDisplay: `${prefix}-操作者`,
          targetLogin: `${prefix}-target`,
          targetDisplay: `${prefix}-目标`,
          sourceNote: `${prefix}-来源`,
          beforeSnapshot: { kept: `${prefix}-kept` },
          afterSnapshot: { note: `${prefix}-after` },
        }),
      ])
      const written = await app.get(PrismaService).auditRecord.findFirst({
        where: { eventType: 'audit.exported', actorLogin: user.loginName, success: true },
      })
      expect(written).toBeTruthy()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('这次导出自己的审计写不进去时不给出文件', async () => {
    const issuedAt = 1_700_300_700_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const prefix = `t170-${user.loginName}`
      await insertAudit(app, {
        occurredAt: new Date(issuedAt - 60_000),
        eventType: `${prefix}.export-withheld`,
        success: true,
        actorLogin: `${prefix}-actor`,
        targetLogin: `${prefix}-target`,
      })
      audit.arm(1)
      const withheld = await postExport(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        eventType: `${prefix}.export-withheld`,
      })
      expect(withheld.status).not.toBe(200)
      expect(withheld.headers.get('content-type') ?? '').not.toContain('ndjson')
      expect(await withheld.text()).not.toContain(`${prefix}.export-withheld`)
      const written = await app.get(PrismaService).auditRecord.findFirst({
        where: { eventType: 'audit.exported', actorLogin: user.loginName },
      })
      expect(written).toBeNull()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('拨到免问窗口的截止时刻后再次导出被拒绝，截止时刻不后移', async () => {
    const issuedAt = 1_700_300_800_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const body = (await opened.json()) as { stepUpExpiresAt: string }
      const prefix = `t170-${user.loginName}`
      await insertAudit(app, {
        occurredAt: new Date(issuedAt - 60_000),
        eventType: `${prefix}.export-expired`,
        success: true,
        actorLogin: `${prefix}-actor`,
        targetLogin: `${prefix}-target`,
      })
      const first = await postExport(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        eventType: `${prefix}.export-expired`,
      })
      expect(first.status).toBe(200)
      expect(await first.text()).toContain(`${prefix}.export-expired`)

      const row = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id, revokedAt: null },
        select: { id: true, stepUpExpiresAt: true },
      })
      const redisPrefix = process.env.AUTH_REDIS_PREFIX
      if (!redisPrefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      await redis.set(`${redisPrefix}:auth:step-up:${row.id}`, 'still-here')

      clock.set({ epochMs: Date.parse(body.stepUpExpiresAt) })
      const refreshed = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${session.refreshToken}`,
        },
        body: JSON.stringify({ portal: 'admin' }),
      })
      expect(refreshed.status).toBe(200)
      const freshToken = ((await refreshed.json()) as { accessToken?: string }).accessToken ?? ''
      const second = await postExport(baseUrl, freshToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        eventType: `${prefix}.export-expired`,
      })
      expect(second.status).toBe(403)
      expect(await second.json()).toMatchObject({ statusCode: 403, code: 'STEP_UP_REQUIRED' })
      expect(second.headers.get('content-type') ?? '').not.toContain('ndjson')
      const again = await app.get(PrismaService).session.findFirstOrThrow({
        where: { id: row.id },
        select: { stepUpExpiresAt: true },
      })
      expect(again.stepUpExpiresAt?.toISOString()).toBe(body.stepUpExpiresAt)
      expect(await redis.get(`${redisPrefix}:auth:step-up:${row.id}`)).toBe('still-here')
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })

  it('没有 audit:export 的会话在窗口已开时导出被拒绝，响应不带 STEP_UP_REQUIRED', async () => {
    const issuedAt = 1_700_300_900_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const prefix = `t170-${user.loginName}`
      await insertAudit(app, {
        occurredAt: new Date(issuedAt - 60_000),
        eventType: `${prefix}.export-forbidden`,
        success: true,
        actorLogin: `${prefix}-actor`,
        targetLogin: `${prefix}-target`,
      })
      const denied = await postExport(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        eventType: `${prefix}.export-forbidden`,
      })
      expect(denied.status).toBe(403)
      const body = (await denied.json()) as { code?: string }
      expect(body.code).not.toBe('STEP_UP_REQUIRED')
      expect(JSON.stringify(body)).not.toContain(`${prefix}.export-forbidden`)
      expect(denied.headers.get('content-type') ?? '').not.toContain('ndjson')
      const written = await app.get(PrismaService).auditRecord.findFirst({
        where: { eventType: 'audit.exported', actorLogin: user.loginName },
      })
      expect(written).toBeNull()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('匹配超过五万条时返回 400，code 为 EXPORT_TOO_LARGE，不给出文件', async () => {
    const created = await createTempDatabase()
    const previousUrl = process.env.DATABASE_URL
    const migrated = await migrateDatabase(created.url)
    if (migrated.code !== 0) {
      await created.drop()
      throw new Error(migrated.stderr || migrated.stdout)
    }
    process.env.DATABASE_URL = created.url
    const issuedAt = 1_700_301_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const prefix = `t170-${user.loginName}`
      const db = openPrisma(created.url)
      try {
        await db.$executeRaw`
          INSERT INTO "AuditRecord" ("id", "occurredAt", "eventType", "success")
          SELECT
            gen_random_uuid()::text,
            ${new Date(issuedAt - 60_000)},
            ${`${prefix}.export-too-large`},
            true
          FROM generate_series(1, 50001)
        `
      } finally {
        await db.$disconnect()
      }
      const tooLarge = await postExport(baseUrl, session.accessToken, {
        from: new Date(issuedAt - 120_000).toISOString(),
        to: new Date(issuedAt).toISOString(),
        eventType: `${prefix}.export-too-large`,
      })
      expect(tooLarge.status).toBe(400)
      expect(await tooLarge.json()).toMatchObject({ statusCode: 400, code: 'EXPORT_TOO_LARGE' })
      expect(tooLarge.headers.get('content-type') ?? '').not.toContain('ndjson')
      const written = await app.get(PrismaService).auditRecord.findFirst({
        where: { eventType: 'audit.exported', actorLogin: user.loginName },
      })
      expect(written).toBeNull()
    } finally {
      clock.set({ epochMs: null })
      process.env.DATABASE_URL = previousUrl
      await app.close()
      await created.drop()
    }
  }, 180_000)
})

function postExport(baseUrl: string, accessToken: string, filter: Record<string, string>): Promise<Response> {
  return fetch(`${baseUrl}/api/admin/audit/export`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(filter),
  })
}

function postStepUp(baseUrl: string, accessToken: string, totp: string): Promise<Response> {
  return fetch(`${baseUrl}/api/admin/step-up`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ totp }),
  })
}

function getAudit(
  baseUrl: string,
  accessToken: string,
  query: Record<string, string>,
): Promise<Response> {
  const params = new URLSearchParams(query)
  return fetch(`${baseUrl}/api/admin/audit?${params}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
}

async function insertAudit(
  app: INestApplication,
  data: {
    occurredAt: Date
    eventType: string
    success: boolean
    actorLogin?: string | null
    actorDisplay?: string | null
    targetLogin?: string | null
    targetDisplay?: string | null
    sourceNote?: string | null
    beforeSnapshot?: object
    afterSnapshot?: object
  },
): Promise<{ id: string }> {
  return app.get(PrismaService).auditRecord.create({
    data,
    select: { id: true },
  })
}

async function adminLogin(
  app: INestApplication,
  baseUrl: string,
  user: { id: string; loginName: string; password: string; secret: Uint8Array },
  nowMs: number,
): Promise<{ accessToken: string; refreshToken: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'admin' }),
  })
  expect(login.status).toBe(200)
  const step = (await login.json()) as { stepToken?: string }
  const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stepToken: step.stepToken, totp: totpCode(user.secret, totpStep(nowMs)) }),
  })
  expect(submitted.status).toBe(200)
  const body = (await submitted.json()) as { accessToken?: string }
  return { accessToken: body.accessToken ?? '', refreshToken: refreshValue(submitted) }
}

function refreshValue(res: Response): string {
  const line = res.headers.getSetCookie().find((item) => item.startsWith('ne_refresh='))
  if (!line) throw new Error('响应没有刷新 Cookie')
  return line.slice('ne_refresh='.length).split(';')[0] ?? ''
}

async function temporaryAdmin(
  app: INestApplication,
  nowMs: number,
  roleCode: 'sysadmin' | 'auditadmin',
): Promise<{ id: string; loginName: string; password: string; secret: Uint8Array }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const role = await db.role.findUnique({ where: { code: roleCode }, select: { id: true } })
  if (!role) throw new Error(`${roleCode} 角色不存在`)
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const raw = process.env.TOTP_ENCRYPTION_KEY
  if (!raw) throw new Error('缺少 TOTP_ENCRYPTION_KEY')
  const secret = new TextEncoder().encode(`secret-${loginName}`)
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(TEMP_PASSWORD),
      mustChangePassword: false,
      passwordChangedAt: new Date(nowMs),
      passwordMeetsAdminTier: true,
      totpSecret: createTotpSecretCipher(Buffer.from(raw, 'hex')).encrypt(Buffer.from(secret), id),
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: { create: { roleId: role.id } },
        },
      },
    },
  })
  fixtures.user(id)
  return { id, loginName, password: TEMP_PASSWORD, secret }
}
