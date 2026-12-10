// 强制改密（#160）。临时用户只服务这一次改密，不碰种子用户。
import { argon2, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { Redis } from 'ioredis'
import { createApp } from '../src/bootstrap.js'
import { CountingAuditFailure } from '../src/auth/audit-failure.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { FIELD_ROTATION_DAYS } from '../src/identity/password-policy.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { endSessionsForPasswordReset } from '../src/auth/password-reset.js'

const ctx: { app?: INestApplication; baseUrl?: string } = {}
const TEMP_PASSWORD = 'Temp-Passw0rd!'
const NEXT_PASSWORD = 'Next-Passw0rd!'

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('POST /auth/login/password', () => {
  it('改密成功的当次建立会话，新口令随即能登录', async () => {
    const user = await temporaryUser({ mustChangePassword: true })
    const step = await loginForStep(user)
    const changed = await submitPassword(step.stepToken, NEXT_PASSWORD)
    expect(changed.status).toBe(200)
    const body = (await changed.json()) as { accessToken?: string; stepToken?: string }
    expect(typeof body.accessToken).toBe('string')
    expect(body.accessToken?.length).toBeGreaterThan(0)
    expect(body.stepToken).toBeUndefined()
    expect(changed.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(true)

    const me = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${body.accessToken}` },
    })
    expect(me.status).toBe(200)

    const again = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: user.loginName, password: NEXT_PASSWORD, portal: 'business' }),
    })
    expect(again.status).toBe(200)
    expect(((await again.json()) as { accessToken?: string }).accessToken?.length).toBeGreaterThan(0)
  })

  it('改密凭证失败 5 次后必须重新登录，这 5 次不计入登录失败计数', async () => {
    const user = await temporaryUser({ mustChangePassword: true })
    const step = await loginForStep(user)
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      const before = await failureCount(redis, user.loginName)
      for (let attempt = 1; attempt <= 4; attempt += 1) {
        const rejected = await submitPassword(step.stepToken, 'short')
        expect(rejected.status).toBe(401)
        expect(((await rejected.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      }
      const accepted = await submitPassword(step.stepToken, NEXT_PASSWORD)
      expect(accepted.status).toBe(200)
      expect(typeof ((await accepted.json()) as { accessToken?: string }).accessToken).toBe('string')

      const again = await temporaryUser({ mustChangePassword: true })
      const limited = await loginForStep(again)
      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const rejected = await submitPassword(limited.stepToken, 'short')
        expect(rejected.status).toBe(401)
      }
      const sixth = await submitPassword(limited.stepToken, NEXT_PASSWORD)
      expect(sixth.status).toBe(401)
      expect(((await sixth.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      expect(await failureCount(redis, user.loginName)).toBe(before)
      expect(await failureCount(redis, again.loginName)).toBe(before)
    } finally {
      redis.disconnect()
    }
  })

  it('把注入时钟拨过改密凭证记下的到期时刻后，再提交被拒绝', async () => {
    const issuedAt = 1_700_000_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser({ mustChangePassword: true }, app)
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(login.status).toBe(200)
      const step = (await login.json()) as { stepToken?: string }
      clock.set({ epochMs: issuedAt + 5 * 60 * 1000 })
      const rejected = await fetch(`${baseUrl}/auth/login/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, password: NEXT_PASSWORD }),
      })
      expect(rejected.status).toBe(401)
      expect(((await rejected.json()) as { accessToken?: string }).accessToken).toBeUndefined()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('口令到期先结束该用户的全部会话，再走改密步骤，不发访问令牌', async () => {
    const changedAt = 1_700_000_000_000
    const dayMs = 24 * 60 * 60 * 1000
    const clock = new MutableClock()
    clock.set({ epochMs: changedAt + (FIELD_ROTATION_DAYS - 1) * dayMs })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser({ mustChangePassword: false, passwordChangedAt: new Date(changedAt) }, app)
      const first = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(first.status).toBe(200)
      const established = (await first.json()) as { accessToken?: string; step?: string }
      expect(typeof established.accessToken).toBe('string')

      clock.set({ epochMs: changedAt + FIELD_ROTATION_DAYS * dayMs })
      const expired = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(expired.status).toBe(200)
      const step = (await expired.json()) as { accessToken?: string; step?: string; stepToken?: string }
      expect(step.accessToken).toBeUndefined()
      expect(step.step).toBe('changePassword')
      expect(step.stepToken?.length).toBeGreaterThan(0)

      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${established.accessToken}` },
      })
      expect(me.status).toBe(401)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('强制改密留下 password.changed 审计，快照标明是强制改密，不含口令', async () => {
    const started = new Date()
    const user = await temporaryUser({ mustChangePassword: true })
    const step = await loginForStep(user)
    const changed = await submitPassword(step.stepToken, NEXT_PASSWORD)
    expect(changed.status).toBe(200)

    const audits = await ctx.app!.get(PrismaService).auditRecord.findMany({
      where: { actorLogin: user.loginName, occurredAt: { gte: started } },
    })
    // 登录时因口令必须更换而结束全部会话的 session.ended-all 是既有行为，这里只断言改密这一条。
    const changedRows = audits.filter((row) => row.eventType === 'password.changed')
    expect(changedRows).toHaveLength(1)
    const recorded = changedRows[0]!
    expect(recorded).toMatchObject({
      success: true,
      actorLogin: user.loginName,
      targetLogin: user.loginName,
      afterSnapshot: { passwordChanged: true, forced: true },
    })
    const snapshot = JSON.stringify(recorded)
    expect(snapshot).not.toContain(NEXT_PASSWORD)
    expect(snapshot).not.toContain(user.password)
    expect(snapshot).not.toContain('passwordHash')
  })

  it('强制改密的审计写不进去时新口令不生效，同一张改密凭证没有被作废', async () => {
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser({ mustChangePassword: true }, app)
      const db = app.get(PrismaService)
      const login = async (password: string): Promise<Response> =>
        fetch(`${baseUrl}/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ loginName: user.loginName, password, portal: 'business' }),
        })
      const first = await login(user.password)
      expect(first.status).toBe(200)
      const step = (await first.json()) as { stepToken?: string; step?: string }
      expect(step.step).toBe('changePassword')
      const before = await db.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { passwordHash: true, mustChangePassword: true },
      })
      const started = new Date()

      audit.arm(1)
      const changed = await fetch(`${baseUrl}/auth/login/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, password: NEXT_PASSWORD }),
      })
      expect(changed.status).not.toBe(200)

      const stored = await db.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { passwordHash: true, mustChangePassword: true },
      })
      expect(stored.passwordHash).toBe(before.passwordHash)
      expect(stored.mustChangePassword).toBe(true)
      const audits = await db.auditRecord.findMany({
        where: { actorLogin: user.loginName, occurredAt: { gte: started } },
      })
      expect(audits.some((row) => row.eventType === 'password.changed')).toBe(false)

      // 新口令没有生效：拿它登录仍然是 401。
      const withNew = await login(NEXT_PASSWORD)
      expect(withNew.status).toBe(401)

      // 同一张改密凭证没有被作废：审计恢复后照常能改。
      const retried = await fetch(`${baseUrl}/auth/login/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, password: NEXT_PASSWORD }),
      })
      expect(retried.status).toBe(200)
    } finally {
      await app.close()
    }
  })
})

