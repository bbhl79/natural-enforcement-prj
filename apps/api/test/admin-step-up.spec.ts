// 管理端免问窗口（#169，规格 §17、§21）。
// 窗口记在这条管理会话上，到期与注入时钟比。清单内操作只存在于本测试文件的局部路由。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Controller, Get, Module, Param, Query, UseGuards, type INestApplication } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { Redis } from 'ioredis'
import { createApp } from '../src/bootstrap.js'
import { AUDIT_FAILURE, CountingAuditFailure, NoAuditFailure } from '../src/auth/audit-failure.js'
import { CLOCK, MutableClock } from '../src/auth/clock.js'
import { SessionService } from '../src/auth/session.service.js'
import { StepUpGuard } from '../src/auth/step-up.guard.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaModule } from '../src/prisma/prisma.module.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const TEMP_PASSWORD = 'Temp-Admin-Pass1!'
const STEP_UP_MS = 5 * 60 * 1000
const ADMIN_IDLE_MS = 15 * 60 * 1000
const ADMIN_ABSOLUTE_MS = 12 * 60 * 60 * 1000
const LISTED = [
  'role.grant',
  'admin-role.revoke',
  'data-scope.widen',
  'custom-role.permissions',
  'custom-role.disable',
  'user.enable',
  'organization.enable',
  'password.reset',
  'mfa.unbind',
  'lock.clear',
  'user.disable',
  'organization.disable',
  'session.revoke-all',
  'taskforce.archive',
  'audit.export',
  'taskforce.org-add',
] as const

