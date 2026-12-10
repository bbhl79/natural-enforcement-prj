// 改标记（#177，规格 §14、§15）。临时用户只用于这一次改标记，不碰种子用户。
// 审计按本测试的前缀和时间窗过滤，不清空共享审计表。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import {
  EVIDENCE_CONTENT_TYPE,
  EVIDENCE_ROUTES,
  ENFORCEMENT_POINT_ROUTES,
  encodeOriginalName,
  ORIGINAL_NAME_HEADER,
  type SecurityMark,
} from '@ne/contracts'
import { CountingAuditFailure } from '../src/auth/audit-failure.js'
import { createApp } from '../src/bootstrap.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const audit = new CountingAuditFailure(0)
const ctx: { app?: INestApplication; baseUrl?: string } = {}
const runId = randomUUID().slice(0, 8)
const PREFIX = `p177-${runId}-`
const PASSWORD = 'Temp-Passw0rd!'
const ROUTINE: SecurityMark = { clearance: 'routine', categories: [] }
const RESTRICTED: SecurityMark = { clearance: 'restricted', categories: ['clue'] }
const CONTROLLED: SecurityMark = { clearance: 'controlled', categories: ['parcel'] }

type CallerSpec = {
  dataScope?: 'all' | 'org' | 'subtree' | 'self'
  organizationId?: string
  permissions?: readonly string[]
  clearance?: SecurityMark['clearance']
  categories?: readonly SecurityMark['categories'][number][]
  /** 同一条归属上的多个角色。 */
  roles?: readonly {
    permissions: readonly string[]
    clearance?: SecurityMark['clearance']
    categories?: readonly SecurityMark['categories'][number][]
  }[]
}

type Caller = { id: string; loginName: string; scopeId: string; orgId: string; token: string }

beforeAll(async () => {
  ctx.app = await createApp({ logger: false, auditFailure: audit })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  const db = ctx.app?.get(PrismaService)
  if (db) {
    await db.evidenceRecord
      .deleteMany({ where: { originalName: { startsWith: PREFIX } } })
      .catch(() => undefined)
    await db.$executeRaw`DELETE FROM "EnforcementPoint" WHERE starts_with(name, ${PREFIX})`.catch(() => undefined)
  }
  await ctx.app?.close()
})

async function caller(spec: CallerSpec = {}): Promise<Caller> {
  const db = ctx.app!.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  let loginName = ''
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const candidate = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
    const taken = await db.user.findUnique({ where: { loginName: candidate }, select: { id: true } })
    if (!taken) {
      loginName = candidate
      break
    }
  }
  if (!loginName) throw new Error('临时登录名没有空位')
  const id = randomUUID()
  const passwordHash = await createPasswordHasher().hash(PASSWORD)
  const permissions = spec.permissions ?? [
    'business:enter',
    'point:create',
    'point:read',
    'evidence:create',
    'evidence:read',
    'mark:assign',
  ]
  const roles = spec.roles ?? [
    {
      permissions,
      clearance: spec.clearance ?? 'controlled',
      categories: [...(spec.categories ?? ['informant', 'clue', 'parcel'])],
    },
  ]
  const user = await db.user.create({
    data: {
      id,
      loginName,
      displayName: `${PREFIX}${loginName}`,
      enabled: true,
      passwordHash,
      mustChangePassword: false,
      affiliations: {
        create: {
          organizationId: spec.organizationId ?? root.id,
          dataScope: spec.dataScope ?? 'all',
          grants: {
            create: roles.map((role, index) => ({
              role: {
                create: {
                  code: `t177-${loginName}-${index}`,
                  displayName: `${PREFIX}${loginName}-${index}`,
                  preset: false,
                  clearance: role.clearance ?? 'controlled',
                  categories: [...(role.categories ?? spec.categories ?? ['informant', 'clue', 'parcel'])],
                  enabled: true,
                  permissions: { create: role.permissions.map((permissionId) => ({ permissionId })) },
                },
              },
            })),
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
  if (login.status !== 200) {
    throw new Error(`临时用户登录失败 ${login.status}：${await login.text()}`)
  }
  expect(login.status).toBe(200)
  const body = (await login.json()) as { accessToken?: string }
  expect(typeof body.accessToken).toBe('string')
  return { id, loginName, scopeId: affiliation.id, orgId: affiliation.organizationId, token: body.accessToken! }
}

async function createPoint(
  user: Caller,
  name: string,
  mark?: SecurityMark,
  orgId = user.orgId,
): Promise<{ status: number; id?: number; body: unknown }> {
  const response = await fetch(`${ctx.baseUrl}${ENFORCEMENT_POINT_ROUTES.base}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${user.token}` },
    body: JSON.stringify({
      name,
      lat: 23.13,
      lng: 113.265,
      scopeKind: 'orgAffiliation',
      scopeId: user.scopeId,
      orgId,
      ...(mark ? { mark } : {}),
    }),
  })
  const body = (await response.json()) as { id?: number }
  return { status: response.status, id: body.id, body }
}

async function assignPoint(user: Caller, id: number, mark: SecurityMark, scope = user): Promise<Response> {
  return fetch(`${ctx.baseUrl}/enforcement-points/${id}/mark`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ scopeKind: 'orgAffiliation', scopeId: scope.scopeId, mark }),
  })
}