describe('近 5 次口令不可复用（接口层）', () => {
  const PASSWORDS = Array.from({ length: 6 }, (_, index) => `Rot-${index}-Passw0rd!`)

  it('自愿改密：连续改 5 次后回到第 1 个被拒；改到第 6 个后第 1 个重新可用', async () => {
    const user = await temporaryUser({ mustChangePassword: false })
    let current = user.password
    const change = async (next: string): Promise<Response> => {
      const session = await businessSession({ loginName: user.loginName, password: current })
      return fetch(`${ctx.baseUrl}/auth/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ currentPassword: current, password: next }),
      })
    }

    for (const next of PASSWORDS.slice(0, 5)) {
      expect((await change(next)).status).toBe(200)
      current = next
    }
    expect((await change(PASSWORDS[0]!)).status).toBe(400)
    expect((await businessSession({ loginName: user.loginName, password: current })).accessToken.length).toBeGreaterThan(0)

    expect((await change(PASSWORDS[5]!)).status).toBe(200)
    current = PASSWORDS[5]!
    expect((await change(PASSWORDS[0]!)).status).toBe(200)
  }, 60_000)

  it('强制改密路径同样：近 5 次相同被拒，不同通过', async () => {
    const user = await temporaryUser({ mustChangePassword: true })
    const db = ctx.app!.get(PrismaService)
    let current = user.password
    const change = async (next: string): Promise<Response> => {
      await db.user.update({ where: { id: user.id }, data: { mustChangePassword: true } })
      const step = await loginForStep({ loginName: user.loginName, password: current })
      return submitPassword(step.stepToken, next)
    }

    for (const next of PASSWORDS.slice(0, 5)) {
      expect((await change(next)).status).toBe(200)
      current = next
    }
    expect((await change(PASSWORDS[0]!)).status).toBe(401)
    expect((await change(PASSWORDS[5]!)).status).toBe(200)
    current = PASSWORDS[5]!
    expect((await change(PASSWORDS[0]!)).status).toBe(200)
  }, 60_000)
})

describe('proxy 入口的强制改密', () => {
  it('改密完成按当次请求判网络区：受信代理 + 内网声明的一线不强制绑定；无声明仍要绑定（规格 §7）', async () => {
    const previous = process.env.TRUSTED_PROXIES
    process.env.TRUSTED_PROXIES = '127.0.0.1,::1'
    const app = await createApp({ logger: false, entryMode: 'proxy' })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()

      const loginForStepAt = async (
        user: { loginName: string; password: string },
      ): Promise<string> => {
        const res = await fetch(`${baseUrl}/auth/login`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
        })
        expect(res.status).toBe(200)
        const body = (await res.json()) as { stepToken?: string; accessToken?: string; step?: string }
        expect(body.accessToken).toBeUndefined()
        expect(body.step).toBe('changePassword')
        return body.stepToken!
      }
      const submitAt = (stepToken: string, password: string, zone?: string): Promise<Response> =>
        fetch(`${baseUrl}/auth/login/password`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(zone ? { 'x-network-zone': zone } : {}),
          },
          body: JSON.stringify({ stepToken, password }),
        })

      // 内网声明：改密完成直接建立会话，不强制绑定双因素。
      const intranetUser = await temporaryUser({ mustChangePassword: true }, app)
      const intranetStep = await loginForStepAt(intranetUser)
      const intranetChanged = await submitAt(intranetStep, NEXT_PASSWORD, 'intranet')
      expect(intranetChanged.status).toBe(200)
      const intranetBody = (await intranetChanged.json()) as { accessToken?: string; step?: string }
      expect(typeof intranetBody.accessToken).toBe('string')
      expect(intranetBody.step).toBeUndefined()

      // 无网络声明：按互联网处理，改密完成要求绑定。
      const plainUser = await temporaryUser({ mustChangePassword: true }, app)
      const plainStep = await loginForStepAt(plainUser)
      const plainChanged = await submitAt(plainStep, NEXT_PASSWORD)
      expect(plainChanged.status).toBe(200)
      const plainBody = (await plainChanged.json()) as { accessToken?: string; step?: string; stepToken?: string }
      expect(plainBody.accessToken).toBeUndefined()
      expect(plainBody.step).toBe('bindSecondFactor')
    } finally {
      if (previous === undefined) delete process.env.TRUSTED_PROXIES
      else process.env.TRUSTED_PROXIES = previous
      await app.close()
    }
  })
})

describe('已绑定且口令必须更换', () => {
  it('动态口令通过后给改密步骤，不发访问令牌；随后改密才建立会话', async () => {
    const issuedAt = 1_800_000_000_000 + randomInt(0, 100_000) * 30_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock, entryMode: null })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryBoundUser(app)
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(login.status).toBe(200)
      const first = (await login.json()) as { accessToken?: string; step?: string; stepToken?: string }
      expect(first.accessToken).toBeUndefined()
      expect(first.step).toBe('secondFactor')

      const factor = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: first.stepToken, totp: totpCode(user.secret, totpStep(issuedAt)) }),
      })
      expect(factor.status).toBe(200)
      const second = (await factor.json()) as { accessToken?: string; step?: string; stepToken?: string }
      expect(second.accessToken).toBeUndefined()
      expect(second.step).toBe('changePassword')
      expect(second.stepToken?.length).toBeGreaterThan(0)
      expect(factor.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)

      const changed = await fetch(`${baseUrl}/auth/login/password`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: second.stepToken, password: NEXT_PASSWORD }),
      })
      expect(changed.status).toBe(200)
      expect(typeof ((await changed.json()) as { accessToken?: string }).accessToken).toBe('string')
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('POST /auth/password 自愿改密', () => {
  it('当前口令错误计入登录失败次数，口令不变', async () => {
    const user = await temporaryUser({ mustChangePassword: false })
    const session = await businessSession(user)
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      const before = await failureCount(redis, user.loginName)
      const rejected = await fetch(`${ctx.baseUrl}/auth/password`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify({ currentPassword: 'wrong-password', password: NEXT_PASSWORD }),
      })
      expect(rejected.status).toBe(401)
      expect(await failureCount(redis, user.loginName)).toBe(before + 1)

      const again = await businessSession(user)
      expect(again.accessToken.length).toBeGreaterThan(0)
      const me = await fetch(`${ctx.baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(me.status).toBe(200)
    } finally {
      redis.disconnect()
    }
  })

  it('新口令不合复杂度只拒绝这次提交，会话还在，也不计入登录失败次数', async () => {
    const user = await temporaryUser({ mustChangePassword: false })
    const session = await businessSession(user)
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      const before = await failureCount(redis, user.loginName)
      const rejected = await fetch(`${ctx.baseUrl}/auth/password`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.accessToken}`,
        },
        body: JSON.stringify({ currentPassword: user.password, password: 'short' }),
      })
      expect(rejected.status).toBe(400)
      expect(await failureCount(redis, user.loginName)).toBe(before)
      const me = await fetch(`${ctx.baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(me.status).toBe(200)
    } finally {
      redis.disconnect()
    }
  })

  it('改密成功后其他会话的访问令牌被拒绝，新口令随即生效', async () => {
    const user = await temporaryUser({ mustChangePassword: false })
    const older = await businessSession(user)
    const current = await businessSession(user)
    const changed = await fetch(`${ctx.baseUrl}/auth/password`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${current.accessToken}`,
      },
      body: JSON.stringify({ currentPassword: user.password, password: NEXT_PASSWORD }),
    })
    expect(changed.status).toBe(200)
    expect(await changed.json()).toEqual({})

    const gone = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${older.accessToken}` },
    })
    expect(gone.status).toBe(401)
    const self = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${current.accessToken}` },
    })
    expect(self.status).toBe(401)

    const next = await businessSession({ loginName: user.loginName, password: NEXT_PASSWORD })
    expect(next.accessToken.length).toBeGreaterThan(0)
  })

  it('审计写不进去时新口令不生效，会话仍然有效', async () => {
    const started = new Date()
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser({ mustChangePassword: false }, app)
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(login.status).toBe(200)
      audit.arm(1)
      const accessToken = ((await login.json()) as { accessToken?: string }).accessToken
      expect(typeof accessToken).toBe('string')
      const before = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { passwordHash: true, generation: true },
      })

      const changed = await fetch(`${baseUrl}/auth/password`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ currentPassword: user.password, password: NEXT_PASSWORD }),
      })
      expect(changed.status).not.toBe(200)

      const stored = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { passwordHash: true, generation: true, mustChangePassword: true },
      })
      expect(stored.passwordHash).toBe(before.passwordHash)
      expect(stored.generation).toBe(before.generation)
      expect(stored.mustChangePassword).toBe(false)
      const session = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id },
        select: { revokedAt: true },
      })
      expect(session.revokedAt).toBeNull()
      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${accessToken}` },
      })
      expect(me.status).toBe(200)
      const again = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: NEXT_PASSWORD, portal: 'business' }),
      })
      expect(again.status).toBe(401)
      const audits = await app.get(PrismaService).auditRecord.findMany({
        where: { actorLogin: user.loginName, occurredAt: { gte: started } },
        orderBy: { occurredAt: 'asc' },
      })
      expect(audits.map((row) => row.eventType)).toEqual(['login.succeeded', 'login.failed'])
      expect(audits.some((row) => row.eventType === 'password.changed')).toBe(false)
    } finally {
      await app.close()
    }
  })

  it('改密成功时只写下一条审计，记下口令已换且会话已结束，快照不含口令', async () => {
    const started = new Date()
    const user = await temporaryUser({ mustChangePassword: false })
    const session = await businessSession(user)
    const changed = await fetch(`${ctx.baseUrl}/auth/password`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session.accessToken}`,
      },
      body: JSON.stringify({ currentPassword: user.password, password: NEXT_PASSWORD }),
    })
    expect(changed.status).toBe(200)

    const audits = await ctx.app!.get(PrismaService).auditRecord.findMany({
      where: { actorLogin: user.loginName, occurredAt: { gte: started }, eventType: { not: 'login.succeeded' } },
    })
    expect(audits).toHaveLength(1)
    const snapshot = JSON.stringify(audits[0])
    expect(snapshot).toContain('passwordChanged')
    expect(snapshot).toContain('sessionsEnded')
    expect(snapshot).not.toContain(NEXT_PASSWORD)
    expect(snapshot).not.toContain(user.password)
    expect(snapshot).not.toContain('passwordHash')
  })
})

describe('登录成功时重哈希', () => {
  it('存储的 PHC 参数低于当前 argon2id 时，登录成功后库里换成当前参数', async () => {
    const user = await temporaryUser({ mustChangePassword: false })
    const stale = await hashArgon2id(user.password, { memory: 8192, passes: 1, parallelism: 1 })
    await ctx.app!.get(PrismaService).user.update({
      where: { id: user.id },
      data: { passwordHash: stale },
    })
    const session = await businessSession(user)
    expect(session.accessToken.length).toBeGreaterThan(0)
    const stored = await ctx.app!.get(PrismaService).user.findUniqueOrThrow({
      where: { id: user.id },
      select: { passwordHash: true },
    })
    expect(stored.passwordHash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true)
    expect(stored.passwordHash).not.toBe(stale)
  })
})

describe('初始口令', () => {
  it('必须更换的口令先结束已有会话，再走改密步骤，不发访问令牌', async () => {
    const user = await temporaryUser({ mustChangePassword: true })
    const planted = await ctx.app!.get(PrismaService).session.create({
      data: {
        userId: user.id,
        portal: 'business',
        generation: 0,
        refreshHash: 'planted',
        createdAt: new Date(),
        lastActivityAt: new Date(),
        absoluteExpiresAt: new Date(Date.now() + 60_000),
        idleExpiresAt: new Date(Date.now() + 60_000),
      },
      select: { id: true },
    })
    const login = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
    })
    expect(login.status).toBe(200)
    const body = (await login.json()) as { accessToken?: string; step?: string }
    expect(body.accessToken).toBeUndefined()
    expect(body.step).toBe('changePassword')
    const stored = await ctx.app!.get(PrismaService).session.findUniqueOrThrow({
      where: { id: planted.id },
      select: { revokedAt: true },
    })
    expect(stored.revokedAt).not.toBeNull()
  })
})

describe('管理员重置口令', () => {
  it('同一领域函数先结束该用户的全部会话，再要求改密', async () => {
    const user = await temporaryUser({ mustChangePassword: false })
    const session = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
    })
    expect(session.status).toBe(200)
    const accessToken = ((await session.json()) as { accessToken?: string }).accessToken
    expect(typeof accessToken).toBe('string')

    await endSessionsForPasswordReset(ctx.app!.get(PrismaService), user.id, Date.now(), {
      mustChangePassword: true,
    })

    const me = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
    })
    expect(me.status).toBe(401)
    const stored = await ctx.app!.get(PrismaService).user.findUniqueOrThrow({
      where: { id: user.id },
      select: { mustChangePassword: true },
    })
    expect(stored.mustChangePassword).toBe(true)
  })
})

async function temporaryUser(
  options: { mustChangePassword: boolean; passwordChangedAt?: Date },
  app: INestApplication = ctx.app!,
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
      mustChangePassword: options.mustChangePassword,
      passwordChangedAt: options.passwordChangedAt ?? new Date(),
      passwordMeetsAdminTier: false,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t160-${loginName}`,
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

async function temporaryBoundUser(
  app: INestApplication,
): Promise<{ loginName: string; password: string; secret: Uint8Array }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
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
      mustChangePassword: true,
      passwordChangedAt: new Date(),
      totpSecret: createTotpSecretCipher(Buffer.from(raw, 'hex')).encrypt(Buffer.from(secret), id),
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t160b-${loginName}`,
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
  return { loginName, password: TEMP_PASSWORD, secret }
}

async function loginForStep(user: { loginName: string; password: string }): Promise<{ stepToken: string }> {
  const res = await fetch(`${ctx.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { stepToken?: string; accessToken?: string; step?: string }
  expect(body.accessToken).toBeUndefined()
  expect(body.step).toBe('changePassword')
  expect(typeof body.stepToken).toBe('string')
  return { stepToken: body.stepToken! }
}

async function businessSession(user: {
  loginName: string
  password: string
}): Promise<{ accessToken: string }> {
  const res = await fetch(`${ctx.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { accessToken?: string }
  expect(typeof body.accessToken).toBe('string')
  return { accessToken: body.accessToken! }
}

function submitPassword(stepToken: string, password: string): Promise<Response> {
  return fetch(`${ctx.baseUrl}/auth/login/password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stepToken, password }),
  })
}

function hashArgon2id(
  password: string,
  params: { memory: number; passes: number; parallelism: number },
): Promise<string> {
  const salt = randomBytes(16)
  return new Promise((resolve, reject) => {
    argon2(
      'argon2id',
      {
        message: Buffer.from(password, 'utf8'),
        nonce: salt,
        parallelism: params.parallelism,
        tagLength: 32,
        memory: params.memory,
        passes: params.passes,
      },
      (err, derived) => {
        if (err) reject(err)
        else {
          const encode = (buf: Buffer): string => buf.toString('base64').replace(/=+$/u, '')
          resolve(
            `$argon2id$v=19$m=${params.memory},t=${params.passes},p=${params.parallelism}$${encode(salt)}$${encode(derived)}`,
          )
        }
      },
    )
  })
}

async function failureCount(redis: Redis, loginName: string): Promise<number> {
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
  const raw = await redis.get(`${prefix}:auth:login-failures:${loginName}`)
  return raw === null ? 0 : Number(raw)
}
