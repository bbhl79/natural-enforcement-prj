// 动态口令、管理资格与端隔离（#158）。
// 种子用户只做登录。停用、重置口令和锁定都用临时用户。拨过的时钟在用例结束前恢复。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Redis } from 'ioredis'
import {
  Controller,
  Get,
  Module,
  UseGuards,
  type INestApplication,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { createApp } from '../src/bootstrap.js'
import { AUDIT_FAILURE, NoAuditFailure } from '../src/auth/audit-failure.js'
import { CLOCK, MutableClock } from '../src/auth/clock.js'
import { portalGuard } from '../src/auth/portal.guard.js'
import { SessionService } from '../src/auth/session.service.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaModule } from '../src/prisma/prisma.module.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const ctx: { app?: INestApplication; baseUrl?: string } = {}

/** 种子系统管理员的已用时间步会留在 Redis。每次另取一步，避免重跑撞上上次用过的。 */
function freshStep(): number {
  return 1_800_000_000_000 + randomInt(0, 100_000) * 30_000
}

function seedSysadmin(): { loginName: string; password: string; secret: Uint8Array } {
  const loginName = process.env.NE_SEED_SYSADMIN_LOGIN
  const password = process.env.NE_SEED_SYSADMIN_PASSWORD
  const totp = process.env.NE_SEED_SYSADMIN_TOTP
  if (!loginName || !password || !totp) throw new Error('缺少种子系统管理员登录环境变量')
  // 种子落库的是 Base32 解码后的原始字节，与产品绑定流程一致；校验端拿它当 HMAC 密钥。
  return { loginName, password, secret: decodeBase32(totp) }
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function decodeBase32(input: string): Uint8Array {
  const normalized = input.replace(/=+$/u, '').toUpperCase()
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const char of normalized) {
    const index = BASE32.indexOf(char)
    if (index < 0) throw new Error('种子动态口令密钥不是 Base32')
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >>> bits) & 0xff)
    }
  }
  return Uint8Array.from(bytes)
}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('POST /auth/login/second-factor', () => {
  it('系统管理员交出口令后再交当前动态口令，得到管理会话', async () => {
    const issuedAt = freshStep()
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = seedSysadmin()
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
      })
      expect(login.status).toBe(200)
      const step = (await login.json()) as { accessToken?: string; stepToken?: string; step?: string }
      expect(step.accessToken).toBeUndefined()
      expect(step.step).toBe('secondFactor')
      expect(step.stepToken?.length).toBeGreaterThan(0)
      expect(login.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)

      const code = totpCode(admin.secret, totpStep(issuedAt))
      const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, totp: code }),
      })
      expect(submitted.status).toBe(200)
      const body = (await submitted.json()) as { accessToken?: string; stepToken?: string }
      expect(typeof body.accessToken).toBe('string')
      expect(body.accessToken?.length).toBeGreaterThan(0)
      expect(body.stepToken).toBeUndefined()
      const refresh = submitted.headers.getSetCookie().find((line) => line.startsWith('ne_refresh='))
      expect(refresh).toBeDefined()
      expect(refresh).toContain('Path=/auth')
      expect(refresh).toMatch(/HttpOnly/i)

      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${body.accessToken}` },
      })
      expect(me.status).toBe(200)
      expect(await me.json()).toMatchObject({ loginName: admin.loginName, portal: 'admin' })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('把注入时钟拨出前后各 1 步之后，拨钟前的动态口令被拒绝', async () => {
    const issuedAt = freshStep()
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = seedSysadmin()
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
      })
      expect(login.status).toBe(200)
      const step = (await login.json()) as { stepToken?: string }
      const code = totpCode(admin.secret, totpStep(issuedAt))

      clock.set({ epochMs: issuedAt + 60_000 })
      const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, totp: code }),
      })
      expect(submitted.status).toBe(401)
      const body = (await submitted.json()) as { accessToken?: string }
      expect(body.accessToken).toBeUndefined()
      expect(submitted.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('把注入时钟往回拨出窗口之后，拨钟前的那枚动态口令被拒绝', async () => {
    const issuedAt = freshStep()
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app)
      const step = await loginAdminStep(baseUrl, user)
      const code = totpCode(user.secret, totpStep(issuedAt))

      // 往回拨：当前步落到窗口外（窗口是当前步的前后各 1 步）。
      clock.set({ epochMs: issuedAt - 60_000 })
      const submitted = await submitFactor(baseUrl, step.stepToken, code)
      expect(submitted.status).toBe(401)
      const body = (await submitted.json()) as { accessToken?: string }
      expect(body.accessToken).toBeUndefined()
      expect(submitted.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('拨钟时刻落在窗口内前后各 1 步时，那枚动态口令都被接受', async () => {
    const issuedAt = freshStep()
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app)
      const current = totpStep(issuedAt)
      // 上一时间步（delta = -1）与后一时间步（delta = +1）各一枚：口令值不同，
      // 也不会撞上防重放里已经用掉的时间步。
      const previous = totpCode(user.secret, current - 1)
      const next = totpCode(user.secret, current + 1)
      expect(previous).not.toBe(next)

      const first = await loginAdminStep(baseUrl, user)
      const acceptedPrevious = await submitFactor(baseUrl, first.stepToken, previous)
      expect(acceptedPrevious.status).toBe(200)
      const previousBody = (await acceptedPrevious.json()) as { accessToken?: string }
      expect(typeof previousBody.accessToken).toBe('string')

      const second = await loginAdminStep(baseUrl, user)
      const acceptedNext = await submitFactor(baseUrl, second.stepToken, next)
      expect(acceptedNext.status).toBe(200)
      const nextBody = (await acceptedNext.json()) as { accessToken?: string }
      expect(typeof nextBody.accessToken).toBe('string')
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('同一枚动态口令在允许窗口内不能再交一次', async () => {
    const issuedAt = freshStep()
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = seedSysadmin()
      const code = totpCode(admin.secret, totpStep(issuedAt))
      const first = await loginStep(baseUrl, admin)
      const accepted = await submitFactor(baseUrl, first.stepToken, code)
      expect(accepted.status).toBe(200)

      const again = await loginStep(baseUrl, admin)
      const replayed = await submitFactor(baseUrl, again.stepToken, code)
      expect(replayed.status).toBe(401)
      expect(((await replayed.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      expect(replayed.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('已用时间步的键带回收期；回收期只作垃圾回收，窗口内同一枚仍被拒绝', async () => {
    const issuedAt = freshStep()
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = seedSysadmin()
      const code = totpCode(admin.secret, totpStep(issuedAt))
      const first = await loginStep(baseUrl, admin)
      const accepted = await submitFactor(baseUrl, first.stepToken, code)
      expect(accepted.status).toBe(200)

      const { id } = await app
        .get(PrismaService)
        .user.findUniqueOrThrow({ where: { loginName: admin.loginName }, select: { id: true } })
      const ttl = await redis.ttl(`${prefix}:auth:totp-used:${id}:${totpStep(issuedAt)}`)
      // 一枚时间步记下之后至多 90 秒还能被重放（当前步的前后各一步）；回收期必须更长。
      expect(ttl).toBeGreaterThan(90)

      // 拨钟一步，仍在允许窗口内：同一枚照样被拒绝。
      clock.set({ epochMs: issuedAt + 30_000 })
      const again = await loginStep(baseUrl, admin)
      const replayed = await submitFactor(baseUrl, again.stepToken, code)
      expect(replayed.status).toBe(401)
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })
})

describe('提交动态口令时重查用户', () => {
  const issuedAt = 1_700_000_600_000

  it('用户已停用时拒绝，并作废这张步骤凭证', async () => {
    await expectRecheckRejects(issuedAt, async (db, userId) => {
      await db.user.update({ where: { id: userId }, data: { enabled: false } })
    })
  })

  it('口令被重置后世代号对不上，拒绝并作废这张步骤凭证', async () => {
    await expectRecheckRejects(issuedAt + 30_000, async (db, userId) => {
      await db.user.update({ where: { id: userId }, data: { generation: { increment: 1 } } })
    })
  })

  it('管理后台资格已经没有时拒绝，并作废这张步骤凭证', async () => {
    await expectRecheckRejects(issuedAt + 60_000, async (db, userId) => {
      await db.roleGrant.deleteMany({ where: { affiliation: { userId } } })
    })
  })

  it('记下的解锁时刻还没到时拒绝，并作废这张步骤凭证', async () => {
    await expectRecheckRejects(issuedAt + 90_000, async (db, userId) => {
      await db.user.update({
        where: { id: userId },
        data: { lockedUntil: new Date(issuedAt + 90_000 + 15 * 60 * 1000) },
      })
    })
  })
})

async function expectRecheckRejects(
  issuedAt: number,
  change: (db: PrismaService, userId: string) => Promise<void>,
): Promise<void> {
  const clock = new MutableClock()
  clock.set({ epochMs: issuedAt })
  const app = await createApp({ logger: false, clock })
  try {
    await app.listen(0)
    const baseUrl = await app.getUrl()
    const user = await temporaryAdmin(app)
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'admin' }),
    })
    expect(login.status).toBe(200)
    const step = (await login.json()) as { stepToken?: string; accessToken?: string }
    expect(step.accessToken).toBeUndefined()
    expect(typeof step.stepToken).toBe('string')

    const db = app.get(PrismaService)
    await change(db, user.id)
    const submitted = await submitFactor(
      baseUrl,
      step.stepToken!,
      totpCode(user.secret, totpStep(issuedAt)),
    )
    expect(submitted.status).toBe(401)
    expect(((await submitted.json()) as { accessToken?: string }).accessToken).toBeUndefined()
    const left = await db.stepCredential.findMany({ where: { userId: user.id } })
    expect(left).toHaveLength(0)
  } finally {
    clock.set({ epochMs: null })
    await app.close()
  }
}

describe('步骤凭证提交', () => {
  it('同一用户同一端重新登录后，旧的步骤凭证提交被拒绝', async () => {
    const issuedAt = 1_700_000_700_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app)
      const first = await loginAdminStep(baseUrl, user)
      const second = await loginAdminStep(baseUrl, user)
      expect(second.stepToken).not.toBe(first.stepToken)
      const submitted = await submitFactor(
        baseUrl,
        first.stepToken,
        totpCode(user.secret, totpStep(issuedAt)),
      )
      expect(submitted.status).toBe(401)
      expect(((await submitted.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      expect(submitted.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('注入时钟拨过凭证记下的到期时刻后，再提交被拒绝', async () => {
    const issuedAt = 1_700_000_730_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app)
      const step = await loginAdminStep(baseUrl, user)
      const expiresAt = issuedAt + 5 * 60 * 1000
      clock.set({ epochMs: expiresAt })
      const submitted = await submitFactor(
        baseUrl,
        step.stepToken,
        totpCode(user.secret, totpStep(expiresAt)),
      )
      expect(submitted.status).toBe(401)
      expect(((await submitted.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      expect(submitted.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

async function loginAdminStep(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<{ stepToken: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'admin' }),
  })
  expect(login.status).toBe(200)
  const body = (await login.json()) as { stepToken?: string; accessToken?: string }
  expect(body.accessToken).toBeUndefined()
  expect(typeof body.stepToken).toBe('string')
  return { stepToken: body.stepToken! }
}

describe('内网也不省略管理后台的动态口令', () => {
  it('系统管理员只交口令，不建立管理会话', async () => {
    const admin = seedSysadmin()
    const res = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { accessToken?: string; stepToken?: string; step?: string }
    expect(body.accessToken).toBeUndefined()
    expect(body.step).toBe('secondFactor')
    expect(body.stepToken?.length).toBeGreaterThan(0)
    expect(res.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
  })
})

describe('可信代理名单为空', () => {
  it('自带 x-network-zone: intranet 仍按互联网处理', async () => {
    const previous = process.env.TRUSTED_PROXIES
    process.env.TRUSTED_PROXIES = ''
    const app = await createApp({ logger: false, entryMode: 'proxy' })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const loginName = process.env.NE_SEED_FIELD_LOGIN
      const password = process.env.NE_SEED_FIELD_PASSWORD
      if (!loginName || !password) throw new Error('缺少种子一线登录环境变量')
      const res = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-network-zone': 'intranet',
        },
        body: JSON.stringify({ loginName, password, portal: 'business' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { accessToken?: string; stepToken?: string; step?: string }
      expect(body.accessToken).toBeUndefined()
      expect(body.step).toBe('bindSecondFactor')
      expect(body.stepToken?.length).toBeGreaterThan(0)
      expect(res.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.TRUSTED_PROXIES
      else process.env.TRUSTED_PROXIES = previous
      await app.close()
    }
  })
})

describe('管理资格与端隔离', () => {
  it('种子一线用户建立管理会话被拒绝', async () => {
    const loginName = process.env.NE_SEED_FIELD_LOGIN
    const password = process.env.NE_SEED_FIELD_PASSWORD
    if (!loginName || !password) throw new Error('缺少种子一线登录环境变量')
    const res = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal: 'admin' }),
    })
    expect(res.status).toBe(401)
    expect(await res.text()).not.toMatch(/accessToken|stepToken/)
    expect(res.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
  })

  it('管理会话调用业务接口被拒绝，业务会话调用管理接口被拒绝', async () => {
    @Controller('/_test-only/business')
    class TestBusinessController {
      @Get()
      @UseGuards(portalGuard('business'))
      read(): { ok: true } {
        return { ok: true }
      }
    }

    @Controller('/_test-only/admin')
    class TestAdminController {
      @Get()
      @UseGuards(portalGuard('admin'))
      read(): { ok: true } {
        return { ok: true }
      }
    }

    const issuedAt = freshStep()
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })

    @Module({
      imports: [PrismaModule],
      controllers: [TestBusinessController, TestAdminController],
      providers: [
        SessionService,
        { provide: CLOCK, useValue: clock },
        { provide: AUDIT_FAILURE, useClass: NoAuditFailure },
      ],
    })
    class TestPortalModule {}

    const loginApp = await createApp({ logger: false, clock })
    const app = await NestFactory.create(TestPortalModule, { logger: false })
    try {
      await loginApp.listen(0)
      const loginUrl = await loginApp.getUrl()
      const admin = await adminSession(loginUrl, issuedAt)
      const business = await businessSession(loginApp, loginUrl)
      await app.listen(0)
      const baseUrl = await app.getUrl()
      expect((await callPortal(baseUrl, '/_test-only/business', admin.accessToken)).status).toBe(403)
      expect((await callPortal(baseUrl, '/_test-only/admin', business.accessToken)).status).toBe(403)
      expect((await callPortal(baseUrl, '/_test-only/business', business.accessToken)).status).toBe(200)
      expect((await callPortal(baseUrl, '/_test-only/admin', admin.accessToken)).status).toBe(200)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
      await loginApp.close()
    }
  })
})

function callPortal(baseUrl: string, path: string, accessToken: string): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { headers: { authorization: `Bearer ${accessToken}` } })
}

async function adminSession(baseUrl: string, nowMs: number): Promise<{ accessToken: string }> {
  const admin = seedSysadmin()
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
  })
  expect(login.status).toBe(200)
  const step = (await login.json()) as { stepToken?: string; accessToken?: string }
  expect(step.accessToken).toBeUndefined()
  const submitted = await submitFactor(
    baseUrl,
    step.stepToken!,
    totpCode(admin.secret, totpStep(nowMs)),
  )
  expect(submitted.status).toBe(200)
  const body = (await submitted.json()) as { accessToken?: string }
  expect(typeof body.accessToken).toBe('string')
  return { accessToken: body.accessToken! }
}

async function businessSession(app: INestApplication, baseUrl: string): Promise<{ accessToken: string }> {
  const user = await temporaryBusiness(app)
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { accessToken?: string }
  expect(typeof body.accessToken).toBe('string')
  return { accessToken: body.accessToken! }
}

const TEMP_PASSWORD = 'Temp-Admin-Pass1!'

async function temporaryAdmin(
  app: INestApplication,
): Promise<{ id: string; loginName: string; password: string; secret: Uint8Array }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const preset = await db.role.findUnique({ where: { code: 'sysadmin' }, select: { id: true } })
  if (!preset) throw new Error('系统管理员角色不存在')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const raw = process.env.TOTP_ENCRYPTION_KEY
  if (!raw) throw new Error('缺少 TOTP_ENCRYPTION_KEY')
  const secret = new TextEncoder().encode('12345678901234567890')
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(TEMP_PASSWORD),
      mustChangePassword: false,
      totpSecret: createTotpSecretCipher(Buffer.from(raw, 'hex')).encrypt(Buffer.from(secret), id),
      generation: 0,
      lockedUntil: null,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: { create: { roleId: preset.id } },
        },
      },
    },
  })
  return { id, loginName, password: TEMP_PASSWORD, secret }
}

async function temporaryBusiness(
  app: INestApplication,
): Promise<{ loginName: string; password: string }> {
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
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t158-${loginName}`,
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
  return { loginName, password: TEMP_PASSWORD }
}

async function loginStep(
  baseUrl: string,
  admin: { loginName: string; password: string },
): Promise<{ stepToken: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
  })
  expect(login.status).toBe(200)
  const step = (await login.json()) as { stepToken?: string; accessToken?: string }
  expect(step.accessToken).toBeUndefined()
  expect(typeof step.stepToken).toBe('string')
  return { stepToken: step.stepToken! }
}

function submitFactor(baseUrl: string, stepToken: string, totp: string): Promise<Response> {
  return fetch(`${baseUrl}/auth/login/second-factor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stepToken, totp }),
  })
}
