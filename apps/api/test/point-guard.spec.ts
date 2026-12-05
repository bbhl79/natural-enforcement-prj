// 点位守卫（#163）。临时用户只用于这一次创建，不碰种子用户。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { EnforcementPointDtoSchema, NearbyResultSchema } from '@ne/contracts'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createApp } from '../src/bootstrap.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { EnforcementPointRepo } from '../src/enforcement-point/enforcement-point.repo.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const ctx: { app?: INestApplication; baseUrl?: string } = {}
const runId = randomUUID().slice(0, 8)
const PREFIX = `p163-${runId}-`
const PASSWORD = 'Temp-Passw0rd!'

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await new EnforcementPointRepo(ctx.app!.get(PrismaService)).deleteByNamePrefix(PREFIX).catch(() => undefined)
  await ctx.app?.close()
})

type CallerSpec = {
  dataScope?: 'all' | 'org' | 'subtree' | 'self'
  organizationId?: string
  permissions?: readonly string[]
  clearance?: 'routine' | 'restricted' | 'controlled'
}

async function caller(
  spec: CallerSpec = {},
): Promise<{ id: string; loginName: string; scopeId: string; orgId: string; token: string }> {
  const db = ctx.app!.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const passwordHash = await createPasswordHasher().hash(PASSWORD)
  const permissions = spec.permissions ?? ['business:enter', 'point:create', 'point:read']
  const user = await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash,
      mustChangePassword: false,
      affiliations: {
        create: {
          organizationId: spec.organizationId ?? root.id,
          dataScope: spec.dataScope ?? 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t163-${loginName}`,
                  displayName: `临时${loginName}`,
                  preset: false,
                  clearance: spec.clearance ?? 'routine',
                  categories: [],
                  enabled: true,
                  permissions: {
                    create: permissions.map((permissionId) => ({ permissionId })),
                  },
                },
              },
            },
          },
        },
      },
    },
    include: { affiliations: true },
  })
  const affiliation = user.affiliations[0]
  if (!affiliation) throw new Error('临时用户没有归属')
  const login = await fetch(`${ctx.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName, password: PASSWORD, portal: 'business' }),
  })
  expect(login.status).toBe(200)
  const body = (await login.json()) as { accessToken?: string }
  expect(typeof body.accessToken).toBe('string')
  return { id, loginName, scopeId: affiliation.id, orgId: affiliation.organizationId, token: body.accessToken! }
}

async function adminAccessToken(
  baseUrl: string,
  clock: { now(): number; advance(ms: number): void },
): Promise<string> {
  const loginName = process.env.NE_SEED_SYSADMIN_LOGIN
  const password = process.env.NE_SEED_SYSADMIN_PASSWORD
  const secret = process.env.NE_SEED_SYSADMIN_TOTP
  if (!loginName || !password || !secret) throw new Error('缺少种子系统管理员登录环境变量')
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal: 'admin' }),
    })
    expect(login.status).toBe(200)
    const step = (await login.json()) as { stepToken?: string }
    const second = await fetch(`${baseUrl}/auth/login/second-factor`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stepToken: step.stepToken,
        totp: totpCode(Buffer.from(secret, 'utf8'), totpStep(clock.now())),
      }),
    })
    if (second.status === 200) {
      const body = (await second.json()) as { accessToken?: string }
      expect(typeof body.accessToken).toBe('string')
      return body.accessToken!
    }
    clock.advance(30_000)
  }
  throw new Error('管理会话没有建立')
}