const ctx: { app?: INestApplication; baseUrl?: string } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('打开免问窗口', () => {
  it('管理会话提交动态口令后得到五分钟后的到期时刻，响应里没有访问令牌', async () => {
    const issuedAt = 1_700_200_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const body = (await opened.json()) as { stepUpExpiresAt?: string; accessToken?: string }
      expect(body).toEqual({ stepUpExpiresAt: new Date(issuedAt + STEP_UP_MS).toISOString() })
      expect(opened.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)

      const row = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id, revokedAt: null },
        select: { stepUpExpiresAt: true, idleExpiresAt: true, absoluteExpiresAt: true, lastActivityAt: true },
      })
      expect(row.stepUpExpiresAt?.toISOString()).toBe(body.stepUpExpiresAt)
      expect(row.lastActivityAt.getTime()).toBe(issuedAt)
      expect(row.idleExpiresAt.getTime()).toBe(issuedAt + ADMIN_IDLE_MS)
      expect(row.absoluteExpiresAt.getTime()).toBe(issuedAt + ADMIN_ABSOLUTE_MS)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('业务会话打不开窗口，管理登录屏这条路径也不建立业务会话', async () => {
    const issuedAt = 1_700_200_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryBusiness(app)
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(login.status).toBe(200)
      const session = (await login.json()) as { accessToken?: string }
      const opened = await postStepUp(baseUrl, session.accessToken!, totpCode(new Uint8Array([1]), totpStep(issuedAt)))
      expect(opened.status).toBe(403)
      expect(await opened.text()).not.toMatch(/stepUpExpiresAt/)
      const sessions = await app.get(PrismaService).session.findMany({
        where: { userId: user.id },
        select: { portal: true, stepUpExpiresAt: true },
      })
      expect(sessions).toEqual([{ portal: 'business', stepUpExpiresAt: null }])
      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(me.status).toBe(200)
      const current = (await me.json()) as { mfaBound?: boolean; stepUpExpiresAt?: string | null; permissions?: string[] }
      expect(current.mfaBound).toBe(false)
      expect(current.stepUpExpiresAt).toBeNull()
      expect(current.permissions).toEqual(['business:enter'])
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('清单内操作要过窗口', () => {
  it('窗口未开时每一项都是 403 且 code 为 STEP_UP_REQUIRED，打开后第二笔不再交动态口令，拨过到期时刻后再次拒绝', async () => {
    const issuedAt = 1_700_200_200_000
    const clock = new MutableClock()
    const probeClock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    probeClock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    const probe = await NestFactory.create(listedProbe(probeClock), { logger: false })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      await probe.listen(0)
      const probeUrl = await probe.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const marker = `t169-${user.loginName}`

      for (const operation of LISTED) {
        const closed = await callListed(probeUrl, session.accessToken, operation, marker)
        const body = await closed.json()
        expect(closed.status, `${operation} ${JSON.stringify(body)}`).toBe(403)
        expect(body, operation).toMatchObject({ statusCode: 403, code: 'STEP_UP_REQUIRED' })
      }
      expect(probeState(probe, marker)).toEqual([])
      const failurePrefix = process.env.AUTH_REDIS_PREFIX
      if (!failurePrefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      await redis.del(`${failurePrefix}:auth:login-failures:${user.loginName}`)

      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const body = (await opened.json()) as { stepUpExpiresAt: string }
      const expiresAt = Date.parse(body.stepUpExpiresAt)

      const reused = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      expect(reused.status).toBe(401)
      expect(await reused.text()).not.toMatch(/stepUpExpiresAt/)

      const first = await callListed(probeUrl, session.accessToken, 'role.grant', marker)
      const second = await callListed(probeUrl, session.accessToken, 'admin-role.revoke', marker)
      expect(first.status).toBe(200)
      expect(second.status).toBe(200)
      expect(probeState(probe, marker)).toEqual(['role.grant', 'admin-role.revoke'])

      const me = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${session.accessToken}` } })
      expect(me.status).toBe(200)
      const current = (await me.json()) as {
        mfaBound?: boolean
        stepUpExpiresAt?: string
        permissions?: string[]
      }
      expect(current.mfaBound).toBe(true)
      expect(current.stepUpExpiresAt).toBe(body.stepUpExpiresAt)
      expect(current.permissions).toEqual(
        expect.arrayContaining(['admin:enter', 'grant:manage', 'role:manage', 'taskforce:manage']),
      )
      expect(current.permissions).not.toEqual(expect.arrayContaining(['org:manage', 'business:enter']))

      const stored = await app.get(PrismaService).session.findFirstOrThrow({
        where: { id: session.sessionId },
        select: { stepUpExpiresAt: true },
      })
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      await redis.set(`${prefix}:auth:step-up:${session.sessionId}`, 'still-here')

      clock.set({ epochMs: expiresAt })
      probeClock.set({ epochMs: expiresAt })
      const third = await callListed(probeUrl, session.accessToken, 'data-scope.widen', marker)
      expect(third.status).toBe(403)
      expect(await third.json()).toMatchObject({ code: 'STEP_UP_REQUIRED' })
      expect(probeState(probe, marker)).toEqual(['role.grant', 'admin-role.revoke'])
      expect(stored.stepUpExpiresAt?.toISOString()).toBe(body.stepUpExpiresAt)
      expect(await redis.get(`${prefix}:auth:step-up:${session.sessionId}`)).toBe('still-here')
    } finally {
      clock.set({ epochMs: null })
      probeClock.set({ epochMs: null })
      redis.disconnect()
      await probe.close()
      await app.close()
    }
  })

  it('没有权限点的 403 不带 STEP_UP_REQUIRED', async () => {
    const issuedAt = 1_700_200_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    const probe = await NestFactory.create(listedProbe(clock), { logger: false })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      await probe.listen(0)
      const user = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      const denied = await callListed(await probe.getUrl(), session.accessToken, 'user.disable', `t169-${user.loginName}`)
      expect(denied.status).toBe(403)
      const body = (await denied.json()) as { code?: string }
      expect(body.code).not.toBe('STEP_UP_REQUIRED')
    } finally {
      clock.set({ epochMs: null })
      await probe.close()
      await app.close()
    }
  })
})

describe('确认与审计同一笔', () => {
  it('审计写不进去则窗口不开；失败的确认尽力写审计，不把拒绝改成通过', async () => {
    const issuedAt = 1_700_200_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const since = new Date(issuedAt)

      audit.arm(1)
      const blocked = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) + 1))
      expect(blocked.status).not.toBe(200)
      expect(await blocked.text()).not.toMatch(/stepUpExpiresAt/)
      const closed = await app.get(PrismaService).session.findFirstOrThrow({
        where: { id: session.sessionId },
        select: { stepUpExpiresAt: true },
      })
      expect(closed.stepUpExpiresAt).toBeNull()

      const wrong = await postStepUp(baseUrl, session.accessToken, '000000')
      expect(wrong.status).toBe(401)
      expect(await wrong.text()).not.toMatch(/stepUpExpiresAt/)
      const failed = await app.get(PrismaService).auditRecord.findFirst({
        where: {
          occurredAt: { gte: since },
          eventType: 'step-up.failed',
          actorLogin: user.loginName,
          success: false,
        },
      })
      expect(failed).toBeTruthy()

      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(user.secret, totpStep(issuedAt) - 1))
      expect(opened.status).toBe(200)
      const succeeded = await app.get(PrismaService).auditRecord.findFirst({
        where: {
          occurredAt: { gte: since },
          eventType: 'step-up.opened',
          actorLogin: user.loginName,
          success: true,
        },
      })
      expect(succeeded).toBeTruthy()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

const applied: string[] = []

function listedProbe(clock: MutableClock) {
  @Controller('/_test-only/step-up')
  class ListedController {
    @Get(':operation')
    @UseGuards(StepUpGuard)
    run(@Param('operation') operation: string, @Query('marker') marker: string): { ok: true } {
      applied.push(`${marker}:${operation}`)
      return { ok: true }
    }
  }

  @Module({
    imports: [PrismaModule],
    controllers: [ListedController],
    providers: [
      SessionService,
      StepUpGuard,
      { provide: CLOCK, useValue: clock },
      { provide: AUDIT_FAILURE, useClass: NoAuditFailure },
    ],
  })
  class ListedProbeModule {}

  return ListedProbeModule
}

function postStepUp(baseUrl: string, accessToken: string, totp: string): Promise<Response> {
  return fetch(`${baseUrl}/api/admin/step-up`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ totp }),
  })
}

function callListed(baseUrl: string, accessToken: string, operation: string, marker: string): Promise<Response> {
  return fetch(`${baseUrl}/_test-only/step-up/${operation}?marker=${marker}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
}

async function adminLogin(
  app: INestApplication,
  baseUrl: string,
  user: { id: string; loginName: string; password: string; secret: Uint8Array },
  nowMs: number,
): Promise<{ status: number; accessToken: string; sessionId: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'admin' }),
  })
  if (login.status !== 200) return { status: login.status, accessToken: '', sessionId: '' }
  const step = (await login.json()) as { stepToken?: string }
  const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stepToken: step.stepToken, totp: totpCode(user.secret, totpStep(nowMs)) }),
  })
  const body = (await submitted.json()) as { accessToken?: string }
  const row = await app.get(PrismaService).session.findFirst({
    where: { userId: user.id, revokedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  })
  return { status: submitted.status, accessToken: body.accessToken ?? '', sessionId: row?.id ?? '' }
}

function probeState(_app: INestApplication, marker: string): string[] {
  return applied.filter((item) => item.startsWith(`${marker}:`)).map((item) => item.slice(marker.length + 1))
}

async function temporaryAdmin(
  app: INestApplication,
  nowMs: number,
  roleCode: 'sysadmin' | 'secadmin' | 'auditadmin' = 'sysadmin',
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
  return { id, loginName, password: TEMP_PASSWORD, secret }
}

async function temporaryBusiness(app: INestApplication): Promise<{ id: string; loginName: string; password: string }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(TEMP_PASSWORD),
      mustChangePassword: false,
      passwordChangedAt: new Date(),
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t169b-${loginName}`,
                  displayName: `临时${loginName}`,
                  preset: false,
                  clearance: 'routine',
                  categories: [],
                  enabled: true,
                  permissions: { create: [{ permissionId: 'business:enter' }] },
                },
              },
            },
          },
        },
      },
    },
  })
  return { id, loginName, password: TEMP_PASSWORD }
}
