// 登录锁定与地址退避（#161）。
// 锁定只用临时用户。拨过的时钟在用例结束前恢复。不清理审计表。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Controller, Get, Module, type INestApplication } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { Redis } from 'ioredis'
import { createApp } from '../src/bootstrap.js'
import { CountingAuditFailure } from '../src/auth/audit-failure.js'
import { CLOCK, MutableClock } from '../src/auth/clock.js'
import { FailureCounter } from '../src/auth/failure-counter.js'
import { LoginService } from '../src/auth/login.service.js'
import { StepCredentialGuard } from '../src/auth/step-credential.guard.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaModule } from '../src/prisma/prisma.module.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const TEMP_PASSWORD = 'Temp-Passw0rd!'
const LOCK_MS = 15 * 60 * 1000
/** 业务会话的空闲寿命（规格 §5）。到期判定拿库里记下的时刻比，不看 Redis 键的剩余时间。 */
const BUSINESS_IDLE_MS = 30 * 60 * 1000
const ctx: { app?: INestApplication; baseUrl?: string } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
  await clearLoopbackBackoff()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('登录失败对外同一句', () => {
  it('用户不存在、口令错误、锁定中三次都是同一句 401', async () => {
    const issuedAt = 1_700_100_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { mustChangePassword: false })
      const wrong = await postLogin(baseUrl, user.loginName, 'wrong-password')
      const unknownLogin = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
      const unknown = await postLogin(baseUrl, unknownLogin, user.password)
      for (let attempt = 0; attempt < 4; attempt += 1) {
        expect((await postLogin(baseUrl, user.loginName, 'wrong-password')).status).toBe(401)
      }
      const locked = await postLogin(baseUrl, user.loginName, user.password)
      expect(wrong.status).toBe(401)
      expect(unknown.status).toBe(401)
      expect(locked.status).toBe(401)
      const wrongBody = await wrong.json()
      expect(await unknown.json()).toEqual(wrongBody)
      expect(await locked.json()).toEqual(wrongBody)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('失败计数要等全部分鉴别通过才清零', () => {
  it('口令已通过、双因素还没完成时不清零；动态口令错误计入，全部通过后才清零', async () => {
    const issuedAt = 1_700_100_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock, entryMode: 'static-internet' })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryBoundUser(app)
      const wrong = await postLogin(baseUrl, user.loginName, 'wrong-password')
      expect(wrong.status).toBe(401)
      expect(await failureCount(redis, user.loginName)).toBe(1)

      const step = await loginSecondFactor(baseUrl, user)
      expect(await failureCount(redis, user.loginName)).toBe(1)

      const bad = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, totp: '000000' }),
      })
      expect(bad.status).toBe(401)
      expect(await failureCount(redis, user.loginName)).toBe(2)

      const again = await loginSecondFactor(baseUrl, user)
      const accepted = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stepToken: again.stepToken,
          totp: totpCode(user.secret, totpStep(issuedAt)),
        }),
      })
      expect(accepted.status).toBe(200)
      expect(await failureCount(redis, user.loginName)).toBe(0)

      // 恢复码兑换是阶段 3，没有 HTTP 入口。失败仍走登录失败这一条。
      await app.get(LoginService).recordAuthenticationFailure(user.loginName)
      expect(await failureCount(redis, user.loginName)).toBe(1)
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })
})

