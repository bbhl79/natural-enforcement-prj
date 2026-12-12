// 专班（#178，规格 §13–§17、§21、§22，验收 49）。
// 安全管理员建立专班、改触达名单、编入成员并赋权。专班不改变成员的组织归属。
// 归档和新增触达组织要免问窗口。从名单移除组织、调整成员但不动角色，凭当前管理会话。
import { randomInt, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import {
  EVIDENCE_CONTENT_TYPE,
  ORIGINAL_NAME_HEADER,
  encodeOriginalName,
} from '@ne/contracts'
import { createApp } from '../src/bootstrap.js'
import { CountingAuditFailure } from '../src/auth/audit-failure.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const TEMP_PASSWORD = 'Temp-Admin-Pass1!'
const FIELD_PASSWORD = 'FieldPass1!'

type AdminUser = { id: string; loginName: string; password: string; secret: Uint8Array }
type PlainUser = { id: string; loginName: string; password: string }

const ctx: { app?: INestApplication; baseUrl?: string } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('验收 49：进行中的专班作用域', () => {
  it('GET /auth/scopes 另给出进行中专班，dataScope 为 null，orgs 只含仍启用的触达组织', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryPlain(app, FIELD_PASSWORD)
    const lead = await childOrg(app, `牵头${member.loginName.slice(-6)}`)
    const paused = await childOrg(app, `停用${member.loginName.slice(-6)}`)
    const child = await childOrg(app, `下级${member.loginName.slice(-6)}`, true, lead.id)
    const role = await customRole(app, `t178s-${member.loginName.slice(-6)}`, [
      'business:enter',
      'evidence:create',
      'evidence:read',
    ])

    const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `专班${member.loginName.slice(-6)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [paused.id],
    })
    expect(created.status).toBe(201)
    const taskforce = (await created.json()) as { id: string; status: string }
    expect(taskforce.status).toBe('active')

    const added = await postJson(
      baseUrl,
      `/api/admin/taskforces/${taskforce.id}/members`,
      session.accessToken,
      { userId: member.id },
    )
    expect(added.status).toBe(201)
    const membership = (await added.json()) as { id: string }

    const windowed = await withWindow(app, session.sessionId, nowMs, () =>
      postJson(baseUrl, `/api/admin/taskforces/${taskforce.id}/members/${membership.id}/grants`, session.accessToken, {
        roleCode: role.code,
      }),
    )
    expect(windowed.status).toBe(200)

    await app.get(PrismaService).organization.update({
      where: { id: paused.id },
      data: { enabled: false, disabledReason: 'self' },
    })

    const business = await businessLogin(baseUrl, member)
    expect(business.status).toBe(200)
    const scopes = await fetch(`${baseUrl}/auth/scopes`, {
      headers: { authorization: `Bearer ${business.accessToken}` },
    })
    expect(scopes.status).toBe(200)
    const body = (await scopes.json()) as {
      scopes: Array<{
        scopeKind: string
        scopeId: string
        dataScope: string | null
        roles: Array<{ code: string }>
        orgs: Array<{ orgId: string }>
      }>
    }
    const taskforceScope = body.scopes.find((item) => item.scopeKind === 'taskforce')
    expect(taskforceScope).toMatchObject({
      scopeKind: 'taskforce',
      scopeId: membership.id,
      dataScope: null,
      roles: [{ code: role.code }],
    })
    expect(taskforceScope?.orgs.map((org) => org.orgId)).toEqual([lead.id])
    expect(taskforceScope?.orgs.some((org) => org.orgId === paused.id || org.orgId === child.id)).toBe(false)
    expect(body.scopes.some((item) => item.scopeKind === 'orgAffiliation')).toBe(false)
  })

  it('以专班创建证据时所属组织必须在仍启用的触达名单上，名单外失败方向与范围不符相同', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryPlain(app, FIELD_PASSWORD)
    const lead = await childOrg(app, `证据${member.loginName.slice(-6)}`)
    const outsider = await childOrg(app, `名外${member.loginName.slice(-6)}`)
    const role = await customRole(app, `t178e-${member.loginName.slice(-6)}`, [
      'business:enter',
      'evidence:create',
      'evidence:read',
    ])
    const taskforce = await establish(app, baseUrl, session, nowMs, member, lead, role.code)
    const business = await businessLogin(baseUrl, member)
    expect(business.status).toBe(200)

    const onList = await uploadEvidence(baseUrl, business.accessToken, {
      name: `名单内-${member.loginName}.bin`,
      scopeId: taskforce.membershipId,
      orgId: lead.id,
    })
    expect(onList.status).toBe(201)
    const record = (await onList.json()) as { id: string }
    const stored = await app.get(PrismaService).evidenceRecord.findUniqueOrThrow({
      where: { id: record.id },
      select: { organizationId: true, createdById: true, taskforceMembershipId: true },
    })
    expect(stored).toEqual({
      organizationId: lead.id,
      createdById: member.id,
      taskforceMembershipId: taskforce.membershipId,
    })

    const started = new Date()
    const offList = await uploadEvidence(baseUrl, business.accessToken, {
      name: `名单外-${member.loginName}.bin`,
      scopeId: taskforce.membershipId,
      orgId: outsider.id,
    })
    const missing = await fetch(`${baseUrl}/evidence/${randomUUID()}`, {
      headers: { authorization: `Bearer ${business.accessToken}` },
    })
    const offBody = offList.clone()
    expect(offList.status).toBe(404)
    expect(await offBody.json()).toEqual(await missing.json())
    const error = (await offList.json()) as { code?: string }
    expect(error.code).not.toBe('STEP_UP_REQUIRED')
    const audits = await app.get(PrismaService).auditRecord.findMany({
      where: { actorLogin: member.loginName, eventType: 'evidence.denied', occurredAt: { gte: started } },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ success: false, afterSnapshot: { reason: 'scope' } })
    expect(
      await app.get(PrismaService).evidenceRecord.count({
        where: { originalName: `名单外-${member.loginName}.bin` },
      }),
    ).toBe(0)
  })
})

describe('组织归属与专班成员彼此不动', () => {
  it('加入专班不增加也不取消组织归属；解除归属也不解除专班成员', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryPlain(app)
    const home = await childOrg(app, `归属${member.loginName.slice(-6)}`)
    const lead = await childOrg(app, `专班${member.loginName.slice(-6)}`)
    const affiliation = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: member.id,
      organizationId: home.id,
      dataScope: 'org',
      roleCodes: [],
    })
    expect(affiliation.status).toBe(201)
    const affiliationId = ((await affiliation.json()) as { id: string }).id
    const before = await affiliationIds(app, member.id)

    const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `不动${member.loginName.slice(-6)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [],
    })
    expect(created.status).toBe(201)
    const taskforceId = ((await created.json()) as { id: string }).id
    const added = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
      userId: member.id,
    })
    expect(added.status).toBe(201)
    expect(await affiliationIds(app, member.id)).toEqual(before)

    const removed = await sendJson(baseUrl, 'DELETE', `/api/admin/affiliations/${affiliationId}`, session.accessToken, null)
    expect(removed.status).toBe(200)
    const memberships = await app.get(PrismaService).taskforceMembership.findMany({
      where: { userId: member.id, taskforceId },
      select: { id: true },
    })
    expect(memberships).toHaveLength(1)
  })

  it('以组织归属写下的点位没有专班关联，之后也不补', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryField(app, nowMs, ['business:enter', 'point:create'])
    const home = await childOrg(app, `原组织${member.loginName.slice(-6)}`)
    const lead = await childOrg(app, `后挂${member.loginName.slice(-6)}`)
    const placed = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: member.id,
      organizationId: home.id,
      dataScope: 'org',
      roleCodes: [],
    })
    expect(placed.status).toBe(201)
    const affiliationId = ((await placed.json()) as { id: string }).id
    await app.get(PrismaService).roleGrant.create({
      data: {
        affiliationId,
        roleId: (
          await app.get(PrismaService).role.findFirstOrThrow({
            where: { code: { startsWith: `t178f-${member.loginName}` } },
            select: { id: true },
          })
        ).id,
      },
    })
    const business = await businessLogin(baseUrl, member)
    expect(business.status).toBe(200)
    const created = await postJson(baseUrl, '/enforcement-points', business.accessToken, {
      name: `归属点${member.loginName.slice(-6)}`,
      lat: 23.14,
      lng: 113.27,
      scopeKind: 'orgAffiliation',
      scopeId: affiliationId,
      orgId: home.id,
    })
    expect(created.status).toBe(201)
    const pointId = ((await created.json()) as { id: number }).id

    const taskforce = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `后挂${member.loginName.slice(-6)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [home.id],
    })
    expect(taskforce.status).toBe(201)
    const taskforceId = ((await taskforce.json()) as { id: string }).id
    const joined = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
      userId: member.id,
    })
    expect(joined.status).toBe(201)

    const point = await app.get(PrismaService).$queryRaw<Array<{ taskforceMembershipId: string | null }>>`
      SELECT "taskforceMembershipId" FROM "EnforcementPoint" WHERE id = ${pointId}`
    expect(point[0]?.taskforceMembershipId).toBeNull()
  })
})

describe('一个用户在一个专班上最多一条成员关系', () => {
  it('再次编入被拒绝，已有成员关系保持不动', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryPlain(app)
    const lead = await childOrg(app, `重复${member.loginName.slice(-6)}`)
    const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `重复${member.loginName.slice(-6)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [],
    })
    expect(created.status).toBe(201)
    const taskforceId = ((await created.json()) as { id: string }).id
    const first = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
      userId: member.id,
    })
    expect(first.status).toBe(201)
    const membershipId = ((await first.json()) as { id: string }).id

    const again = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
      userId: member.id,
    })
    expect(again.status).toBe(409)
    const rows = await app.get(PrismaService).taskforceMembership.findMany({
      where: { userId: member.id, taskforceId },
      select: { id: true },
    })
    expect(rows).toEqual([{ id: membershipId }])
  })
})

