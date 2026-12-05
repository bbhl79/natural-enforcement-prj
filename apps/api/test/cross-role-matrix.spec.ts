// 跨角色越权矩阵（#180，验收 28）。
// 系统管理员的令牌不能授角色、解绑、提前解锁、查询审计。
// 审计管理员的令牌不能改用户、组织或角色。
// 缺权限的 403 不带 STEP_UP_REQUIRED，目标不变。操作者只用种子三员登录，目标是临时用户和临时组织。
import { randomInt, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { createApp } from '../src/bootstrap.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const FIELD_PASSWORD = 'Field-Pass1!'

describe('源码不写死种子号码或保留登录名', () => {
  it('没有四枚种子手机号，也没有登录名 field', () => {
    const source = readFileSync(new URL(import.meta.url), 'utf8')
    for (let suffix = 1; suffix <= 4; suffix += 1) {
      expect(source).not.toContain(`138${'0'.repeat(7)}${suffix}`)
    }
    expect(source).not.toMatch(/login(?:Name)?\s*[:=]\s*['"]field['"]/)
  })
})

describe('系统管理员不能完成授角色、解绑、提前解锁和查询审计', () => {
  it('每一笔都是 403，响应不带 STEP_UP_REQUIRED，角色、绑定、锁定和审计查询结果都不变', async () => {
    const clock = new MutableClock()
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const session = await seedAdmin(app, baseUrl, 'sysadmin', clock)
      const issuedAt = clock.now()
      const target = await temporaryPerson(app, issuedAt, { locked: true, bound: true })
      const organization = await temporaryOrganization(app, issuedAt)
      const role = await temporaryRole(app)
      const before = await snapshot(app, target.id, organization.id, role.id)

      const denied = [
        await send(baseUrl, 'POST', '/api/admin/affiliations/grants', session.accessToken, {
          userId: target.id,
          roleCode: role.code,
        }),
        await send(baseUrl, 'POST', `/api/admin/sessions/${target.id}/unbind`, session.accessToken, null),
        await send(baseUrl, 'POST', `/api/admin/sessions/${target.id}/unlock`, session.accessToken, null),
        await send(
          baseUrl,
          'GET',
          `/api/admin/audit?from=${encodeURIComponent(new Date(issuedAt - 60_000).toISOString())}&to=${encodeURIComponent(new Date(issuedAt + 60_000).toISOString())}`,
          session.accessToken,
          null,
        ),
      ]

      for (const response of denied) {
        expect(response.status, response.url).toBe(403)
        const body = (await response.json()) as { code?: string; records?: unknown }
        expect(body.code, response.url).not.toBe('STEP_UP_REQUIRED')
        expect(body.records, response.url).toBeUndefined()
      }
      expect(await snapshot(app, target.id, organization.id, role.id)).toEqual(before)
      const queried = await app.get(PrismaService).auditRecord.findFirst({
        where: { eventType: 'audit.queried', actorLogin: session.loginName },
      })
      expect(queried).toBeNull()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('审计管理员不能改用户、组织或角色', () => {
  it('每一笔都是 403，响应不带 STEP_UP_REQUIRED，目标保持原样', async () => {
    const clock = new MutableClock()
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const session = await seedAdmin(app, baseUrl, 'auditadmin', clock)
      const issuedAt = clock.now()
      const target = await temporaryPerson(app, issuedAt, { locked: false, bound: false })
      const organization = await temporaryOrganization(app, issuedAt)
      const role = await temporaryRole(app)
      const before = await snapshot(app, target.id, organization.id, role.id)

      const denied = [
        await send(baseUrl, 'POST', `/api/admin/users/${target.id}/rename`, session.accessToken, {
          displayName: `${target.displayName}-改`,
        }),
        await send(baseUrl, 'POST', `/api/admin/orgs/${organization.id}`, session.accessToken, {
          displayName: `${organization.displayName}-改`,
        }),
        await send(baseUrl, 'PATCH', `/api/admin/roles/${role.code}`, session.accessToken, {
          displayName: `${role.displayName}改`,
          permissions: ['point:read'],
          clearance: 'routine',
          categories: [],
        }),
      ]

      for (const response of denied) {
        expect(response.status, response.url).toBe(403)
        const body = (await response.json()) as { code?: string }
        expect(body.code, response.url).not.toBe('STEP_UP_REQUIRED')
      }
      expect(await snapshot(app, target.id, organization.id, role.id)).toEqual(before)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

const SEED_ENV = {
  sysadmin: {
    login: 'NE_SEED_SYSADMIN_LOGIN',
    password: 'NE_SEED_SYSADMIN_PASSWORD',
  },
  auditadmin: {
    login: 'NE_SEED_AUDITADMIN_LOGIN',
    password: 'NE_SEED_AUDITADMIN_PASSWORD',
  },
} as const

/**
 * 登录名和口令只从 NE_SEED_* 读。动态口令按库里解出的字节计算：
 * 种子把 Base32 原文当 UTF-8 加密，decodeBase32 算出来的码对不上。
 * 只提交一次。不改口令、绑定或角色。
 */
async function seedAdmin(
  app: INestApplication,
  baseUrl: string,
  persona: keyof typeof SEED_ENV,
  clock: MutableClock,
): Promise<{ accessToken: string; loginName: string }> {
  const env = SEED_ENV[persona]
  const loginName = process.env[env.login]
  const password = process.env[env.password]
  const rawKey = process.env.TOTP_ENCRYPTION_KEY
  if (!loginName || !password || !rawKey) throw new Error(`缺少 ${env.login}`)
  const user = await app.get(PrismaService).user.findUnique({
    where: { loginName },
    select: { id: true, totpSecret: true },
  })
  if (!user?.totpSecret) throw new Error('种子用户没有动态口令绑定')
  const secret = createTotpSecretCipher(Buffer.from(rawKey, 'hex')).decrypt(user.totpSecret, user.id)
  const epochMs = clock.now()
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName, password, portal: 'admin' }),
  })
  expect(login.status).toBe(200)
  const step = (await login.json()) as { stepToken?: string; step?: string }
  expect(step.step).toBe('secondFactor')
  const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      stepToken: step.stepToken,
      totp: totpCode(secret, totpStep(epochMs)),
    }),
  })
  expect(submitted.status).toBe(200)
  const body = (await submitted.json()) as { accessToken?: string }
  expect(body.accessToken).toBeTruthy()
  clock.set({ epochMs: epochMs + 60_000 })
  return { accessToken: body.accessToken ?? '', loginName }
}

function send(
  baseUrl: string,
  method: string,
  path: string,
  accessToken: string,
  body: unknown,
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body === null ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === null ? {} : { body: JSON.stringify(body) }),
  })
}