describe('同一地址的鉴别退避', () => {
  const client = '198.51.100.61'
  const elsewhere = '198.51.100.62'

  it('越过 60 次的那一次返回 429，不锁被点名的用户，也不增加该用户的失败计数', async () => {
    const previous = process.env.TRUSTED_PROXIES
    process.env.TRUSTED_PROXIES = '127.0.0.1,::1'
    const app = await createApp({ logger: false })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0, '0.0.0.0')
      const baseUrl = await app.getUrl()
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      await redis.del(`${prefix}:auth:address-failures:${client}`, `${prefix}:auth:address-backoff:${client}`)
      const user = await temporaryUser(app, { mustChangePassword: false })
      for (let attempt = 0; attempt < 4; attempt += 1) {
        expect((await postLogin(baseUrl, user.loginName, 'wrong-password', elsewhere)).status).toBe(401)
      }
      expect(await failureCount(redis, user.loginName)).toBe(4)

      const unknownLogin = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
      for (let attempt = 0; attempt < 59; attempt += 1) {
        const failed = await postLogin(baseUrl, unknownLogin, user.password, client)
        expect(failed.status).toBe(401)
      }

      const crossed = await postLogin(baseUrl, user.loginName, 'wrong-password', client)
      expect(crossed.status).toBe(429)
      expect(await failureCount(redis, user.loginName)).toBe(4)
      const stored = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true },
      })
      expect(stored.lockedUntil).toBeNull()

      const during = await postLogin(baseUrl, user.loginName, user.password, client)
      expect(during.status).toBe(429)

      const otherAddress = await postLogin(baseUrl, user.loginName, user.password, elsewhere)
      expect(otherAddress.status).toBe(200)
      const still = await postLogin(baseUrl, user.loginName, 'wrong-password', client)
      expect(still.status).toBe(429)
    } finally {
      if (previous === undefined) delete process.env.TRUSTED_PROXIES
      else process.env.TRUSTED_PROXIES = previous
      redis.disconnect()
      await app.close()
    }
  }, 120_000)

  it('口令错误、动态口令错误、当前口令错误和用户不存在计入；复杂度不通过不计入', async () => {
    const issuedAt = 1_700_100_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const previous = process.env.TRUSTED_PROXIES
    process.env.TRUSTED_PROXIES = '127.0.0.1,::1'
    const app = await createApp({ logger: false, clock, entryMode: 'static-internet' })
    const intranet = await createApp({ logger: false, clock })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0, '0.0.0.0')
      const baseUrl = await app.getUrl()
      await intranet.listen(0, '0.0.0.0')
      const intranetUrl = await intranet.getUrl()
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      // 地址窗口按 IP 存在共享 Redis 里。固定地址会和并行文件写进同一份名单。
      const address = `198.51.100.${randomInt(64, 250)}`
      await redis.del(`${prefix}:auth:address-failures:${address}`, `${prefix}:auth:address-backoff:${address}`)
      const user = await temporaryBoundUser(app)
      const session = await loginAt(baseUrl, user, address)
      expect(session.accessToken).toBeUndefined()
      expect(session.step).toBe('secondFactor')

      expect((await postLogin(baseUrl, user.loginName, 'wrong-password', address)).status).toBe(401)
      const unknownLogin = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
      expect((await postLogin(baseUrl, unknownLogin, user.password, address)).status).toBe(401)
      const badTotp = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': address,
        },
        body: JSON.stringify({ stepToken: session.stepToken, totp: '000000' }),
      })
      expect(badTotp.status).toBe(401)

      const plain = await temporaryUser(app, { mustChangePassword: false })
      const established = await loginBusiness(intranetUrl, plain, address)
      const wrongCurrent = await changePassword(baseUrl, established.accessToken, 'wrong-password', address)
      expect(wrongCurrent.status).toBe(401)
      const complex = await changePassword(baseUrl, established.accessToken, TEMP_PASSWORD, address, 'short')
      expect(complex.status).toBe(400)

      const raw = await redis.get(`${prefix}:auth:address-failures:${address}`)
      const events = raw ? (JSON.parse(raw) as unknown[]) : []
      expect(events).toHaveLength(4)
    } finally {
      clock.set({ epochMs: null })
      if (previous === undefined) delete process.env.TRUSTED_PROXIES
      else process.env.TRUSTED_PROXIES = previous
      redis.disconnect()
      await intranet.close()
      await app.close()
    }
  })
})

describe('自愿改密的当前口令错误', () => {
  it('计入这 5 次；数满时拒绝继续尝试，并只结束这一条会话', async () => {
    const issuedAt = 1_700_100_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { mustChangePassword: false })
      const current = await loginBusiness(baseUrl, user)
      const other = await loginBusiness(baseUrl, user)

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const rejected = await changePassword(baseUrl, current.accessToken, 'wrong-password')
        expect(rejected.status).toBe(401)
      }
      expect(await failureCount(redis, user.loginName)).toBe(5)
      const stored = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true },
      })
      expect(stored.lockedUntil?.getTime()).toBe(issuedAt + LOCK_MS)

      const ended = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${current.accessToken}` },
      })
      expect(ended.status).toBe(401)
      const stays = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${other.accessToken}` },
      })
      expect(stays.status).toBe(200)

      const again = await changePassword(baseUrl, other.accessToken, 'wrong-password')
      expect(again.status).toBe(401)
      expect(await failureCount(redis, user.loginName)).toBe(5)
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })
})