async function pointMark(id: number): Promise<SecurityMark | null> {
  const rows = await ctx.app!.get(PrismaService).$queryRaw<{ clearance: string; categories: string[] }[]>`
    SELECT clearance, categories FROM "EnforcementPoint" WHERE id = ${id}`
  const row = rows[0]
  if (!row) return null
  return { clearance: row.clearance as SecurityMark['clearance'], categories: row.categories as SecurityMark['categories'] }
}

async function createEvidence(
  user: Caller,
  name: string,
  mark?: SecurityMark,
  orgId = user.orgId,
): Promise<{ status: number; id?: string }> {
  const response = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}`, {
    method: 'POST',
    headers: {
      'content-type': EVIDENCE_CONTENT_TYPE,
      [ORIGINAL_NAME_HEADER]: encodeOriginalName(name),
      'x-scope-kind': 'orgAffiliation',
      'x-scope-id': user.scopeId,
      'x-org-id': orgId,
      ...(mark ? { 'x-mark': JSON.stringify(mark) } : {}),
      authorization: `Bearer ${user.token}`,
    },
    body: new Uint8Array([1, 2, 3]),
  })
  const body = (await response.json().catch(() => ({}))) as { id?: string }
  return { status: response.status, id: body.id }
}

async function assignEvidence(user: Caller, id: string, mark: SecurityMark): Promise<Response> {
  return fetch(`${ctx.baseUrl}/evidence/${id}/mark`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${user.token}` },
    body: JSON.stringify({ scopeKind: 'orgAffiliation', scopeId: user.scopeId, mark }),
  })
}

async function evidenceMark(id: string): Promise<SecurityMark | null> {
  const row = await ctx.app!.get(PrismaService).evidenceRecord.findUnique({
    where: { id },
    select: { clearance: true, categories: true },
  })
  if (!row) return null
  return { clearance: row.clearance as SecurityMark['clearance'], categories: row.categories as SecurityMark['categories'] }
}

async function missingShape(token: string, path: string): Promise<unknown> {
  const response = await fetch(`${ctx.baseUrl}${path}`, { headers: { authorization: `Bearer ${token}` } })
  expect(response.status).toBe(404)
  return response.json()
}

