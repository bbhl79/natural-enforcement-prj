// 越权拒绝的尽力追加审计（规格 §20）。
// 没有权限点、端不对、免问窗口未开、数据范围或安全标记不通过而对外拒绝的，都要留下一条 success: false；
// 审计写不进去只记服务日志，不改变拒绝本身。事件类型与字段沿用 login.failed、step-up.failed、
// point.denied / evidence.denied 这一套：操作者当时的登录名和显示名，原因写进快照。
import { randomInt, randomUUID } from 'node:crypto'
import { Controller, Get, Module, UseGuards, type INestApplication } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  EVIDENCE_CONTENT_TYPE,
  EVIDENCE_ROUTES,
  ORIGINAL_NAME_HEADER,
  encodeOriginalName,
} from '@ne/contracts'
import { createApp } from '../src/bootstrap.js'
import { AUDIT_FAILURE, CountingAuditFailure } from '../src/auth/audit-failure.js'
import { CLOCK, SystemClock } from '../src/auth/clock.js'
import { SessionService } from '../src/auth/session.service.js'
import { StepUpGuard } from '../src/auth/step-up.guard.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { PrismaModule } from '../src/prisma/prisma.module.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { temporaryAdmin, temporaryAdminLogin } from './seed-harness.js'

const FIELD_PASSWORD = 'Field-Pass1!'
const audit = new CountingAuditFailure(0)
const ctx: { app?: INestApplication; baseUrl?: string } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false, auditFailure: audit, entryMode: 'static-intranet' })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('没有权限点的 403', () => {
  it('每一笔都留下一条 authz.denied：操作者、原因和所需权限点都在，不带 STEP_UP_REQUIRED', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const db = app.get(PrismaService)
    const nowMs = Date.now()
    const sysadmin = await temporaryAdmin(db, nowMs, 'sysadmin')
    const sys = await temporaryAdminLogin(baseUrl, sysadmin, nowMs)
    const auditadmin = await temporaryAdmin(db, nowMs, 'auditadmin')
    const auditor = await temporaryAdminLogin(baseUrl, auditadmin, nowMs)
    const target = await plainUser(db)
    const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
    const from = new Date(nowMs - 60_000).toISOString()
    const to = new Date(nowMs + 60_000).toISOString()
    const started = new Date()

    const denied = [
      {
        actor: sysadmin,
        snapshot: { reason: 'permission', permission: 'grant:manage' },
        response: await send(baseUrl, 'POST', '/api/admin/affiliations/grants', sys.accessToken, {
          userId: target.id,
          roleCode: 'auditadmin',
        }),
      },
      {
        actor: sysadmin,
        snapshot: { reason: 'permission', permission: 'role:manage' },
        response: await send(baseUrl, 'POST', '/api/admin/roles', sys.accessToken, {
          code: `t-denied-${target.loginName.slice(-6)}`,
          displayName: '不该建立',
          permissions: ['point:read'],
          clearance: 'routine',
          categories: [],
        }),
      },
      {
        actor: sysadmin,
        snapshot: { reason: 'permission', permission: 'taskforce:manage' },
        response: await send(baseUrl, 'POST', '/api/admin/taskforces', sys.accessToken, {
          displayName: '不该建立',
          leadOrganizationId: root.id,
          cooperatingOrganizationIds: [],
        }),
      },
      {
        actor: sysadmin,
        snapshot: { reason: 'permission', permission: 'audit:read' },
        response: await send(baseUrl, 'GET', `/api/admin/audit?from=${from}&to=${to}`, sys.accessToken, null),
      },
      {
        actor: sysadmin,
        snapshot: { reason: 'permission', anyOf: ['session:revoke', 'lock:clear', 'mfa:unbind'] },
        response: await send(baseUrl, 'GET', '/api/admin/sessions', sys.accessToken, null),
      },
      {
        actor: auditadmin,
        snapshot: { reason: 'permission', permission: 'user:manage' },
        response: await send(baseUrl, 'POST', `/api/admin/users/${target.id}/disable`, auditor.accessToken, null),
      },
      {
        actor: auditadmin,
        snapshot: { reason: 'permission', anyOf: ['user:manage', 'user:read'] },
        response: await send(baseUrl, 'GET', '/api/admin/users', auditor.accessToken, null),
      },
      {
        actor: auditadmin,
        snapshot: { reason: 'permission', anyOf: ['org:manage', 'org:read'] },
        response: await send(baseUrl, 'GET', '/api/admin/orgs', auditor.accessToken, null),
      },
    ]

    for (const item of denied) {
      expect(item.response.status, JSON.stringify(item.snapshot)).toBe(403)
      const body = (await item.response.json()) as { code?: string }
      expect(body.code, JSON.stringify(item.snapshot)).not.toBe('STEP_UP_REQUIRED')
    }
    for (const item of denied) {
      const rows = await db.auditRecord.findMany({
        where: { actorLogin: item.actor.loginName, eventType: 'authz.denied', occurredAt: { gte: started } },
      })
      const expected = denied.filter((other) => other.actor.loginName === item.actor.loginName).length
      expect(rows, JSON.stringify(item.snapshot)).toHaveLength(expected)
      const matched = rows.filter(
        (row) => row.success === false && sameSnapshot(row.afterSnapshot, item.snapshot),
      )
      expect(matched, JSON.stringify(item.snapshot)).toHaveLength(1)
    }
    expect(await db.role.count({ where: { code: { startsWith: 't-denied-' } } })).toBe(0)
    expect(await db.taskforce.count({ where: { displayName: '不该建立' } })).toBe(0)
  })

  it('免问窗口守卫在路由没有写清单项时同样拒绝并留痕', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const db = app.get(PrismaService)
    const nowMs = Date.now()
    const holder = await temporaryAdmin(db, nowMs, 'secadmin')
    const session = await temporaryAdminLogin(baseUrl, holder, nowMs)
    const probe = await NestFactory.create(unlistedProbe(), { logger: false })
    try {
      await probe.listen(0)
      const started = new Date()
      const denied = await send(await probe.getUrl(), 'GET', '/_test-only/authz/unlisted', session.accessToken, null)
      expect(denied.status).toBe(403)
      const rows = await db.auditRecord.findMany({
        where: { actorLogin: holder.loginName, eventType: 'authz.denied', occurredAt: { gte: started } },
      })
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ success: false, afterSnapshot: { reason: 'permission' } })
    } finally {
      await probe.close()
    }
  })
})