describe('记下的解锁时刻', () => {
  it('注入时钟拨过之后，新的登录不再因这场锁定被拒绝', async () => {
    const issuedAt = 1_700_100_500_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { mustChangePassword: false })
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await postLogin(baseUrl, user.loginName, 'wrong-password')).status).toBe(401)
      }
      expect((await postLogin(baseUrl, user.loginName, user.password)).status).toBe(401)

      audit.arm(1)
      clock.set({ epochMs: issuedAt + LOCK_MS })
      const after = await postLogin(baseUrl, user.loginName, user.password)
      expect(after.status).toBe(200)
      expect(typeof ((await after.json()) as { accessToken?: string }).accessToken).toBe('string')
      const released = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true },
      })
      expect(released.lockedUntil).toBeNull()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('登录失败审计写不进去', () => {
  it('失败仍然计入，锁定仍然生效', async () => {
    const issuedAt = 1_700_100_600_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock, auditFailure: { times: 6 } })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { mustChangePassword: false })
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await postLogin(baseUrl, user.loginName, 'wrong-password')).status).toBe(401)
      }
      expect(await failureCount(redis, user.loginName)).toBe(5)
      const stored = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true },
      })
      expect(stored.lockedUntil?.getTime()).toBe(issuedAt + LOCK_MS)
      expect((await postLogin(baseUrl, user.loginName, user.password)).status).toBe(401)
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })
})

describe('连续鉴别失败锁定', () => {
  it('失败 5 次后锁定 15 分钟；已建立的会话仍可调用，未用完的步骤凭证被拒绝', async () => {
    const issuedAt = 1_700_100_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { mustChangePassword: false })
      const established = await loginBusiness(baseUrl, user)
      const changing = await temporaryUser(app, { mustChangePassword: true })
      const pending = await loginChangePassword(baseUrl, changing)

      const bodies: unknown[] = []
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const failed = await postLogin(baseUrl, user.loginName, 'wrong-password')
        expect(failed.status).toBe(401)
        bodies.push(await failed.json())
      }
      expect(bodies[4]).toEqual(bodies[0])

      const stored = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true },
      })
      expect(stored.lockedUntil?.getTime()).toBe(issuedAt + LOCK_MS)
      expect(await failureCount(redis, user.loginName)).toBe(5)

      const whileLocked = await postLogin(baseUrl, user.loginName, user.password)
      expect(whileLocked.status).toBe(401)
      expect(await whileLocked.json()).toEqual(bodies[0])

      const still = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${established.accessToken}` },
      })
      expect(still.status).toBe(200)

      await app.get(PrismaService).user.update({
        where: { id: changing.id },
        data: { lockedUntil: new Date(issuedAt + LOCK_MS) },
      })
      const guarded = await NestFactory.create(stepProbeModule(clock), { logger: false })
      guarded.useGlobalGuards(guarded.get(StepCredentialGuard))
      try {
        await guarded.listen(0)
        const probe = await fetch(`${await guarded.getUrl()}/_test-only/step-read`, {
          headers: { authorization: `Bearer ${pending.stepToken}` },
        })
        expect(probe.status).toBe(401)
      } finally {
        await guarded.close()
      }

      const submitted = await fetch(`${baseUrl}/auth/login/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: pending.stepToken, password: 'Next-Passw0rd!' }),
      })
      expect(submitted.status).toBe(401)
      expect(((await submitted.json()) as { accessToken?: string }).accessToken).toBeUndefined()
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })
})