describe('创建点位记下当前用户', () => {
  it('没有会话时拒绝；登录后新点位的创建人是当前用户，标记是常规', async () => {
    const name = `${PREFIX}new`
    const body = {
      name,
      lat: 23.13,
      lng: 113.265,
      scopeKind: 'orgAffiliation',
      scopeId: 'not-used',
      orgId: 'not-used',
    }
    const anonymous = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    expect(anonymous.status).toBe(401)

    const user = await caller()
    const rejected = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${user.token}` },
      body: JSON.stringify({ ...body, scopeKind: 'taskforce', scopeId: user.scopeId, orgId: user.orgId }),
    })
    expect(rejected.status).toBe(400)

    const created = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${user.token}` },
      body: JSON.stringify({ ...body, scopeKind: 'orgAffiliation', scopeId: user.scopeId, orgId: user.orgId }),
    })
    expect(created.status).toBe(201)
    const { id } = (await created.json()) as { id: number }

    const got = await fetch(`${ctx.baseUrl}/enforcement-points/${id}`, {
      headers: { authorization: `Bearer ${user.token}` },
    })
    expect(got.status).toBe(200)
    expect(EnforcementPointDtoSchema.parse(await got.json())).toMatchObject({
      id,
      name,
      orgId: user.orgId,
      createdBy: user.id,
      mark: { clearance: 'routine', categories: [] },
      distanceM: null,
    })
  })
})

describe('范围盖不住的点位', () => {
  it('有查看权但范围盖不住时列表为空，单条与不存在相同，审计记下真实原因', async () => {
    const owner = await caller()
    const name = `${PREFIX}narrow`
    const created = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({
        name,
        lat: 23.14,
        lng: 113.27,
        scopeKind: 'orgAffiliation',
        scopeId: owner.scopeId,
        orgId: owner.orgId,
      }),
    })
    expect(created.status).toBe(201)
    const { id } = (await created.json()) as { id: number }

    const db = ctx.app!.get(PrismaService)
    const other = await db.organization.create({
      data: { displayName: `${PREFIX}other`, parentId: owner.orgId, enabled: true },
      select: { id: true },
    })
    const narrow = await caller({ organizationId: other.id, dataScope: 'org' })
    const started = new Date()
    const list = await fetch(
      `${ctx.baseUrl}/enforcement-points/nearby?lat=23.14&lng=113.27&radiusM=5000`,
      { headers: { authorization: `Bearer ${narrow.token}` } },
    )
    expect(list.status).toBe(200)
    const nearby = NearbyResultSchema.parse(await list.json())
    expect(nearby.points.filter((point) => point.id === id)).toEqual([])

    const hidden = await fetch(`${ctx.baseUrl}/enforcement-points/${id}`, {
      headers: { authorization: `Bearer ${narrow.token}` },
    })
    const missing = await fetch(`${ctx.baseUrl}/enforcement-points/999999999`, {
      headers: { authorization: `Bearer ${narrow.token}` },
    })
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual(await missing.json())

    const audits = await db.auditRecord.findMany({
      where: {
        actorLogin: narrow.loginName,
        eventType: 'point.denied',
        occurredAt: { gte: started },
      },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      success: false,
      afterSnapshot: { reason: 'scope', pointId: id },
    })
  })
})