describe('专班上不能授三员，三员也不能编入', () => {
  it('授三员角色被拒绝，不写授予；持有三员的用户不能加入', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryPlain(app)
    const lead = await childOrg(app, `三员${member.loginName.slice(-6)}`)
    const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `三员${member.loginName.slice(-6)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [],
    })
    expect(created.status).toBe(201)
    const taskforceId = ((await created.json()) as { id: string }).id
    const added = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
      userId: member.id,
    })
    expect(added.status).toBe(201)
    const membershipId = ((await added.json()) as { id: string }).id

    const granted = await withWindow(app, session.sessionId, nowMs, () =>
      postJson(
        baseUrl,
        `/api/admin/taskforces/${taskforceId}/members/${membershipId}/grants`,
        session.accessToken,
        { roleCode: 'sysadmin' },
      ),
    )
    expect(granted.status).toBe(409)
    expect(await grantCodes(app, membershipId)).toEqual([])

    const admin = await temporaryAdmin(app, nowMs, 'auditadmin')
    const blocked = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
      userId: admin.id,
    })
    expect(blocked.status).toBe(409)
    expect(
      await app.get(PrismaService).taskforceMembership.count({ where: { userId: admin.id, taskforceId } }),
    ).toBe(0)
  })

  it('进行中的专班成员挡住授三员，不自动删掉成员；已归档的不挡', async () => {
    const issuedAt = 1_700_500_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      const member = await temporaryPlain(app)
      const lead = await childOrg(app, `挡路${member.loginName.slice(-6)}`)
      const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
        displayName: `挡路${member.loginName.slice(-6)}`,
        leadOrganizationId: lead.id,
        cooperatingOrganizationIds: [],
      })
      expect(created.status).toBe(201)
      const taskforceId = ((await created.json()) as { id: string }).id
      const added = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
        userId: member.id,
      })
      expect(added.status).toBe(201)

      await openWindow(app, session.sessionId, issuedAt)
      const blocked = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: member.id,
        roleCode: 'sysadmin',
      })
      expect(blocked.status).toBe(409)
      const error = (await blocked.json()) as {
        code?: string
        grants?: Array<{ kind: string; loginName: string }>
      }
      expect(error.code).toBe('ADMIN_ROLE_GRANT_BLOCKED')
      // 挡路项指向这一条专班的这一条成员关系，不是「第一条进行中的」。
      expect(error.grants).toEqual([
        {
          kind: 'taskforce',
          loginName: member.loginName,
          taskforceId,
          taskforceName: `挡路${member.loginName.slice(-6)}`,
          membershipId: ((await added.json()) as { id: string }).id,
        },
      ])
      expect(await app.get(PrismaService).taskforceMembership.count({ where: { userId: member.id } })).toBe(1)
      expect(await affiliationIds(app, member.id)).toEqual([])

      const archived = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/archive`, session.accessToken, null)
      expect(archived.status).toBe(200)
      const after = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: member.id,
        roleCode: 'sysadmin',
      })
      expect(after.status).toBe(200)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('归档', () => {
  it('归档后授予立即失效；失去最后一条 business:enter 时只结束业务会话；专班关联保留', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryPlain(app, FIELD_PASSWORD)
    const lead = await childOrg(app, `归档${member.loginName.slice(-6)}`)
    const role = await customRole(app, `t178a-${member.loginName.slice(-6)}`, [
      'business:enter',
      'point:create',
      'point:read',
    ])
    const taskforce = await establish(app, baseUrl, session, nowMs, member, lead, role.code)
    const business = await businessLogin(baseUrl, member)
    expect(business.status).toBe(200)
    const written = await postJson(baseUrl, '/enforcement-points', business.accessToken, {
      name: `归档点${member.loginName.slice(-6)}`,
      lat: 23.15,
      lng: 113.28,
      scopeKind: 'taskforce',
      scopeId: taskforce.membershipId,
      orgId: lead.id,
    })
    expect(written.status).toBe(201)
    const pointId = ((await written.json()) as { id: number }).id

    const archived = await withWindow(app, session.sessionId, nowMs, () =>
      postJson(baseUrl, `/api/admin/taskforces/${taskforce.taskforceId}/archive`, session.accessToken, null),
    )
    expect(archived.status).toBe(200)
    expect((await archived.json()) as { status: string }).toMatchObject({ status: 'archived' })
    const me = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${business.accessToken}` } })
    expect(me.status).toBe(401)
    const ended = await app.get(PrismaService).session.findMany({
      where: { userId: member.id, revokedAt: { not: null } },
      select: { portal: true },
    })
    expect(ended).toEqual([{ portal: 'business' }])
    const point = await app.get(PrismaService).$queryRaw<
      Array<{ organizationId: string; createdById: string | null; taskforceMembershipId: string | null }>
    >`SELECT "organizationId", "createdById", "taskforceMembershipId" FROM "EnforcementPoint" WHERE id = ${pointId}`
    expect(point[0]).toEqual({
      organizationId: lead.id,
      createdById: member.id,
      taskforceMembershipId: taskforce.membershipId,
    })

    const scopes = await businessLogin(baseUrl, member)
    expect(scopes.status).toBe(401)
    const reuse = await postJson(baseUrl, '/enforcement-points', business.accessToken, {
      name: `再选${member.loginName.slice(-6)}`,
      lat: 23.16,
      lng: 113.29,
      scopeKind: 'taskforce',
      scopeId: taskforce.membershipId,
      orgId: lead.id,
    })
    expect(reuse.status).toBe(401)
  })

  it('还有另一条有效 business:enter 时，归档不结束业务会话', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryField(app, nowMs, ['business:enter'])
    const lead = await childOrg(app, `仍在${member.loginName.slice(-6)}`)
    const role = await customRole(app, `t178k-${member.loginName.slice(-6)}`, ['business:enter'])
    const taskforce = await establish(app, baseUrl, session, nowMs, member, lead, role.code)
    const business = await businessLogin(baseUrl, member)
    expect(business.status).toBe(200)

    const archived = await withWindow(app, session.sessionId, nowMs, () =>
      postJson(baseUrl, `/api/admin/taskforces/${taskforce.taskforceId}/archive`, session.accessToken, null),
    )
    expect(archived.status).toBe(200)
    const me = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${business.accessToken}` } })
    expect(me.status).toBe(200)
  })

  it('归档后这个专班不再出现在作用域列表里：用仍然有效的会话断言，不靠 401 推断', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryField(app, nowMs, ['business:enter'])
    const lead = await childOrg(app, `归档作用域${member.loginName.slice(-6)}`)
    const role = await customRole(app, `t178z-${member.loginName.slice(-6)}`, ['business:enter'])
    const taskforce = await establish(app, baseUrl, session, nowMs, member, lead, role.code)
    const business = await businessLogin(baseUrl, member)
    expect(business.status).toBe(200)

    const before = await fetch(`${baseUrl}/auth/scopes`, {
      headers: { authorization: `Bearer ${business.accessToken}` },
    })
    expect(before.status).toBe(200)
    const beforeScopes = (await before.json()) as { scopes: Array<{ scopeKind: string; scopeId: string }> }
    expect(
      beforeScopes.scopes.some(
        (scope) => scope.scopeKind === 'taskforce' && scope.scopeId === taskforce.membershipId,
      ),
    ).toBe(true)

    const archived = await withWindow(app, session.sessionId, nowMs, () =>
      postJson(baseUrl, `/api/admin/taskforces/${taskforce.taskforceId}/archive`, session.accessToken, null),
    )
    expect(archived.status).toBe(200)

    // 归档没有连带结束这条会话（成员还有另一条 business:enter），所以还能问作用域。
    const me = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${business.accessToken}` } })
    expect(me.status).toBe(200)

    const after = await fetch(`${baseUrl}/auth/scopes`, {
      headers: { authorization: `Bearer ${business.accessToken}` },
    })
    expect(after.status).toBe(200)
    const afterScopes = (await after.json()) as { scopes: Array<{ scopeKind: string; scopeId: string }> }
    expect(afterScopes.scopes.some((scope) => scope.scopeKind === 'taskforce')).toBe(false)
    expect(afterScopes.scopes.map((scope) => scope.scopeId)).not.toContain(taskforce.membershipId)
  })

  it('已归档专班不能再打开，也不能再编入成员', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryPlain(app)
    const lead = await childOrg(app, `封存${member.loginName.slice(-6)}`)
    const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `封存${member.loginName.slice(-6)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [],
    })
    expect(created.status).toBe(201)
    const taskforceId = ((await created.json()) as { id: string }).id
    const archived = await withWindow(app, session.sessionId, nowMs, () =>
      postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/archive`, session.accessToken, null),
    )
    expect(archived.status).toBe(200)
    const reopened = await withWindow(app, session.sessionId, nowMs, () =>
      postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/reopen`, session.accessToken, null),
    )
    expect(reopened.status).toBe(404)
    const added = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
      userId: member.id,
    })
    expect(added.status).toBe(409)
    const row = await app.get(PrismaService).taskforce.findUniqueOrThrow({
      where: { id: taskforceId },
      select: { status: true },
    })
    expect(row.status).toBe('archived')
  })
})