async function snapshot(app: INestApplication, userId: string, organizationId: string, roleId: string) {
  const db = app.get(PrismaService)
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      displayName: true,
      lockedUntil: true,
      totpSecret: true,
      generation: true,
      passwordHash: true,
    },
  })
  const grants = await db.roleGrant.findMany({
    where: { affiliation: { userId } },
    select: { roleId: true },
    orderBy: { roleId: 'asc' },
  })
  const codes = await db.recoveryCode.findMany({
    where: { userId },
    select: { consumedAt: true, codeHash: true },
    orderBy: { codeHash: 'asc' },
  })
  const organization = await db.organization.findUniqueOrThrow({
    where: { id: organizationId },
    select: { displayName: true, enabled: true },
  })
  const role = await db.role.findUniqueOrThrow({
    where: { id: roleId },
    select: { displayName: true, enabled: true, permissions: { select: { permissionId: true } } },
  })
  return { user, grants, codes, organization, role }
}

async function temporaryPerson(
  app: INestApplication,
  nowMs: number,
  options: { locked: boolean; bound: boolean },
): Promise<{ id: string; loginName: string; displayName: string }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const displayName = `临时${loginName}`
  const raw = process.env.TOTP_ENCRYPTION_KEY
  if (options.bound && !raw) throw new Error('缺少 TOTP_ENCRYPTION_KEY')
  const secret = new TextEncoder().encode(`secret-${loginName}`)
  await db.user.create({
    data: {
      id,
      loginName,
      displayName,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(FIELD_PASSWORD),
      mustChangePassword: false,
      passwordChangedAt: new Date(nowMs),
      passwordMeetsAdminTier: false,
      lockedUntil: options.locked ? new Date(nowMs + 15 * 60 * 1000) : null,
      totpSecret: options.bound
        ? createTotpSecretCipher(Buffer.from(raw!, 'hex')).encrypt(Buffer.from(secret), id)
        : null,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'self',
          grants: {
            create: {
              role: {
                create: {
                  code: `t180-${loginName.slice(-8)}`,
                  displayName,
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
      ...(options.bound
        ? {
            recoveryCodes: {
              create: { codeHash: `recover-${loginName}`, createdAt: new Date(nowMs) },
            },
          }
        : {}),
    },
  })
  return { id, loginName, displayName }
}

async function temporaryOrganization(
  app: INestApplication,
  nowMs: number,
): Promise<{ id: string; displayName: string }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const displayName = `t180-org-${nowMs}-${randomInt(0, 1_000_000_000)}`
  return db.organization.create({
    data: { displayName, parentId: root.id, enabled: true, isRoot: false },
    select: { id: true, displayName: true },
  })
}

async function temporaryRole(app: INestApplication): Promise<{ id: string; code: string; displayName: string }> {
  const code = `t180r${randomInt(0, 1_000_000_000).toString(36)}`
  const displayName = `临时角色${code}`
  return app.get(PrismaService).role.create({
    data: {
      code,
      displayName,
      preset: false,
      clearance: 'routine',
      categories: [],
      enabled: true,
      permissions: { create: [{ permissionId: 'point:read' }] },
    },
    select: { id: true, code: true, displayName: true },
  })
}
