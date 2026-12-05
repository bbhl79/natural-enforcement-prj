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

describe('改显示名', () => {
  it('只改显示名；撞上已停用的兄弟时拒绝，原显示名保持不变', async () => {
    const issuedAt = 1_700_300_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const kept = `t171-kept-${user.loginName}`
      const taken = `t171-sibling-${user.loginName}`
      const created = await createOrg(baseUrl, session.accessToken, root.id, kept)
      expect(created.status).toBe(201)
      const node = (await created.json()) as OrgNode
      const sibling = await createOrg(baseUrl, session.accessToken, root.id, taken)
      expect(sibling.status).toBe(201)
      const paused = (await sibling.json()) as OrgNode
      await app.get(PrismaService).organization.update({ where: { id: paused.id }, data: { enabled: false } })

      const renamed = await renameOrg(baseUrl, session.accessToken, node.id, `t171-renamed-${user.loginName}`)
      expect(renamed.status).toBe(200)
      const after = (await renamed.json()) as OrgNode
      expect(after).toEqual({ ...node, displayName: `t171-renamed-${user.loginName}` })

      const collision = await renameOrg(baseUrl, session.accessToken, node.id, taken)
      expect(collision.status).toBe(409)
      const still = (await listedOrgs(baseUrl, session.accessToken)).find((org) => org.id === node.id)
      expect(still?.displayName).toBe(`t171-renamed-${user.loginName}`)
      expect(still?.parentId).toBe(root.id)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('停用整枝', () => {
  it('免问窗口未开时停用组织返回 403，code 为 STEP_UP_REQUIRED，组织仍启用', async () => {
    const issuedAt = 1_700_300_500_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const created = await createOrg(baseUrl, session.accessToken, root.id, `t171-open-${user.loginName}`)
      expect(created.status).toBe(201)
      const node = (await created.json()) as OrgNode
      const denied = await postOrg(baseUrl, session.accessToken, `${node.id}/disable`)
      expect(denied.status).toBe(403)
      expect(await denied.json()).toMatchObject({ statusCode: 403, code: 'STEP_UP_REQUIRED' })
      const still = (await listedOrgs(baseUrl, session.accessToken)).find((org) => org.id === node.id)
      expect(still?.enabled).toBe(true)
      expect(still?.disabledReason).toBeNull()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('打开窗口后停用整枝：被点名的组织是自身停用，下级只因这次级联', async () => {
    const issuedAt = 1_700_300_600_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const parent = await createdOrg(baseUrl, session.accessToken, root.id, `t171-branch-${user.loginName}`)
      const child = await createdOrg(baseUrl, session.accessToken, parent.id, `t171-leaf-${user.loginName}`)
      const sibling = await createdOrg(baseUrl, session.accessToken, root.id, `t171-side-${user.loginName}`)
      await openWindow(baseUrl, session.accessToken, user.secret, issuedAt)
      const disabled = await postOrg(baseUrl, session.accessToken, `${parent.id}/disable`)
      expect(disabled.status).toBe(200)
      const orgs = await listedOrgs(baseUrl, session.accessToken)
      expect(orgs.find((org) => org.id === root.id)).toMatchObject({ enabled: true, disabledReason: null })
      expect(orgs.find((org) => org.id === parent.id)).toMatchObject({
        enabled: false,
        disabledReason: 'self',
        parentId: root.id,
      })
      expect(orgs.find((org) => org.id === child.id)).toMatchObject({
        enabled: false,
        disabledReason: 'cascade',
        parentId: parent.id,
      })
      expect(orgs.find((org) => org.id === sibling.id)).toMatchObject({ enabled: true, disabledReason: null })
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

  it('停用的兄弟仍占显示名，撞名被拒绝；停用组织下面不能新建下级', async () => {
    const issuedAt = 1_700_300_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const displayName = `t171-taken-${user.loginName}`
      const created = await createOrg(baseUrl, session.accessToken, root.id, displayName)
      expect(created.status).toBe(201)
      const paused = (await created.json()) as OrgNode
      await app.get(PrismaService).organization.update({
        where: { id: paused.id },
        data: { enabled: false },
      })
      const collision = await createOrg(baseUrl, session.accessToken, root.id, displayName)
      expect(collision.status).toBe(409)
      const siblings = (await listedOrgs(baseUrl, session.accessToken)).filter((org) => org.parentId === root.id)
      expect(siblings.filter((org) => org.displayName === displayName)).toHaveLength(1)

      const underPaused = await createOrg(baseUrl, session.accessToken, paused.id, `t171-under-${user.loginName}`)
      expect(underPaused.status).toBe(409)
      expect((await listedOrgs(baseUrl, session.accessToken)).some((org) => org.parentId === paused.id)).toBe(false)

      const dirty = await createOrg(baseUrl, session.accessToken, root.id, ` ${displayName}`)
      expect(dirty.status).toBe(400)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

async function createdOrg(
  baseUrl: string,
  accessToken: string,
  parentId: string,
  displayName: string,
): Promise<OrgNode> {
  const response = await createOrg(baseUrl, accessToken, parentId, displayName)
  if (response.status !== 201) throw new Error(`建立组织失败：${response.status}`)
  return (await response.json()) as OrgNode
}

async function openWindow(baseUrl: string, accessToken: string, secret: Uint8Array, nowMs: number): Promise<void> {
  const opened = await fetch(`${baseUrl}/api/admin/step-up`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ totp: totpCode(secret, totpStep(nowMs) + 1) }),
  })
  if (opened.status !== 200) throw new Error(`免问窗口未打开：${opened.status}`)
}

function postOrg(baseUrl: string, accessToken: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl}/api/admin/orgs/${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${accessToken}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function renameOrg(baseUrl: string, accessToken: string, id: string, displayName: string): Promise<Response> {
  return fetch(`${baseUrl}/api/admin/orgs/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ displayName }),
  })
}

function createOrg(
  baseUrl: string,
  accessToken: string,
  parentId: string,
  displayName: string,
): Promise<Response> {
  return fetch(`${baseUrl}/api/admin/orgs`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ displayName, parentId }),
  })
}

async function listedOrgs(baseUrl: string, accessToken: string): Promise<OrgNode[]> {
  const response = await fetch(`${baseUrl}/api/admin/orgs`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (response.status !== 200) throw new Error(`组织列表失败：${response.status}`)
  const body = (await response.json()) as { organizations: OrgNode[] }
  return body.organizations
}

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
