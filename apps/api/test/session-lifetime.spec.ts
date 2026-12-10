// 刷新、会话寿命与退出全部（#159）。
// 登出、退出全部、第 11 条会话和空闲淘汰都用临时用户。四名种子用户只做登录。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeJwt } from 'jose'
import { Redis } from 'ioredis'
import { Controller, Get, Module, type INestApplication, UseGuards } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { createApp } from '../src/bootstrap.js'
import { AUDIT_FAILURE, NoAuditFailure } from '../src/auth/audit-failure.js'
import { CLOCK, MutableClock } from '../src/auth/clock.js'
import { portalGuard } from '../src/auth/portal.guard.js'
import { SessionService } from '../src/auth/session.service.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { PrismaModule } from '../src/prisma/prisma.module.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const BUSINESS_IDLE_MS = 30 * 60 * 1000
const ADMIN_IDLE_MS = 15 * 60 * 1000
const BUSINESS_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000
const ADMIN_ABSOLUTE_MS = 12 * 60 * 60 * 1000
const ACCESS_TTL_MS = 5 * 60 * 1000

const ctx: { app?: INestApplication; baseUrl?: string } = {}

const TEMP_PASSWORD = 'Temp-Passw0rd!'

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('POST /auth/refresh 只认刷新 Cookie', () => {
  it('声明的端与会话不符时在旋转之前拒绝，刷新令牌保持原值，这条会话仍可用', async () => {
    const user = await temporaryUser(ctx.app!)
    const session = await loginBusiness(user)
    const before = await ctx.app!.get(PrismaService).session.findMany({
      where: { userId: user.id },
      select: { id: true, refreshHash: true, revokedAt: true },
    })
    expect(before).toHaveLength(1)

    const mismatched = await refresh(session.refreshToken, 'admin', session.accessToken)
    expect(mismatched.status).toBe(401)
    expect(mismatched.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    const body = (await mismatched.json()) as { accessToken?: string }
    expect(body.accessToken).toBeUndefined()

    const after = await ctx.app!.get(PrismaService).session.findMany({
      where: { userId: user.id },
      select: { id: true, refreshHash: true, revokedAt: true },
    })
    expect(after).toEqual(before)

    const me = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    expect(me.status).toBe(200)

    const again = await refresh(session.refreshToken, 'business')
    expect(again.status).toBe(200)
    const rotated = (await again.json()) as { accessToken?: string }
    expect(typeof rotated.accessToken).toBe('string')
    expect(refreshValue(again)).not.toBe(session.refreshToken)
  })

  it('已作废的刷新令牌只结束这一条会话，不签发新令牌，旧令牌也不复活', async () => {
    const user = await temporaryUser(ctx.app!)
    const kept = await loginBusiness(user)
    const rotated = await loginBusiness(user)
    const first = await refresh(rotated.refreshToken, 'business')
    expect(first.status).toBe(200)
    const fresh = (await first.json()) as { accessToken?: string }
    expect(typeof fresh.accessToken).toBe('string')
    const current = refreshValue(first)

    const replay = await refresh(rotated.refreshToken, 'business')
    expect(replay.status).toBe(401)
    expect(replay.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    expect(((await replay.json()) as { accessToken?: string }).accessToken).toBeUndefined()

    const rows = await ctx.app!.get(PrismaService).session.findMany({
      where: { userId: user.id },
      select: { refreshHash: true, revokedAt: true },
    })
    const ended = rows.filter((row) => row.revokedAt !== null)
    const live = rows.filter((row) => row.revokedAt === null)
    expect(ended).toHaveLength(1)
    expect(live).toHaveLength(1)

    const revived = await refresh(rotated.refreshToken, 'business')
    expect(revived.status).toBe(401)
    expect(revived.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)

    const currentStill = await refresh(current, 'business')
    expect(currentStill.status).toBe(401)
    const keptStill = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${kept.accessToken}` },
    })
    expect(keptStill.status).toBe(200)
  })

  it('把注入时钟拨过该端空闲时长后刷新被拒绝，并结束这条会话', async () => {
    const issuedAt = 1_700_000_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app)
      const session = await loginAt(baseUrl, user)
      const row = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id },
        select: { idleExpiresAt: true, revokedAt: true },
      })
      expect(row.idleExpiresAt.getTime()).toBe(issuedAt + BUSINESS_IDLE_MS)
      expect(row.revokedAt).toBeNull()

      clock.set({ epochMs: issuedAt + BUSINESS_IDLE_MS })
      const rejected = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${session.refreshToken}`,
        },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(rejected.status).toBe(401)
      expect(rejected.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
      expect(((await rejected.json()) as { accessToken?: string }).accessToken).toBeUndefined()

      const ended = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id },
        select: { revokedAt: true },
      })
      expect(ended.revokedAt).not.toBeNull()
      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(me.status).toBe(401)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('拨过访问令牌的 exp 后这枚令牌被拒绝，空闲封顶早于五分钟时也一样', async () => {
    const issuedAt = 1_700_000_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app)
      const db = app.get(PrismaService)
      const session = await loginAt(baseUrl, user)
      const fullExp = decodeJwt(session.accessToken).exp
      expect(fullExp).toBe(Math.floor((issuedAt + ACCESS_TTL_MS) / 1000))

      clock.set({ epochMs: issuedAt + ACCESS_TTL_MS })
      const past = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(past.status).toBe(401)

      const idleLeftMs = 2 * 60 * 1000
      const row = await db.session.findFirstOrThrow({
        where: { userId: user.id },
        select: { id: true },
      })
      await db.session.update({
        where: { id: row.id },
        data: { idleExpiresAt: new Date(issuedAt + idleLeftMs) },
      })
      clock.set({ epochMs: issuedAt })
      const refreshed = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${session.refreshToken}`,
        },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(refreshed.status).toBe(200)
      const cappedToken = ((await refreshed.json()) as { accessToken: string }).accessToken
      expect(decodeJwt(cappedToken).exp).toBe(Math.floor((issuedAt + idleLeftMs) / 1000))

      clock.set({ epochMs: issuedAt + idleLeftMs })
      const cappedPast = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${cappedToken}` },
      })
      expect(cappedPast.status).toBe(401)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('管理会话签发的访问令牌也是 5 分钟，空闲封顶早于五分钟时 exp 取空闲', async () => {
    const issuedAt = 1_700_000_450_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = await temporaryAdmin(app)
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
      })
      expect(login.status).toBe(200)
      const step = (await login.json()) as { stepToken?: string }
      const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, totp: totpCode(admin.secret, totpStep(issuedAt)) }),
      })
      expect(submitted.status).toBe(200)
      const body = (await submitted.json()) as { accessToken: string }
      const adminRefresh = refreshValue(submitted)
      expect(decodeJwt(body.accessToken).exp).toBe(Math.floor((issuedAt + ACCESS_TTL_MS) / 1000))

      const idleLeftMs = 2 * 60 * 1000
      const row = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: admin.id, portal: 'admin' },
        select: { id: true },
      })
      await app.get(PrismaService).session.update({
        where: { id: row.id },
        data: { idleExpiresAt: new Date(issuedAt + idleLeftMs) },
      })
      const refreshed = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${adminRefresh}`,
        },
        body: JSON.stringify({ portal: 'admin' }),
      })
      expect(refreshed.status).toBe(200)
      const cappedToken = ((await refreshed.json()) as { accessToken: string }).accessToken
      expect(decodeJwt(cappedToken).exp).toBe(Math.floor((issuedAt + idleLeftMs) / 1000))
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('POST /auth/logout-all', () => {
  it('结束该用户的全部会话，并清掉本条刷新 Cookie；另一条会话的访问令牌随后被拒绝', async () => {
    const user = await temporaryUser(ctx.app!)
    const here = await loginBusiness(user)
    const other = await loginBusiness(user)

    const all = await fetch(`${ctx.baseUrl}/auth/logout-all`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${here.accessToken}`,
        cookie: `ne_refresh=${here.refreshToken}`,
      },
    })
    expect(all.status).toBe(200)
    expect(clearsRefresh(all)).toBe(true)

    const hereGone = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${here.accessToken}` },
    })
    const otherGone = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${other.accessToken}` },
    })
    expect(hereGone.status).toBe(401)
    expect(otherGone.status).toBe(401)

    const rows = await ctx.app!.get(PrismaService).session.findMany({
      where: { userId: user.id },
      select: { revokedAt: true },
    })
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.revokedAt !== null)).toBe(true)
  })

  it('退出全部把世代号加一，数据库提交之后才写入 Redis', async () => {
    const user = await temporaryUser(ctx.app!)
    const before = await ctx.app!.get(PrismaService).user.findUniqueOrThrow({
      where: { id: user.id },
      select: { generation: true },
    })
    const session = await loginBusiness(user)
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      const all = await fetch(`${ctx.baseUrl}/auth/logout-all`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(all.status).toBe(200)
      const after = await ctx.app!.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { generation: true },
      })
      expect(after.generation).toBe(before.generation + 1)
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      expect(await redis.get(`${prefix}:auth:generation:${user.id}`)).toBe(String(after.generation))
    } finally {
      await redis.quit()
    }
  })

  it('退出全部的审计写失败时会话仍然结束，世代号在提交之后写入 Redis', async () => {
    const app = await createApp({ logger: false })
    const failing = await createApp({ logger: false, auditFailure: { times: 1 } })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      await failing.listen(0)
      const baseUrl = await app.getUrl()
      const failingUrl = await failing.getUrl()
      const user = await temporaryUser(app)
      await app.get(PrismaService).user.update({
        where: { id: user.id },
        data: { generation: 4 },
      })
      const before = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { generation: true },
      })
      const session = await loginAt(baseUrl, user)
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      const key = `${prefix}:auth:generation:${user.id}`
      await redis.del(key)
      const opened = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(opened.status).toBe(200)
      const failed = await fetch(`${failingUrl}/auth/logout-all`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(failed.status).toBe(200)
      const after = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { generation: true },
      })
      expect(after.generation).toBe(before.generation + 1)
      const row = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id },
        select: { revokedAt: true },
      })
      expect(row.revokedAt).not.toBeNull()
      expect(await redis.get(key)).toBe(String(after.generation))
      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(me.status).toBe(401)
    } finally {
      await redis.quit()
      await failing.close()
      await app.close()
    }
  })

  it('Redis 里是陈旧世代号时按数据库对齐回填，不误拒（规格 §5：以库为准）', async () => {
    const app = await createApp({ logger: false })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app)
      const session = await loginAt(baseUrl, user)
      const db = app.get(PrismaService)
      const current = await db.user.findUniqueOrThrow({ where: { id: user.id }, select: { generation: true } })
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      const key = `${prefix}:auth:generation:${user.id}`
      // 模拟上一次写 Redis 失败留下的旧值：缓存与库不一致。
      await redis.set(key, String(current.generation - 1))

      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(me.status).toBe(200)
      // 旧值被库里的世代号覆盖，下一次读不再走库比对。
      expect(await redis.get(key)).toBe(String(current.generation))
    } finally {
      await redis.quit()
      await app.close()
    }
  })

  it('退出全部的审计写失败时会话仍然结束，世代号加一并写入 Redis', async () => {
    const app = await createApp({ logger: false })
    const failing = await createApp({ logger: false, auditFailure: { times: 1 } })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      await failing.listen(0)
      const baseUrl = await app.getUrl()
      const failingUrl = await failing.getUrl()
      const user = await temporaryUser(app)
      const session = await loginAt(baseUrl, user)
      const before = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { generation: true },
      })
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      const key = `${prefix}:auth:generation:${user.id}`
      await redis.del(key)

      const all = await fetch(`${failingUrl}/auth/logout-all`, {
        method: 'POST',
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(all.status).toBe(200)
      const after = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { generation: true },
      })
      expect(after.generation).toBe(before.generation + 1)
      const row = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id },
        select: { revokedAt: true },
      })
      expect(row.revokedAt).not.toBeNull()
      expect(await redis.get(key)).toBe(String(after.generation))
      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(me.status).toBe(401)
      const audits = await app.get(PrismaService).auditRecord.findMany({
        where: { actorLogin: user.loginName, eventType: 'session.ended-all' },
      })
      expect(audits).toHaveLength(0)
    } finally {
      await redis.quit()
      await failing.close()
      await app.close()
    }
  })

  it('Redis 里的世代号对不上就拒绝；Redis 没有时读数据库并回填', async () => {
    const user = await temporaryUser(ctx.app!)
    const session = await loginBusiness(user)
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      const prefix = process.env.AUTH_REDIS_PREFIX
      if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
      const key = `${prefix}:auth:generation:${user.id}`
      await redis.del(key)
      const filled = await fetch(`${ctx.baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(filled.status).toBe(200)
      const stored = await ctx.app!.get(PrismaService).user.findUniqueOrThrow({
        where: { id: user.id },
        select: { generation: true },
      })
      expect(await redis.get(key)).toBe(String(stored.generation))

      await redis.set(key, String(stored.generation + 1))
      const mismatched = await fetch(`${ctx.baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(mismatched.status).toBe(401)
    } finally {
      await redis.quit()
    }
  })
})

