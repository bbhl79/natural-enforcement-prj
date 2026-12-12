// 首次绑定与恢复码（#175，规格 §6 路径 5、6、§18、§22）。
// 绑定、锁定和恢复码都用临时用户。不绑、不解、不锁种子用户，也不改他们的口令。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { Redis } from 'ioredis'
import { createApp } from '../src/bootstrap.js'
import { MutableClock } from '../src/auth/clock.js'
import { CountingAuditFailure } from '../src/auth/audit-failure.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const TEMP_PASSWORD = 'Temp-Bind-Pass1!'

const ctx: { app?: INestApplication; baseUrl?: string } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false, entryMode: 'static-internet' })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('恢复码代替一次动态口令', () => {
  it('一枚恢复码只能用一次，库里没有明文', async () => {
    const user = await temporaryField(ctx.app!)
    const bound = await loginBind(ctx.baseUrl!, user)
    const issuedAt = Date.now()
    const completed = await submitFactor(ctx.baseUrl!, bound.stepToken, codeFor(bound.secret, issuedAt))
    expect(completed.status).toBe(200)
    const codes = ((await completed.json()) as { recoveryCodes?: string[] }).recoveryCodes
    expect(codes).toHaveLength(10)

    const db = ctx.app!.get(PrismaService)
    const stored = await db.recoveryCode.findMany({ where: { userId: user.id }, select: { codeHash: true } })
    expect(stored).toHaveLength(10)
    for (const code of codes!) expect(stored.some((row) => row.codeHash === code)).toBe(false)
    // 首次生成留审计（规格 §20：覆盖恢复码的生成）。
    const generated = await db.auditRecord.findMany({ where: { eventType: 'recovery-codes.generated' } })
    expect(generated.some((row) => row.targetLogin === user.loginName && row.success)).toBe(true)

    const first = await loginSecond(ctx.baseUrl!, user)
    const accepted = await submitRecovery(ctx.baseUrl!, first.stepToken, codes![0]!)
    expect(accepted.status).toBe(200)
    const session = (await accepted.json()) as { accessToken?: string; recoveryCodes?: string[] }
    expect(session.accessToken?.length).toBeGreaterThan(0)
    expect(session.recoveryCodes).toBeUndefined()
    // 使用留审计（规格 §20：覆盖恢复码的使用）。
    const consumed = await db.auditRecord.findMany({ where: { eventType: 'recovery-codes.consumed' } })
    expect(consumed.some((row) => row.targetLogin === user.loginName && row.success)).toBe(true)

    const replay = await loginSecond(ctx.baseUrl!, user)
    const rejected = await submitRecovery(ctx.baseUrl!, replay.stepToken, codes![0]!)
    expect(rejected.status).toBe(401)
    expect(((await rejected.json()) as { accessToken?: string }).accessToken).toBeUndefined()

    const another = await submitRecovery(ctx.baseUrl!, replay.stepToken, codes![1]!)
    expect(another.status).toBe(200)
    expect(((await another.json()) as { accessToken?: string }).accessToken?.length).toBeGreaterThan(0)
  })

  it('输错不作废任何一枚，并计入该用户失败和地址退避', async () => {
    const user = await temporaryField(ctx.app!)
    const bound = await loginBind(ctx.baseUrl!, user)
    const completed = await submitFactor(ctx.baseUrl!, bound.stepToken, codeFor(bound.secret, Date.now()))
    expect(completed.status).toBe(200)
    const codes = ((await completed.json()) as { recoveryCodes: string[] }).recoveryCodes
    const step = await loginSecond(ctx.baseUrl!, user)
    const address = `198.51.100.${randomInt(1, 250)}`
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    const previous = process.env.TRUSTED_PROXIES
    process.env.TRUSTED_PROXIES = '127.0.0.1,::1'
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    await redis.del(`${prefix}:auth:address-failures:${address}`, `${prefix}:auth:address-backoff:${address}`)
    try {
      const before = await failureCount(redis, user.loginName)
      const wrong = await submitRecovery(ctx.baseUrl!, step.stepToken, 'not-a-recovery-code', {
        'x-forwarded-for': address,
      })
      expect(wrong.status).toBe(401)
      expect(await failureCount(redis, user.loginName)).toBe(before + 1)
      expect(await addressFailureCount(redis, address)).toBe(1)
      const left = await ctx.app!.get(PrismaService).recoveryCode.count({
        where: { userId: user.id, consumedAt: null },
      })
      expect(left).toBe(10)

      const accepted = await submitRecovery(ctx.baseUrl!, step.stepToken, codes[0]!)
      expect(accepted.status).toBe(200)
      expect(((await accepted.json()) as { accessToken?: string }).accessToken?.length).toBeGreaterThan(0)
    } finally {
      if (previous === undefined) delete process.env.TRUSTED_PROXIES
      else process.env.TRUSTED_PROXIES = previous
      redis.disconnect()
    }
  })

  it('连续五次输错锁定 15 分钟，正确的恢复码也不被用掉', async () => {
    const issuedAt = 1_800_200_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock, entryMode: 'static-internet' })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryField(app)
      const bound = await loginBind(baseUrl, user)
      const completed = await submitFactor(baseUrl, bound.stepToken, codeFor(bound.secret, issuedAt))
      expect(completed.status).toBe(200)
      const codes = ((await completed.json()) as { recoveryCodes: string[] }).recoveryCodes
      const step = await loginSecond(baseUrl, user)
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const wrong = await submitRecovery(baseUrl, step.stepToken, `wrong-code-${attempt}`)
        expect(wrong.status).toBe(401)
      }
      const stored = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true },
      })
      expect(stored.lockedUntil?.getTime()).toBe(issuedAt + 15 * 60 * 1000)
      const still = await submitRecovery(baseUrl, step.stepToken, codes[0]!)
      expect(still.status).toBe(401)
      const left = await app.get(PrismaService).recoveryCode.count({
        where: { userId: user.id, consumedAt: null },
      })
      expect(left).toBe(10)
      const again = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(again.status).toBe(401)
      expect(((await again.json()) as { stepToken?: string }).stepToken).toBeUndefined()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('口令到期时用恢复码走改密步骤', () => {
  it('这枚恢复码被用掉，并留下使用审计', async () => {
    const user = await temporaryField(ctx.app!)
    const bound = await loginBind(ctx.baseUrl!, user)
    const completed = await submitFactor(ctx.baseUrl!, bound.stepToken, codeFor(bound.secret, Date.now()))
    expect(completed.status).toBe(200)
    const codes = ((await completed.json()) as { recoveryCodes: string[] }).recoveryCodes

    // 口令到期：轮换期（180 天）已过。登录会先要求改密，但已绑定双因素的用户先过动态口令这一步。
    const db = ctx.app!.get(PrismaService)
    await db.user.update({
      where: { id: user.id },
      data: { passwordChangedAt: new Date(Date.now() - 181 * 24 * 60 * 60 * 1000) },
    })
    const login = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
    })
    expect(login.status).toBe(200)
    const step = (await login.json()) as { step?: string; stepToken?: string }
    expect(step.step).toBe('secondFactor')

    const accepted = await submitRecovery(ctx.baseUrl!, step.stepToken!, codes[0]!)
    expect(accepted.status).toBe(200)
    const body = (await accepted.json()) as { step?: string; stepToken?: string; accessToken?: string }
    expect(body.accessToken).toBeUndefined()
    expect(body.step).toBe('changePassword')
    expect(body.stepToken?.length).toBeGreaterThan(0)

    // 这一枚恢复码被用掉了：库里不再有它的未用状态。
    const consumed = await db.recoveryCode.count({
      where: { userId: user.id, consumedAt: { not: null } },
    })
    expect(consumed).toBe(1)
    // 使用留审计（规格 §19：覆盖恢复码的使用）。
    const audits = await db.auditRecord.findMany({
      where: { eventType: 'recovery-codes.consumed', targetLogin: user.loginName },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      success: true,
      actorLogin: user.loginName,
      targetLogin: user.loginName,
      afterSnapshot: { recoveryCodeId: expect.any(String) },
    })
    const snapshot = JSON.stringify(audits[0])
    expect(snapshot).not.toContain(codes[0]!)
  })

  it('审计写不进去时这枚恢复码不被用掉', async () => {
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, entryMode: 'static-internet', auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryField(app)
      const bound = await loginBind(baseUrl, user)
      const completed = await submitFactor(baseUrl, bound.stepToken, codeFor(bound.secret, Date.now()))
      expect(completed.status).toBe(200)
      const codes = ((await completed.json()) as { recoveryCodes: string[] }).recoveryCodes
      const db = app.get(PrismaService)
      await db.user.update({
        where: { id: user.id },
        data: { passwordChangedAt: new Date(Date.now() - 181 * 24 * 60 * 60 * 1000) },
      })
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(login.status).toBe(200)
      const step = (await login.json()) as { step?: string; stepToken?: string }
      expect(step.step).toBe('secondFactor')

      audit.arm(1)
      const accepted = await submitRecovery(baseUrl, step.stepToken!, codes[0]!)
      expect(accepted.status).not.toBe(200)
      // 审计写不进去则作废不生效：这枚恢复码还在。
      const left = await db.recoveryCode.count({
        where: { userId: user.id, consumedAt: null },
      })
      expect(left).toBe(10)
      const audits = await db.auditRecord.findMany({
        where: { eventType: 'recovery-codes.consumed', targetLogin: user.loginName },
      })
      expect(audits).toHaveLength(0)

      // 审计恢复后同一枚恢复码仍然能用：说明上一次确实没有把它作废。
      const retry = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(retry.status).toBe(200)
      const retryStep = (await retry.json()) as { step?: string; stepToken?: string }
      expect(retryStep.step).toBe('secondFactor')
      const again = await submitRecovery(baseUrl, retryStep.stepToken!, codes[0]!)
      expect(again.status).toBe(200)
      const used = await db.recoveryCode.count({
        where: { userId: user.id, consumedAt: { not: null } },
      })
      expect(used).toBe(1)
      const written = await db.auditRecord.findMany({
        where: { eventType: 'recovery-codes.consumed', targetLogin: user.loginName },
      })
      expect(written).toHaveLength(1)
    } finally {
      await app.close()
    }
  })
})

