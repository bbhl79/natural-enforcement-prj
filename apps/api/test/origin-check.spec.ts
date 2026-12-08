// 来源校验（#162）。按 `/auth/` 路径前缀覆盖写操作，不和 api 的监听地址比。
// 登出、退出全部和改密用临时用户。不锁种子用户，不改种子口令。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { Redis } from 'ioredis'
import { createApp } from '../src/bootstrap.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { fixtures } from './fixture-ledger.js'

const ALLOWED = 'http://localhost:4173'
const FOREIGN = 'http://evil.example'
const TEMP_PASSWORD = 'Temp-Passw0rd!'
const NEXT_PASSWORD = 'Next-Passw0rd!'

const ctx: { app?: INestApplication; baseUrl?: string } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false, allowedOrigins: [ALLOWED] })
  await ctx.app.listen(0, '127.0.0.1')
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  // 本文件造的临时用户、角色用完即删；审计行只追加，删不掉。
  await fixtures.cleanup()
  await ctx.app?.close()
})

describe('安全反例 13：外来源被拒', () => {
  it('POST /auth/login 带了不在合法源里的 Origin，返回 403，不增加登录失败计数，也不记入地址退避', async () => {
    const user = await temporaryUser(ctx.app!)
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    const address = fixtures.address('198.51.100.162')
    const previous = process.env.TRUSTED_PROXIES
    process.env.TRUSTED_PROXIES = '127.0.0.1,::1'
    try {
      const before = await failureCount(redis, user.loginName)
      const beforeAddress = await addressFailureCount(redis, address)
      const rejected = await postJson(ctx.baseUrl!, '/auth/login', {
        loginName: user.loginName,
        password: 'wrong-password',
        portal: 'business',
      }, { origin: FOREIGN, 'x-forwarded-for': address })
      expect(rejected.status).toBe(403)
      expect(await rejected.json()).toEqual({
        message: '来源不被接受',
        error: 'Forbidden',
        statusCode: 403,
      })
      expect(await failureCount(redis, user.loginName)).toBe(before)
      expect(await addressFailureCount(redis, address)).toBe(beforeAddress)
    } finally {
      if (previous === undefined) delete process.env.TRUSTED_PROXIES
      else process.env.TRUSTED_PROXIES = previous
      redis.disconnect()
    }
  })

  it('POST /auth/login 的 Sec-Fetch-Site 不是 same-origin 时返回 403，不增加登录失败计数', async () => {
    const user = await temporaryUser(ctx.app!)
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      const before = await failureCount(redis, user.loginName)
      const rejected = await postJson(ctx.baseUrl!, '/auth/login', {
        loginName: user.loginName,
        password: 'wrong-password',
        portal: 'business',
      }, { 'sec-fetch-site': 'cross-site' })
      expect(rejected.status).toBe(403)
      expect(await rejected.json()).toMatchObject({ statusCode: 403 })
      expect(await failureCount(redis, user.loginName)).toBe(before)
    } finally {
      redis.disconnect()
    }
  })

  it('合法源集合为空时，带 Origin 的登录返回 403，不增加登录失败计数', async () => {
    const app = await createApp({ logger: false, allowedOrigins: [] })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0, '127.0.0.1')
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app)
      const before = await failureCount(redis, user.loginName)
      const rejected = await postJson(baseUrl, '/auth/login', {
        loginName: user.loginName,
        password: 'wrong-password',
        portal: 'business',
      }, { origin: ALLOWED })
      expect(rejected.status).toBe(403)
      expect(await failureCount(redis, user.loginName)).toBe(before)
    } finally {
      redis.disconnect()
      await app.close()
    }
  })

  it('每一条现有写操作带外来源都被拒，GET /auth/me 不是写操作', async () => {
    const user = await temporaryUser(ctx.app!)
    const step = await loginForPasswordStep(user)
    const session = await loginSession(user)
    const foreign = { origin: FOREIGN, 'sec-fetch-site': 'cross-site' }
    const writes: Array<{ path: string; body: unknown; headers?: Record<string, string> }> = [
      {
        path: '/auth/login',
        body: { loginName: user.loginName, password: user.password, portal: 'business' },
      },
      { path: '/auth/login/password', body: { stepToken: step.stepToken, password: NEXT_PASSWORD } },
      { path: '/auth/login/second-factor', body: { stepToken: step.stepToken, totp: '000000' } },
      { path: '/auth/refresh', body: { portal: 'business' }, headers: { cookie: `ne_refresh=${session.refreshToken}` } },
      {
        path: '/auth/logout',
        body: { portal: 'business' },
        headers: { authorization: `Bearer ${session.accessToken}` },
      },
      { path: '/auth/logout-all', body: {}, headers: { authorization: `Bearer ${session.accessToken}` } },
      {
        path: '/auth/password',
        body: { currentPassword: user.password, password: NEXT_PASSWORD },
        headers: { authorization: `Bearer ${session.accessToken}` },
      },
    ]
    for (const write of writes) {
      const rejected = await postJson(ctx.baseUrl!, write.path, write.body, { ...write.headers, ...foreign })
      expect(rejected.status, write.path).toBe(403)
    }
    const me = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${session.accessToken}`, origin: FOREIGN },
    })
    expect(me.status).toBe(200)
    const still = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    expect(still.status).toBe(200)
  })

  it('带了合法 Origin 和 same-origin 的登录、刷新、登出、退出全部、改密走到原有行为', async () => {
    const user = await temporaryUser(ctx.app!)
    const browser = { origin: ALLOWED, 'sec-fetch-site': 'same-origin' }
    const login = await postJson(ctx.baseUrl!, '/auth/login', {
      loginName: user.loginName,
      password: user.password,
      portal: 'business',
    }, browser)
    expect(login.status).toBe(200)
    const accessToken = ((await login.json()) as { accessToken?: string }).accessToken
    expect(accessToken?.length).toBeGreaterThan(0)
    const refreshToken = refreshFrom(login)

    const refreshed = await postJson(ctx.baseUrl!, '/auth/refresh', { portal: 'business' }, {
      ...browser,
      cookie: `ne_refresh=${refreshToken}`,
    })
    expect(refreshed.status).toBe(200)
    const rotated = ((await refreshed.json()) as { accessToken?: string }).accessToken
    expect(rotated?.length).toBeGreaterThan(0)
    const rotatedRefresh = refreshFrom(refreshed)
    expect(rotatedRefresh).not.toBe(refreshToken)

    const loggedOut = await postJson(ctx.baseUrl!, '/auth/logout', { portal: 'business' }, {
      ...browser,
      authorization: `Bearer ${rotated}`,
      cookie: `ne_refresh=${rotatedRefresh}`,
    })
    expect(loggedOut.status).toBe(200)
    const afterLogout = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${rotated}` },
    })
    expect(afterLogout.status).toBe(401)

    const again = await loginSession(user)
    const other = await loginSession(user)
    const all = await postJson(ctx.baseUrl!, '/auth/logout-all', {}, {
      ...browser,
      authorization: `Bearer ${again.accessToken}`,
    })
    expect(all.status).toBe(200)
    const otherGone = await fetch(`${ctx.baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${other.accessToken}` },
    })
    expect(otherGone.status).toBe(401)

    const current = await loginSession(user)
    const changed = await postJson(ctx.baseUrl!, '/auth/password', {
      currentPassword: user.password,
      password: NEXT_PASSWORD,
    }, { ...browser, authorization: `Bearer ${current.accessToken}` })
    expect(changed.status).toBe(200)
    const withNew = await postJson(ctx.baseUrl!, '/auth/login', {
      loginName: user.loginName,
      password: NEXT_PASSWORD,
      portal: 'business',
    }, browser)
    expect(withNew.status).toBe(200)
    expect(((await withNew.json()) as { accessToken?: string }).accessToken?.length).toBeGreaterThan(0)
  })

  it('不带 Origin 和 Sec-Fetch-Site 的登录不被这条规则拒绝', async () => {
    const { loginName, password } = fieldLogin()
    const accepted = await postJson(ctx.baseUrl!, '/auth/login', { loginName, password, portal: 'business' })
    expect(accepted.status).toBe(200)
    expect(typeof ((await accepted.json()) as { accessToken?: string }).accessToken).toBe('string')
  })
})