describe('同一用户最多 10 条仍在寿命内的会话', () => {
  it('第 11 次登录正常挤掉最旧的一条，其余 10 条仍可用；已超过寿命的不计入', async () => {
    const issuedAt = 1_700_000_500_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app)
      const db = app.get(PrismaService)
      const sessions: { accessToken: string }[] = []
      for (let index = 0; index < 10; index += 1) {
        clock.set({ epochMs: issuedAt + index * 1000 })
        sessions.push(await loginAt(baseUrl, user))
      }
      const expired = await db.session.findFirstOrThrow({
        where: { userId: user.id },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      })
      await db.session.update({
        where: { id: expired.id },
        data: { idleExpiresAt: new Date(issuedAt) },
      })

      clock.set({ epochMs: issuedAt + 10_000 })
      const eleventh = await loginAt(baseUrl, user)
      const live = await db.session.findMany({
        where: { userId: user.id, revokedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true, idleExpiresAt: true },
      })
      const stillInLifetime = live.filter((row) => row.idleExpiresAt.getTime() > clock.now())
      expect(stillInLifetime).toHaveLength(10)
      expect(stillInLifetime.some((row) => row.id === expired.id)).toBe(false)

      const oldestLive = live.find((row) => row.idleExpiresAt.getTime() > clock.now())
      if (!oldestLive) throw new Error('没有仍在寿命内的会话')
      clock.set({ epochMs: issuedAt + 11_000 })
      await loginAt(baseUrl, user)
      const after = await db.session.findUniqueOrThrow({
        where: { id: oldestLive.id },
        select: { revokedAt: true },
      })
      expect(after.revokedAt).not.toBeNull()
      const still = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${eleventh.accessToken}` },
      })
      expect(still.status).toBe(200)
      const counted = await db.session.count({
        where: {
          userId: user.id,
          revokedAt: null,
          idleExpiresAt: { gt: new Date(clock.now()) },
          absoluteExpiresAt: { gt: new Date(clock.now()) },
        },
      })
      expect(counted).toBe(10)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('临近空闲时刷新不延长空闲，拨回原来的空闲时刻后再次刷新被拒绝', async () => {
    const issuedAt = 1_700_000_600_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app)
      const session = await loginAt(baseUrl, user)
      const originalIdle = issuedAt + BUSINESS_IDLE_MS

      clock.set({ epochMs: originalIdle - 1000 })
      const silent = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${session.refreshToken}`,
        },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(silent.status).toBe(200)
      const rotated = refreshValue(silent)
      const row = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id },
        select: { idleExpiresAt: true, lastActivityAt: true },
      })
      expect(row.idleExpiresAt.getTime()).toBe(originalIdle)
      expect(row.lastActivityAt.getTime()).toBe(issuedAt)

      clock.set({ epochMs: originalIdle })
      const rejected = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${rotated}`,
        },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(rejected.status).toBe(401)
      expect(rejected.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('通过业务端守卫的请求才把最后活动时间往后拨', async () => {
    const issuedAt = 1_700_000_700_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })

    @Controller('/_test-only/business')
    class TestBusinessController {
      @Get()
      @UseGuards(portalGuard('business'))
      read(): { ok: true } {
        return { ok: true }
      }
    }

    @Module({
      imports: [PrismaModule],
      controllers: [TestBusinessController],
      providers: [
        SessionService,
        { provide: CLOCK, useValue: clock },
        { provide: AUDIT_FAILURE, useClass: NoAuditFailure },
      ],
    })
    class TestActivityModule {}

    const loginApp = await createApp({ logger: false, clock })
    const app = await NestFactory.create(TestActivityModule, { logger: false })
    try {
      await loginApp.listen(0)
      const loginUrl = await loginApp.getUrl()
      const user = await temporaryUser(loginApp)
      const session = await loginAt(loginUrl, user)
      const later = issuedAt + 60_000
      clock.set({ epochMs: later })

      await app.listen(0)
      const baseUrl = await app.getUrl()
      const touched = await fetch(`${baseUrl}/_test-only/business`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(touched.status).toBe(200)
      const row = await loginApp.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id },
        select: { lastActivityAt: true, idleExpiresAt: true },
      })
      expect(row.lastActivityAt.getTime()).toBe(later)
      expect(row.idleExpiresAt.getTime()).toBe(later + BUSINESS_IDLE_MS)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
      await loginApp.close()
    }
  })

  it('健康检查、当前用户、登出和退出全部都不拨最后活动时间', async () => {
    const issuedAt = 1_700_000_800_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app)
      const first = await loginAt(baseUrl, user)
      const second = await loginAt(baseUrl, user)
      const later = issuedAt + 60_000
      clock.set({ epochMs: later })

      const health = await fetch(`${baseUrl}/health`)
      expect(health.status).toBe(200)
      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${first.accessToken}` },
      })
      expect(me.status).toBe(200)
      const logout = await fetch(`${baseUrl}/auth/logout`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${first.accessToken}`,
        },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(logout.status).toBe(200)
      const all = await fetch(`${baseUrl}/auth/logout-all`, {
        method: 'POST',
        headers: { authorization: `Bearer ${second.accessToken}` },
      })
      expect(all.status).toBe(200)

      const rows = await app.get(PrismaService).session.findMany({
        where: { userId: user.id },
        select: { lastActivityAt: true },
      })
      expect(rows).toHaveLength(2)
      expect(rows.every((row) => row.lastActivityAt.getTime() === issuedAt)).toBe(true)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('业务会话 30 分钟空闲、7 天绝对寿命；管理会话 15 分钟、12 小时，活动不顺延绝对寿命', async () => {
    const issuedAt = 1_700_000_900_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const business = await temporaryUser(app)
      const businessSession = await loginAt(baseUrl, business)
      const admin = await temporaryAdmin(app)
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
      })
      expect(login.status).toBe(200)
      const step = (await login.json()) as { stepToken?: string }
      const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, totp: totpCode(admin.secret, totpStep(issuedAt)) }),
      })
      expect(submitted.status).toBe(200)
      const adminRefresh = refreshValue(submitted)

      const rows = await app.get(PrismaService).session.findMany({
        where: { userId: { in: [business.id, admin.id] } },
        select: { userId: true, portal: true, idleExpiresAt: true, absoluteExpiresAt: true },
      })
      const businessRow = rows.find((row) => row.userId === business.id)
      const adminRow = rows.find((row) => row.userId === admin.id)
      expect(businessRow?.idleExpiresAt.getTime()).toBe(issuedAt + BUSINESS_IDLE_MS)
      expect(businessRow?.absoluteExpiresAt.getTime()).toBe(issuedAt + BUSINESS_ABSOLUTE_MS)
      expect(adminRow?.portal).toBe('admin')
      expect(adminRow?.idleExpiresAt.getTime()).toBe(issuedAt + ADMIN_IDLE_MS)
      expect(adminRow?.absoluteExpiresAt.getTime()).toBe(issuedAt + ADMIN_ABSOLUTE_MS)

      clock.set({ epochMs: issuedAt + ADMIN_IDLE_MS })
      const adminRejected = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${adminRefresh}`,
        },
        body: JSON.stringify({ portal: 'admin' }),
      })
      expect(adminRejected.status).toBe(401)
      const businessStill = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${businessSession.refreshToken}`,
        },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(businessStill.status).toBe(200)
      const businessStillToken = ((await businessStill.json()) as { accessToken: string }).accessToken

      const adminIssuedAt = issuedAt + 30_000
      clock.set({ epochMs: adminIssuedAt })
      const adminAgain = await temporaryAdmin(app)
      const adminLogin = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          loginName: adminAgain.loginName,
          password: adminAgain.password,
          portal: 'admin',
        }),
      })
      const adminStep = (await adminLogin.json()) as { stepToken?: string }
      const adminSubmitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stepToken: adminStep.stepToken,
          totp: totpCode(adminAgain.secret, totpStep(adminIssuedAt)),
        }),
      })
      expect(adminSubmitted.status).toBe(200)
      const adminToken = ((await adminSubmitted.json()) as { accessToken: string }).accessToken
      const activeAt = adminIssuedAt + 60_000
      clock.set({ epochMs: activeAt })
      await app.get(PrismaService).session.updateMany({
        where: { userId: adminAgain.id, revokedAt: null },
        data: { lastActivityAt: new Date(activeAt), idleExpiresAt: new Date(activeAt + ADMIN_IDLE_MS) },
      })
      clock.set({ epochMs: adminIssuedAt + ADMIN_ABSOLUTE_MS })
      const adminAbsolute = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${adminToken}` },
      })
      expect(adminAbsolute.status).toBe(401)

      const again = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: business.id, revokedAt: null },
        orderBy: { createdAt: 'desc' },
        select: { absoluteExpiresAt: true },
      })
      expect(again.absoluteExpiresAt.getTime()).toBe(issuedAt + BUSINESS_ABSOLUTE_MS)

      const refreshedAt = issuedAt + ADMIN_IDLE_MS
      await app.get(PrismaService).session.updateMany({
        where: { userId: business.id, revokedAt: null },
        data: { absoluteExpiresAt: new Date(refreshedAt) },
      })
      clock.set({ epochMs: refreshedAt + 1000 })
      const pastAbsolute = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${businessStillToken}` },
      })
      expect(pastAbsolute.status).toBe(401)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('审计写不进去也不把会话留活', () => {
  it('登出成功时留下这一条会话结束的审计', async () => {
    const started = new Date()
    const user = await temporaryUser(ctx.app!)
    const session = await loginBusiness(user)
    const logout = await fetch(`${ctx.baseUrl}/auth/logout`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session.accessToken}`,
      },
      body: JSON.stringify({ portal: 'business' }),
    })
    expect(logout.status).toBe(200)
    const audits = await ctx.app!.get(PrismaService).auditRecord.findMany({
      where: { actorLogin: user.loginName, eventType: 'session.ended', occurredAt: { gte: started } },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]?.success).toBe(true)
  })

  it('登出的审计写失败时会话仍然结束，并且不签发新令牌', async () => {
    const started = new Date()
    const app = await createApp({ logger: false })
    const failing = await createApp({ logger: false, auditFailure: { times: 1 } })
    try {
      await app.listen(0)
      await failing.listen(0)
      const baseUrl = await app.getUrl()
      const failingUrl = await failing.getUrl()
      const user = await temporaryUser(app)
      const session = await loginAt(baseUrl, user)
      const logout = await fetch(`${failingUrl}/auth/logout`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.accessToken}`,
          cookie: `ne_refresh=${session.refreshToken}`,
        },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(logout.status).toBe(200)
      expect(((await logout.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(me.status).toBe(401)
      const ended = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id },
        select: { revokedAt: true },
      })
      expect(ended.revokedAt).not.toBeNull()
      const audits = await app.get(PrismaService).auditRecord.findMany({
        where: { actorLogin: user.loginName, eventType: 'session.ended', occurredAt: { gte: started } },
      })
      expect(audits).toHaveLength(0)
    } finally {
      await failing.close()
      await app.close()
    }
  })

  it('拿已作废的刷新令牌再来时留下刷新重放审计', async () => {
    const started = new Date()
    const user = await temporaryUser(ctx.app!)
    const session = await loginBusiness(user)
    const first = await refresh(session.refreshToken, 'business')
    expect(first.status).toBe(200)
    const replay = await refresh(session.refreshToken, 'business')
    expect(replay.status).toBe(401)
    const audits = await ctx.app!.get(PrismaService).auditRecord.findMany({
      where: { actorLogin: user.loginName, eventType: 'refresh.replayed', occurredAt: { gte: started } },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]?.success).toBe(false)
  })

  it('刷新重放的审计写失败时这条会话仍然结束，不签发新令牌，旧令牌也不复活', async () => {
    const started = new Date()
    const app = await createApp({ logger: false })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app)
      const session = await loginAt(baseUrl, user)
      const first = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${session.refreshToken}`,
        },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(first.status).toBe(200)
      const current = refreshValue(first)

      const failing = await createApp({ logger: false, auditFailure: { times: 1 } })
      await failing.listen(0)
      const failingUrl = await failing.getUrl()
      try {
        const replay = await fetch(`${failingUrl}/auth/refresh`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `ne_refresh=${session.refreshToken}`,
          },
          body: JSON.stringify({ portal: 'business' }),
        })
        expect(replay.status).toBe(401)
        expect(replay.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
        expect(((await replay.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      } finally {
        await failing.close()
      }

      const ended = await app.get(PrismaService).session.findFirstOrThrow({
        where: { userId: user.id },
        select: { revokedAt: true },
      })
      expect(ended.revokedAt).not.toBeNull()
      const revived = await fetch(`${baseUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          cookie: `ne_refresh=${current}`,
        },
        body: JSON.stringify({ portal: 'business' }),
      })
      expect(revived.status).toBe(401)
      expect(((await revived.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      const audits = await app.get(PrismaService).auditRecord.findMany({
        where: { actorLogin: user.loginName, eventType: 'refresh.replayed', occurredAt: { gte: started } },
      })
      expect(audits).toHaveLength(0)
    } finally {
      await app.close()
    }
  })
})

async function temporaryUser(app: INestApplication): Promise<{ loginName: string; password: string; id: string }> {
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
                  code: `t159-${loginName}`,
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

async function loginBusiness(user: { loginName: string; password: string }): Promise<{
  accessToken: string
  refreshToken: string
}> {
  return loginAt(ctx.baseUrl!, user)
}

async function loginAt(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<{ accessToken: string; refreshToken: string }> {
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { accessToken?: string }
  expect(typeof body.accessToken).toBe('string')
  return { accessToken: body.accessToken!, refreshToken: refreshValue(res) }
}

function refresh(refreshToken: string, portal: 'business' | 'admin', accessToken?: string): Promise<Response> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    cookie: `ne_refresh=${refreshToken}`,
  }
  if (accessToken) headers.authorization = `Bearer ${accessToken}`
  return fetch(`${ctx.baseUrl}/auth/refresh`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ portal }),
  })
}

function clearsRefresh(res: Response): boolean {
  return res.headers.getSetCookie().some((line) => /^ne_refresh=;/i.test(line) || /expires=/i.test(line))
}

function refreshValue(res: Response): string {
  const line = res.headers.getSetCookie().find((item) => item.startsWith('ne_refresh='))
  if (!line) throw new Error('响应缺少 ne_refresh')
  return (line.split(';')[0] ?? '').slice('ne_refresh='.length)
}