describe('端不对的 403', () => {
  it('每一笔都留下一条 authz.denied，原因记为 portal', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const db = app.get(PrismaService)
    const nowMs = Date.now()
    const sysadmin = await temporaryAdmin(db, nowMs, 'sysadmin')
    const sys = await temporaryAdminLogin(baseUrl, sysadmin, nowMs)
    const field = await fieldCaller(['business:enter'])
    const started = new Date()

    const denied = [
      {
        actor: sysadmin,
        portal: 'admin',
        response: await send(baseUrl, 'GET', '/enforcement-points/1', sys.accessToken, null),
      },
      {
        actor: field,
        portal: 'business',
        response: await send(baseUrl, 'GET', '/api/admin/users', field.token, null),
      },
      {
        actor: field,
        portal: 'business',
        response: await send(baseUrl, 'POST', '/auth/logout', field.token, { portal: 'admin' }),
      },
      {
        actor: field,
        portal: 'business',
        response: await send(baseUrl, 'POST', '/api/admin/step-up', field.token, { totp: '000000' }),
      },
    ]

    for (const item of denied) {
      expect(item.response.status).toBe(403)
      expect(((await item.response.json()) as { message?: string }).message).toBe('端不符')
    }
    for (const item of denied) {
      const rows = await db.auditRecord.findMany({
        where: { actorLogin: item.actor.loginName, eventType: 'authz.denied', occurredAt: { gte: started } },
      })
      // 每一笔拒绝一条记录；同一个操作者的几笔拒绝落在同一个端上时快照相同，按笔数算。
      const mine = denied.filter((other) => other.actor.loginName === item.actor.loginName)
      expect(rows, item.actor.loginName).toHaveLength(mine.length)
      const matched = rows.filter(
        (row) => row.success === false && sameSnapshot(row.afterSnapshot, { reason: 'portal', portal: item.portal }),
      )
      expect(matched, item.actor.loginName).toHaveLength(mine.filter((other) => other.portal === item.portal).length)
    }
  })
})

