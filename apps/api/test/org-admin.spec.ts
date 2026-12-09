// 组织管理（#171，规格 §12、§16、§17、§22）。
// 组织树只增加节点。根不可建、不可停用。停用与重新启用要免问窗口。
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
          displayName: '广州市规划和自然资源局',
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

  it('没有 org:read 也没有 org:manage 的管理会话列出组织得到 403，且 code 不是 STEP_UP_REQUIRED', async () => {
    const issuedAt = 1_700_300_150_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const auditor = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const reader = await temporaryAdmin(app, issuedAt, 'secadmin')
      const manager = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const audit = await adminLogin(app, baseUrl, auditor, issuedAt)
      const read = await adminLogin(app, baseUrl, reader, issuedAt)
      const managed = await adminLogin(app, baseUrl, manager, issuedAt)

      const denied = await fetch(`${baseUrl}/api/admin/orgs`, {
        headers: { authorization: `Bearer ${audit.accessToken}` },
      })
      expect(denied.status).toBe(403)
      expect((await denied.json()) as { code?: string }).not.toMatchObject({ code: 'STEP_UP_REQUIRED' })

      // org:read 只能查看，org:manage 也能查看。
      for (const token of [read.accessToken, managed.accessToken]) {
        const listed = await fetch(`${baseUrl}/api/admin/orgs`, {
          headers: { authorization: `Bearer ${token}` },
        })
        expect(listed.status).toBe(200)
        const body = (await listed.json()) as { organizations: OrgNode[] }
        expect(body.organizations.some((org) => org.isRoot)).toBe(true)
      }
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

  it('走到已经自身停用的下级就停，那个节点和它的下级不改写', async () => {
    const issuedAt = 1_700_300_700_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const parent = await createdOrg(baseUrl, session.accessToken, root.id, `t171-stop-${user.loginName}`)
      const held = await createdOrg(baseUrl, session.accessToken, parent.id, `t171-held-${user.loginName}`)
      const underHeld = await createdOrg(baseUrl, session.accessToken, held.id, `t171-under-held-${user.loginName}`)
      const openChild = await createdOrg(baseUrl, session.accessToken, parent.id, `t171-open-child-${user.loginName}`)
      await app.get(PrismaService).organization.update({
        where: { id: held.id },
        data: { enabled: false, disabledReason: 'self' },
      })
      await openWindow(baseUrl, session.accessToken, user.secret, issuedAt)
      const disabled = await postOrg(baseUrl, session.accessToken, `${parent.id}/disable`)
      expect(disabled.status).toBe(200)
      const orgs = await listedOrgs(baseUrl, session.accessToken)
      expect(orgs.find((org) => org.id === parent.id)).toMatchObject({ enabled: false, disabledReason: 'self' })
      expect(orgs.find((org) => org.id === openChild.id)).toMatchObject({ enabled: false, disabledReason: 'cascade' })
      expect(orgs.find((org) => org.id === held.id)).toMatchObject({ enabled: false, disabledReason: 'self' })
      expect(orgs.find((org) => org.id === underHeld.id)).toMatchObject({ enabled: true, disabledReason: null })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('审计写不进去时整枝回滚，组织仍启用', async () => {
    const issuedAt = 1_700_300_800_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const parent = await createdOrg(baseUrl, session.accessToken, root.id, `t171-audit-${user.loginName}`)
      const child = await createdOrg(baseUrl, session.accessToken, parent.id, `t171-audit-leaf-${user.loginName}`)
      await openWindow(baseUrl, session.accessToken, user.secret, issuedAt)
      audit.arm(1)
      const blocked = await postOrg(baseUrl, session.accessToken, `${parent.id}/disable`)
      expect(blocked.status).not.toBe(200)
      const rolled = await listedOrgs(baseUrl, session.accessToken)
      expect(rolled.find((org) => org.id === parent.id)).toMatchObject({ enabled: true, disabledReason: null })
      expect(rolled.find((org) => org.id === child.id)).toMatchObject({ enabled: true, disabledReason: null })
      const later = await postOrg(baseUrl, session.accessToken, `${parent.id}/disable`)
      expect(later.status).toBe(200)
      const after = await listedOrgs(baseUrl, session.accessToken)
      expect(after.find((org) => org.id === parent.id)).toMatchObject({ enabled: false, disabledReason: 'self' })
      expect(after.find((org) => org.id === child.id)).toMatchObject({ enabled: false, disabledReason: 'cascade' })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('重新启用', () => {
  it('父组织仍停用时子组织不能单独启用；启用自身和只因这次级联的下级，自身停用的节点留下', async () => {
    const issuedAt = 1_700_300_900_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const parent = await createdOrg(baseUrl, session.accessToken, root.id, `t171-resume-${user.loginName}`)
      const cascade = await createdOrg(baseUrl, session.accessToken, parent.id, `t171-resume-leaf-${user.loginName}`)
      const own = await createdOrg(baseUrl, session.accessToken, parent.id, `t171-resume-own-${user.loginName}`)
      const underOwn = await createdOrg(baseUrl, session.accessToken, own.id, `t171-resume-under-${user.loginName}`)
      await openWindow(baseUrl, session.accessToken, user.secret, issuedAt)
      const disabledOwn = await postOrg(baseUrl, session.accessToken, `${own.id}/disable`)
      expect(disabledOwn.status).toBe(200)
      const disabled = await postOrg(baseUrl, session.accessToken, `${parent.id}/disable`)
      expect(disabled.status).toBe(200)
      const alone = await postOrg(baseUrl, session.accessToken, `${cascade.id}/enable`)
      expect(alone.status).toBe(409)
      const still = await listedOrgs(baseUrl, session.accessToken)
      expect(still.find((org) => org.id === cascade.id)).toMatchObject({ enabled: false, disabledReason: 'cascade' })
      const enabled = await postOrg(baseUrl, session.accessToken, `${parent.id}/enable`)
      expect(enabled.status).toBe(200)
      const orgs = await listedOrgs(baseUrl, session.accessToken)
      expect(orgs.find((org) => org.id === parent.id)).toMatchObject({ enabled: true, disabledReason: null })
      expect(orgs.find((org) => org.id === cascade.id)).toMatchObject({ enabled: true, disabledReason: null })
      expect(orgs.find((org) => org.id === own.id)).toMatchObject({ enabled: false, disabledReason: 'self' })
      expect(orgs.find((org) => org.id === underOwn.id)).toMatchObject({ enabled: false, disabledReason: 'cascade' })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('审计写不进去时重新启用回滚', async () => {
    const issuedAt = 1_700_301_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const node = await createdOrg(baseUrl, session.accessToken, root.id, `t171-enable-audit-${user.loginName}`)
      await openWindow(baseUrl, session.accessToken, user.secret, issuedAt)
      expect((await postOrg(baseUrl, session.accessToken, `${node.id}/disable`)).status).toBe(200)
      audit.arm(1)
      const blocked = await postOrg(baseUrl, session.accessToken, `${node.id}/enable`)
      expect(blocked.status).not.toBe(200)
      expect((await listedOrgs(baseUrl, session.accessToken)).find((org) => org.id === node.id)).toMatchObject({
        enabled: false,
        disabledReason: 'self',
      })
      expect((await postOrg(baseUrl, session.accessToken, `${node.id}/enable`)).status).toBe(200)
      expect((await listedOrgs(baseUrl, session.accessToken)).find((org) => org.id === node.id)).toMatchObject({
        enabled: true,
        disabledReason: null,
      })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('权限与停用期间的授予', () => {
  it('没有 org:manage 的管理会话停用组织得到 403，且 code 不是 STEP_UP_REQUIRED', async () => {
    const issuedAt = 1_700_301_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const manager = await temporaryAdmin(app, issuedAt)
      const reader = await temporaryAdmin(app, issuedAt, 'secadmin')
      const managed = await adminLogin(app, baseUrl, manager, issuedAt)
      const read = await adminLogin(app, baseUrl, reader, issuedAt)
      const root = await rootOf(baseUrl, managed.accessToken)
      const node = await createdOrg(baseUrl, managed.accessToken, root.id, `t171-reader-${manager.loginName}`)
      await openWindow(baseUrl, read.accessToken, reader.secret, issuedAt)
      const denied = await postOrg(baseUrl, read.accessToken, `${node.id}/disable`)
      expect(denied.status).toBe(403)
      expect((await denied.json()) as { code?: string }).not.toMatchObject({ code: 'STEP_UP_REQUIRED' })
      expect((await listedOrgs(baseUrl, managed.accessToken)).find((org) => org.id === node.id)?.enabled).toBe(true)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('审计管理员不能建立、改名、停用或重新启用组织', async () => {
    const issuedAt = 1_700_301_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const manager = await temporaryAdmin(app, issuedAt)
      const auditor = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const managed = await adminLogin(app, baseUrl, manager, issuedAt)
      const audit = await adminLogin(app, baseUrl, auditor, issuedAt)
      const root = await rootOf(baseUrl, managed.accessToken)
      const node = await createdOrg(baseUrl, managed.accessToken, root.id, `t171-auditor-${manager.loginName}`)
      await openWindow(baseUrl, audit.accessToken, auditor.secret, issuedAt)
      expect((await createOrg(baseUrl, audit.accessToken, root.id, `t171-by-audit-${auditor.loginName}`)).status).toBe(403)
      expect((await renameOrg(baseUrl, audit.accessToken, node.id, `t171-renamed-by-audit-${auditor.loginName}`)).status).toBe(
        403,
      )
      expect((await postOrg(baseUrl, audit.accessToken, `${node.id}/disable`)).status).toBe(403)
      await openWindow(baseUrl, managed.accessToken, manager.secret, issuedAt)
      expect((await postOrg(baseUrl, managed.accessToken, `${node.id}/disable`)).status).toBe(200)
      expect((await postOrg(baseUrl, audit.accessToken, `${node.id}/enable`)).status).toBe(403)
      const still = (await listedOrgs(baseUrl, managed.accessToken)).find((org) => org.id === node.id)
      expect(still).toMatchObject({ displayName: `t171-auditor-${manager.loginName}`, enabled: false, disabledReason: 'self' })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('停用暂停归属上的授予，授予行还在；重新启用后没被解除的授予再次生效', async () => {
    const issuedAt = 1_700_301_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const manager = await temporaryAdmin(app, issuedAt)
      const managed = await adminLogin(app, baseUrl, manager, issuedAt)
      const root = await rootOf(baseUrl, managed.accessToken)
      const node = await createdOrg(baseUrl, managed.accessToken, root.id, `t171-grant-${manager.loginName}`)
      const member = await affiliatedMember(app, node.id)
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: member.loginName, password: member.password, portal: 'business' }),
      })
      expect(login.status).toBe(200)
      const session = (await login.json()) as { accessToken: string }
      const before = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${session.accessToken}` } })
      expect(before.status).toBe(200)
      expect(((await before.json()) as { permissions: string[] }).permissions).toContain('business:enter')
      const grants = await app.get(PrismaService).roleGrant.count({
        where: { affiliation: { userId: member.id, organizationId: node.id } },
      })
      expect(grants).toBe(1)
      await openWindow(baseUrl, managed.accessToken, manager.secret, issuedAt)
      expect((await postOrg(baseUrl, managed.accessToken, `${node.id}/disable`)).status).toBe(200)
      const paused = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${session.accessToken}` } })
      expect(((await paused.json()) as { permissions: string[] }).permissions).not.toContain('business:enter')
      expect(
        await app.get(PrismaService).roleGrant.count({
          where: { affiliation: { userId: member.id, organizationId: node.id } },
        }),
      ).toBe(1)
      expect((await postOrg(baseUrl, managed.accessToken, `${node.id}/enable`)).status).toBe(200)
      const restored = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${session.accessToken}` } })
      expect(((await restored.json()) as { permissions: string[] }).permissions).toContain('business:enter')
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('已有点位的所属组织在停用和更名之后仍是原节点', async () => {
    const issuedAt = 1_700_301_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const node = await createdOrg(baseUrl, session.accessToken, root.id, `t171-point-${user.loginName}`)
      const pointId = randomInt(800_000_000, 900_000_000)
      await app.get(PrismaService).$executeRaw`
        INSERT INTO "EnforcementPoint"
          ("id", "name", "organizationId", "clearance", "categories")
        VALUES
          (${pointId}, ${`t171-point-${user.loginName}`}, ${node.id}, 'routine', ARRAY[]::TEXT[])
      `
      const renamed = await renameOrg(baseUrl, session.accessToken, node.id, `t171-point-renamed-${user.loginName}`)
      expect(renamed.status).toBe(200)
      await openWindow(baseUrl, session.accessToken, user.secret, issuedAt)
      expect((await postOrg(baseUrl, session.accessToken, `${node.id}/disable`)).status).toBe(200)
      const rows = await app.get(PrismaService).$queryRaw<{ organizationId: string }[]>`
        SELECT "organizationId" FROM "EnforcementPoint" WHERE "id" = ${pointId}
      `
      expect(rows[0]?.organizationId).toBe(node.id)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('不同上级可以同名', async () => {
    const issuedAt = 1_700_301_500_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const user = await temporaryAdmin(app, issuedAt)
      const session = await adminLogin(app, baseUrl, user, issuedAt)
      const root = await rootOf(baseUrl, session.accessToken)
      const other = await createdOrg(baseUrl, session.accessToken, root.id, `t171-other-parent-${user.loginName}`)
      const shared = `t171-shared-${user.loginName}`
      const first = await createdOrg(baseUrl, session.accessToken, root.id, shared)
      const second = await createOrg(baseUrl, session.accessToken, other.id, shared)
      expect(second.status).toBe(201)
      const node = (await second.json()) as OrgNode
      expect(node.displayName).toBe(shared)
      expect(node.parentId).toBe(other.id)
      expect(node.id).not.toBe(first.id)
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

async function affiliatedMember(
  app: INestApplication,
  organizationId: string,
): Promise<{ id: string; loginName: string; password: string }> {
  const db = app.get(PrismaService)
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
          organizationId,
          dataScope: 'org',
          grants: {
            create: {
              role: {
                create: {
                  code: `t171g-${loginName}`,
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