describe('锁定期间的其他会话', () => {
  it('另一条已建立的会话在锁定期间仍能调用，拨过它自己的到期时刻后失效', async () => {
    const issuedAt = 1_700_100_800_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { mustChangePassword: false })
      const login = await postLogin(baseUrl, user.loginName, user.password)
      expect(login.status).toBe(200)
      const body = (await login.json()) as { accessToken?: string }
      expect(typeof body.accessToken).toBe('string')

      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await postLogin(baseUrl, user.loginName, 'wrong-password')).status).toBe(401)
      }
      const locked = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true },
      })
      expect(locked.lockedUntil?.getTime()).toBe(issuedAt + LOCK_MS)

      // 锁定期间，另一条已建立的会话仍能调用需鉴权接口；刷新也还通。
      const during = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${body.accessToken}` },
      })
      expect(during.status).toBe(200)
      const alive = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `ne_refresh=${refreshValue(login)}` },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(alive.status).toBe(200)
      const rotated = refreshValue(alive)

      // 这条会话自己的到期时刻：拿库里记下的时间戳，不看 Redis 键的剩余时间。
      const row = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id, revokedAt: null },
        select: { id: true, idleExpiresAt: true, absoluteExpiresAt: true },
      })
      const expiresAt = row.idleExpiresAt.getTime()
      expect(expiresAt).toBe(issuedAt + BUSINESS_IDLE_MS)

      // 拨过它自己的到期时刻：访问令牌先过期，同一条会话的刷新也一并被拒，
      // 会话按自己的寿命结束，不是被这场锁定结束的。
      clock.set({ epochMs: expiresAt })
      const after = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${body.accessToken}` },
      })
      expect(after.status).toBe(401)
      const refreshed = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `ne_refresh=${rotated}` },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(refreshed.status).toBe(401)
      const ended = await app.get(PrismaService).session.findUniqueOrThrow({
        where: { id: row.id },
        select: { revokedAt: true },
      })
      expect(ended.revokedAt).not.toBeNull()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('锁定期间用另一条已有会话读业务数据成功，同一时刻用步骤凭证读业务数据被拒', async () => {
    const issuedAt = 1_700_100_900_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const db = app.get(PrismaService)
      const user = await temporaryUser(app, {
        mustChangePassword: true,
        permissions: ['business:enter', 'point:create', 'point:read'],
      })

      // 先拿步骤凭证（改密步骤），再建会话：口令到期那一步会把这名用户的会话全部结束
      // 并把世代号加一，所以顺序反过来就拿不到「会话与步骤凭证并存」的状态。
      const pending = await loginChangePassword(baseUrl, user)
      await db.user.update({ where: { id: user.id }, data: { mustChangePassword: false } })
      const session = await loginBusiness(baseUrl, user)
      // 造一个这个用户看得见的点位：锁定期间读的是业务数据本身。
      const created = await fetch(`${baseUrl}/enforcement-points`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({
          name: `锁定点位${user.loginName.slice(-6)}`,
          lat: 23.13,
          lng: 113.265,
          scopeKind: 'orgAffiliation',
          scopeId: user.scopeId,
          orgId: user.orgId,
        }),
      })
      expect(created.status).toBe(201)
      const pointId = ((await created.json()) as { id: number }).id

      // 锁定：连续五次失败。
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await postLogin(baseUrl, user.loginName, 'wrong-password')).status).toBe(401)
      }
      const locked = await db.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true },
      })
      expect(locked.lockedUntil?.getTime()).toBe(issuedAt + LOCK_MS)

      // 锁定期间，另一条已建立的会话读业务数据成功。
      const nearby = await fetch(`${baseUrl}/enforcement-points/nearby?lat=23.13&lng=113.265&radiusM=1000`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(nearby.status).toBe(200)
      const points = (await nearby.json()) as { points: Array<{ id: number }> }
      expect(points.points.some((point) => point.id === pointId)).toBe(true)

      // 同一时刻，步骤凭证读业务数据被拒。
      const asStep = await fetch(`${baseUrl}/enforcement-points/nearby?lat=23.13&lng=113.265&radiusM=1000`, {
        headers: { authorization: `Bearer ${pending.stepToken}` },
      })
      expect(asStep.status).toBe(401)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('地址计数是原子的', () => {
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')

  it('同一地址的并发失败逐个计数：恰好第 60 次触发退避，其余全部落在退避里', async () => {
    const counter = new FailureCounter()
    const address = `198.51.100.${randomInt(64, 250)}`
    const nowMs = 1_700_200_000_000
    try {
      const outcomes = await Promise.all(Array.from({ length: 80 }, () => counter.noteAddress(address, nowMs)))
      expect(outcomes.filter((outcome) => outcome === 'count-user')).toHaveLength(59)
      expect(outcomes.filter((outcome) => outcome === 'backoff')).toHaveLength(21)
      expect(await counter.backingOff(address, nowMs)).toBe(true)
    } finally {
      await counter.onModuleDestroy()
    }
  })

  it('回收期只作垃圾回收：键带回收期且远长于窗口，到期判定仍只比记下的时刻', async () => {
    const counter = new FailureCounter()
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    const address = `198.51.100.${randomInt(64, 250)}`
    const rolled = `198.51.100.${randomInt(64, 250)}`
    const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
    const windowKey = `${prefix}:auth:address-failures:${address}`
    const untilKey = `${prefix}:auth:address-backoff:${address}`
    const loginKey = `${prefix}:auth:login-failures:${loginName}`
    const t0 = 1_700_200_100_000
    const minute = 60 * 1000
    try {
      for (let attempt = 0; attempt < 3; attempt += 1) await counter.increment(loginName)
      expect(await counter.increment(loginName)).toBe(4)
      expect(await redis.ttl(loginKey)).toBeGreaterThan((LOCK_MS / 1000) * 4)

      for (let attempt = 0; attempt < 59; attempt += 1) {
        expect(await counter.noteAddress(address, t0)).toBe('count-user')
      }
      expect(await redis.ttl(windowKey)).toBeGreaterThan((15 * minute) / 1000)

      // 14 分钟后仍在 15 分钟的窗口里：这一次第 60 次，触发退避。
      expect(await counter.noteAddress(address, t0 + 14 * minute)).toBe('backoff')
      expect(await counter.backingOff(address, t0 + 14 * minute + 1)).toBe(true)
      expect(await redis.ttl(untilKey)).toBeGreaterThan((15 * minute) / 1000)
      // 退避到期只比记下的时刻：15 分钟后不再退避。
      expect(await counter.backingOff(address, t0 + 29 * minute)).toBe(false)

      // 窗口滚动：超过 15 分钟的旧事件不再计入。
      expect(await counter.noteAddress(rolled, t0)).toBe('count-user')
      expect(await counter.noteAddress(rolled, t0 + 15 * minute)).toBe('count-user')

      await counter.clear(loginName)
      expect(await redis.exists(loginKey)).toBe(0)
    } finally {
      await counter.onModuleDestroy()
      redis.disconnect()
    }
  })

  it('锁定不依赖计数键：计数键被回收，窗口内的锁定照旧，到期后照常解开', async () => {
    const issuedAt = 1_700_200_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { mustChangePassword: false })
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await postLogin(baseUrl, user.loginName, 'wrong-password')).status).toBe(401)
      }
      await redis.del(`${prefix}:auth:login-failures:${user.loginName}`)
      expect(await failureCount(redis, user.loginName)).toBe(0)

      clock.set({ epochMs: issuedAt + LOCK_MS - 1 })
      expect((await postLogin(baseUrl, user.loginName, user.password)).status).toBe(401)
      clock.set({ epochMs: issuedAt + LOCK_MS })
      expect((await postLogin(baseUrl, user.loginName, user.password)).status).toBe(200)
    } finally {
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })
})

