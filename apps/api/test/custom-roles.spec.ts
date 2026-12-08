// 自定义角色（#173，规格 §10、§17、§22）。
// 安全管理员建立、修改、停用、重新启用自定义角色。预置角色没有这些动作。
// 建立与重新启用凭当前管理会话；改权限点或主体许可、停用要免问窗口。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { createApp } from '../src/bootstrap.js'
import { CountingAuditFailure } from '../src/auth/audit-failure.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { fixtures } from './fixture-ledger.js'

const TEMP_PASSWORD = 'Temp-Admin-Pass1!'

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

describe('建立自定义角色', () => {
  it('安全管理员不打开免问窗口就能建立，列表里看到标识、中文名、启用、权限点和主体许可', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const user = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, user, nowMs)
    expect(session.status).toBe(200)
    const code = `t173-${user.loginName.slice(-6)}`

    const created = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
      code,
      displayName: '一线查看',
      permissions: ['business:enter', 'point:read'],
      clearance: 'restricted',
      categories: ['clue'],
    })
    expect(created.status).toBe(201)
    await fixtures.roleByCode(app.get(PrismaService), code)
    const body = (await created.json()) as {
      code?: string
      displayName?: string
      enabled?: boolean
      permissions?: string[]
      clearance?: string
      categories?: string[]
      preset?: boolean
    }
    expect(body).toEqual({
      code,
      displayName: '一线查看',
      enabled: true,
      permissions: ['business:enter', 'point:read'],
      clearance: 'restricted',
      categories: ['clue'],
      preset: false,
    })

    const listed = await fetch(`${baseUrl}/api/admin/roles`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    expect(listed.status).toBe(200)
    const roles = (await listed.json()) as {
      roles: Array<{ code: string; displayName: string; enabled: boolean; permissions: string[]; clearance: string; categories: string[] }>
    }
    expect(roles.roles.find((role) => role.code === code)).toEqual({
      code,
      displayName: '一线查看',
      enabled: true,
      permissions: ['business:enter', 'point:read'],
      clearance: 'restricted',
      categories: ['clue'],
      preset: false,
    })
  })

  it('把 admin:enter 放进自定义角色会被拒绝，角色保持原样', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const user = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, user, nowMs)
    expect(session.status).toBe(200)
    const code = `t173-${user.loginName.slice(-6)}`
    const created = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
      code,
      displayName: '一线查看',
      permissions: ['business:enter'],
      clearance: 'routine',
      categories: [],
    })
    expect(created.status).toBe(201)
    await fixtures.roleByCode(app.get(PrismaService), code)
    const before = await created.json()

    const rejected = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
      code: `${code}-x`,
      displayName: '不该建成',
      permissions: ['admin:enter', 'business:enter'],
      clearance: 'controlled',
      categories: ['clue'],
    })
    expect(rejected.status).toBe(400)
    const error = (await rejected.json()) as { code?: string; message?: string }
    expect(error.code).not.toBe('STEP_UP_REQUIRED')

    const listed = await fetch(`${baseUrl}/api/admin/roles`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    const roles = (await listed.json()) as { roles: Array<{ code: string }> }
    expect(roles.roles.find((role) => role.code === code)).toEqual(before)
    expect(roles.roles.some((role) => role.code === `${code}-x`)).toBe(false)
  })
})

describe('改预置角色', () => {
  it('改预置角色的权限点或主体许可被拒绝，角色保持原样', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const user = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, user, nowMs)
    expect(session.status).toBe(200)
    const before = await fetch(`${baseUrl}/api/admin/roles`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    expect(before.status).toBe(200)
    const listed = (await before.json()) as {
      roles: Array<{ code: string; permissions: string[]; clearance: string; categories: string[] }>
    }
    const preset = listed.roles.find((role) => role.code === 'secadmin')
    expect(preset).toBeTruthy()

    const rejected = await patchJson(baseUrl, '/api/admin/roles/secadmin', session.accessToken, {
      displayName: '不该改成这个',
      permissions: ['business:enter'],
      clearance: 'controlled',
      categories: ['clue'],
    })
    expect(rejected.status).toBe(400)
    const error = (await rejected.json()) as { code?: string }
    expect(error.code).not.toBe('STEP_UP_REQUIRED')

    const after = await fetch(`${baseUrl}/api/admin/roles`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    const again = (await after.json()) as { roles: Array<{ code: string }> }
    expect(again.roles.find((role) => role.code === 'secadmin')).toEqual(preset)
  })
})

