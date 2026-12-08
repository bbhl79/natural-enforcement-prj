// 口令登录、步骤凭证与基础会话（#157）。
// 种子一线用户只做登录；登出与其他破坏性用例另造临时用户。
import { createHash, generateKeyPairSync, randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  Controller,
  Get,
  Headers,
  Module,
  type INestApplication,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import type { OpenAPIObject, OperationObject } from '@nestjs/swagger'
import {
  encodeOriginalName,
  EVIDENCE_CONTENT_TYPE,
  EVIDENCE_ROUTES,
  ORIGINAL_NAME_HEADER,
  POINT_ID_HEADER,
} from '@ne/contracts'
import { Redis } from 'ioredis'
import { SignJWT, decodeJwt, exportJWK, importJWK, type JWK } from 'jose'
import { createApp } from '../src/bootstrap.js'
import { CLOCK, MutableClock, SystemClock } from '../src/auth/clock.js'
import { StepCredentialGuard } from '../src/auth/step-credential.guard.js'
import { EnforcementPointRepo } from '../src/enforcement-point/enforcement-point.repo.js'
import { EvidenceRepo } from '../src/evidence/evidence.repo.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { verifyOpenApiCompleteness } from '../src/openapi.js'
import { PrismaModule } from '../src/prisma/prisma.module.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { StorageService } from '../src/storage/storage.service.js'
import { fieldScope } from './field-session.js'
import { fixtures } from './fixture-ledger.js'

const ctx: { app?: INestApplication; baseUrl?: string } = {}

function fieldLogin(): { loginName: string; password: string } {
  const loginName = process.env.NE_SEED_FIELD_LOGIN
  const password = process.env.NE_SEED_FIELD_PASSWORD
  if (!loginName || !password) throw new Error('缺少种子一线登录环境变量')
  return { loginName, password }
}

async function jfetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${ctx.baseUrl}${path}`, init)
}

const TEMP_PASSWORD = 'Temp-Passw0rd!'

/** 临时用户只服务这一次登录。登录名是生成的 139 号段，不碰四名种子用户。 */
async function temporaryUser(
  app: INestApplication,
  options: {
  permission: 'admin:enter' | 'business:enter'
  mustChangePassword?: boolean
}): Promise<{ id: string; loginName: string; password: string; passwordHash: string }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const passwordHash = await createPasswordHasher().hash(TEMP_PASSWORD)
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash,
      mustChangePassword: options.mustChangePassword ?? false,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t157-${loginName}`,
                  displayName: `临时${loginName}`,
                  preset: false,
                  clearance: 'routine',
                  categories: [],
                  enabled: true,
                  permissions: { create: [{ permissionId: options.permission }] },
                },
              },
            },
          },
        },
      },
    },
  })
  fixtures.user(id)
  await fixtures.roleByCode(db, `t157-${loginName}`)
  return { id, loginName, password: TEMP_PASSWORD, passwordHash }
}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  // 本文件造的临时用户、角色用完即删；审计行只追加，删不掉。
  await fixtures.cleanup()
  await ctx.app?.close()
})