describe('调用者自己的作用域', () => {
  it('种子一线用户得到一条全部范围的组织归属，根组织在可选组织里，权限点按角色分开', async () => {
    const loginName = process.env.NE_SEED_FIELD_LOGIN
    const password = process.env.NE_SEED_FIELD_PASSWORD
    expect(loginName, 'NE_SEED_FIELD_LOGIN').toBeTruthy()
    expect(password, 'NE_SEED_FIELD_PASSWORD').toBeTruthy()
    const login = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal: 'business' }),
    })
    expect(login.status).toBe(200)
    const session = (await login.json()) as { accessToken?: string }
    const scopes = await fetch(`${ctx.baseUrl}/auth/scopes`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    expect(scopes.status).toBe(200)
    const body = (await scopes.json()) as {
      scopes: {
        scopeKind: string
        scopeId: string
        dataScope: string
        roles: { permissions: string[]; clearance: string }[]
        orgs: { orgId: string; displayName: string }[]
      }[]
    }
    expect(body.scopes).toHaveLength(1)
    const scope = body.scopes[0]
    expect(scope?.scopeKind).toBe('orgAffiliation')
    expect(scope?.dataScope).toBe('all')
    expect(scope?.orgs.some((org) => org.displayName === '根组织')).toBe(true)
    expect(scope?.roles.map((role) => role.permissions)).toEqual([
      ['business:enter', 'point:create', 'point:read', 'evidence:create', 'evidence:read'],
    ])
    const db = ctx.app!.get(PrismaService)
    const user = await db.user.findUnique({
      where: { loginName: loginName! },
      include: { affiliations: { include: { grants: { include: { role: true } } } } },
    })
    const affiliation = user?.affiliations[0]
    const role = affiliation?.grants[0]?.role
    expect(scope).toMatchObject({
      scopeId: affiliation?.id,
      roles: [{ id: role?.id, code: role?.code, clearance: 'routine', categories: [] }],
    })
    expect(scope?.orgs).toEqual(
      expect.arrayContaining([{ orgId: affiliation?.organizationId, displayName: '根组织' }]),
    )
  })
})