describe('改自定义角色要免问窗口', () => {
  it('窗口未开时改权限点或主体许可返回 403 STEP_UP_REQUIRED，角色不变', async () => {
    const issuedAt = 1_700_300_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const auditFailure = new CountingAuditFailure()
    const app = await createApp({ logger: false, clock, auditFailure })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      expect(session.status).toBe(200)
      const code = `t173-${user.loginName.slice(-6)}`
      const created = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
        code,
        displayName: '一线查看',
        permissions: ['business:enter', 'point:read'],
        clearance: 'routine',
        categories: [],
      })
      expect(created.status).toBe(201)
      await fixtures.roleByCode(app.get(PrismaService), code)
      const before = await created.json()

      auditFailure.arm(1)
      const closed = await patchJson(baseUrl, `/api/admin/roles/${code}`, session.accessToken, {
        displayName: '不该改成这个',
        permissions: ['point:read'],
        clearance: 'controlled',
        categories: ['clue'],
      })
      expect(closed.status).toBe(403)
      const error = (await closed.json()) as { code?: string }
      expect(error.code).toBe('STEP_UP_REQUIRED')

      const listed = await fetch(`${baseUrl}/api/admin/roles`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      const roles = (await listed.json()) as { roles: Array<{ code: string }> }
      expect(roles.roles.find((role) => role.code === code)).toEqual(before)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('窗口开着但审计写不进去时，权限点和主体许可保持原样', async () => {
    const issuedAt = 1_700_300_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const auditFailure = new CountingAuditFailure()
    const app = await createApp({ logger: false, clock, auditFailure })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      expect(session.status).toBe(200)
      const code = `t173-${user.loginName.slice(-6)}`
      const created = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
        code,
        displayName: '一线查看',
        permissions: ['business:enter'],
        clearance: 'routine',
        categories: [],
      })
      expect(created.status).toBe(201)
      await fixtures.roleByCode(app.get(PrismaService), code)
      const before = await created.json()
      await app.get(PrismaService).session.update({
        where: { id: session.sessionId },
        data: { stepUpExpiresAt: new Date(issuedAt + 5 * 60 * 1000) },
      })

      auditFailure.arm(1)
      const changed = await patchJson(baseUrl, `/api/admin/roles/${code}`, session.accessToken, {
        displayName: '不该改成这个',
        permissions: ['point:read'],
        clearance: 'controlled',
        categories: ['clue'],
      })
      expect(changed.status).toBe(500)

      const listed = await fetch(`${baseUrl}/api/admin/roles`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      const roles = (await listed.json()) as { roles: Array<{ code: string }> }
      expect(roles.roles.find((role) => role.code === code)).toEqual(before)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('停用与重新启用', () => {
  it('停用仍有授予的自定义角色被拒绝并指出挡路的授予，已停用组织上的授予也挡住', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const admin = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, admin, nowMs)
    expect(session.status).toBe(200)
    const code = `t173-${admin.loginName.slice(-6)}`
    const created = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
      code,
      displayName: '一线查看',
      permissions: ['business:enter'],
      clearance: 'routine',
      categories: [],
    })
    expect(created.status).toBe(201)
    await fixtures.roleByCode(app.get(PrismaService), code)
    const holder = await temporaryAdmin(app, nowMs, 'secadmin')
    const db = app.get(PrismaService)
    const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
    const stopped = await db.organization.create({
      data: { displayName: `停用组织${code}`, parentId: root.id, enabled: false },
      select: { id: true, displayName: true },
    })
    fixtures.organization(stopped.id)
    const role = await db.role.findUniqueOrThrow({ where: { code }, select: { id: true } })
    const affiliation = await db.organizationAffiliation.create({
      data: {
        userId: holder.id,
        organizationId: stopped.id,
        dataScope: 'org',
        grants: { create: { roleId: role.id } },
      },
      select: { id: true },
    })

    await app.get(PrismaService).session.update({
      where: { id: session.sessionId },
      data: { stepUpExpiresAt: new Date(nowMs + 5 * 60 * 1000) },
    })
    const blocked = await postJson(baseUrl, `/api/admin/roles/${code}/disable`, session.accessToken, {})
    expect(blocked.status).toBe(409)
    const error = (await blocked.json()) as {
      code?: string
      grants?: Array<{ loginName?: string; organizationName?: string; kind?: string }>
    }
    expect(error.code).not.toBe('STEP_UP_REQUIRED')
    expect(error.grants).toEqual([
      { kind: 'affiliation', loginName: holder.loginName, organizationName: stopped.displayName },
    ])
    const still = await db.role.findUniqueOrThrow({ where: { code }, select: { enabled: true } })
    expect(still.enabled).toBe(true)

    await db.roleGrant.deleteMany({ where: { affiliationId: affiliation.id } })
    const disabled = await postJson(baseUrl, `/api/admin/roles/${code}/disable`, session.accessToken, {})
    expect(disabled.status).toBe(200)
    const disabledBody = (await disabled.json()) as { enabled?: boolean; code?: string }
    expect(disabledBody.enabled).toBe(false)

    const enabled = await postJson(baseUrl, `/api/admin/roles/${code}/enable`, session.accessToken, {})
    expect(enabled.status).toBe(200)
    const enabledBody = (await enabled.json()) as { enabled?: boolean }
    expect(enabledBody.enabled).toBe(true)
    const restored = await db.roleGrant.count({ where: { affiliationId: affiliation.id, roleId: role.id } })
    expect(restored).toBe(0)
  })

  it('窗口未开时停用返回 403 STEP_UP_REQUIRED，角色仍启用', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const admin = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, admin, nowMs)
    expect(session.status).toBe(200)
    const code = `t173-${admin.loginName.slice(-6)}`
    const created = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
      code,
      displayName: '一线查看',
      permissions: ['business:enter'],
      clearance: 'routine',
      categories: [],
    })
    expect(created.status).toBe(201)
    await fixtures.roleByCode(app.get(PrismaService), code)
    const closed = await postJson(baseUrl, `/api/admin/roles/${code}/disable`, session.accessToken, {})
    expect(closed.status).toBe(403)
    const error = (await closed.json()) as { code?: string }
    expect(error.code).toBe('STEP_UP_REQUIRED')
    const still = await app.get(PrismaService).role.findUniqueOrThrow({
      where: { code },
      select: { enabled: true },
    })
    expect(still.enabled).toBe(true)
  })
})

