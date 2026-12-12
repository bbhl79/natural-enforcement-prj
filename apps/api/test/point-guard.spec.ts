// 点位守卫（#163）。临时用户只用于这一次创建，不碰种子用户。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import {
  AssignMarkSchema,
  CreateEnforcementPointSchema,
  EnforcementPointDtoSchema,
  ENFORCEMENT_POINT_ENDPOINTS,
  NearbyResultSchema,
} from '@ne/contracts'
import { createApp } from '../src/bootstrap.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { EnforcementPointRepo } from '../src/enforcement-point/enforcement-point.repo.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { temporaryAdmin, temporaryAdminLogin } from './seed-harness.js'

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
    expect(scope?.orgs.some((org) => org.displayName === '广州市规划和自然资源局')).toBe(true)
    // 规格只要求权限点按角色分开，没有规定顺序；接口按库里的行序返回，这里不比顺序。
    expect(scope?.roles.map((role) => [...role.permissions].sort())).toEqual([
      ['business:enter', 'evidence:create', 'evidence:read', 'point:create', 'point:read'],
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
      expect.arrayContaining([{ orgId: affiliation?.organizationId, displayName: '广州市规划和自然资源局' }]),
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
      // 不用种子三员：多个文件同时用同一个种子账号登录会互相顶掉步骤凭证、撞上同一时间步的动态口令。
      const admin = await temporaryAdmin(clocked.get(PrismaService), clock.now(), 'sysadmin')
      const adminSession = (await temporaryAdminLogin(adminBase, admin, clock.now())).accessToken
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

describe('重名的点位', () => {
  it('另一个组织里已有同名点位时返回现有的 409，响应不带那条点位的 id 和组织', async () => {
    const db = ctx.app!.get(PrismaService)
    const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
    const orgA = await db.organization.create({
      data: { displayName: `${PREFIX}甲`, parentId: root.id, enabled: true },
      select: { id: true },
    })
    const orgB = await db.organization.create({
      data: { displayName: `${PREFIX}乙`, parentId: root.id, enabled: true },
      select: { id: true },
    })
    const ownerA = await caller({ organizationId: orgA.id, dataScope: 'org' })
    const ownerB = await caller({ organizationId: orgB.id, dataScope: 'org' })

    // 名字里不带数字：响应里除了这条消息不该再冒出别的标识，便于逐字段断言。
    const name = `跨组织重名${letters()}`
    const created = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ownerA.token}` },
      body: JSON.stringify({
        name,
        lat: 23.13,
        lng: 113.265,
        scopeKind: 'orgAffiliation',
        scopeId: ownerA.scopeId,
        orgId: orgA.id,
      }),
    })
    expect(created.status).toBe(201)
    const pointId = ((await created.json()) as { id: number }).id

    // 另一个组织建同名点位：返回现有的 409。
    const conflict = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${ownerB.token}` },
      body: JSON.stringify({
        name,
        lat: 23.14,
        lng: 113.27,
        scopeKind: 'orgAffiliation',
        scopeId: ownerB.scopeId,
        orgId: orgB.id,
      }),
    })
    expect(conflict.status).toBe(409)
    const body = (await conflict.json()) as {
      message?: string
      error?: string
      statusCode?: number
      code?: string
      id?: number
      orgId?: string
      organizationId?: string
      createdBy?: string
    }
    expect(body.statusCode).toBe(409)
    expect(body.message).toContain(name)
    // 逐字段断言：响应里没有那条点位的 id，也没有任何组织标识。
    expect(body.id).toBeUndefined()
    expect(body.orgId).toBeUndefined()
    expect(body.organizationId).toBeUndefined()
    expect(body.createdBy).toBeUndefined()
    expect(Object.values(body).filter((value) => typeof value === 'number')).toEqual([409])
    expect(body.message).not.toContain(orgA.id)
    expect(body.message).not.toContain(orgB.id)
    expect(body.message).not.toContain(ownerA.id)
    expect(body.message).not.toContain(ownerB.id)
    expect(body.message).not.toContain(String(pointId))
  })
})

describe('创建人之后不能改', () => {
  it('新记录的创建人是当前用户，之后没有任何接口能改它', async () => {
    const owner = await caller()
    const db = ctx.app!.get(PrismaService)
    const created = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({
        name: `创建人${letters()}`,
        lat: 23.2,
        lng: 113.4,
        scopeKind: 'orgAffiliation',
        scopeId: owner.scopeId,
        orgId: owner.orgId,
      }),
    })
    expect(created.status).toBe(201)
    const { id } = (await created.json()) as { id: number }

    // 点位的写接口只有建与改标记两个，请求体里都没有创建人这个字段。
    expect(
      ENFORCEMENT_POINT_ENDPOINTS.filter((endpoint) => endpoint.method !== 'get').map(
        (endpoint) => `${endpoint.method} ${endpoint.path}`,
      ),
    ).toEqual(['post /enforcement-points', 'post /enforcement-points/:id/mark'])
    expect(Object.keys(CreateEnforcementPointSchema.shape)).not.toContain('createdBy')
    expect(Object.keys(AssignMarkSchema.shape)).not.toContain('createdBy')

    // 改标记：合法请求改不动创建人。
    const marker = await caller({ permissions: ['business:enter', 'point:read', 'mark:assign'] })
    const marked = await fetch(`${ctx.baseUrl}/enforcement-points/${id}/mark`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${marker.token}` },
      body: JSON.stringify({
        scopeKind: 'orgAffiliation',
        scopeId: marker.scopeId,
        mark: { clearance: 'routine', categories: [] },
      }),
    })
    expect(marked.status).toBe(200)

    // 请求体里带创建人字段的改标记请求被契约拒绝，库里也不变。
    const withCreator = await fetch(`${ctx.baseUrl}/enforcement-points/${id}/mark`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${marker.token}` },
      body: JSON.stringify({
        scopeKind: 'orgAffiliation',
        scopeId: marker.scopeId,
        mark: { clearance: 'routine', categories: [] },
        createdBy: 'someone-else',
      }),
    })
    expect(withCreator.status).toBe(400)

    const row = await db.enforcementPoint.findUniqueOrThrow({
      where: { id },
      select: { createdById: true, organizationId: true },
    })
    expect(row.createdById).toBe(owner.id)
    expect(row.organizationId).toBe(owner.orgId)

    const got = await fetch(`${ctx.baseUrl}/enforcement-points/${id}`, {
      headers: { authorization: `Bearer ${owner.token}` },
    })
    expect(got.status).toBe(200)
    expect(EnforcementPointDtoSchema.parse(await got.json())).toMatchObject({
      id,
      createdBy: owner.id,
      orgId: owner.orgId,
    })
  })
})

/** 只用字母的随机后缀：名字里不出现数字，便于断言响应里没有别的标识。 */
function letters(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz'
  let out = ''
  for (let index = 0; index < 6; index += 1) {
    out += alphabet.charAt(randomInt(0, alphabet.length))
  }
  return out
}