describe('改点位标记', () => {
  it('许可盖不住新标记或原标记时与记录不存在相同，审计记下标记', async () => {
    const holder = await caller()
    const created = await createPoint(holder, `${PREFIX}raise`)
    expect(created.status).toBe(201)
    const id = created.id!

    const narrow = await caller({ clearance: 'routine', categories: [] })
    const started = new Date()
    const raised = await assignPoint(narrow, id, RESTRICTED)
    const missing = await missingShape(narrow.token, '/enforcement-points/2147483646')
    expect(raised.status).toBe(404)
    expect(await raised.json()).toEqual(missing)
    expect(await pointMark(id)).toEqual(ROUTINE)

    const lowered = await assignPoint(holder, id, CONTROLLED)
    expect(lowered.status).toBe(200)
    expect(await lowered.json()).toMatchObject({ id, mark: CONTROLLED })
    expect(await pointMark(id)).toEqual(CONTROLLED)

    const cannotSeeOld = await assignPoint(narrow, id, ROUTINE)
    expect(cannotSeeOld.status).toBe(404)
    expect(await cannotSeeOld.json()).toEqual(missing)
    expect(await pointMark(id)).toEqual(CONTROLLED)

    const audits = await ctx.app!.get(PrismaService).auditRecord.findMany({
      where: { actorLogin: narrow.loginName, eventType: 'point.denied', occurredAt: { gte: started } },
    })
    expect(audits.map((row) => row.afterSnapshot)).toEqual(
      expect.arrayContaining([expect.objectContaining({ reason: 'mark', pointId: id })]),
    )
  })

  it('没有 mark:assign 时改标记是 403，标记不变', async () => {
    const holder = await caller()
    const created = await createPoint(holder, `${PREFIX}forbid`)
    const id = created.id!
    const reader = await caller({
      permissions: ['business:enter', 'point:read'],
      clearance: 'controlled',
      categories: ['informant', 'clue', 'parcel'],
    })
    const forbidden = await assignPoint(reader, id, RESTRICTED)
    expect(forbidden.status).toBe(403)
    expect(await pointMark(id)).toEqual(ROUTINE)
  })

  it('改标记：mark:assign 与盖住原标记的许可分在两个角色上时，与记录不存在相同', async () => {
    const holder = await caller()
    const created = await createPoint(holder, `${PREFIX}split-assign`, RESTRICTED)
    const id = created.id!
    const split = await caller({
      roles: [
        { permissions: ['business:enter', 'point:read', 'mark:assign'], clearance: 'routine', categories: [] },
        { permissions: ['business:enter', 'point:read'], clearance: 'controlled' },
      ],
    })
    const hidden = await assignPoint(split, id, ROUTINE)
    const missing = await missingShape(split.token, '/enforcement-points/2147483646')
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual(missing)
    expect(await pointMark(id)).toEqual(RESTRICTED)
  })

  it('被停用组织上的点位不能改标记，重新启用后可以，记录仍可读', async () => {
    const holder = await caller()
    const db = ctx.app!.get(PrismaService)
    const paused = await db.organization.create({
      data: { displayName: `${PREFIX}paused`, parentId: holder.orgId, enabled: false },
      select: { id: true },
    })
    const created = await db.$queryRaw<{ id: number }[]>`
      INSERT INTO "EnforcementPoint"
        ("name", "location", "organizationId", "createdById", "clearance", "categories")
      VALUES (
        ${`${PREFIX}paused`},
        ST_SetSRID(ST_Point(113.27, 23.14), 4326)::geography,
        ${paused.id},
        ${holder.id},
        'routine',
        ARRAY[]::TEXT[]
      )
      RETURNING id`
    const id = created[0]!.id
    const readable = await fetch(`${ctx.baseUrl}/enforcement-points/${id}`, {
      headers: { authorization: `Bearer ${holder.token}` },
    })
    expect(readable.status).toBe(200)
    const blocked = await assignPoint(holder, id, RESTRICTED)
    const missing = await missingShape(holder.token, '/enforcement-points/2147483646')
    expect(blocked.status).toBe(404)
    expect(await blocked.json()).toEqual(missing)
    expect(await pointMark(id)).toEqual(ROUTINE)

    await db.organization.update({ where: { id: paused.id }, data: { enabled: true } })
    const reopened = await assignPoint(holder, id, RESTRICTED)
    expect(reopened.status).toBe(200)
    expect(await pointMark(id)).toEqual(RESTRICTED)
  })

  it('标记变更的审计带前后标记；审计写不进去时标记不变', async () => {
    const holder = await caller()
    const created = await createPoint(holder, `${PREFIX}audit`)
    const id = created.id!
    const started = new Date()
    audit.arm(1)
    const failed = await assignPoint(holder, id, RESTRICTED)
    expect(failed.status).toBeGreaterThanOrEqual(500)
    expect(await pointMark(id)).toEqual(ROUTINE)
    const none = await ctx.app!.get(PrismaService).auditRecord.findMany({
      where: {
        actorLogin: holder.loginName,
        eventType: 'point.mark-assigned',
        occurredAt: { gte: started },
      },
    })
    expect(none).toHaveLength(0)

    const changed = await assignPoint(holder, id, RESTRICTED)
    expect(changed.status).toBe(200)
    const audits = await ctx.app!.get(PrismaService).auditRecord.findMany({
      where: {
        actorLogin: holder.loginName,
        eventType: 'point.mark-assigned',
        occurredAt: { gte: started },
      },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      success: true,
      beforeSnapshot: { mark: ROUTINE },
      afterSnapshot: { mark: RESTRICTED, pointId: id },
    })
  })

  it('范围盖不住时与记录不存在相同', async () => {
    const holder = await caller()
    const created = await createPoint(holder, `${PREFIX}scope`)
    const db = ctx.app!.get(PrismaService)
    const other = await db.organization.create({
      data: { displayName: `${PREFIX}other`, parentId: holder.orgId, enabled: true },
      select: { id: true },
    })
    const narrow = await caller({
      organizationId: other.id,
      dataScope: 'org',
      clearance: 'controlled',
      categories: ['informant', 'clue', 'parcel'],
    })
    const started = new Date()
    const hidden = await assignPoint(narrow, created.id!, RESTRICTED)
    const missing = await missingShape(narrow.token, '/enforcement-points/2147483646')
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual(missing)
    expect(await pointMark(created.id!)).toEqual(ROUTINE)
    const audits = await db.auditRecord.findMany({
      where: { actorLogin: narrow.loginName, eventType: 'point.denied', occurredAt: { gte: started } },
    })
    expect(audits[0]).toMatchObject({ afterSnapshot: { reason: 'scope', pointId: created.id } })
  })
})