describe('拿掉最后的进入权限才结束会话', () => {
  it('仍留着 business:enter 时不结束会话；拿掉最后一份时只结束这一端仍活跃的会话', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const admin = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, admin, nowMs)
    expect(session.status).toBe(200)
    const code = `t173-${admin.loginName.slice(-6)}`
    const created = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
      code,
      displayName: '一线查看',
      permissions: ['business:enter', 'point:read'],
      clearance: 'routine',
      categories: [],
    })
    expect(created.status).toBe(201)
    await fixtures.roleByCode(app.get(PrismaService), code)
    const holder = await businessHolder(app, code)
    const first = await businessLogin(baseUrl, holder)
    const second = await businessLogin(baseUrl, holder)
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const generation = await app.get(PrismaService).user.findUniqueOrThrow({
      where: { id: holder.id },
      select: { generation: true },
    })

    await app.get(PrismaService).session.update({
      where: { id: session.sessionId },
      data: { stepUpExpiresAt: new Date(nowMs + 5 * 60 * 1000) },
    })
    const kept = await patchJson(baseUrl, `/api/admin/roles/${code}`, session.accessToken, {
      displayName: '一线查看',
      permissions: ['business:enter'],
      clearance: 'restricted',
      categories: ['clue'],
    })
    expect(kept.status).toBe(200)
    expect(await me(baseUrl, first.accessToken)).toBe(200)
    expect(await me(baseUrl, second.accessToken)).toBe(200)

    const removed = await patchJson(baseUrl, `/api/admin/roles/${code}`, session.accessToken, {
      displayName: '只看点位',
      permissions: ['point:read'],
      clearance: 'routine',
      categories: [],
    })
    expect(removed.status).toBe(200)
    expect(await me(baseUrl, first.accessToken)).toBe(401)
    expect(await me(baseUrl, second.accessToken)).toBe(401)
    expect(await me(baseUrl, session.accessToken)).toBe(200)
    const after = await app.get(PrismaService).user.findUniqueOrThrow({
      where: { id: holder.id },
      select: { generation: true },
    })
    expect(after.generation).toBe(generation.generation)
    const portals = await app.get(PrismaService).session.findMany({
      where: { userId: holder.id, revokedAt: { not: null } },
      select: { portal: true },
    })
    expect(portals).toEqual([{ portal: 'business' }, { portal: 'business' }])
  })
})

