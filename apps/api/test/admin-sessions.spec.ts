// 会话与锁定管理（#176，规格 §17、§18、§22）。
// 查询凭当前管理会话；提前解锁、强制结束他人全部会话、解除双因素绑定要免问窗口。
import { readFileSync } from 'node:fs'
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { Redis } from 'ioredis'
import { createApp } from '../src/bootstrap.js'
import { CountingAuditFailure } from '../src/auth/audit-failure.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { fixtures } from './fixture-ledger.js'

const TEMP_PASSWORD = 'Temp-Admin-Pass1!'
const ADMIN_IDLE_MS = 15 * 60 * 1000
const ADMIN_ABSOLUTE_MS = 12 * 60 * 60 * 1000
const LOCK_MS = 15 * 60 * 1000

const ctx: { app?: INestApplication; baseUrl?: string } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  // 本文件造的临时用户、角色、组织用完即删；审计行只追加，删不掉。
  await fixtures.cleanup()
  await ctx.app?.close()
})

describe('这组用例不写死种子号码', () => {
  it('源码里没有四名种子用户的登录名', () => {
    const source = readFileSync(new URL(import.meta.url), 'utf8')
    for (let suffix = 1; suffix <= 4; suffix += 1) {
      expect(source).not.toContain(`138${'0'.repeat(7)}${suffix}`)
    }
  })
})