describe('登录路径 5：尚未绑定但策略要求', () => {
  it('口令通过后给 bindSecondFactor，带 otpauthUri 和 secret，用户仍未绑定', async () => {
    const user = await temporaryField(ctx.app!)
    const login = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
    })
    expect(login.status).toBe(200)
    const body = (await login.json()) as {
      accessToken?: string
      step?: string
      stepToken?: string
      otpauthUri?: string
      secret?: string
    }
    expect(body.accessToken).toBeUndefined()
    expect(body.step).toBe('bindSecondFactor')
    expect(body.stepToken?.length).toBeGreaterThan(0)
    expect(body.otpauthUri).toMatch(/^otpauth:\/\/totp\//)
    expect(body.secret?.length).toBeGreaterThan(0)
    expect(login.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)

    const stored = await ctx.app!.get(PrismaService).user.findUniqueOrThrow({
      where: { id: user.id },
      select: { totpSecret: true },
    })
    expect(stored.totpSecret).toBeNull()
    const me = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${body.stepToken}` },
    })
    expect(me.status).toBe(401)
  })

  it('重新登录换掉步骤凭证和临时种子，旧 secret 不能通过校验', async () => {
    const issuedAt = 1_800_100_000_000 + randomInt(0, 10_000) * 30_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock, entryMode: 'static-internet' })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryField(app)
      const first = await loginBind(baseUrl, user)
      const second = await loginBind(baseUrl, user)
      expect(second.stepToken).not.toBe(first.stepToken)
      expect(second.secret).not.toBe(first.secret)

      const stale = await submitFactor(baseUrl, first.stepToken, codeFor(first.secret, issuedAt))
      expect(stale.status).toBe(401)
      expect(((await stale.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      const still = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { totpSecret: true },
      })
      expect(still.totpSecret).toBeNull()

      const accepted = await submitFactor(baseUrl, second.stepToken, codeFor(second.secret, issuedAt))
      expect(accepted.status).toBe(200)
      const session = (await accepted.json()) as { accessToken?: string; recoveryCodes?: string[] }
      expect(session.accessToken?.length).toBeGreaterThan(0)
      expect(session.recoveryCodes).toHaveLength(10)
      const bound = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { totpSecret: true },
      })
      expect(bound.totpSecret).not.toBeNull()
      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(me.status).toBe(200)
      expect(((await me.json()) as { mfaBound?: boolean }).mfaBound).toBe(true)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('登录路径 6：尚未绑定且口令必须更换', () => {
  it('先改密再绑定；中途退出后下次登录走绑定，旧的临时种子不能通过', async () => {
    const issuedAt = 1_800_400_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock, entryMode: 'static-internet' })
    const nextPassword = 'Next-Bind-Pass1!'
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryField(app, { mustChangePassword: true })
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(login.status).toBe(200)
      const first = (await login.json()) as { accessToken?: string; step?: string; stepToken?: string }
      expect(first.accessToken).toBeUndefined()
      expect(first.step).toBe('changePassword')

      const changed = await fetch(`${baseUrl}/auth/login/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: first.stepToken, password: nextPassword }),
      })
      expect(changed.status).toBe(200)
      const bind = (await changed.json()) as {
        accessToken?: string
        step?: string
        stepToken?: string
        secret?: string
        otpauthUri?: string
      }
      expect(bind.accessToken).toBeUndefined()
      expect(bind.step).toBe('bindSecondFactor')
      expect(bind.otpauthUri).toMatch(/^otpauth:\/\/totp\//)
      expect(bind.secret?.length).toBeGreaterThan(0)
      expect(changed.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
      const unbound = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { totpSecret: true },
      })
      expect(unbound.totpSecret).toBeNull()

      const again = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: nextPassword, portal: 'business' }),
      })
      expect(again.status).toBe(200)
      const second = (await again.json()) as { step?: string; stepToken?: string; secret?: string; accessToken?: string }
      expect(second.accessToken).toBeUndefined()
      expect(second.step).toBe('bindSecondFactor')
      expect(second.secret).not.toBe(bind.secret)

      const stale = await submitFactor(baseUrl, second.stepToken!, codeFor(bind.secret!, issuedAt))
      expect(stale.status).toBe(401)
      const still = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { totpSecret: true },
      })
      expect(still.totpSecret).toBeNull()

      const accepted = await submitFactor(baseUrl, second.stepToken!, codeFor(second.secret!, issuedAt))
      expect(accepted.status).toBe(200)
      expect(((await accepted.json()) as { recoveryCodes?: string[] }).recoveryCodes).toHaveLength(10)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('POST /auth/recovery-codes/regenerate', () => {
  it('只认当前动态口令，整组旧码作废，成功不清零失败计数也不打开免问窗口', async () => {
    const issuedAt = 1_800_500_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock, entryMode: 'static-internet' })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    const address = `198.51.100.${randomInt(1, 250)}`
    const previous = process.env.TRUSTED_PROXIES
    process.env.TRUSTED_PROXIES = '127.0.0.1,::1'
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryField(app)
      const bound = await loginBind(baseUrl, user)
      const completed = await submitFactor(baseUrl, bound.stepToken, codeFor(bound.secret, issuedAt))
      expect(completed.status).toBe(200)
      const first = ((await completed.json()) as { accessToken: string; recoveryCodes: string[] })
      const oldCodes = first.recoveryCodes
      const other = await loginSecond(baseUrl, user)
      const kept = await submitRecovery(baseUrl, other.stepToken, oldCodes[0]!)
      expect(kept.status).toBe(200)
      const otherToken = ((await kept.json()) as { accessToken: string }).accessToken

      await redis.incr(`${process.env.AUTH_REDIS_PREFIX}:auth:login-failures:${user.loginName}`)
      const beforeUser = await failureCount(redis, user.loginName)
      await redis.set(
        `${process.env.AUTH_REDIS_PREFIX}:auth:address-failures:${address}`,
        JSON.stringify([issuedAt]),
      )
      const beforeAddress = await addressFailureCount(redis, address)
      const headers = {
        authorization: `Bearer ${first.accessToken}`,
        'x-forwarded-for': address,
      }

      const withCode = await regenerate(baseUrl, { recoveryCode: oldCodes[1] }, headers)
      expect(withCode.status).toBe(400)
      const still = await app.get(PrismaService).recoveryCode.count({
        where: { userId: user.id, consumedAt: null },
      })
      expect(still).toBe(9)

      const wrong = await regenerate(baseUrl, { totp: '000000' }, headers)
      expect(wrong.status).toBe(401)
      expect(await failureCount(redis, user.loginName)).toBe(beforeUser + 1)
      expect(await addressFailureCount(redis, address)).toBe(beforeAddress + 1)
      const me = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${first.accessToken}` } })
      expect(me.status).toBe(200)
      expect(((await me.json()) as { stepUpExpiresAt?: string | null }).stepUpExpiresAt ?? null).toBeNull()

      const fresh = await regenerate(baseUrl, { totp: codeFor(bound.secret, issuedAt + 30_000) }, headers)
      expect(fresh.status).toBe(200)
      const issued = ((await fresh.json()) as { recoveryCodes?: string[] }).recoveryCodes
      expect(issued).toHaveLength(10)
      expect(issued!.some((code) => oldCodes.includes(code))).toBe(false)
      expect(await failureCount(redis, user.loginName)).toBe(beforeUser + 1)
      expect(await addressFailureCount(redis, address)).toBe(beforeAddress + 1)
      const after = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${first.accessToken}` } })
      expect(((await after.json()) as { stepUpExpiresAt?: string | null }).stepUpExpiresAt ?? null).toBeNull()

      const replayed = await loginSecond(baseUrl, user)
      const oldGone = await submitRecovery(baseUrl, replayed.stepToken, oldCodes[1]!)
      expect(oldGone.status).toBe(401)
      const accepted = await submitRecovery(baseUrl, replayed.stepToken, issued![0]!)
      expect(accepted.status).toBe(200)
      const otherStill = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${otherToken}` } })
      expect(otherStill.status).toBe(200)

      const stored = await app.get(PrismaService).recoveryCode.findMany({
        where: { userId: user.id },
        select: { codeHash: true },
      })
      for (const code of issued!) expect(stored.some((row) => row.codeHash === code)).toBe(false)
    } finally {
      if (previous === undefined) delete process.env.TRUSTED_PROXIES
      else process.env.TRUSTED_PROXIES = previous
      clock.set({ epochMs: null })
      redis.disconnect()
      await app.close()
    }
  })

  it('连续五次动态口令错误锁定 15 分钟，只结束这一条会话', async () => {
    const issuedAt = 1_800_600_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock, entryMode: 'static-internet' })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryField(app)
      const bound = await loginBind(baseUrl, user)
      const completed = await submitFactor(baseUrl, bound.stepToken, codeFor(bound.secret, issuedAt))
      expect(completed.status).toBe(200)
      const session = (await completed.json()) as { accessToken: string; recoveryCodes: string[] }
      const other = await loginSecond(baseUrl, user)
      const kept = await submitRecovery(baseUrl, other.stepToken, session.recoveryCodes[0]!)
      expect(kept.status).toBe(200)
      const otherToken = ((await kept.json()) as { accessToken: string }).accessToken

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const wrong = await regenerate(baseUrl, { totp: '000000' }, { authorization: `Bearer ${session.accessToken}` })
        expect(wrong.status).toBe(401)
      }
      const stored = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { lockedUntil: true },
      })
      expect(stored.lockedUntil?.getTime()).toBe(issuedAt + 15 * 60 * 1000)
      const ended = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${session.accessToken}` } })
      expect(ended.status).toBe(401)
      const still = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${otherToken}` } })
      expect(still.status).toBe(200)
      const left = await app.get(PrismaService).recoveryCode.count({
        where: { userId: user.id, consumedAt: null },
      })
      expect(left).toBe(9)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('管理会话同样可以重新生成，业务会话的码整组被换掉', async () => {
    const issuedAt = 1_800_700_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock, entryMode: 'static-internet' })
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
      const step = (await login.json()) as { step?: string; stepToken?: string; secret?: string }
      expect(step.step).toBe('bindSecondFactor')
      const completed = await submitFactor(baseUrl, step.stepToken!, codeFor(step.secret!, issuedAt))
      expect(completed.status).toBe(200)
      const session = (await completed.json()) as { accessToken: string; recoveryCodes: string[] }
      const fresh = await regenerate(
        baseUrl,
        { totp: codeFor(step.secret!, issuedAt + 30_000) },
        { authorization: `Bearer ${session.accessToken}` },
      )
      expect(fresh.status).toBe(200)
      const issued = ((await fresh.json()) as { recoveryCodes?: string[] }).recoveryCodes
      expect(issued).toHaveLength(10)
      const again = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'admin' }),
      })
      const factor = (await again.json()) as { stepToken?: string; step?: string }
      expect(factor.step).toBe('secondFactor')
      const oldGone = await submitRecovery(baseUrl, factor.stepToken!, session.recoveryCodes[0]!)
      expect(oldGone.status).toBe(401)
      const accepted = await submitRecovery(baseUrl, factor.stepToken!, issued![0]!)
      expect(accepted.status).toBe(200)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('外来源被拒，不带这两个头的非浏览器客户端不被拒', async () => {
    const issuedAt = 1_800_800_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({
      logger: false,
      clock,
      entryMode: 'static-internet',
      allowedOrigins: ['http://localhost:4173'],
    })
    try {
      await app.listen(0, '127.0.0.1')
      const baseUrl = await app.getUrl()
      const user = await temporaryField(app)
      const bound = await loginBind(baseUrl, user)
      const completed = await submitFactor(baseUrl, bound.stepToken, codeFor(bound.secret, issuedAt))
      expect(completed.status).toBe(200)
      const session = (await completed.json()) as { accessToken: string; recoveryCodes: string[] }
      const auth = { authorization: `Bearer ${session.accessToken}` }
      const foreign = await regenerate(baseUrl, { totp: '000000' }, { ...auth, origin: 'http://evil.example' })
      expect(foreign.status).toBe(403)
      const crossSite = await regenerate(baseUrl, { totp: '000000' }, { ...auth, 'sec-fetch-site': 'cross-site' })
      expect(crossSite.status).toBe(403)
      const left = await app.get(PrismaService).recoveryCode.count({
        where: { userId: user.id, consumedAt: null },
      })
      expect(left).toBe(10)
      const plain = await regenerate(baseUrl, { totp: codeFor(bound.secret, issuedAt + 30_000) }, auth)
      expect(plain.status).toBe(200)
      expect(((await plain.json()) as { recoveryCodes?: string[] }).recoveryCodes).toHaveLength(10)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

function regenerate(
  baseUrl: string,
  body: unknown,
  headers: Record<string, string>,
): Promise<Response> {
  return fetch(`${baseUrl}/auth/recovery-codes/regenerate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