describe('审计管理员不能改角色', () => {
  it('建立、修改、停用、重新启用都拒绝，且不带 STEP_UP_REQUIRED', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const admin = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, admin, nowMs)
    expect(session.status).toBe(200)
    const code = `t173-${admin.loginName.slice(-6)}`
    const created = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
      code,
      displayName: '一线查看',
      permissions: ['business:enter'],
      clearance: 'routine',
      categories: [],
    })
    expect(created.status).toBe(201)
    await fixtures.roleByCode(app.get(PrismaService), code)
    const before = await created.json()
    const auditor = await temporaryAdmin(app, nowMs, 'auditadmin')
    const auditSession = await adminLogin(app, baseUrl, auditor, nowMs)
    expect(auditSession.status).toBe(200)

    const attempts = [
      await postJson(baseUrl, '/api/admin/roles', auditSession.accessToken, {
        code: `t173-${auditor.loginName.slice(-6)}`,
        displayName: '不该建成',
        permissions: ['business:enter'],
        clearance: 'routine',
        categories: [],
      }),
      await patchJson(baseUrl, `/api/admin/roles/${code}`, auditSession.accessToken, {
        displayName: '不该改成这个',
        permissions: ['point:read'],
        clearance: 'controlled',
        categories: ['clue'],
      }),
      await postJson(baseUrl, `/api/admin/roles/${code}/disable`, auditSession.accessToken, {}),
      await postJson(baseUrl, `/api/admin/roles/${code}/enable`, auditSession.accessToken, {}),
    ]
    for (const attempt of attempts) {
      expect(attempt.status).toBe(403)
      const error = (await attempt.json()) as { code?: string }
      expect(error.code).not.toBe('STEP_UP_REQUIRED')
    }
    const listed = await fetch(`${baseUrl}/api/admin/roles`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    const roles = (await listed.json()) as { roles: Array<{ code: string }> }
    expect(roles.roles.find((role) => role.code === code)).toEqual(before)
    expect(roles.roles.some((role) => role.code === `t173-${auditor.loginName.slice(-6)}`)).toBe(false)
  })
})

describe('安全管理员的授予范围', () => {
  it('可以放进自己没有的业务权限点和更高的主体许可，只改中文名不必开窗口', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const admin = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, admin, nowMs)
    expect(session.status).toBe(200)
    const current = await fetch(`${baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    const meBody = (await current.json()) as { permissions?: string[] }
    expect(meBody.permissions ?? []).not.toContain('point:create')
    const listed = await fetch(`${baseUrl}/api/admin/roles`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    const roles = (await listed.json()) as { roles: Array<{ code: string; clearance: string }> }
    expect(roles.roles.find((role) => role.code === 'secadmin')?.clearance).toBe('routine')

    const code = `t173-${admin.loginName.slice(-6)}`
    const created = await postJson(baseUrl, '/api/admin/roles', session.accessToken, {
      code,
      displayName: '更高许可',
      permissions: ['point:create'],
      clearance: 'controlled',
      categories: ['clue'],
    })
    expect(created.status).toBe(201)
    await fixtures.roleByCode(app.get(PrismaService), code)
    expect(await created.json()).toEqual({
      code,
      displayName: '更高许可',
      enabled: true,
      permissions: ['point:create'],
      clearance: 'controlled',
      categories: ['clue'],
      preset: false,
    })

    const renamed = await patchJson(baseUrl, `/api/admin/roles/${code}`, session.accessToken, {
      displayName: '改个名字',
      permissions: ['point:create'],
      clearance: 'controlled',
      categories: ['clue'],
    })
    expect(renamed.status).toBe(200)
    const after = await fetch(`${baseUrl}/api/admin/roles`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    const again = (await after.json()) as { roles: Array<{ code: string }> }
    expect(again.roles.find((role) => role.code === code)).toMatchObject({
      displayName: '改个名字',
      permissions: ['point:create'],
      clearance: 'controlled',
    })
  })
})

function me(baseUrl: string, accessToken: string): Promise<number> {
  return fetch(`${baseUrl}/auth/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  }).then((response) => response.status)
}

async function businessLogin(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<{ status: number; accessToken: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
  })
  const body = (await login.json()) as { accessToken?: string }
  return { status: login.status, accessToken: body.accessToken ?? '' }
}

async function businessHolder(
  app: INestApplication,
  roleCode: string,
): Promise<{ id: string; loginName: string; password: string }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const role = await db.role.findUnique({ where: { code: roleCode }, select: { id: true } })
  if (!role) throw new Error('自定义角色不存在')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `一线${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(TEMP_PASSWORD),
      mustChangePassword: false,
      passwordChangedAt: new Date(),
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'org',
          grants: { create: { roleId: role.id } },
        },
      },
    },
  })
  fixtures.user(id)
  return { id, loginName, password: TEMP_PASSWORD }
}

function postJson(baseUrl: string, path: string, accessToken: string, body: unknown): Promise<Response> {
  return sendJson(baseUrl, 'POST', path, accessToken, body)
}

function patchJson(baseUrl: string, path: string, accessToken: string, body: unknown): Promise<Response> {
  return sendJson(baseUrl, 'PATCH', path, accessToken, body)
}

function sendJson(
  baseUrl: string,
  method: string,
  path: string,
  accessToken: string,
  body: unknown,
): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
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
  fixtures.user(id)
  return { id, loginName, password: TEMP_PASSWORD, secret }
}