describe('新建非常规标记', () => {
  it('不写或写常规标记不要求 mark:assign；没有这个权限或许可盖不住时不落库', async () => {
    const plain = await caller({
      permissions: ['business:enter', 'point:create', 'point:read', 'evidence:create', 'evidence:read'],
      clearance: 'controlled',
      categories: ['informant', 'clue', 'parcel'],
    })
    const omitted = await createPoint(plain, `${PREFIX}omit`)
    expect(omitted.status).toBe(201)
    expect(await pointMark(omitted.id!)).toEqual(ROUTINE)
    const routine = await createPoint(plain, `${PREFIX}routine`, ROUTINE)
    expect(routine.status).toBe(201)

    const db = ctx.app!.get(PrismaService)
    const rejected = await createPoint(plain, `${PREFIX}high`, RESTRICTED)
    expect(rejected.status).toBe(403)
    expect(await db.enforcementPoint.count({ where: { name: `${PREFIX}high` } })).toBe(0)

    const low = await caller({ clearance: 'routine', categories: [] })
    const uncovered = await createPoint(low, `${PREFIX}uncovered`, RESTRICTED)
    expect(uncovered.status).toBe(403)
    expect(await db.enforcementPoint.count({ where: { name: `${PREFIX}uncovered` } })).toBe(0)

    const holder = await caller()
    const accepted = await createPoint(holder, `${PREFIX}accepted`, RESTRICTED)
    expect(accepted.status).toBe(201)
    expect(await pointMark(accepted.id!)).toEqual(RESTRICTED)

    const evidenceRejected = await createEvidence(plain, `${PREFIX}evidence-high.bin`, RESTRICTED)
    expect(evidenceRejected.status).toBe(403)
    expect(
      await db.evidenceRecord.count({ where: { originalName: `${PREFIX}evidence-high.bin` } }),
    ).toBe(0)
    const evidenceOmitted = await createEvidence(plain, `${PREFIX}evidence-omit.bin`)
    expect(evidenceOmitted.status).toBe(201)
    expect(await evidenceMark(evidenceOmitted.id!)).toEqual(ROUTINE)
    const evidenceAccepted = await createEvidence(holder, `${PREFIX}evidence-accepted.bin`, CONTROLLED)
    expect(evidenceAccepted.status).toBe(201)
    expect(await evidenceMark(evidenceAccepted.id!)).toEqual(CONTROLLED)
  })

  it('非常规标记要由执行创建的那个角色自己持有 mark:assign：两个角色各持一半时不落库', async () => {
    const split = await caller({
      roles: [
        { permissions: ['business:enter', 'point:create', 'evidence:create'] },
        { permissions: ['business:enter', 'mark:assign'] },
      ],
    })
    const db = ctx.app!.get(PrismaService)
    const point = await createPoint(split, `${PREFIX}split-point`, RESTRICTED)
    expect(point.status).toBe(403)
    expect(await db.enforcementPoint.count({ where: { name: `${PREFIX}split-point` } })).toBe(0)
    const evidence = await createEvidence(split, `${PREFIX}split-evidence.bin`, RESTRICTED)
    expect(evidence.status).toBe(403)
    expect(await db.evidenceRecord.count({ where: { originalName: `${PREFIX}split-evidence.bin` } })).toBe(0)

    const whole = await caller({
      roles: [{ permissions: ['business:enter', 'point:create', 'evidence:create', 'mark:assign'] }],
    })
    const acceptedPoint = await createPoint(whole, `${PREFIX}whole-point`, RESTRICTED)
    expect(acceptedPoint.status).toBe(201)
    expect(await pointMark(acceptedPoint.id!)).toEqual(RESTRICTED)
    const acceptedEvidence = await createEvidence(whole, `${PREFIX}whole-evidence.bin`, RESTRICTED)
    expect(acceptedEvidence.status).toBe(201)
    expect(await evidenceMark(acceptedEvidence.id!)).toEqual(RESTRICTED)
  })
})