describe('触达组织后来停用', () => {
  it('经专班对这个组织只能只读，重新启用后恢复写；同一名单上仍启用的组织仍可写', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryPlain(app, FIELD_PASSWORD)
    const lead = await childOrg(app, `仍写${member.loginName.slice(-6)}`)
    const paused = await childOrg(app, `只读${member.loginName.slice(-6)}`)
    const role = await customRole(app, `t178r-${member.loginName.slice(-6)}`, [
      'business:enter',
      'point:create',
      'point:read',
    ])
    const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `只读${member.loginName.slice(-6)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [paused.id],
    })
    expect(created.status).toBe(201)
    const taskforceId = ((await created.json()) as { id: string }).id
    const added = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
      userId: member.id,
    })
    expect(added.status).toBe(201)
    const membershipId = ((await added.json()) as { id: string }).id
    const granted = await withWindow(app, session.sessionId, nowMs, () =>
      postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members/${membershipId}/grants`, session.accessToken, {
        roleCode: role.code,
      }),
    )
    expect(granted.status).toBe(200)
    const pointId = await insertPoint(app, `已写${member.loginName.slice(-6)}`, paused.id, member.id, membershipId)
    await app.get(PrismaService).organization.update({
      where: { id: paused.id },
      data: { enabled: false, disabledReason: 'self' },
    })
    const business = await businessLogin(baseUrl, member)
    expect(business.status).toBe(200)

    const readable = await fetch(`${baseUrl}/enforcement-points/${pointId}`, {
      headers: { authorization: `Bearer ${business.accessToken}` },
    })
    expect(readable.status).toBe(200)
    const writePaused = await postJson(baseUrl, '/enforcement-points', business.accessToken, {
      name: `停用新${member.loginName.slice(-6)}`,
      lat: 23.17,
      lng: 113.3,
      scopeKind: 'taskforce',
      scopeId: membershipId,
      orgId: paused.id,
    })
    expect(writePaused.status).toBe(403)
    const writeLead = await postJson(baseUrl, '/enforcement-points', business.accessToken, {
      name: `仍写新${member.loginName.slice(-6)}`,
      lat: 23.18,
      lng: 113.31,
      scopeKind: 'taskforce',
      scopeId: membershipId,
      orgId: lead.id,
    })
    expect(writeLead.status).toBe(201)
    const me = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${business.accessToken}` } })
    expect(me.status).toBe(200)

    await app.get(PrismaService).organization.update({
      where: { id: paused.id },
      data: { enabled: true, disabledReason: null },
    })
    const restored = await postJson(baseUrl, '/enforcement-points', business.accessToken, {
      name: `恢复${member.loginName.slice(-6)}`,
      lat: 23.19,
      lng: 113.32,
      scopeKind: 'taskforce',
      scopeId: membershipId,
      orgId: paused.id,
    })
    expect(restored.status).toBe(201)
  })
})

describe('免问窗口', () => {
  it('窗口未开时归档和新增触达组织返回 403 STEP_UP_REQUIRED，状态不变；移除组织不需要窗口', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const lead = await childOrg(app, `窗头${randomInt(0, 1_000_000)}`)
    const keep = await childOrg(app, `窗留${randomInt(0, 1_000_000)}`)
    const extra = await childOrg(app, `窗新${randomInt(0, 1_000_000)}`)
    const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `窗口${lead.displayName.slice(-6)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [keep.id],
    })
    expect(created.status).toBe(201)
    const taskforceId = ((await created.json()) as { id: string }).id
    const before = await reachIds(app, taskforceId)

    const addClosed = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/organizations`, session.accessToken, {
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [keep.id, extra.id],
    })
    expect(addClosed.status).toBe(403)
    expect(((await addClosed.json()) as { code?: string }).code).toBe('STEP_UP_REQUIRED')
    expect(await reachIds(app, taskforceId)).toEqual(before)

    const archiveClosed = await postJson(
      baseUrl,
      `/api/admin/taskforces/${taskforceId}/archive`,
      session.accessToken,
      null,
    )
    expect(archiveClosed.status).toBe(403)
    expect(((await archiveClosed.json()) as { code?: string }).code).toBe('STEP_UP_REQUIRED')
    expect(
      (
        await app.get(PrismaService).taskforce.findUniqueOrThrow({
          where: { id: taskforceId },
          select: { status: true },
        })
      ).status,
    ).toBe('active')

    const removed = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/organizations`, session.accessToken, {
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [],
    })
    expect(removed.status).toBe(200)
    expect(await reachIds(app, taskforceId)).toEqual([lead.id])

    const swapped = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/organizations`, session.accessToken, {
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [],
    })
    expect(swapped.status).toBe(200)
  })

  it('名单保留已停用的组织可以提交；新增停用组织被 409 拒（规格 §13 只约束新加入）', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const lead = await childOrg(app, `留头${randomInt(0, 1_000_000)}`)
    const paused = await childOrg(app, `留停${randomInt(0, 1_000_000)}`)
    const newcomer = await childOrg(app, `留新${randomInt(0, 1_000_000)}`)
    const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `保留${lead.displayName.slice(-6)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [paused.id],
    })
    expect(created.status).toBe(201)
    const taskforceId = ((await created.json()) as { id: string }).id

    // 名单上的组织随后被停用：原样重提名单不算「新加入」，允许保留。
    await app.get(PrismaService).organization.update({
      where: { id: paused.id },
      data: { enabled: false, disabledReason: 'self' },
    })
    const kept = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/organizations`, session.accessToken, {
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [paused.id],
    })
    expect(kept.status).toBe(200)
    expect(await reachIds(app, taskforceId)).toEqual([lead.id, paused.id])

    // 把另一个停用组织新换进名单：它是「新加入」，必须启用 → 409 且名单不变。
    await app.get(PrismaService).organization.update({
      where: { id: newcomer.id },
      data: { enabled: false, disabledReason: 'self' },
    })
    const rejected = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/organizations`, session.accessToken, {
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [paused.id, newcomer.id],
    })
    expect(rejected.status).toBe(409)
    expect(await reachIds(app, taskforceId)).toEqual([lead.id, paused.id])
  })

  it('换成已在名单上的牵头不需要窗口；换进新组织即使同时移除也需要', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const lead = await childOrg(app, `换头${randomInt(0, 1_000_000)}`)
    const other = await childOrg(app, `换协${randomInt(0, 1_000_000)}`)
    const fresh = await childOrg(app, `换新${randomInt(0, 1_000_000)}`)
    const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
      displayName: `换头${lead.displayName.slice(-8)}`,
      leadOrganizationId: lead.id,
      cooperatingOrganizationIds: [other.id],
    })
    expect(created.status).toBe(201)
    const taskforceId = ((await created.json()) as { id: string }).id

    const swapExisting = await postJson(
      baseUrl,
      `/api/admin/taskforces/${taskforceId}/organizations`,
      session.accessToken,
      { leadOrganizationId: other.id, cooperatingOrganizationIds: [lead.id] },
    )
    expect(swapExisting.status).toBe(200)
    expect(await reachIds(app, taskforceId)).toEqual([other.id, lead.id])

    const swapNew = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/organizations`, session.accessToken, {
      leadOrganizationId: fresh.id,
      cooperatingOrganizationIds: [],
    })
    expect(swapNew.status).toBe(403)
    expect(((await swapNew.json()) as { code?: string }).code).toBe('STEP_UP_REQUIRED')
    expect(await reachIds(app, taskforceId)).toEqual([other.id, lead.id])
  })
})

describe('自定义角色停用', () => {
  it('进行中专班上的授予挡住停用，不删授予；已归档的不挡', async () => {
    const issuedAt = 1_700_500_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      const member = await temporaryPlain(app)
      const lead = await childOrg(app, `停角${member.loginName.slice(-6)}`)
      const role = await customRole(app, `t178d-${member.loginName.slice(-6)}`, ['point:read'])
      const taskforce = await establish(app, baseUrl, session, issuedAt, member, lead, role.code)

      await openWindow(app, session.sessionId, issuedAt)
      const blocked = await postJson(baseUrl, `/api/admin/roles/${role.code}/disable`, session.accessToken, null)
      expect(blocked.status).toBe(409)
      const error = (await blocked.json()) as { grants?: Array<{ kind: string; loginName: string }> }
      expect(error.grants).toEqual([
        {
          kind: 'taskforce',
          loginName: member.loginName,
          taskforceId: taskforce.taskforceId,
          taskforceName: `专班${member.loginName.slice(-6)}`,
          membershipId: taskforce.membershipId,
        },
      ])
      expect(
        (
          await app.get(PrismaService).role.findUniqueOrThrow({ where: { code: role.code }, select: { enabled: true } })
        ).enabled,
      ).toBe(true)
      expect(await grantCodes(app, taskforce.membershipId)).toEqual([role.code])

      const archived = await postJson(
        baseUrl,
        `/api/admin/taskforces/${taskforce.taskforceId}/archive`,
        session.accessToken,
        null,
      )
      expect(archived.status).toBe(200)
      const disabled = await postJson(baseUrl, `/api/admin/roles/${role.code}/disable`, session.accessToken, null)
      expect(disabled.status).toBe(200)
      expect(await grantCodes(app, taskforce.membershipId)).toEqual([role.code])
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('审计写不进去则变更回滚', () => {
  it('建立专班的审计失败时不留下专班', async () => {
    const issuedAt = 1_700_500_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      const lead = await childOrg(app, `回滚${randomInt(0, 1_000_000)}`)
      const name = `回滚${lead.displayName}`
      audit.arm(1)
      const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
        displayName: name,
        leadOrganizationId: lead.id,
        cooperatingOrganizationIds: [],
      })
      expect(created.status).toBeGreaterThanOrEqual(500)
      expect(await app.get(PrismaService).taskforce.count({ where: { displayName: name } })).toBe(0)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('验收不写死种子号码', () => {
  it('专班实现不把种子手机号写进源码', () => {
    const files = [
      new URL('../src/taskforce/taskforce.service.ts', import.meta.url),
      new URL('../src/taskforce/taskforce.controller.ts', import.meta.url),
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    // 不复制种子手机号字面量（那会让本文件成为第二个事实源，并与 auth-distribution
    // 离线门禁冲突；容器里也读不到 devenv/lib/stack.sh）。改为更强的断言：专班实现
    // 不得写死任何大陆手机号。
    expect(source, '专班实现不应写死任何大陆手机号').not.toMatch(/1[3-9]\d{9}/)
  })
})

describe('移除成员', () => {
  it('还有点位或证据挂着这条成员关系时返回 409，成员关系、授予和关联都还在；没有记录之后可以移除', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const member = await temporaryPlain(app, FIELD_PASSWORD)
    const lead = await childOrg(app, `移除${member.loginName.slice(-6)}`)
    const role = await customRole(app, `t178r-${member.loginName.slice(-6)}`, ['business:enter', 'evidence:create'])
    const { taskforceId, membershipId } = await establish(app, baseUrl, session, nowMs, member, lead, role.code)
    const db = app.get(PrismaService)
    const remove = (): Promise<Response> =>
      sendJson(
        baseUrl,
        'DELETE',
        `/api/admin/taskforces/${taskforceId}/members/${membershipId}`,
        session.accessToken,
        null,
      )

    const business = await businessLogin(baseUrl, member)
    expect(business.status).toBe(200)
    const uploaded = await uploadEvidence(baseUrl, business.accessToken, {
      name: `移除-${member.loginName}.bin`,
      scopeId: membershipId,
      orgId: lead.id,
    })
    expect(uploaded.status).toBe(201)
    const evidenceId = ((await uploaded.json()) as { id: string }).id

    const blockedByEvidence = await remove()
    expect(blockedByEvidence.status).toBe(409)
    const error = (await blockedByEvidence.json()) as { message?: string | string[]; code?: string }
    expect(String(error.message)).toMatch(/点位|证据/)
    expect(await db.taskforceMembership.count({ where: { id: membershipId } })).toBe(1)
    expect(await grantCodes(app, membershipId)).toEqual([role.code])
    const keptEvidence = await db.evidenceRecord.findUniqueOrThrow({
      where: { id: evidenceId },
      select: { taskforceMembershipId: true },
    })
    expect(keptEvidence.taskforceMembershipId).toBe(membershipId)

    await db.evidenceRecord.delete({ where: { id: evidenceId } })
    const pointId = await insertPoint(app, `移除-${member.loginName}`, lead.id, member.id, membershipId)
    const blockedByPoint = await remove()
    expect(blockedByPoint.status).toBe(409)
    expect(await db.taskforceMembership.count({ where: { id: membershipId } })).toBe(1)
    expect(await grantCodes(app, membershipId)).toEqual([role.code])

    await db.$executeRaw`DELETE FROM "EnforcementPoint" WHERE id = ${pointId}`
    const removed = await remove()
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual({ id: membershipId, removed: true })
    expect(await db.taskforceMembership.count({ where: { id: membershipId } })).toBe(0)
    expect(await grantCodes(app, membershipId)).toEqual([])
  })
})

async function establish(
  app: INestApplication,
  baseUrl: string,
  session: { accessToken: string; sessionId: string },
  nowMs: number,
  member: PlainUser,
  lead: { id: string },
  roleCode: string,
): Promise<{ taskforceId: string; membershipId: string }> {
  const created = await postJson(baseUrl, '/api/admin/taskforces', session.accessToken, {
    displayName: `专班${member.loginName.slice(-6)}`,
    leadOrganizationId: lead.id,
    cooperatingOrganizationIds: [],
  })
  expect(created.status).toBe(201)
  const taskforceId = ((await created.json()) as { id: string }).id
  const added = await postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members`, session.accessToken, {
    userId: member.id,
  })
  expect(added.status).toBe(201)
  const membershipId = ((await added.json()) as { id: string }).id
  const granted = await withWindow(app, session.sessionId, nowMs, () =>
    postJson(baseUrl, `/api/admin/taskforces/${taskforceId}/members/${membershipId}/grants`, session.accessToken, {
      roleCode,
    }),
  )
  expect(granted.status).toBe(200)
  return { taskforceId, membershipId }
}