describe('查询会话与锁定', () => {
  it('列出被锁或仍有活跃会话的人，含登录名、显示名、锁定到期和每条会话的端与三个时间戳，不含种子和恢复码明文', async () => {
    const issuedAt = 1_700_300_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const locked = await temporaryPerson(app, issuedAt, {
        lockedUntil: new Date(issuedAt + LOCK_MS),
        secret: true,
        recovery: true,
      })
      const live = await temporaryPerson(app, issuedAt, { secret: true, recovery: true })
      const idle = await temporaryPerson(app, issuedAt, { secret: true })
      await openSession(app, live.id, issuedAt, 'admin')
      await openSession(app, live.id, issuedAt, 'business')
      await openSession(app, idle.id, issuedAt - 31 * 60 * 1000, 'business')

      const listed = await fetch(`${baseUrl}/api/admin/sessions`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(listed.status).toBe(200)
      const text = await listed.text()
      const body = JSON.parse(text) as {
        people: Array<{
          loginName: string
          displayName: string
          lockedUntil: string | null
          sessions: Array<{
            portal: string
            createdAt: string
            lastActivityAt: string
            absoluteExpiresAt: string
          }>
        }>
      }
      const lockedRow = body.people.find((row) => row.loginName === locked.loginName)
      const liveRow = body.people.find((row) => row.loginName === live.loginName)
      expect(lockedRow).toEqual({
        loginName: locked.loginName,
        displayName: locked.displayName,
        lockedUntil: new Date(issuedAt + LOCK_MS).toISOString(),
        sessions: [],
      })
      expect(liveRow).toEqual({
        loginName: live.loginName,
        displayName: live.displayName,
        lockedUntil: null,
        sessions: [
          {
            portal: 'admin',
            createdAt: new Date(issuedAt).toISOString(),
            lastActivityAt: new Date(issuedAt).toISOString(),
            absoluteExpiresAt: new Date(issuedAt + ADMIN_ABSOLUTE_MS).toISOString(),
          },
          {
            portal: 'business',
            createdAt: new Date(issuedAt).toISOString(),
            lastActivityAt: new Date(issuedAt).toISOString(),
            absoluteExpiresAt: new Date(issuedAt + ADMIN_ABSOLUTE_MS).toISOString(),
          },
        ],
      })
      expect(body.people.some((row) => row.loginName === idle.loginName)).toBe(false)
      expect(text).not.toContain(locked.secretText)
      expect(text).not.toContain(locked.recoveryPlain)
      expect(text).not.toContain(live.secretText)
      expect(text).not.toContain(live.recoveryPlain)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('窗口未开', () => {
  it('提前解锁、强制结束和解除绑定都是 403 且 code 为 STEP_UP_REQUIRED，库不变', async () => {
    const issuedAt = 1_700_300_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const target = await temporaryPerson(app, issuedAt, {
        lockedUntil: new Date(issuedAt + LOCK_MS),
        secret: true,
        recovery: true,
      })
      await openSession(app, target.id, issuedAt, 'business')
      const before = await personState(app, target.id)

      for (const action of ['unlock', 'revoke', 'unbind'] as const) {
        const denied = await postAction(baseUrl, session.accessToken, target.id, action)
        expect(denied.status, action).toBe(403)
        expect(await denied.json(), action).toMatchObject({ code: 'STEP_UP_REQUIRED' })
      }

      expect(await personState(app, target.id)).toEqual(before)
      const audits = await app.get(PrismaService).auditRecord.count({
        where: {
          targetLogin: target.loginName,
          occurredAt: { gte: new Date(issuedAt) },
          eventType: { in: ['lock.cleared', 'session.revoked', 'mfa.unbound'] },
        },
      })
      expect(audits).toBe(0)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('窗口已开时提前解锁', () => {
  it('清掉锁定到期，会话仍在；之后一次失败登录不会立刻再锁', async () => {
    const issuedAt = 1_700_300_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(admin.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const target = await temporaryPerson(app, issuedAt, {
        lockedUntil: new Date(issuedAt + LOCK_MS),
        secret: true,
      })
      await openSession(app, target.id, issuedAt, 'business')
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      await redis.set(`${prefix}:auth:login-failures:${target.loginName}`, '4')

      const unlocked = await postAction(baseUrl, session.accessToken, target.loginName, 'unlock')
      expect(unlocked.status).toBe(200)
      const after = await personState(app, target.id)
      expect(after.user.lockedUntil).toBeNull()
      expect(after.sessions).toEqual([{ portal: 'business', revokedAt: null, generation: 0 }])
      expect(await redis.get(`${prefix}:auth:login-failures:${target.loginName}`)).toBeNull()

      const failed = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: target.loginName, password: 'wrong-password', portal: 'business' }),
      })
      expect(failed.status).toBe(401)
      const stored = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: target.id },
        select: { lockedUntil: true },
      })
      expect(stored.lockedUntil).toBeNull()
      const audit = await app.get(PrismaService).auditRecord.findMany({
        where: {
          targetLogin: target.loginName,
          occurredAt: { gte: new Date(issuedAt) },
          eventType: 'lock.cleared',
          success: true,
        },
      })
      expect(audit).toHaveLength(1)
      expect(audit[0]?.actorLogin).toBe(admin.loginName)
      expect(JSON.stringify(audit[0])).not.toContain(target.secretText)
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })
})

describe('窗口已开时强制结束', () => {
  it('只结束目标的活跃会话，目标的旧访问令牌被拒绝，操作者的令牌仍可用', async () => {
    const issuedAt = 1_700_300_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(admin.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const target = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const targetSession = await adminLogin(app, baseUrl, target, issuedAt)
      expect(targetSession.status).toBe(200)
      const beforeActor = await personState(app, admin.id)

      const revoked = await postAction(baseUrl, session.accessToken, target.id, 'revoke')
      expect(revoked.status).toBe(200)
      const after = await personState(app, target.id)
      expect(after.user.generation).toBe(1)
      expect(after.sessions.every((row) => row.revokedAt !== null && row.generation === 1)).toBe(true)
      expect(await personState(app, admin.id)).toEqual(beforeActor)

      const targetMe = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${targetSession.accessToken}` },
      })
      expect(targetMe.status).toBe(401)
      const actorMe = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(actorMe.status).toBe(200)
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      expect(await redis.get(`${prefix}:auth:generation:${target.id}`)).toBe('1')
      const audit = await app.get(PrismaService).auditRecord.findMany({
        where: {
          targetLogin: target.loginName,
          actorLogin: admin.loginName,
          occurredAt: { gte: new Date(issuedAt) },
          eventType: 'session.revoked',
          success: true,
        },
      })
      expect(audit).toHaveLength(1)
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })

  it('强制结束的审计写失败时会话仍然结束，世代号写入 Redis', async () => {
    const issuedAt = 1_700_300_350_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(admin.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const target = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const targetSession = await adminLogin(app, baseUrl, target, issuedAt)
      expect(targetSession.status).toBe(200)
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      const key = `${prefix}:auth:generation:${target.id}`
      await redis.del(key)

      audit.arm(1)
      const revoked = await postAction(baseUrl, session.accessToken, target.id, 'revoke')
      expect(revoked.status).toBe(200)
      const after = await personState(app, target.id)
      expect(after.user.generation).toBe(1)
      expect(after.sessions.every((row) => row.revokedAt !== null)).toBe(true)
      expect(await redis.get(key)).toBe('1')
      const targetMe = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${targetSession.accessToken}` },
      })
      expect(targetMe.status).toBe(401)
      const written = await app.get(PrismaService).auditRecord.findMany({
        where: { targetLogin: target.loginName, eventType: 'session.revoked' },
      })
      expect(written).toHaveLength(0)
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })
})

describe('窗口已开时解除绑定', () => {
  it('同一事务清掉种子、作废全部恢复码并结束会话；审计失败则全部保持原样；下次口令登录走尚未绑定', async () => {
    const issuedAt = 1_700_300_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, entryMode: 'static-internet', auditFailure: audit })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(admin.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const target = await temporaryPerson(app, issuedAt, { secret: true, recovery: true, business: true })
      await openSession(app, target.id, issuedAt, 'business')
      const before = await personState(app, target.id)
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      const generationKey = `${prefix}:auth:generation:${target.id}`
      await redis.del(generationKey)

      audit.arm(1)
      const blocked = await postAction(baseUrl, session.accessToken, target.id, 'unbind')
      expect(blocked.status).not.toBe(200)
      expect(await personState(app, target.id)).toEqual(before)
      expect(await redis.get(generationKey)).toBeNull()

      const unbound = await postAction(baseUrl, session.accessToken, target.id, 'unbind')
      expect(unbound.status).toBe(200)
      const after = await personState(app, target.id)
      expect(after.user.totpSecret).toBeNull()
      expect(after.user.passwordHash).toBe(before.user.passwordHash)
      expect(after.user.mustChangePassword).toBe(before.user.mustChangePassword)
      expect(after.user.generation).toBe(before.user.generation + 1)
      expect(after.codes.every((row) => row.consumedAt !== null)).toBe(true)
      expect(after.codes).toHaveLength(before.codes.length)
      expect(after.sessions.every((row) => row.revokedAt !== null)).toBe(true)
      expect(await redis.get(generationKey)).toBe(String(after.user.generation))

      const audits = await app.get(PrismaService).auditRecord.findMany({
        where: {
          targetLogin: target.loginName,
          actorLogin: admin.loginName,
          occurredAt: { gte: new Date(issuedAt) },
          eventType: 'mfa.unbound',
          success: true,
        },
      })
      expect(audits).toHaveLength(1)
      const snapshot = JSON.stringify(audits[0])
      expect(snapshot).toContain('recoveryCodesVoided')
      expect(snapshot).toContain('sessionsEnded')
      expect(snapshot).not.toContain(target.secretText)
      expect(snapshot).not.toContain(target.recoveryPlain)

      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: target.loginName, password: target.password, portal: 'business' }),
      })
      expect(login.status).toBe(200)
      expect(await login.json()).toMatchObject({ step: 'bindSecondFactor' })
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })
})