describe('改证据标记', () => {
  it('许可要同时盖住原标记和新标记；停用组织不能改，审计写失败时标记不变', async () => {
    const holder = await caller()
    const created = await createEvidence(holder, `${PREFIX}evidence-mark.bin`, RESTRICTED)
    expect(created.status).toBe(201)
    const id = created.id!
    const narrow = await caller({ clearance: 'routine', categories: [] })
    const hidden = await assignEvidence(narrow, id, ROUTINE)
    const missing = await missingShape(narrow.token, `/evidence/${randomUUID()}`)
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual(missing)
    expect(await evidenceMark(id)).toEqual(RESTRICTED)

    const changed = await assignEvidence(holder, id, CONTROLLED)
    expect(changed.status).toBe(200)
    expect(await evidenceMark(id)).toEqual(CONTROLLED)

    const db = ctx.app!.get(PrismaService)
    const paused = await db.organization.create({
      data: { displayName: `${PREFIX}evidence-paused`, parentId: holder.orgId, enabled: false },
      select: { id: true },
    })
    await db.evidenceRecord.update({ where: { id }, data: { organizationId: paused.id } })
    const readable = await fetch(`${ctx.baseUrl}/evidence/${id}`, {
      headers: { authorization: `Bearer ${holder.token}` },
    })
    expect(readable.status).toBe(200)
    const blocked = await assignEvidence(holder, id, RESTRICTED)
    expect(blocked.status).toBe(404)
    expect(await evidenceMark(id)).toEqual(CONTROLLED)

    await db.organization.update({ where: { id: paused.id }, data: { enabled: true } })
    const started = new Date()
    audit.arm(1)
    const failed = await assignEvidence(holder, id, RESTRICTED)
    expect(failed.status).toBeGreaterThanOrEqual(500)
    expect(await evidenceMark(id)).toEqual(CONTROLLED)
    const changedAgain = await assignEvidence(holder, id, RESTRICTED)
    expect(changedAgain.status).toBe(200)
    const audits = await ctx.app!.get(PrismaService).auditRecord.findMany({
      where: {
        actorLogin: holder.loginName,
        eventType: 'evidence.mark-assigned',
        occurredAt: { gte: started },
      },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      success: true,
      beforeSnapshot: { mark: CONTROLLED },
      afterSnapshot: { mark: RESTRICTED, evidenceId: id },
    })
  })
})