function uploadEvidence(
  baseUrl: string,
  accessToken: string,
  input: { name: string; scopeId: string; orgId: string },
): Promise<Response> {
  return fetch(`${baseUrl}/evidence`, {
    method: 'POST',
    headers: {
      'content-type': EVIDENCE_CONTENT_TYPE,
      [ORIGINAL_NAME_HEADER]: encodeOriginalName(input.name),
      'x-scope-kind': 'taskforce',
      'x-scope-id': input.scopeId,
      'x-org-id': input.orgId,
      authorization: `Bearer ${accessToken}`,
    },
    body: new Uint8Array([1, 2, 3]),
  })
}

async function withWindow(
  app: INestApplication,
  sessionId: string,
  nowMs: number,
  send: () => Promise<Response>,
): Promise<Response> {
  await openWindow(app, sessionId, nowMs)
  try {
    return await send()
  } finally {
    await app.get(PrismaService).session.update({ where: { id: sessionId }, data: { stepUpExpiresAt: null } })
  }
}

async function openWindow(app: INestApplication, sessionId: string, nowMs: number): Promise<void> {
  await app.get(PrismaService).session.update({
    where: { id: sessionId },
    data: { stepUpExpiresAt: new Date(nowMs + 5 * 60 * 1000) },
  })
}