describe('不能对自己做', () => {
  it('窗口开着时提前解锁、强制结束和解除自己的绑定都被拒绝，且不是 STEP_UP_REQUIRED，锁定中的安全管理员也不能给自己解锁', async () => {
    const issuedAt = 1_700_300_500_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(admin.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      await app.get(PrismaService).user.update({
        where: { id: admin.id },
        data: { lockedUntil: new Date(issuedAt + LOCK_MS) },
      })
      const before = await personState(app, admin.id)

      for (const action of ['unlock', 'revoke', 'unbind'] as const) {
        const denied = await postAction(baseUrl, session.accessToken, admin.id, action)
        expect(denied.status, action).toBe(403)
        const body = (await denied.json()) as { code?: string }
        expect(body.code, action).not.toBe('STEP_UP_REQUIRED')
      }
      expect(await personState(app, admin.id)).toEqual(before)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('没有对应权限点', () => {
  it('系统管理员开着窗口也不能提前解锁或解除绑定，状态不变，且不是 STEP_UP_REQUIRED', async () => {
    const issuedAt = 1_700_300_600_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(admin.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const target = await temporaryPerson(app, issuedAt, {
        lockedUntil: new Date(issuedAt + LOCK_MS),
        secret: true,
        recovery: true,
      })
      const before = await personState(app, target.id)

      for (const action of ['unlock', 'unbind'] as const) {
        const denied = await postAction(baseUrl, session.accessToken, target.id, action)
        expect(denied.status, action).toBe(403)
        const body = (await denied.json()) as { code?: string }
        expect(body.code, action).not.toBe('STEP_UP_REQUIRED')
      }
      expect(await personState(app, target.id)).toEqual(before)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('审计管理员不能提前解锁、强制结束或解除绑定', async () => {
    const issuedAt = 1_700_300_700_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const opened = await postStepUp(baseUrl, session.accessToken, totpCode(admin.secret, totpStep(issuedAt) + 1))
      expect(opened.status).toBe(200)
      const target = await temporaryPerson(app, issuedAt, {
        lockedUntil: new Date(issuedAt + LOCK_MS),
        secret: true,
      })
      await openSession(app, target.id, issuedAt, 'business')
      const before = await personState(app, target.id)

      for (const action of ['unlock', 'revoke', 'unbind'] as const) {
        const denied = await postAction(baseUrl, session.accessToken, target.id, action)
        expect(denied.status, action).toBe(403)
        const body = (await denied.json()) as { code?: string }
        expect(body.code, action).not.toBe('STEP_UP_REQUIRED')
      }
      expect(await personState(app, target.id)).toEqual(before)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('没有这三个权限点时查询是 403，且没有 STEP_UP_REQUIRED', async () => {
    const issuedAt = 1_700_300_800_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const session = await adminLogin(app, baseUrl, admin, issuedAt)
      const listed = await fetch(`${baseUrl}/api/admin/sessions`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(listed.status).toBe(403)
      const body = (await listed.json()) as { code?: string }
      expect(body.code).not.toBe('STEP_UP_REQUIRED')
      expect(JSON.stringify(body)).not.toContain('STEP_UP_REQUIRED')
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

function postAction(
  baseUrl: string,
  accessToken: string,
  userId: string,
  action: 'unlock' | 'revoke' | 'unbind',
): Promise<Response> {
  return fetch(`${baseUrl}/api/admin/sessions/${userId}/${action}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${accessToken}` },
  })
}

async function personState(app: INestApplication, userId: string) {
  const db = app.get(PrismaService)
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      lockedUntil: true,
      totpSecret: true,
      generation: true,
      passwordHash: true,
      mustChangePassword: true,
    },
  })
  const sessions = await db.session.findMany({
    where: { userId },
    orderBy: { portal: 'asc' },
    select: { portal: true, revokedAt: true, generation: true },
  })
  const codes = await db.recoveryCode.findMany({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: { consumedAt: true, codeHash: true },
  })
  return { user, sessions, codes }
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

async function temporaryAdmin(
  app: INestApplication,
  nowMs: number,
  roleCode: 'sysadmin' | 'secadmin' | 'auditadmin' = 'secadmin',
): Promise<{ id: string; loginName: string; displayName: string; password: string; secret: Uint8Array }> {
  const person = await temporaryPerson(app, nowMs, { secret: true, roleCode })
  return {
    id: person.id,
    loginName: person.loginName,
    displayName: person.displayName,
    password: person.password,
    secret: person.secret,
  }
}

async function temporaryPerson(
  app: INestApplication,
  nowMs: number,
  options: {
    lockedUntil?: Date | null
    secret?: boolean
    recovery?: boolean
    roleCode?: 'sysadmin' | 'secadmin' | 'auditadmin'
    business?: boolean
  } = {},
): Promise<{
  id: string
  loginName: string
  displayName: string
  password: string
  secret: Uint8Array
  secretText: string
  recoveryPlain: string
}> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const displayName = `临时${loginName}`
  const raw = process.env.TOTP_ENCRYPTION_KEY
  if (!raw) throw new Error('缺少 TOTP_ENCRYPTION_KEY')
  const secretText = `secret-${loginName}`
  const secret = new TextEncoder().encode(secretText)
  const recoveryPlain = `recover-${loginName}`
  const role = options.roleCode
    ? await db.role.findUnique({ where: { code: options.roleCode }, select: { id: true } })
    : null
  if (options.roleCode && !role) throw new Error(`${options.roleCode} 角色不存在`)
  await db.user.create({
    data: {
      id,
      loginName,
      displayName,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(TEMP_PASSWORD),
      mustChangePassword: false,
      passwordChangedAt: new Date(nowMs),
      passwordMeetsAdminTier: Boolean(options.roleCode),
      lockedUntil: options.lockedUntil ?? null,
      totpSecret: options.secret
        ? createTotpSecretCipher(Buffer.from(raw, 'hex')).encrypt(Buffer.from(secret), id)
        : null,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: options.roleCode
            ? { create: { roleId: role!.id } }
            : {
                create: {
                  role: {
                    create: {
                      code: `t176-${loginName}`,
                      displayName,
                      preset: false,
                      clearance: 'routine',
                      categories: [],
                      enabled: true,
                      permissions: {
                        create: [{ permissionId: options.business === false ? 'point:read' : 'business:enter' }],
                      },
                    },
                  },
                },
              },
        },
      },
      ...(options.recovery
        ? {
            recoveryCodes: {
              create: {
                codeHash: recoveryPlain,
                createdAt: new Date(nowMs),
              },
            },
          }
        : {}),
    },
  })
  fixtures.user(id)
  if (!options.roleCode) await fixtures.roleByCode(db, `t176-${loginName}`)
  return { id, loginName, displayName, password: TEMP_PASSWORD, secret, secretText, recoveryPlain }
}

async function openSession(
  app: INestApplication,
  userId: string,
  nowMs: number,
  portal: 'admin' | 'business',
): Promise<void> {
  const idle = portal === 'admin' ? ADMIN_IDLE_MS : 30 * 60 * 1000
  await app.get(PrismaService).session.create({
    data: {
      userId,
      portal,
      generation: 0,
      refreshHash: randomUUID(),
      createdAt: new Date(nowMs),
      lastActivityAt: new Date(nowMs),
      absoluteExpiresAt: new Date(nowMs + ADMIN_ABSOLUTE_MS),
      idleExpiresAt: new Date(nowMs + idle),
    },
  })
}