function stepProbeModule(clock: MutableClock) {
  @Controller('/_test-only/step-read')
  class StepReadController {
    @Get()
    read(): { ok: true } {
      return { ok: true }
    }
  }

  @Module({
    imports: [PrismaModule],
    controllers: [StepReadController],
    providers: [StepCredentialGuard, { provide: CLOCK, useValue: clock }],
  })
  class StepProbeModule {}

  return StepProbeModule
}

async function temporaryUser(
  app: INestApplication,
  options: { mustChangePassword: boolean; permissions?: string[] },
): Promise<{ id: string; loginName: string; password: string; scopeId: string; orgId: string }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const permissions = options.permissions ?? ['business:enter']
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(TEMP_PASSWORD),
      mustChangePassword: options.mustChangePassword,
      passwordChangedAt: new Date(),
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t161-${loginName}`,
                  displayName: `临时${loginName}`,
                  preset: false,
                  clearance: 'routine',
                  categories: [],
                  enabled: true,
                  permissions: { create: permissions.map((permissionId) => ({ permissionId })) },
                },
              },
            },
          },
        },
      },
    },
  })
  const affiliation = await db.organizationAffiliation.findFirst({
    where: { userId: id },
    select: { id: true, organizationId: true },
  })
  if (!affiliation) throw new Error('临时用户没有归属')
  return {
    id,
    loginName,
    password: TEMP_PASSWORD,
    scopeId: affiliation.id,
    orgId: affiliation.organizationId,
  }
}

/** 刷新 Cookie 里的令牌。 */
function refreshValue(res: Response): string {
  const line = res.headers.getSetCookie().find((item) => item.startsWith('ne_refresh='))
  if (!line) throw new Error('登录响应缺少 ne_refresh')
  return (line.split(';')[0] ?? '').slice('ne_refresh='.length)
}

function changePassword(
  baseUrl: string,
  accessToken: string,
  currentPassword: string,
  forwardedFor?: string,
  password = 'Next-Passw0rd!',
): Promise<Response> {
  return fetch(`${baseUrl}/auth/password`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`,
      ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
    },
    body: JSON.stringify({ currentPassword, password }),
  })
}