async function affiliationIds(app: INestApplication, userId: string): Promise<string[]> {
  const rows = await app.get(PrismaService).organizationAffiliation.findMany({
    where: { userId },
    select: { id: true },
    orderBy: { id: 'asc' },
  })
  return rows.map((row) => row.id)
}

async function grantCodes(app: INestApplication, membershipId: string): Promise<string[]> {
  const rows = await app.get(PrismaService).taskforceGrant.findMany({
    where: { membershipId },
    include: { role: { select: { code: true } } },
    orderBy: { id: 'asc' },
  })
  return rows.map((row) => row.role.code)
}

async function reachIds(app: INestApplication, taskforceId: string): Promise<string[]> {
  const rows = await app.get(PrismaService).taskforceOrganization.findMany({
    where: { taskforceId },
    orderBy: [{ lead: 'desc' }, { organizationId: 'asc' }],
    select: { organizationId: true },
  })
  return rows.map((row) => row.organizationId)
}

function postJson(baseUrl: string, path: string, accessToken: string, body: unknown): Promise<Response> {
  return sendJson(baseUrl, 'POST', path, accessToken, body)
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
      ...(body === null ? {} : { 'content-type': 'application/json' }),
      authorization: `Bearer ${accessToken}`,
    },
    ...(body === null ? {} : { body: JSON.stringify(body) }),
  })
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

