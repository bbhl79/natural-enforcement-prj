// 组织管理（#171，规格 §12、§16、§17、§22）。
// 组织树只增加节点。根不可建、不可停用。停用与重新启用要免问窗口。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { createApp } from '../src/bootstrap.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const TEMP_PASSWORD = 'Temp-Admin-Pass1!'

const ctx: { app?: INestApplication; baseUrl?: string } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

interface OrgNode {
  id: string
  displayName: string
  parentId: string | null
  enabled: boolean
  isRoot: boolean
  disabledReason: 'self' | 'cascade' | null
}

describe('组织列表要管理会话', () => {
  it('GET /api/admin/orgs 不带管理会话得到 401', async () => {
    const response = await fetch(`${ctx.baseUrl}/api/admin/orgs`)
    expect(response.status).toBe(401)
  })

  it('管理会话列出唯一的根，根是启用的', async () => {
    const issuedAt = 1_700_300_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const response = await fetch(`${baseUrl}/api/admin/orgs`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(response.status).toBe(200)
      const body = (await response.json()) as { organizations: OrgNode[] }
      const roots = body.organizations.filter((org) => org.isRoot)
      expect(roots).toEqual([
        {
          id: roots[0]?.id,
          displayName: '根组织',
          parentId: null,
          enabled: true,
          isRoot: true,
          disabledReason: null,
        },
      ])
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('业务会话列出组织得到 403', async () => {
    const issuedAt = 1_700_300_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryBusiness(app)
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'business' }),
      })
      expect(login.status).toBe(200)
      const session = (await login.json()) as { accessToken: string }
      const response = await fetch(`${baseUrl}/api/admin/orgs`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      expect(response.status).toBe(403)
      expect((await response.json()) as { code?: string }).not.toMatchObject({ code: 'STEP_UP_REQUIRED' })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('建立组织', () => {
  it('在启用的根下建立下级，列表里出现这个节点', async () => {
    const issuedAt = 1_700_300_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const displayName = `t171-child-${user.loginName}`
      const created = await fetch(`${baseUrl}/api/admin/orgs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ displayName, parentId: root.id }),
      })
      expect(created.status).toBe(201)
      const node = (await created.json()) as OrgNode
      expect(node).toEqual({
        id: node.id,
        displayName,
        parentId: root.id,
        enabled: true,
        isRoot: false,
        disabledReason: null,
      })
      const listed = await fetch(`${baseUrl}/api/admin/orgs`, {
        headers: { authorization: `Bearer ${session.accessToken}` },
      })
      const body = (await listed.json()) as { organizations: OrgNode[] }
      expect(body.organizations.find((org) => org.id === node.id)).toEqual(node)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

async function rootOf(baseUrl: string, accessToken: string): Promise<OrgNode> {
  const response = await fetch(`${baseUrl}/api/admin/orgs`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (response.status !== 200) throw new Error(`组织列表失败：${response.status}`)
  const body = (await response.json()) as { organizations: OrgNode[] }
  const root = body.organizations.find((org) => org.isRoot)
  if (!root) throw new Error('根组织不存在')
  return root
}

async function temporaryAdmin(
  app: INestApplication,
  nowMs: number,
  roleCode: 'sysadmin' | 'secadmin' | 'auditadmin' = 'sysadmin',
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
  return { id, loginName, password: TEMP_PASSWORD, secret }
}

async function temporaryBusiness(app: INestApplication): Promise<{ loginName: string; password: string }> {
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
                  code: `t171b-${loginName}`,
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

async function adminLogin(
  app: INestApplication,
  baseUrl: string,
  user: { id: string; loginName: string; password: string; secret: Uint8Array },
  nowMs: number,
): Promise<{ accessToken: string; sessionId: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'admin' }),
  })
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
  return { accessToken: body.accessToken ?? '', sessionId: row?.id ?? '' }
}