describe('单条点位的拒绝', () => {
  it('标记盖不住时与不存在相同，审计记下标记；没有查看权时是 403', async () => {
    const owner = await caller({ clearance: 'restricted' })
    const db = ctx.app!.get(PrismaService)
    const created = await db.$queryRaw<{ id: number }[]>`
      INSERT INTO "EnforcementPoint"
        ("name", "location", "organizationId", "createdById", "clearance", "categories")
      VALUES (
        ${`${PREFIX}marked`},
        ST_SetSRID(ST_Point(113.28, 23.15), 4326)::geography,
        ${owner.orgId},
        ${owner.id},
        'restricted',
        ARRAY[]::TEXT[]
      )
      RETURNING id`
    const id = created[0]?.id
    expect(id).toEqual(expect.any(Number))

    const reader = await caller()
    const started = new Date()
    const hidden = await fetch(`${ctx.baseUrl}/enforcement-points/${id}`, {
      headers: { authorization: `Bearer ${reader.token}` },
    })
    const missing = await fetch(`${ctx.baseUrl}/enforcement-points/999999999`, {
      headers: { authorization: `Bearer ${reader.token}` },
    })
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual(await missing.json())
    const audits = await db.auditRecord.findMany({
      where: { actorLogin: reader.loginName, eventType: 'point.denied', occurredAt: { gte: started } },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ success: false, afterSnapshot: { reason: 'mark', pointId: id } })

    const none = await caller({ permissions: ['business:enter'] })
    const forbidden = await fetch(`${ctx.baseUrl}/enforcement-points/${id}`, {
      headers: { authorization: `Bearer ${none.token}` },
    })
    expect(forbidden.status).toBe(403)
    const list = await fetch(
      `${ctx.baseUrl}/enforcement-points/nearby?lat=23.15&lng=113.28&radiusM=5000`,
      { headers: { authorization: `Bearer ${none.token}` } },
    )
    expect(list.status).toBe(403)
  })

  it('仅本人看不见没有创建人的旧点位', async () => {
    const self = await caller({ dataScope: 'self' })
    const db = ctx.app!.get(PrismaService)
    const created = await db.$queryRaw<{ id: number }[]>`
      INSERT INTO "EnforcementPoint"
        ("name", "location", "organizationId", "createdById", "clearance", "categories")
      VALUES (
        ${`${PREFIX}legacy`},
        ST_SetSRID(ST_Point(113.29, 23.16), 4326)::geography,
        ${self.orgId},
        NULL,
        'routine',
        ARRAY[]::TEXT[]
      )
      RETURNING id`
    const id = created[0]?.id
    const hidden = await fetch(`${ctx.baseUrl}/enforcement-points/${id}`, {
      headers: { authorization: `Bearer ${self.token}` },
    })
    const missing = await fetch(`${ctx.baseUrl}/enforcement-points/999999999`, {
      headers: { authorization: `Bearer ${self.token}` },
    })
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual(await missing.json())
  })

  it('停用组织上的点位可以读，不能再写', async () => {
    const owner = await caller()
    const db = ctx.app!.get(PrismaService)
    const paused = await db.organization.create({
      data: { displayName: `${PREFIX}paused`, parentId: owner.orgId, enabled: false },
      select: { id: true },
    })
    const reader = await caller()
    const created = await db.$queryRaw<{ id: number }[]>`
      INSERT INTO "EnforcementPoint"
        ("name", "location", "organizationId", "createdById", "clearance", "categories")
      VALUES (
        ${`${PREFIX}paused`},
        ST_SetSRID(ST_Point(113.3, 23.17), 4326)::geography,
        ${paused.id},
        ${reader.id},
        'routine',
        ARRAY[]::TEXT[]
      )
      RETURNING id`
    const id = created[0]?.id
    const got = await fetch(`${ctx.baseUrl}/enforcement-points/${id}`, {
      headers: { authorization: `Bearer ${reader.token}` },
    })
    expect(got.status).toBe(200)
    const write = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${reader.token}` },
      body: JSON.stringify({
        name: `${PREFIX}paused-new`,
        lat: 23.17,
        lng: 113.3,
        scopeKind: 'orgAffiliation',
        scopeId: reader.scopeId,
        orgId: paused.id,
      }),
    })
    expect(write.status).toBe(403)
    expect(await db.enforcementPoint.count({ where: { name: `${PREFIX}paused-new` } })).toBe(0)
  })
})

describe('点位路由不接受别的凭证', () => {
  it('步骤凭证和管理会话都被拒绝，名义上关掉鉴权也仍然要业务会话', async () => {
    const user = await caller({ permissions: ['business:enter'] })
    const db = ctx.app!.get(PrismaService)
    await db.user.update({ where: { id: user.id }, data: { mustChangePassword: true } })
    const stepped = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: user.loginName, password: PASSWORD, portal: 'business' }),
    })
    expect(stepped.status).toBe(200)
    const step = (await stepped.json()) as { stepToken?: string; accessToken?: string }
    expect(step.accessToken).toBeUndefined()
    const asStep = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${step.stepToken}` },
      body: JSON.stringify({
        name: `${PREFIX}step`,
        lat: 23.18,
        lng: 113.31,
        scopeKind: 'orgAffiliation',
        scopeId: user.scopeId,
        orgId: user.orgId,
      }),
    })
    expect(asStep.status).toBe(401)

    const clock = {
      epoch: Date.now(),
      now() {
        return this.epoch
      },
      advance(ms: number) {
        this.epoch += ms
      },
    }
    const clocked = await createApp({ logger: false, clock })
    try {
      await clocked.listen(0)
      const adminBase = await clocked.getUrl()
      const adminSession = await adminAccessToken(adminBase, clock)
      const asAdmin = await fetch(`${adminBase}/enforcement-points/1`, {
        headers: { authorization: `Bearer ${adminSession}` },
      })
      expect(asAdmin.status).toBe(403)
    } finally {
      await clocked.close()
    }

    const previous = process.env.NE_DISABLE_AUTH
    process.env.NE_DISABLE_AUTH = '1'
    const opened = await createApp({ logger: false })
    try {
      await opened.listen(0)
      const baseUrl = await opened.getUrl()
      const anonymous = await fetch(`${baseUrl}/enforcement-points`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: `${PREFIX}off`,
          lat: 23.19,
          lng: 113.32,
          scopeKind: 'orgAffiliation',
          scopeId: user.scopeId,
          orgId: user.orgId,
        }),
      })
      expect(anonymous.status).toBe(401)
    } finally {
      if (previous === undefined) delete process.env.NE_DISABLE_AUTH
      else process.env.NE_DISABLE_AUTH = previous
      await opened.close()
    }
  })
})