describe('POST /auth/login 内网口令直接建会话', () => {
  it('种子一线用户在内网只交口令就得到业务会话', async () => {
    const { loginName, password } = fieldLogin()
    const res = await jfetch('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal: 'business' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { accessToken?: string; stepToken?: string }
    expect(typeof body.accessToken).toBe('string')
    expect(body.accessToken?.length).toBeGreaterThan(0)
    expect(body.stepToken).toBeUndefined()

    const cookies = res.headers.getSetCookie()
    const refresh = cookies.find((line) => line.startsWith('ne_refresh='))
    expect(refresh).toBeDefined()
    expect(refresh).toContain('Path=/auth')
    expect(refresh).toMatch(/HttpOnly/i)
    expect(refresh).toMatch(/SameSite=Lax/i)
    expect(refresh?.toLowerCase()).not.toContain('domain=')
  })

  it('不写入口配置时，一线只交口令不建立会话，按互联网要求双因素', async () => {
    const app = await createApp({ logger: false, entryMode: null })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const { loginName, password } = fieldLogin()
      const res = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName, password, portal: 'business' }),
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { accessToken?: string; stepToken?: string; step?: string }
      expect(body.accessToken).toBeUndefined()
      expect(typeof body.stepToken).toBe('string')
      expect(body.stepToken?.length).toBeGreaterThan(0)
      expect(body.step).toBe('bindSecondFactor')
      expect(res.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      await app.close()
    }
  })

  it('内网下有管理后台资格的临时用户只交口令，得到双因素步骤，没有会话', async () => {
    const { loginName, password } = await temporaryUser(ctx.app!, { permission: 'admin:enter' })
    const res = await jfetch('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal: 'admin' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { accessToken?: string; stepToken?: string; step?: string }
    expect(body.accessToken).toBeUndefined()
    expect(body.step).toBe('bindSecondFactor')
    expect(body.stepToken?.length).toBeGreaterThan(0)
    expect(res.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
  })

  it('必须改密的临时用户只交口令，得到改密步骤，没有会话', async () => {
    const { loginName, password } = await temporaryUser(ctx.app!, {
      permission: 'business:enter',
      mustChangePassword: true,
    })
    const res = await jfetch('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal: 'business' }),
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { accessToken?: string; stepToken?: string; step?: string }
    expect(body.accessToken).toBeUndefined()
    expect(body.step).toBe('changePassword')
    expect(body.stepToken?.length).toBeGreaterThan(0)
    expect(res.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
  })

  it('同一用户同一端重新登录换掉旧的步骤凭证，到期时刻从注入的时钟算起', async () => {
    const issuedAt = 1_700_000_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { permission: 'business:enter', mustChangePassword: true })
      const first = await loginForStep(baseUrl, user)
      const second = await loginForStep(baseUrl, user)
      expect(second.stepToken).not.toBe(first.stepToken)

      const rows = await app.get(PrismaService).stepCredential.findMany({
        where: { userId: user.id, portal: 'business' },
      })
      expect(rows).toHaveLength(1)
      expect(rows[0]?.tokenHash).toBe(createHash('sha256').update(second.stepToken).digest('hex'))
      expect(rows[0]?.tokenHash).not.toBe(createHash('sha256').update(first.stepToken).digest('hex'))
      expect(rows[0]?.expiresAt.getTime()).toBe(issuedAt + 5 * 60 * 1000)

      clock.set({ epochMs: issuedAt + 5 * 60 * 1000 })
      const after = await app.get(PrismaService).stepCredential.findMany({
        where: { userId: user.id, portal: 'business' },
      })
      expect(after[0]?.expiresAt.getTime()).toBe(issuedAt + 5 * 60 * 1000)
      expect(after[0]!.expiresAt.getTime()).toBeLessThanOrEqual(clock.now())
    } finally {
      await app.close()
    }
  })
})

describe('当前用户与登出', () => {
  it('临时用户拿到业务会话后能读到登录名、显示名、端，以及阶段 3 增加的绑定、窗口和权限点', async () => {
    const user = await temporaryUser(ctx.app!, { permission: 'business:enter' })
    const session = await loginSession(user)
    const me = await jfetch('/auth/me', { headers: { authorization: `Bearer ${session.accessToken}` } })
    expect(me.status).toBe(200)
    // 规格 §2：阶段 1 是三项，阶段 3 起再带 mfaBound、stepUpExpiresAt 和本端权限点。
    // 业务会话没有免问窗口，临时用户没有绑定动态口令。
    expect(await me.json()).toEqual({
      loginName: user.loginName,
      displayName: `临时${user.loginName}`,
      portal: 'business',
      mfaBound: false,
      stepUpExpiresAt: null,
      permissions: ['business:enter'],
    })
  })

  it('登出只结束访问令牌里的这一条，Cookie 里不是这一条时不清 Cookie', async () => {
    const user = await temporaryUser(ctx.app!, { permission: 'business:enter' })
    const older = await loginSession(user)
    const newer = await loginSession(user)
    const logout = await jfetch('/auth/logout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${older.accessToken}`,
        cookie: `ne_refresh=${newer.refreshToken}`,
      },
      body: JSON.stringify({ portal: 'business' }),
    })
    expect(logout.status).toBe(200)
    expect(clearsRefresh(logout)).toBe(false)

    const gone = await jfetch('/auth/me', { headers: { authorization: `Bearer ${older.accessToken}` } })
    expect(gone.status).toBe(401)
    const still = await jfetch('/auth/me', { headers: { authorization: `Bearer ${newer.accessToken}` } })
    expect(still.status).toBe(200)

    const closeNewer = await jfetch('/auth/logout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${newer.accessToken}`,
        cookie: `ne_refresh=${newer.refreshToken}`,
      },
      body: JSON.stringify({ portal: 'business' }),
    })
    expect(closeNewer.status).toBe(200)
    expect(clearsRefresh(closeNewer)).toBe(true)
    const newerGone = await jfetch('/auth/me', { headers: { authorization: `Bearer ${newer.accessToken}` } })
    expect(newerGone.status).toBe(401)
  })

  it('声明的端与会话不符时不结束这一条', async () => {
    const user = await temporaryUser(ctx.app!, { permission: 'business:enter' })
    const session = await loginSession(user)
    const logout = await jfetch('/auth/logout', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session.accessToken}`,
        cookie: `ne_refresh=${session.refreshToken}`,
      },
      body: JSON.stringify({ portal: 'admin' }),
    })
    expect(logout.status).toBe(403)
    expect(clearsRefresh(logout)).toBe(false)
    const me = await jfetch('/auth/me', { headers: { authorization: `Bearer ${session.accessToken}` } })
    expect(me.status).toBe(200)
  })
})

describe('登录成功与审计同一事务', () => {
  it('审计写不进去时不发令牌，也不留下会话，用尽后恢复', async () => {
    const app = await createApp({ logger: false, auditFailure: { times: 1 } })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { permission: 'business:enter' })
      const first = await postLogin(baseUrl, user)
      expect(first.status).not.toBe(200)
      expect(await first.text()).not.toMatch(/"accessToken"\s*:/)
      expect(first.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
      const sessions = await app.get(PrismaService).session.findMany({ where: { userId: user.id } })
      expect(sessions).toHaveLength(0)

      const second = await postLogin(baseUrl, user)
      expect(second.status).toBe(200)
      const body = (await second.json()) as { accessToken?: string }
      expect(typeof body.accessToken).toBe('string')
      expect(body.accessToken?.length).toBeGreaterThan(0)
    } finally {
      await app.close()
    }
  })

  it('登录失败的审计写不进去时，失败判定还在，失败计数仍然增加', async () => {
    const app = await createApp({ logger: false, auditFailure: { times: 1 } })
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379')
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { permission: 'business:enter' })
      const before = await failureCount(redis, user.loginName)
      const failed = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: 'wrong-password', portal: 'business' }),
      })
      expect(failed.status).toBe(401)
      expect(await failureCount(redis, user.loginName)).toBe(before + 1)
      const sessions = await app.get(PrismaService).session.findMany({ where: { userId: user.id } })
      expect(sessions).toHaveLength(0)
    } finally {
      await redis.quit()
      await app.close()
    }
  })
})

describe('用户不存在与口令错误', () => {
  it('两者是同一句 401，用户不存在时仍做一次等代价的口令计算', async () => {
    const user = await temporaryUser(ctx.app!, { permission: 'business:enter' })
    const unknownLogin = fixtures.loginName(`139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`)
    const wrong = await jfetch('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: user.loginName, password: 'wrong-password', portal: 'business' }),
    })
    const unknown = await jfetch('/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: unknownLogin, password: user.password, portal: 'business' }),
    })
    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    expect(await unknown.json()).toEqual(await wrong.json())

    const samples = [user.passwordHash, null]
    const elapsed: number[] = []
    for (const phc of samples) {
      const started = performance.now()
      const checked = await createPasswordHasher().verify(user.password, phc)
      elapsed.push(performance.now() - started)
      expect(checked.ok).toBe(phc !== null)
    }
    const [known, missing] = elapsed
    expect(missing).toBeGreaterThan(known! * 0.5)
    expect(missing).toBeLessThan(known! * 2)
  })
})

describe('访问令牌只接受 HS256 和当前进程的 run', () => {
  it('算法不是 HS256，或 run 对不上当前进程，当前用户被拒绝', async () => {
    const user = await temporaryUser(ctx.app!, { permission: 'business:enter' })
    const session = await loginSession(user)
    const payload = decodeJwt(session.accessToken)
    const secret = new TextEncoder().encode(process.env.JWT_SECRET)
    const now = Math.floor(Date.now() / 1000)

    const wrongRun = await new SignJWT({ ...payload, run: 'not-this-process' })
      .setProtectedHeader({ alg: 'HS256' })
      .sign(secret)
    const rejectedRun = await jfetch('/auth/me', { headers: { authorization: `Bearer ${wrongRun}` } })
    expect(rejectedRun.status).toBe(401)

    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const privateJwk = {
      ...(await exportJWK(privateKey)),
      alg: 'RS256',
      kid: 'not-hs256',
    } as JWK
    const publicJwk = {
      ...(await exportJWK(publicKey)),
      alg: 'RS256',
      kid: 'not-hs256',
    } as JWK
    const rs256 = await new SignJWT(payload)
      .setProtectedHeader({ alg: 'RS256', kid: 'not-hs256' })
      .setIssuedAt(now)
      .sign(await importJWK(privateJwk, 'RS256'))
    const rejectedAlg = await jfetch('/auth/me', { headers: { authorization: `Bearer ${rs256}` } })
    expect(rejectedAlg.status).toBe(401)
    expect(publicJwk.kty).toBe('RSA')

    const still = await jfetch('/auth/me', { headers: { authorization: `Bearer ${session.accessToken}` } })
    expect(still.status).toBe(200)
  })

  it('签发的访问令牌只带规格列出的声明，exp 是注入时钟加 5 分钟', async () => {
    const issuedAt = 1_700_000_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { permission: 'business:enter' })
      const res = await postLogin(baseUrl, user)
      expect(res.status).toBe(200)
      const body = (await res.json()) as { accessToken: string }
      const payload = decodeJwt(body.accessToken)
      expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'run', 'sid', 'sub', 'ver'])
      expect(payload.iss).toBe(process.env.JWT_ISSUER && process.env.JWT_ISSUER.length > 0 ? process.env.JWT_ISSUER : 'ne-api')
      expect(payload.aud).toBe('ne-access')
      expect(payload.run).toBe(process.env.AUTH_RUN_ID)
      expect(payload.iat).toBe(Math.floor(issuedAt / 1000))
      expect(payload.exp).toBe(Math.floor(issuedAt / 1000) + 5 * 60)
      expect(payload).not.toHaveProperty('portal')
    } finally {
      await app.close()
    }
  })
})

describe('步骤凭证不能当访问令牌', () => {
  @Controller('/_test-only/business')
  class TestBusinessController {
    @Get()
    read(@Headers('authorization') authorization?: string): { ok: true; saw: string } {
      return { ok: true, saw: authorization ?? '' }
    }
  }

  @Module({
    imports: [PrismaModule],
    controllers: [TestBusinessController],
    providers: [StepCredentialGuard, { provide: CLOCK, useClass: SystemClock }],
  })
  class TestBusinessModule {}

  it('把步骤凭证放进 Authorization 调用只存在于测试文件的业务路由，被拒绝', async () => {
    const user = await temporaryUser(ctx.app!, {
      permission: 'business:enter',
      mustChangePassword: true,
    })
    const { stepToken } = await loginForStep(ctx.baseUrl!, user)

    const app = await NestFactory.create(TestBusinessModule, { logger: false })
    app.useGlobalGuards(app.get(StepCredentialGuard))
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const rejected = await fetch(`${baseUrl}/_test-only/business`, {
        headers: { authorization: `Bearer ${stepToken}` },
      })
      expect(rejected.status).toBe(401)
      const open = await fetch(`${baseUrl}/_test-only/business`)
      expect(open.status).not.toBe(401)
    } finally {
      await app.close()
    }
  })
})

describe('健康不需要会话，证据写入仍要求会话', () => {
  it('健康检查不带令牌；点位和证据经种子一线会话建立后才能读写', async () => {
    const health = await jfetch('/health')
    expect(health.status).toBe(200)
    expect((await health.json() as { status: string }).status).toBe('ok')

    const prefix = `anon157-${randomUUID().slice(0, 8)}`
    const scope = await fieldScope(ctx.baseUrl!)
    const created = await jfetch('/enforcement-points', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${scope.token}`,
      },
      body: JSON.stringify({
        name: `${prefix}-point`,
        lat: 23.13,
        lng: 113.265,
        scopeKind: scope.scopeKind,
        scopeId: scope.scopeId,
        orgId: scope.orgId,
      }),
    })
    expect(created.status).toBe(201)
    const point = (await created.json()) as { id: number }
    const nearby = await jfetch('/enforcement-points/nearby?lat=23.13&lng=113.265&radiusM=1000', {
      headers: { authorization: `Bearer ${scope.token}` },
    })
    expect(nearby.status).toBe(200)

    const uploaded = await jfetch(EVIDENCE_ROUTES.base, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`${prefix}.txt`),
        [POINT_ID_HEADER]: String(point.id),
        'x-scope-kind': scope.scopeKind,
        'x-scope-id': scope.scopeId,
        'x-org-id': scope.orgId,
        authorization: `Bearer ${scope.token}`,
      },
      body: new Uint8Array([1, 2, 3, 4]),
    })
    expect(uploaded.status).toBe(201)
    const record = (await uploaded.json()) as { id: string }
    const got = await jfetch(`${EVIDENCE_ROUTES.base}/${record.id}`, {
      headers: { authorization: `Bearer ${scope.token}` },
    })
    expect(got.status).toBe(200)

    await ctx.app!.get(StorageService).delete(`evidence/${record.id}`).catch(() => undefined)
    await ctx.app!.get(EvidenceRepo).deleteManyByIds([record.id])
    await ctx.app!.get(EnforcementPointRepo).deleteByNamePrefix(prefix)
  })
})