describe('免问窗口未开的 403', () => {
  it('留下一条 authz.denied，原因记为 step-up 并写明清单项；目标用户仍启用', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const db = app.get(PrismaService)
    const nowMs = Date.now()
    const sysadmin = await temporaryAdmin(db, nowMs, 'sysadmin')
    // 只登录，不打开免问窗口。
    const sys = await temporaryAdminLogin(baseUrl, sysadmin, nowMs)
    const target = await plainUser(db)
    const started = new Date()

    const denied = await send(baseUrl, 'POST', `/api/admin/users/${target.id}/disable`, sys.accessToken, null)
    expect(denied.status).toBe(403)
    expect(((await denied.json()) as { code?: string }).code).toBe('STEP_UP_REQUIRED')

    const rows = await db.auditRecord.findMany({
      where: { actorLogin: sysadmin.loginName, eventType: 'authz.denied', occurredAt: { gte: started } },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      success: false,
      afterSnapshot: { reason: 'step-up', operation: 'user.disable', permission: 'user:manage' },
    })
    expect(await db.user.findUniqueOrThrow({ where: { id: target.id }, select: { enabled: true } })).toEqual({
      enabled: true,
    })
  })
})

describe('刷新声明的端与会话不符', () => {
  it('401 留下一条 authz.denied，原因记为 portal；刷新令牌没有旋转', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const db = app.get(PrismaService)
    const field = await fieldCaller(['business:enter'])
    const started = new Date()

    const denied = await refresh(baseUrl, field.refreshCookie, 'admin')
    expect(denied.status).toBe(401)
    expect(((await denied.json()) as { message?: string }).message).toBe('端不符')

    const rows = await db.auditRecord.findMany({
      where: { actorLogin: field.loginName, eventType: 'authz.denied', occurredAt: { gte: started } },
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ success: false, afterSnapshot: { reason: 'portal', portal: 'business' } })

    const accepted = await refresh(baseUrl, field.refreshCookie, 'business')
    expect(accepted.status).toBe(200)
    expect(typeof ((await accepted.json()) as { accessToken?: string }).accessToken).toBe('string')
  })
})