async function postJson(
  baseUrl: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

function refreshFrom(res: Response): string {
  const cookie = res.headers.getSetCookie().find((line) => line.startsWith('ne_refresh='))
  const token = cookie?.slice('ne_refresh='.length).split(';')[0]
  if (!token) throw new Error('响应没有刷新 Cookie')
  return token
}

function fieldLogin(): { loginName: string; password: string } {
  const loginName = process.env.NE_SEED_FIELD_LOGIN
  const password = process.env.NE_SEED_FIELD_PASSWORD
  if (!loginName || !password) throw new Error('缺少种子一线登录环境变量')
  return { loginName, password }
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
  if (raw === null) return 0
  const parsed: unknown = JSON.parse(raw)
  return Array.isArray(parsed) ? parsed.length : 0
}

async function temporaryUser(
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
                  code: `t162-${loginName}`,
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
  fixtures.user(id)
  await fixtures.roleByCode(db, `t162-${loginName}`)
  return { id, loginName, password: TEMP_PASSWORD }
}

async function loginSession(
  user: { loginName: string; password: string },
): Promise<{ accessToken: string; refreshToken: string }> {
  const res = await postJson(ctx.baseUrl!, '/auth/login', {
    loginName: user.loginName,
    password: user.password,
    portal: 'business',
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { accessToken?: string }
  if (!body.accessToken) throw new Error('登录没有建立会话')
  const cookie = res.headers.getSetCookie().find((line) => line.startsWith('ne_refresh='))
  const refreshToken = cookie?.slice('ne_refresh='.length).split(';')[0]
  if (!refreshToken) throw new Error('登录没有刷新 Cookie')
  return { accessToken: body.accessToken, refreshToken }
}

async function loginForPasswordStep(
  user: { loginName: string; password: string },
): Promise<{ stepToken: string }> {
  await ctx.app!.get(PrismaService).user.update({
    where: { loginName: user.loginName },
    data: { mustChangePassword: true },
  })
  const res = await postJson(ctx.baseUrl!, '/auth/login', {
    loginName: user.loginName,
    password: user.password,
    portal: 'business',
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { stepToken?: string; step?: string }
  expect(body.step).toBe('changePassword')
  if (!body.stepToken) throw new Error('登录没有改密步骤凭证')
  await ctx.app!.get(PrismaService).user.update({
    where: { loginName: user.loginName },
    data: { mustChangePassword: false },
  })
  return { stepToken: body.stepToken }
}