describe('测试入口不挂在运行态上', () => {
  it('没有拨钟和审计失败的 HTTP 入口；空的 epochMs 恢复真实时钟', async () => {
    for (const path of ['/auth/testing/clock', '/auth/testing/audit-fail']) {
      const missing = await jfetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ epochMs: 1, times: 1 }),
      })
      expect(missing.status).toBe(404)
    }

    const frozen = 1_700_000_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: frozen })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryUser(app, { permission: 'business:enter' })
      const first = await postLogin(baseUrl, user)
      expect(first.status).toBe(200)
      const firstToken = ((await first.json()) as { accessToken: string }).accessToken
      expect(decodeJwt(firstToken).iat).toBe(Math.floor(frozen / 1000))

      clock.set({ epochMs: null })
      const second = await postLogin(baseUrl, user)
      expect(second.status).toBe(200)
      const iat = decodeJwt(((await second.json()) as { accessToken: string }).accessToken).iat
      expect(Math.abs((iat ?? 0) - Math.floor(Date.now() / 1000))).toBeLessThanOrEqual(5)
      expect(iat).not.toBe(Math.floor(frozen / 1000))
    } finally {
      await app.close()
    }
  })
})

describe('OpenAPI 核对访问令牌声明', () => {
  it('当前用户和登出声明了 bearer；拿掉声明后完整性核对失败', async () => {
    const res = await jfetch('/openapi.json')
    expect(res.status).toBe(200)
    const doc = (await res.json()) as OpenAPIObject
    expect(verifyOpenApiCompleteness(doc)).toEqual({ ok: true, errors: [] })
    expect(declaresBearer(doc.paths['/auth/me']?.get)).toBe(true)
    expect(declaresBearer(doc.paths['/auth/logout']?.post)).toBe(true)

    const stripped = structuredClone(doc)
    const me = stripped.paths['/auth/me']?.get
    if (!me) throw new Error('OpenAPI 缺少 GET /auth/me')
    delete me.security
    const result = verifyOpenApiCompleteness(stripped)
    expect(result.ok).toBe(false)
    expect(result.errors.some((error) => error.includes('GET /auth/me') && error.includes('bearer'))).toBe(true)
  })
})