describe('点位与证据的权限点、范围、标记拒绝', () => {
  it('权限点不够是 403 并记 point.denied / evidence.denied；标记不通过对外 404，审计记真实原因', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const db = app.get(PrismaService)
    const owner = await fieldCaller(['business:enter', 'point:create', 'point:read', 'evidence:create', 'evidence:read'])
    const none = await fieldCaller(['business:enter'])
    const creator = await fieldCaller(['business:enter', 'point:create', 'evidence:create'], 'controlled')
    const reader = await fieldCaller(['business:enter', 'point:read', 'evidence:read'])

    const point = await send(baseUrl, 'POST', '/enforcement-points', owner.token, {
      name: `拒绝-${owner.loginName}`,
      lat: 23.13,
      lng: 113.26,
      scopeKind: 'orgAffiliation',
      scopeId: owner.scopeId,
      orgId: owner.orgId,
    })
    expect(point.status).toBe(201)
    const pointId = ((await point.json()) as { id: number }).id
    const evidence = await fetch(`${baseUrl}${EVIDENCE_ROUTES.base}`, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`拒绝-${owner.loginName}.bin`),
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': owner.scopeId,
        'x-org-id': owner.orgId,
        authorization: `Bearer ${owner.token}`,
      },
      body: new Uint8Array([1, 2, 3]),
    })
    expect(evidence.status).toBe(201)
    const evidenceId = ((await evidence.json()) as { id: string }).id
    await db.$executeRaw`UPDATE "EnforcementPoint" SET clearance = 'restricted' WHERE id = ${pointId}`
    await db.evidenceRecord.update({ where: { id: evidenceId }, data: { clearance: 'restricted' } })

    const started = new Date()
    const noPointRead = await send(baseUrl, 'GET', `/enforcement-points/${pointId}`, none.token, null)
    expect(noPointRead.status).toBe(403)
    const noEvidenceRead = await send(baseUrl, 'GET', `${EVIDENCE_ROUTES.base}/${evidenceId}`, none.token, null)
    expect(noEvidenceRead.status).toBe(403)
    const noMarkAssign = await send(baseUrl, 'POST', '/enforcement-points', creator.token, {
      name: `非常规-${creator.loginName}`,
      lat: 23.14,
      lng: 113.27,
      scopeKind: 'orgAffiliation',
      scopeId: creator.scopeId,
      orgId: creator.orgId,
      mark: { clearance: 'restricted', categories: [] },
    })
    expect(noMarkAssign.status).toBe(403)
    const markedPoint = await send(baseUrl, 'GET', `/enforcement-points/${pointId}`, reader.token, null)
    expect(markedPoint.status).toBe(404)
    const markedEvidence = await send(baseUrl, 'GET', `${EVIDENCE_ROUTES.base}/${evidenceId}`, reader.token, null)
    expect(markedEvidence.status).toBe(404)

    const pointRows = await db.auditRecord.findMany({
      where: { actorLogin: { in: [none.loginName, creator.loginName, reader.loginName] }, eventType: 'point.denied', occurredAt: { gte: started } },
      orderBy: { occurredAt: 'asc' },
    })
    expect(pointRows.map((row) => row.success)).toEqual([false, false, false])
    expect(
      pointRows.map((row) => {
        const snapshot = row.afterSnapshot as { reason?: string; pointId?: number }
        return `${row.actorLogin}:${snapshot.reason}:${snapshot.pointId ?? ''}`
      }),
    ).toEqual(
      expect.arrayContaining([
        `${none.loginName}:permission:`,
        `${creator.loginName}:permission:`,
        `${reader.loginName}:mark:${pointId}`,
      ]),
    )
    const evidenceRows = await db.auditRecord.findMany({
      where: { actorLogin: { in: [none.loginName, reader.loginName] }, eventType: 'evidence.denied', occurredAt: { gte: started } },
    })
    expect(
      evidenceRows.map((row) => {
        const snapshot = row.afterSnapshot as { reason?: string; evidenceId?: string }
        return `${row.actorLogin}:${snapshot.reason}:${snapshot.evidenceId ?? ''}`
      }).sort(),
    ).toEqual([`${none.loginName}:permission:`, `${reader.loginName}:mark:${evidenceId}`].sort())
  })
})

describe('尽力追加', () => {
  it('审计写不进去时拒绝照旧返回 403，不留下记录；下一次拒绝照常留痕', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const db = app.get(PrismaService)
    const nowMs = Date.now()
    const auditadmin = await temporaryAdmin(db, nowMs, 'auditadmin')
    const auditor = await temporaryAdminLogin(baseUrl, auditadmin, nowMs)
    const none = await fieldCaller(['business:enter'])

    const started = new Date()
    audit.arm(1)
    const first = await send(baseUrl, 'GET', '/api/admin/users', auditor.accessToken, null)
    expect(first.status).toBe(403)
    expect(
      await db.auditRecord.count({
        where: { actorLogin: auditadmin.loginName, eventType: 'authz.denied', occurredAt: { gte: started } },
      }),
    ).toBe(0)

    const second = await send(baseUrl, 'GET', '/api/admin/users', auditor.accessToken, null)
    expect(second.status).toBe(403)
    expect(
      await db.auditRecord.count({
        where: { actorLogin: auditadmin.loginName, eventType: 'authz.denied', occurredAt: { gte: started } },
      }),
    ).toBe(1)

    audit.arm(1)
    const point = await send(baseUrl, 'GET', '/enforcement-points/1', none.token, null)
    expect(point.status).toBe(403)
    expect(
      await db.auditRecord.count({
        where: { actorLogin: none.loginName, eventType: 'point.denied', occurredAt: { gte: started } },
      }),
    ).toBe(0)
  })
})