async function loginAt(
  baseUrl: string,
  user: { loginName: string; password: string },
  forwardedFor: string,
): Promise<{ accessToken?: string; stepToken?: string; step?: string }> {
  const res = await postLogin(baseUrl, user.loginName, user.password, forwardedFor)
  expect(res.status).toBe(200)
  return (await res.json()) as { accessToken?: string; stepToken?: string; step?: string }
}

function postLogin(
  baseUrl: string,
  loginName: string,
  password: string,
  forwardedFor?: string,
): Promise<Response> {
  return fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(forwardedFor ? { 'x-forwarded-for': forwardedFor } : {}),
    },
    body: JSON.stringify({ loginName, password, portal: 'business' }),
  })
}

async function clearLoopbackBackoff(): Promise<void> {
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
  const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
  try {
    const peers = ['127.0.0.1', '::1', '::ffff:127.0.0.1']
    await redis.del(
      ...peers.flatMap((peer) => [
        `${prefix}:auth:address-failures:${peer}`,
        `${prefix}:auth:address-backoff:${peer}`,
      ]),
    )
  } finally {
    redis.disconnect()
  }
}

async function loginBusiness(
  baseUrl: string,
  user: { loginName: string; password: string },
  forwardedFor?: string,
): Promise<{ accessToken: string }> {
  const res = await postLogin(baseUrl, user.loginName, user.password, forwardedFor)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { accessToken?: string }
  expect(typeof body.accessToken).toBe('string')
  return { accessToken: body.accessToken! }
}

async function temporaryBoundUser(
  app: INestApplication,
): Promise<{ loginName: string; password: string; secret: Uint8Array }> {
  const created = await temporaryUser(app, { mustChangePassword: false })
  const raw = process.env.TOTP_ENCRYPTION_KEY
  if (!raw) throw new Error('缺少 TOTP_ENCRYPTION_KEY')
  const secret = new TextEncoder().encode('12345678901234567890')
  await app.get(PrismaService).user.update({
    where: { id: created.id },
    data: { totpSecret: createTotpSecretCipher(Buffer.from(raw, 'hex')).encrypt(Buffer.from(secret), created.id) },
  })
  return { loginName: created.loginName, password: created.password, secret }
}

async function loginSecondFactor(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<{ stepToken: string }> {
  const res = await postLogin(baseUrl, user.loginName, user.password)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { stepToken?: string; step?: string; accessToken?: string }
  expect(body.accessToken).toBeUndefined()
  expect(body.step).toBe('secondFactor')
  expect(typeof body.stepToken).toBe('string')
  return { stepToken: body.stepToken! }
}

async function loginChangePassword(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<{ stepToken: string }> {
  const res = await postLogin(baseUrl, user.loginName, user.password)
  expect(res.status).toBe(200)
  const body = (await res.json()) as { stepToken?: string; step?: string }
  if (body.step === 'changePassword' && body.stepToken) return { stepToken: body.stepToken }
  throw new Error('这一次登录没有发出改密步骤凭证')
}

async function failureCount(redis: Redis, loginName: string): Promise<number> {
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
  const raw = await redis.get(`${prefix}:auth:login-failures:${loginName}`)
  return raw === null ? 0 : Number(raw)
}