function declaresBearer(op: OperationObject | undefined): boolean {
  return (op?.security ?? []).some(
    (requirement) =>
      typeof requirement === 'object' && requirement !== null && Object.keys(requirement).includes('bearer'),
  )
}

async function loginSession(user: {
  loginName: string
  password: string
}): Promise<{ accessToken: string; refreshToken: string }> {
  const res = await jfetch('/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { accessToken?: string }
  expect(typeof body.accessToken).toBe('string')
  return { accessToken: body.accessToken!, refreshToken: refreshValue(res) }
}

function refreshValue(res: Response): string {
  const line = res.headers.getSetCookie().find((item) => item.startsWith('ne_refresh='))
  if (!line) throw new Error('登录响应缺少 ne_refresh')
  return (line.split(';')[0] ?? '').slice('ne_refresh='.length)
}

function clearsRefresh(res: Response): boolean {
  return res.headers.getSetCookie().some((line) => /^ne_refresh=;/i.test(line) || /expires=/i.test(line))
}

/** 规格 §9 的登录失败计数。键名只在测试里观察，不断言锁定或 429。 */
async function failureCount(redis: Redis, loginName: string): Promise<number> {
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
  const raw = await redis.get(`${prefix}:auth:login-failures:${loginName}`)
  return raw === null ? 0 : Number(raw)
}

async function postLogin(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<Response> {
  return fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
}

async function loginForStep(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<{ stepToken: string }> {
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
  expect(res.status).toBe(200)
  const body = (await res.json()) as { stepToken?: string; accessToken?: string }
  expect(body.accessToken).toBeUndefined()
  expect(typeof body.stepToken).toBe('string')
  return { stepToken: body.stepToken! }
}