async function adminLogin(
  app: INestApplication,
  baseUrl: string,
  user: AdminUser,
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
): Promise<AdminUser> {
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

async function temporaryPlain(app: INestApplication, password = TEMP_PASSWORD): Promise<PlainUser> {
  const db = app.get(PrismaService)
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(password),
      mustChangePassword: false,
      passwordChangedAt: new Date(),
      passwordMeetsAdminTier: false,
    },
  })
  return { id, loginName, password }
}

async function temporaryField(
  app: INestApplication,
  nowMs: number,
  permissions: string[],
): Promise<PlainUser> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `一线${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(FIELD_PASSWORD),
      mustChangePassword: false,
      passwordChangedAt: new Date(nowMs),
      passwordMeetsAdminTier: false,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'org',
          grants: {
            create: {
              role: {
                create: {
                  code: `t178f-${loginName}`,
                  displayName: `一线${loginName}`,
                  preset: false,
                  clearance: 'routine',
                  categories: [],
                  enabled: true,
                  permissions: { create: permissions.map((permissionId) => ({ permissionId })) },
                },
              },
            },
          },
        },
      },
    },
  })
  return { id, loginName, password: FIELD_PASSWORD }
}

async function childOrg(
  app: INestApplication,
  displayName: string,
  enabled = true,
  parentId?: string,
): Promise<{ id: string; displayName: string }> {
  const db = app.get(PrismaService)
  const parent =
    parentId ?? (await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })).id
  return db.organization.create({
    data: { displayName, parentId: parent, enabled, ...(enabled ? {} : { disabledReason: 'self' }) },
    select: { id: true, displayName: true },
  })
}

async function customRole(
  app: INestApplication,
  code: string,
  permissions: string[],
): Promise<{ id: string; code: string }> {
  return app.get(PrismaService).role.create({
    data: {
      code,
      displayName: code,
      preset: false,
      clearance: 'routine',
      categories: [],
      enabled: true,
      permissions: { create: permissions.map((permissionId) => ({ permissionId })) },
    },
    select: { id: true, code: true },
  })
}

async function insertPoint(
  app: INestApplication,
  name: string,
  organizationId: string,
  createdById: string,
  taskforceMembershipId: string | null,
): Promise<number> {
  const rows = await app.get(PrismaService).$queryRaw<{ id: number }[]>`
    INSERT INTO "EnforcementPoint"
      ("name", "location", "organizationId", "createdById", "clearance", "categories", "taskforceMembershipId")
    VALUES (
      ${name},
      ST_SetSRID(ST_Point(113.27, 23.14), 4326)::geography,
      ${organizationId},
      ${createdById},
      'routine',
      ARRAY[]::TEXT[],
      ${taskforceMembershipId}
    )
    RETURNING id`
  const id = rows[0]?.id
  if (id === undefined) throw new Error('点位没有写上')
  return id
}