/** 路由没有写免问窗口清单项：守卫按 fail-closed 拒绝。 */
function unlistedProbe() {
  @Controller('/_test-only/authz')
  class UnlistedController {
    @Get('unlisted')
    @UseGuards(StepUpGuard)
    run(): { ok: true } {
      return { ok: true }
    }
  }

  @Module({
    imports: [PrismaModule],
    controllers: [UnlistedController],
    providers: [SessionService, StepUpGuard, { provide: CLOCK, useClass: SystemClock }, { provide: AUDIT_FAILURE, useValue: audit }],
  })
  class UnlistedProbeModule {}

  return UnlistedProbeModule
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

async function plainUser(db: PrismaService): Promise<{ id: string; loginName: string }> {
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(FIELD_PASSWORD),
      mustChangePassword: false,
      passwordChangedAt: new Date(),
      passwordMeetsAdminTier: false,
    },
  })
  return { id, loginName }
}

/** 快照里的每个键都要对得上；数组按「包含」比，JSONB 落库后键序不保证。 */
function sameSnapshot(actual: unknown, expected: Record<string, unknown>): boolean {
  if (typeof actual !== 'object' || actual === null) return false
  const record = actual as Record<string, unknown>
  return Object.entries(expected).every(([key, value]) => {
    if (!Array.isArray(value)) return record[key] === value
    const stored = record[key]
    return Array.isArray(stored) && value.every((item) => stored.includes(item))
  })
}

function refresh(baseUrl: string, refreshCookie: string, portal: string): Promise<Response> {
  return fetch(`${baseUrl}/auth/refresh`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `ne_refresh=${refreshCookie}` },
    body: JSON.stringify({ portal }),
  })
}

async function fieldCaller(
  permissions: readonly string[],
  clearance: 'routine' | 'restricted' | 'controlled' = 'routine',
): Promise<{ id: string; loginName: string; scopeId: string; orgId: string; token: string; refreshCookie: string }> {
  const db = ctx.app!.get(PrismaService)
  const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
  const { id, loginName } = await plainUser(db)
  const affiliation = await db.organizationAffiliation.create({
    data: {
      userId: id,
      organizationId: root.id,
      dataScope: 'all',
      grants: {
        create: {
          role: {
            create: {
              code: `t-denial-${loginName}`,
              displayName: `临时${loginName}`,
              preset: false,
              clearance,
              categories: [],
              enabled: true,
              permissions: { create: permissions.map((permissionId) => ({ permissionId })) },
            },
          },
        },
      },
    },
    select: { id: true, organizationId: true },
  })
  const login = await fetch(`${ctx.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName, password: FIELD_PASSWORD, portal: 'business' }),
  })
  expect(login.status).toBe(200)
  const body = (await login.json()) as { accessToken?: string }
  expect(typeof body.accessToken).toBe('string')
  const cookie = login.headers.getSetCookie().find((line) => line.startsWith('ne_refresh='))
  const [refreshCookie] = cookie ? cookie.slice('ne_refresh='.length).split(';') : []
  if (!refreshCookie) throw new Error('登录没有设置刷新 Cookie')
  return {
    id,
    loginName,
    scopeId: affiliation.id,
    orgId: affiliation.organizationId,
    token: body.accessToken!,
    refreshCookie,
  }
}