const ADMIN_PASSWORD = 'Temp-Admin-Pass1!'

async function temporaryAdmin(
  app: INestApplication,
): Promise<{ id: string; loginName: string; password: string }> {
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
      passwordHash: await createPasswordHasher().hash(ADMIN_PASSWORD),
      mustChangePassword: false,
      passwordChangedAt: new Date(),
      passwordMeetsAdminTier: true,
      totpSecret: null,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t175a-${loginName}`,
                  displayName: `临时${loginName}`,
                  preset: false,
                  clearance: 'routine',
                  categories: [],
                  enabled: true,
                  permissions: { create: [{ permissionId: 'admin:enter' }] },
                },
              },
            },
          },
        },
      },
    },
  })
  return { id, loginName, password: ADMIN_PASSWORD }
}

async function temporaryField(
  app: INestApplication,
  options?: { mustChangePassword?: boolean },
): Promise<{ id: string; loginName: string; password: string }> {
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
      mustChangePassword: options?.mustChangePassword ?? false,
      passwordChangedAt: new Date(),
      passwordMeetsAdminTier: false,
      totpSecret: null,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t175-${loginName}`,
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

async function loginBind(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<{ stepToken: string; secret: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
  expect(login.status).toBe(200)
  const body = (await login.json()) as { stepToken?: string; secret?: string; step?: string; accessToken?: string }
  expect(body.accessToken).toBeUndefined()
  expect(body.step).toBe('bindSecondFactor')
  expect(typeof body.stepToken).toBe('string')
  expect(typeof body.secret).toBe('string')
  return { stepToken: body.stepToken!, secret: body.secret! }
}

function submitFactor(baseUrl: string, stepToken: string, totp: string): Promise<Response> {
  return fetch(`${baseUrl}/auth/login/second-factor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stepToken, totp }),
  })
}

function submitRecovery(
  baseUrl: string,
  stepToken: string,
  recoveryCode: string,
  headers?: Record<string, string>,
): Promise<Response> {
  return fetch(`${baseUrl}/auth/login/second-factor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ stepToken, recoveryCode }),
  })
}

async function failureCount(redis: Redis, loginName: string): Promise<number> {
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
  const raw = await redis.get(`${prefix}:auth:login-failures:${loginName}`)
  return raw === null ? 0 : Number(raw)
}

async function addressFailureCount(redis: Redis, address: string): Promise<number> {
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
  const raw = await redis.get(`${prefix}:auth:address-failures:${address}`)
  const events = raw ? (JSON.parse(raw) as unknown[]) : []
  return events.length
}

async function loginSecond(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<{ stepToken: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
  expect(login.status).toBe(200)
  const body = (await login.json()) as { stepToken?: string; step?: string; accessToken?: string }
  expect(body.accessToken).toBeUndefined()
  expect(body.step).toBe('secondFactor')
  expect(typeof body.stepToken).toBe('string')
  return { stepToken: body.stepToken! }
}

function codeFor(secret: string, nowMs: number): string {
  return totpCode(base32Decode(secret), totpStep(nowMs))
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function base32Decode(encoded: string): Buffer {
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const char of encoded.toUpperCase()) {
    const index = BASE32.indexOf(char)
    if (index < 0) throw new Error('临时种子不是 Base32')
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(out)
}
