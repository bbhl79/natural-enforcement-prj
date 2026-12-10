// 组织归属与角色授权（#174，规格 §3、§11、§12、§16、§17、§22）。
// 安全管理员建立和解除归属、设定数据范围、授予和解除角色。
// 授角色、解除三员、把数据范围改宽要免问窗口。建立、解除、改窄、解除自定义角色凭当前管理会话。
import { readFileSync } from 'node:fs'
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { createApp } from '../src/bootstrap.js'
import { PRESET_HOLDER_BLOCKED } from '../src/affiliation/affiliation.service.js'
import { CountingAuditFailure } from '../src/auth/audit-failure.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import {
  PRESET_ADMIN_ROLE_CODES,
  createSeededTempDatabase,
  seedAdminUser,
  temporaryManager,
  withDatabaseUrl,
  type PresetAdminRoleCode,
} from './seed-harness.js'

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

describe('同一用户同一组织只有一条归属', () => {
  it('建立一次之后再建立被拒绝，已有归属的数据范围和角色保持不动', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    await openWindow(app, session.sessionId, nowMs)
    const target = await temporaryPlain(app)
    const org = await childOrg(app, `归属${target.loginName.slice(-6)}`)
    const role = await customRole(app, `t174-${target.loginName.slice(-6)}`, ['business:enter'])

    const created = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: target.id,
      organizationId: org.id,
      dataScope: 'org',
      roleCodes: [role.code],
    })
    expect(created.status).toBe(201)
    const first = (await created.json()) as {
      id: string
      dataScope: string
      roles: Array<{ code: string }>
    }
    const started = new Date(nowMs - 1_000)
    const audited = await app.get(PrismaService).auditRecord.findMany({
      where: {
        eventType: 'affiliation.created',
        targetLogin: target.loginName,
        occurredAt: { gte: started },
      },
      select: { success: true, actorLogin: true },
    })
    expect(audited).toEqual([{ success: true, actorLogin: actor.loginName }])
    expect(first.dataScope).toBe('org')
    expect(first.roles.map((item) => item.code)).toEqual([role.code])

    const again = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: target.id,
      organizationId: org.id,
      dataScope: 'subtree',
      roleCodes: [],
    })
    expect(again.status).toBe(409)
    const error = (await again.json()) as { code?: string }
    expect(error.code).not.toBe('STEP_UP_REQUIRED')
    expect(error.code).not.toBe('ADMIN_ROLE_GRANT_BLOCKED')

    const listed = await fetch(`${baseUrl}/api/admin/affiliations?userId=${target.id}`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    expect(listed.status).toBe(200)
    const body = (await listed.json()) as {
      affiliations: Array<{ id: string; organizationId: string; dataScope: string; roles: Array<{ code: string }> }>
    }
    expect(body.affiliations.filter((item) => item.organizationId === org.id)).toEqual([
      {
        id: first.id,
        userId: target.id,
        organizationId: org.id,
        dataScope: 'org',
        roles: [{ code: role.code, preset: false }],
      },
    ])
  })
})

describe('停用组织上的归属', () => {
  it('停用期间不生效，重新启用后未被解除的授予恢复；解除之后重新启用也不会把它带回来', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    await openWindow(app, session.sessionId, nowMs)
    const kept = await temporaryPlain(app, FIELD_PASSWORD)
    const removedUser = await temporaryPlain(app, FIELD_PASSWORD)
    const org = await childOrg(app, `停用${kept.loginName.slice(-6)}`, false)
    const role = await customRole(app, `t174-${kept.loginName.slice(-6)}`, ['business:enter'])

    const keptCreated = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: kept.id,
      organizationId: org.id,
      dataScope: 'self',
      roleCodes: [role.code],
    })
    expect(keptCreated.status).toBe(201)
    const keptBody = (await keptCreated.json()) as { id: string }
    const removedCreated = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: removedUser.id,
      organizationId: org.id,
      dataScope: 'org',
      roleCodes: [role.code],
    })
    expect(removedCreated.status).toBe(201)
    const removedBody = (await removedCreated.json()) as { id: string }

    const keptLogin = await businessLogin(baseUrl, kept)
    expect(keptLogin.status).toBe(401)
    await app.get(PrismaService).organization.update({ where: { id: org.id }, data: { enabled: true } })
    const resumed = await businessLogin(baseUrl, kept)
    expect(resumed.status).toBe(200)

    const removed = await sendJson(baseUrl, 'DELETE', `/api/admin/affiliations/${removedBody.id}`, session.accessToken, null)
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual({ id: removedBody.id, removed: true })
    await app.get(PrismaService).organization.update({ where: { id: org.id }, data: { enabled: false } })
    await app.get(PrismaService).organization.update({ where: { id: org.id }, data: { enabled: true } })

    const listed = await fetch(`${baseUrl}/api/admin/affiliations?userId=${removedUser.id}`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    const body = (await listed.json()) as { affiliations: Array<{ id: string }> }
    expect(body.affiliations.some((item) => item.id === removedBody.id)).toBe(false)
    expect(body.affiliations.some((item) => item.id === keptBody.id)).toBe(false)
    const keptListed = await fetch(`${baseUrl}/api/admin/affiliations?userId=${kept.id}`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    const keptList = (await keptListed.json()) as { affiliations: Array<{ id: string; dataScope: string }> }
    expect(keptList.affiliations.find((item) => item.id === keptBody.id)?.dataScope).toBe('self')
  })
})

describe('去向已有归属', () => {
  it('建立这一笔被拒绝，原归属的数据范围和角色不变', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    await openWindow(app, session.sessionId, nowMs)
    const target = await temporaryPlain(app)
    const source = await childOrg(app, `来源${target.loginName.slice(-6)}`)
    const destination = await childOrg(app, `去向${target.loginName.slice(-6)}`)
    const sourceRole = await customRole(app, `t174s-${target.loginName.slice(-6)}`, ['point:read'])
    const destinationRole = await customRole(app, `t174d-${target.loginName.slice(-6)}`, ['business:enter'])

    const sourceCreated = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: target.id,
      organizationId: source.id,
      dataScope: 'subtree',
      roleCodes: [sourceRole.code],
    })
    expect(sourceCreated.status).toBe(201)
    const destinationCreated = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: target.id,
      organizationId: destination.id,
      dataScope: 'org',
      roleCodes: [destinationRole.code],
    })
    expect(destinationCreated.status).toBe(201)
    const existing = (await destinationCreated.json()) as { id: string }

    const rejected = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: target.id,
      organizationId: destination.id,
      dataScope: 'all',
      roleCodes: [sourceRole.code],
    })
    expect(rejected.status).toBe(409)

    const listed = await fetch(`${baseUrl}/api/admin/affiliations?userId=${target.id}`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    const body = (await listed.json()) as {
      affiliations: Array<{ id: string; organizationId: string; dataScope: string; roles: Array<{ code: string }> }>
    }
    expect(body.affiliations.find((item) => item.id === existing.id)).toMatchObject({
      dataScope: 'org',
      roles: [{ code: destinationRole.code, preset: false }],
    })
    expect(body.affiliations.find((item) => item.organizationId === source.id)).toMatchObject({
      dataScope: 'subtree',
      roles: [{ code: sourceRole.code, preset: false }],
    })
  })
})

describe('一个用户最多一个三员角色', () => {
  it('再授第二个三员角色被拒绝，第一次授予还在', async () => {
    const issuedAt = 1_700_400_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const before = await grantsOf(app, target.id)

      const rejected = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: target.id,
        roleCode: 'sysadmin',
      })
      expect(rejected.status).toBe(409)
      const error = (await rejected.json()) as { code?: string }
      expect(error.code).toBe('ADMIN_ROLE_GRANT_BLOCKED')
      expect(await grantsOf(app, target.id)).toEqual(before)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('还持有自定义角色时授三员返回 409，自定义授予和非根归属都还在', async () => {
    const issuedAt = 1_700_400_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryPlain(app)
      const org = await childOrg(app, `挡路${target.loginName.slice(-6)}`, false)
      const role = await customRole(app, `t174b-${target.loginName.slice(-6)}`, ['point:read'])
      const created = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
        userId: target.id,
        organizationId: org.id,
        dataScope: 'org',
        roleCodes: [role.code],
      })
      expect(created.status).toBe(201)
      const affiliation = (await created.json()) as { id: string }

      const blocked = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: target.id,
        roleCode: 'auditadmin',
      })
      expect(blocked.status).toBe(409)
      const error = (await blocked.json()) as {
        code?: string
        grants?: Array<{ kind?: string; loginName?: string; organizationName?: string }>
      }
      expect(error.code).toBe('ADMIN_ROLE_GRANT_BLOCKED')
      // 挡路项带够解除它需要的标识：非根归属上整条归属要解除，归属上的自定义授予一并带走。
      expect(error.grants).toEqual([
        {
          kind: 'affiliation',
          loginName: target.loginName,
          organizationName: org.displayName,
          affiliationId: affiliation.id,
          rootAffiliation: false,
          roleCodes: [role.code],
        },
      ])
      const still = await app.get(PrismaService).organizationAffiliation.findUniqueOrThrow({
        where: { id: affiliation.id },
        include: { grants: { include: { role: { select: { code: true } } } } },
      })
      expect(still.dataScope).toBe('org')
      expect(still.grants.map((grant) => grant.role.code)).toEqual([role.code])
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('根归属上的自定义角色授予挡住授三员：挡路项带归属 id 和角色标识，只解除角色授予后根归属还在', async () => {
    const issuedAt = 1_700_400_250_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryPlain(app)
      const role = await customRole(app, `t174c-${target.loginName.slice(-6)}`, ['point:read'])
      const root = await app.get(PrismaService).organization.findFirstOrThrow({
        where: { isRoot: true },
        select: { id: true, displayName: true },
      })
      const created = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
        userId: target.id,
        organizationId: root.id,
        dataScope: 'org',
        roleCodes: [role.code],
      })
      expect(created.status).toBe(201)
      const affiliation = (await created.json()) as { id: string }

      const blocked = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: target.id,
        roleCode: 'auditadmin',
      })
      expect(blocked.status).toBe(409)
      const error = (await blocked.json()) as { code?: string; grants?: unknown }
      expect(error.code).toBe('ADMIN_ROLE_GRANT_BLOCKED')
      // 根归属：解除时只解除 roleCodes 里的角色授予，归属本身留着。
      expect(error.grants).toEqual([
        {
          kind: 'affiliation',
          loginName: target.loginName,
          organizationName: root.displayName,
          affiliationId: affiliation.id,
          rootAffiliation: true,
          roleCodes: [role.code],
        },
      ])

      const revoked = await sendJson(
        baseUrl,
        'DELETE',
        `/api/admin/affiliations/${affiliation.id}/grants/${role.code}`,
        session.accessToken,
        null,
      )
      expect(revoked.status).toBe(200)
      const granted = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: target.id,
        roleCode: 'auditadmin',
      })
      expect(granted.status).toBe(200)
      // 那条根归属没有被删掉，只是数据范围改写成全部，上面换成三员角色。
      const after = await grantsOf(app, target.id)
      expect(after).toHaveLength(1)
      expect(after[0]?.roles).toEqual(['auditadmin'])
      expect(after[0]?.dataScope).toBe('all')
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('没有任何归属时，授予三员建立那一条根归属，数据范围是全部', async () => {
    const issuedAt = 1_700_400_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryPlain(app)
      const root = await app.get(PrismaService).organization.findFirstOrThrow({
        where: { isRoot: true },
        select: { id: true },
      })

      const granted = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: target.id,
        roleCode: 'auditadmin',
      })
      expect(granted.status).toBe(200)
      const body = (await granted.json()) as {
        organizationId: string
        dataScope: string
        roles: Array<{ code: string; preset: boolean }>
      }
      expect(body.organizationId).toBe(root.id)
      expect(body.dataScope).toBe('all')
      expect(body.roles).toEqual([{ code: 'auditadmin', preset: true }])
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('只有根归属时，授予三员把数据范围改写成全部', async () => {
    const issuedAt = 1_700_400_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryPlain(app)
      const root = await app.get(PrismaService).organization.findFirstOrThrow({
        where: { isRoot: true },
        select: { id: true },
      })
      const created = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
        userId: target.id,
        organizationId: root.id,
        dataScope: 'org',
        roleCodes: [],
      })
      expect(created.status).toBe(201)
      const affiliation = (await created.json()) as { id: string }

      const granted = await postJson(baseUrl, `/api/admin/affiliations/${affiliation.id}/grants`, session.accessToken, {
        roleCode: 'sysadmin',
      })
      expect(granted.status).toBe(200)
      const body = (await granted.json()) as { id: string; dataScope: string; roles: Array<{ code: string }> }
      expect(body).toMatchObject({
        id: affiliation.id,
        dataScope: 'all',
        roles: [{ code: 'sysadmin', preset: true }],
      })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('持有三员角色的用户不能再拿自定义角色或第二条归属', () => {
  it('在根归属上给三员用户授自定义角色被拒绝，授予不变，也登不进业务端', async () => {
    const issuedAt = 1_700_400_450_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryAdmin(app, issuedAt, 'auditadmin')
      const role = await customRole(app, `t174c-${target.loginName.slice(-6)}`, [
        'business:enter',
        'point:read',
        'evidence:read',
      ])
      const affiliationId = await rootAffiliationId(app, target.id)
      const before = await grantsOf(app, target.id)

      const rejected = await postJson(
        baseUrl,
        `/api/admin/affiliations/${affiliationId}/grants`,
        session.accessToken,
        { roleCode: role.code },
      )
      expect(rejected.status).toBe(409)
      const error = (await rejected.json()) as { code?: string; message?: string }
      expect(error.code).toBe(PRESET_HOLDER_BLOCKED)
      expect(error.code).not.toBe('ADMIN_ROLE_GRANT_BLOCKED')
      expect(await grantsOf(app, target.id)).toEqual(before)
      expect((await businessLogin(baseUrl, target)).status).not.toBe(200)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('给三员用户新建归属被拒绝：非根不带角色、非根带自定义角色、根上带自定义角色都不落库', async () => {
    const issuedAt = 1_700_400_460_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const org = await childOrg(app, `越权${target.loginName.slice(-6)}`)
      const role = await customRole(app, `t174d-${target.loginName.slice(-6)}`, ['business:enter', 'point:read'])
      const root = await app.get(PrismaService).organization.findFirstOrThrow({
        where: { isRoot: true },
        select: { id: true },
      })
      const before = await grantsOf(app, target.id)

      for (const body of [
        { organizationId: org.id, dataScope: 'org', roleCodes: [] },
        { organizationId: org.id, dataScope: 'all', roleCodes: [role.code] },
        { organizationId: root.id, dataScope: 'all', roleCodes: [role.code] },
      ]) {
        const rejected = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
          userId: target.id,
          ...body,
        })
        expect(rejected.status, JSON.stringify(body)).toBe(409)
        const error = (await rejected.json()) as { code?: string }
        expect(error.code, JSON.stringify(body)).toBe(PRESET_HOLDER_BLOCKED)
        expect(await grantsOf(app, target.id)).toEqual(before)
      }
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('不是三员的用户照旧可以建归属并授自定义角色', async () => {
    const issuedAt = 1_700_400_470_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryPlain(app)
      const org = await childOrg(app, `照旧${target.loginName.slice(-6)}`)
      const role = await customRole(app, `t174e-${target.loginName.slice(-6)}`, ['business:enter'])

      const created = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
        userId: target.id,
        organizationId: org.id,
        dataScope: 'org',
        roleCodes: [role.code],
      })
      expect(created.status).toBe(201)
      const affiliation = (await created.json()) as { id: string; roles: Array<{ code: string }> }
      expect(affiliation.roles.map((item) => item.code)).toEqual([role.code])
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('三员根归属不能改窄', () => {
  it('把数据范围从全部改成仅本组织被拒绝，范围保持全部', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    await openWindow(app, session.sessionId, nowMs)
    const target = await temporaryPlain(app)
    const granted = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
      userId: target.id,
      roleCode: 'auditadmin',
    })
    expect(granted.status).toBe(200)
    const affiliation = (await granted.json()) as { id: string; dataScope: string }
    expect(affiliation.dataScope).toBe('all')

    const narrowed = await postJson(baseUrl, `/api/admin/affiliations/${affiliation.id}/scope`, session.accessToken, {
      dataScope: 'org',
    })
    expect(narrowed.status).toBe(409)
    const error = (await narrowed.json()) as { code?: string }
    expect(error.code).not.toBe('STEP_UP_REQUIRED')
    const row = await app.get(PrismaService).organizationAffiliation.findUniqueOrThrow({
      where: { id: affiliation.id },
      select: { dataScope: true },
    })
    expect(row.dataScope).toBe('all')
  })
})

describe('免问窗口', () => {
  it('窗口关着时授角色、解除三员、改宽都是 STEP_UP_REQUIRED，归属和授予不变', async () => {
    const issuedAt = 1_700_400_500_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      const custom = await temporaryPlain(app)
      const org = await childOrg(app, `窗口${custom.loginName.slice(-6)}`)
      const role = await customRole(app, `t174w-${custom.loginName.slice(-6)}`, ['point:read'])
      const created = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
        userId: custom.id,
        organizationId: org.id,
        dataScope: 'org',
        roleCodes: [],
      })
      expect(created.status).toBe(201)
      const affiliation = (await created.json()) as { id: string }
      const preset = await temporaryPlain(app)
      const root = await app.get(PrismaService).organization.findFirstOrThrow({
        where: { isRoot: true },
        select: { id: true },
      })
      const rootAffiliation = await app.get(PrismaService).organizationAffiliation.create({
        data: {
          userId: preset.id,
          organizationId: root.id,
          dataScope: 'org',
          grants: {
            create: {
              roleId: (await app.get(PrismaService).role.findUniqueOrThrow({ where: { code: 'auditadmin' } })).id,
            },
          },
        },
        select: { id: true },
      })
      const beforeCustom = await grantsOf(app, custom.id)
      const beforePreset = await grantsOf(app, preset.id)

      const grant = await postJson(baseUrl, `/api/admin/affiliations/${affiliation.id}/grants`, session.accessToken, {
        roleCode: role.code,
      })
      const revoke = await sendJson(
        baseUrl,
        'DELETE',
        `/api/admin/affiliations/${rootAffiliation.id}/grants/auditadmin`,
        session.accessToken,
        null,
      )
      const widen = await postJson(baseUrl, `/api/admin/affiliations/${rootAffiliation.id}/scope`, session.accessToken, {
        dataScope: 'all',
      })
      for (const response of [grant, revoke, widen]) {
        expect(response.status).toBe(403)
        expect(await response.json()).toMatchObject({ code: 'STEP_UP_REQUIRED' })
      }
      expect(await grantsOf(app, custom.id)).toEqual(beforeCustom)
      expect(await grantsOf(app, preset.id)).toEqual(beforePreset)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('解除、改窄和解除自定义角色不需要窗口；同时授角色的建立要窗口', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    await openWindow(app, session.sessionId, nowMs)
    const target = await temporaryPlain(app)
    const org = await childOrg(app, `不必窗口${target.loginName.slice(-6)}`)
    const role = await customRole(app, `t174n-${target.loginName.slice(-6)}`, ['point:read'])
    const created = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: target.id,
      organizationId: org.id,
      dataScope: 'subtree',
      roleCodes: [role.code],
    })
    expect(created.status).toBe(201)
    const affiliation = (await created.json()) as { id: string }

    const narrowed = await postJson(baseUrl, `/api/admin/affiliations/${affiliation.id}/scope`, session.accessToken, {
      dataScope: 'self',
    })
    expect(narrowed.status).toBe(200)
    expect(await narrowed.json()).toMatchObject({ id: affiliation.id, dataScope: 'self' })
    const revoked = await sendJson(
      baseUrl,
      'DELETE',
      `/api/admin/affiliations/${affiliation.id}/grants/${role.code}`,
      session.accessToken,
      null,
    )
    expect(revoked.status).toBe(200)
    const revokedBody = (await revoked.json()) as { roles: Array<{ code: string }> }
    expect(revokedBody.roles).toEqual([])
    const removed = await sendJson(baseUrl, 'DELETE', `/api/admin/affiliations/${affiliation.id}`, session.accessToken, null)
    expect(removed.status).toBe(200)
    expect(await grantsOf(app, target.id)).toEqual([])
  })

  it('窗口关着时，建立并同时授角色的归属是 STEP_UP_REQUIRED，什么都不落；不带角色仍可建立', async () => {
    const issuedAt = 1_700_400_550_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      const target = await temporaryPlain(app)
      const org = await childOrg(app, `同时授${target.loginName.slice(-6)}`)
      const role = await customRole(app, `t174g-${target.loginName.slice(-6)}`, ['point:read'])

      const granted = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
        userId: target.id,
        organizationId: org.id,
        dataScope: 'org',
        roleCodes: [role.code],
      })
      expect(granted.status).toBe(403)
      expect(await granted.json()).toMatchObject({ code: 'STEP_UP_REQUIRED' })
      expect(await grantsOf(app, target.id)).toEqual([])

      const bare = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
        userId: target.id,
        organizationId: org.id,
        dataScope: 'org',
        roleCodes: [],
      })
      expect(bare.status).toBe(201)
      expect(await grantsOf(app, target.id)).toEqual([
        { organizationId: org.id, dataScope: 'org', roles: [] },
      ])
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('不能改自己的三员授予', () => {
  it('窗口开着也拒绝，且不带 STEP_UP_REQUIRED，授予还在', async () => {
    const issuedAt = 1_700_400_600_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const holder = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, holder, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const other = await temporaryPlain(app)
      const before = await grantsOf(app, holder.id)

      const selfGrant = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: holder.id,
        roleCode: 'auditadmin',
      })
      const selfRevoke = await sendJson(
        baseUrl,
        'DELETE',
        `/api/admin/affiliations/${await rootAffiliationId(app, holder.id)}/grants/secadmin`,
        session.accessToken,
        null,
      )
      const outsider = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: other.id,
        roleCode: 'auditadmin',
      })
      expect(selfGrant.status).toBe(403)
      expect(selfRevoke.status).toBe(403)
      expect(outsider.status).toBe(200)
      for (const response of [selfGrant, selfRevoke]) {
        const error = (await response.json()) as { code?: string }
        expect(error.code).not.toBe('STEP_UP_REQUIRED')
      }
      expect(await grantsOf(app, holder.id)).toEqual(before)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('解除自己带三员授予的归属被拒绝，即使还有另一名启用持有者；不带三员授予的自己的归属照旧可以解除', async () => {
    const issuedAt = 1_700_400_650_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const holder = await temporaryAdmin(app, issuedAt, 'secadmin')
      const other = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, holder, issuedAt)
      expect(session.status).toBe(200)
      const before = await grantsOf(app, holder.id)

      const selfRemove = await sendJson(
        baseUrl,
        'DELETE',
        `/api/admin/affiliations/${await rootAffiliationId(app, holder.id)}`,
        session.accessToken,
        null,
      )
      expect(selfRemove.status).toBe(403)
      expect(((await selfRemove.json()) as { code?: string }).code).not.toBe('STEP_UP_REQUIRED')
      expect(await grantsOf(app, holder.id)).toEqual(before)

      // 另一名持有者的归属不受影响，仍可以解除。
      const otherRemove = await sendJson(
        baseUrl,
        'DELETE',
        `/api/admin/affiliations/${await rootAffiliationId(app, other.id)}`,
        session.accessToken,
        null,
      )
      expect(otherRemove.status).toBe(200)
      expect(await grantsOf(app, other.id)).toEqual([])

      // 只带自定义角色的操作者解除自己的归属，不在「不能对自己做」之列。
      const manager = await temporaryManager(app.get(PrismaService), issuedAt, ['grant:manage'])
      const managerSession = await adminLogin(app, baseUrl, manager, issuedAt)
      expect(managerSession.status).toBe(200)
      const managerRemove = await sendJson(
        baseUrl,
        'DELETE',
        `/api/admin/affiliations/${await rootAffiliationId(app, manager.id)}`,
        managerSession.accessToken,
        null,
      )
      expect(managerRemove.status).toBe(200)
      expect(await grantsOf(app, manager.id)).toEqual([])
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('三员至少留一名启用用户', () => {
  // 名额按全库计数。共享开发库里有其他文件留下的持有者，停用或解除他们会互相打断；种子用户又不能动。
  // 这三条在临时库里跑：迁移后按当前种子变量播种，每个三员角色只有一名种子持有者。
  const temp: { url?: string; drop?: () => Promise<void> } = {}

  beforeAll(async () => {
    const created = await createSeededTempDatabase()
    temp.url = created.url
    temp.drop = created.drop
  }, 180_000)

  afterAll(async () => {
    await temp.drop?.()
  }, 60_000)

  it('解除最后一名启用持有者被拒绝，种子用户的授予也还在；另有一名启用持有者时可以解除', async () => {
    const issuedAt = 1_700_400_700_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    if (!temp.url) throw new Error('临时库没有建好')
    const app = await withDatabaseUrl(temp.url, () => createApp({ logger: false, clock }))
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const db = app.get(PrismaService)
      // 操作者只持有自定义角色，不占任何三员名额。
      const caller = await temporaryManager(db, issuedAt, ['grant:manage'])
      const session = await adminLogin(app, baseUrl, caller, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      for (const code of PRESET_ADMIN_ROLE_CODES) {
        const seed = await seedAdminUser(db, code)
        const rejected = await sendJson(
          baseUrl,
          'DELETE',
          `/api/admin/affiliations/${await rootAffiliationId(app, seed.id)}/grants/${code}`,
          session.accessToken,
          null,
        )
        expect(rejected.status, code).toBe(409)
        expect(((await rejected.json()) as { code?: string }).code, code).not.toBe('STEP_UP_REQUIRED')
        expect((await grantsOf(app, seed.id))[0]?.roles, code).toContain(code)

        // 另有一名启用持有者时，临时持有者的授予可以解除。
        const other = await temporaryPlain(app, FIELD_PASSWORD)
        await grantPresetRole(app, other.id, code)
        const allowed = await sendJson(
          baseUrl,
          'DELETE',
          `/api/admin/affiliations/${await rootAffiliationId(app, other.id)}/grants/${code}`,
          session.accessToken,
          null,
        )
        expect(allowed.status, code).toBe(200)
        expect((await grantsOf(app, other.id))[0]?.roles, code).not.toContain(code)
        expect((await grantsOf(app, seed.id))[0]?.roles, code).toContain(code)
      }
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  }, 120_000)

  it('解除归属会拆掉最后一名启用持有者时被拒绝，授予还在；另有一名启用持有者时可以解除', async () => {
    const issuedAt = 1_700_400_750_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    if (!temp.url) throw new Error('临时库没有建好')
    const app = await withDatabaseUrl(temp.url, () => createApp({ logger: false, clock }))
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const db = app.get(PrismaService)
      const caller = await temporaryManager(db, issuedAt, ['grant:manage'])
      const session = await adminLogin(app, baseUrl, caller, issuedAt)
      expect(session.status).toBe(200)
      for (const code of PRESET_ADMIN_ROLE_CODES) {
        const seed = await seedAdminUser(db, code)
        const rejected = await sendJson(
          baseUrl,
          'DELETE',
          `/api/admin/affiliations/${await rootAffiliationId(app, seed.id)}`,
          session.accessToken,
          null,
        )
        expect(rejected.status, code).toBe(409)
        expect(((await rejected.json()) as { code?: string }).code, code).not.toBe('STEP_UP_REQUIRED')
        expect((await grantsOf(app, seed.id))[0]?.roles, code).toContain(code)

        // 另有一名启用持有者时，临时持有者的归属可以解除。
        const other = await temporaryPlain(app, FIELD_PASSWORD)
        await grantPresetRole(app, other.id, code)
        const allowed = await sendJson(
          baseUrl,
          'DELETE',
          `/api/admin/affiliations/${await rootAffiliationId(app, other.id)}`,
          session.accessToken,
          null,
        )
        expect(allowed.status, code).toBe(200)
        expect(await grantsOf(app, other.id), code).toEqual([])
      }
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  }, 120_000)

  it('停用组织上的启用持有者仍算在三员名额里，解除另一条归属不能拆掉最后一名', async () => {
    const issuedAt = 1_700_400_760_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    if (!temp.url) throw new Error('临时库没有建好')
    const app = await withDatabaseUrl(temp.url, () => createApp({ logger: false, clock }))
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const db = app.get(PrismaService)
      const caller = await temporaryManager(db, issuedAt, ['grant:manage'])
      const session = await adminLogin(app, baseUrl, caller, issuedAt)
      expect(session.status).toBe(200)
      const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
      for (const code of PRESET_ADMIN_ROLE_CODES) {
        const seed = await seedAdminUser(db, code)
        const disabledOrg = await childOrg(app, `停用仍算${seed.loginName.slice(-6)}`, false)
        await grantPresetRole(app, seed.id, code, disabledOrg.id, 'org')
        const stillLast = await sendJson(
          baseUrl,
          'DELETE',
          `/api/admin/affiliations/${await rootAffiliationId(app, seed.id)}`,
          session.accessToken,
          null,
        )
        expect(stillLast.status, code).toBe(409)
        const remaining = await grantsOf(app, seed.id)
        expect(remaining.find((item) => item.organizationId === root.id)?.roles, code).toContain(code)
        expect(remaining.find((item) => item.organizationId === disabledOrg.id)?.roles, code).toContain(code)
      }
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  }, 120_000)
})

describe('至少留一名启用用户的检查与写入是原子的', () => {
  // 自己的临时库：每个三员角色只有一名种子持有者，加一名临时持有者正好「恰好两名」。
  // 两个请求各拆一名，谁先拿到锁谁被拆掉；这个库用完即删，不影响共享开发库。
  const temp: { url?: string; drop?: () => Promise<void> } = {}

  beforeAll(async () => {
    const created = await createSeededTempDatabase()
    temp.url = created.url
    temp.drop = created.drop
  }, 180_000)

  afterAll(async () => {
    await temp.drop?.()
  }, 60_000)

  /** 两名启用持有者：种子用户加一名临时用户。操作者只持有自定义角色，不占名额。 */
  async function twoHolders(
    app: INestApplication,
    baseUrl: string,
    issuedAt: number,
    code: PresetAdminRoleCode,
  ): Promise<{
    db: PrismaService
    session: { accessToken: string; sessionId: string }
    seed: { id: string; loginName: string }
    other: PlainUser
  }> {
    const db = app.get(PrismaService)
    const caller = await temporaryManager(db, issuedAt, ['grant:manage', 'user:manage'])
    const session = await adminLogin(app, baseUrl, caller, issuedAt)
    expect(session.status).toBe(200)
    await openWindow(app, session.sessionId, issuedAt)
    const seed = await seedAdminUser(db, code)
    const other = await temporaryPlain(app, FIELD_PASSWORD)
    await grantPresetRole(app, other.id, code)
    expect(await enabledHolders(db, code)).toBe(2)
    return { db, session, seed, other }
  }

  /** 把写这一步拖慢半秒，让两个事务的计数一定都发生在对方提交之前。 */
  async function slowWrites(db: PrismaService): Promise<void> {
    await db.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION ne_test_slow_write() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_sleep(0.5);
        IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END;
      $$`)
    await db.$executeRawUnsafe(
      'CREATE TRIGGER ne_test_slow_grant_delete BEFORE DELETE ON "RoleGrant" FOR EACH ROW EXECUTE FUNCTION ne_test_slow_write()',
    )
    await db.$executeRawUnsafe(
      'CREATE TRIGGER ne_test_slow_user_update BEFORE UPDATE ON "User" FOR EACH ROW EXECUTE FUNCTION ne_test_slow_write()',
    )
  }

  async function normalWrites(db: PrismaService): Promise<void> {
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS ne_test_slow_grant_delete ON "RoleGrant"')
    await db.$executeRawUnsafe('DROP TRIGGER IF EXISTS ne_test_slow_user_update ON "User"')
    await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS ne_test_slow_write()')
  }

  for (const [label, code, first] of [
    ['解除授予对解除授予', 'sysadmin', 'revoke'],
    ['停用用户对解除授予', 'secadmin', 'disable'],
    ['解除归属对解除授予', 'auditadmin', 'remove'],
  ] as const) {
    it(`${label}：同时拆最后两名持有者，只成功一个，另一个 409`, async () => {
      const issuedAt = 1_700_400_800_000
      const clock = new MutableClock()
      clock.set({ epochMs: issuedAt })
      if (!temp.url) throw new Error('临时库没有建好')
      const app = await withDatabaseUrl(temp.url, () => createApp({ logger: false, clock }))
      try {
        await app.listen(0)
        const baseUrl = await app.getUrl()
        const { db, session, seed, other } = await twoHolders(app, baseUrl, issuedAt, code)
        const seedAffiliation = await rootAffiliationId(app, seed.id)
        const otherAffiliation = await rootAffiliationId(app, other.id)
        const requests: (() => Promise<Response>)[] =
          first === 'disable'
            ? [
                () => postJson(baseUrl, `/api/admin/users/${other.id}/disable`, session.accessToken, null),
                () =>
                  sendJson(
                    baseUrl,
                    'DELETE',
                    `/api/admin/affiliations/${seedAffiliation}/grants/${code}`,
                    session.accessToken,
                    null,
                  ),
              ]
            : first === 'remove'
              ? [
                  () =>
                    sendJson(baseUrl, 'DELETE', `/api/admin/affiliations/${otherAffiliation}`, session.accessToken, null),
                  () =>
                    sendJson(
                      baseUrl,
                      'DELETE',
                      `/api/admin/affiliations/${seedAffiliation}/grants/${code}`,
                      session.accessToken,
                      null,
                    ),
                ]
              : [
                  () =>
                    sendJson(
                      baseUrl,
                      'DELETE',
                      `/api/admin/affiliations/${otherAffiliation}/grants/${code}`,
                      session.accessToken,
                      null,
                    ),
                  () =>
                    sendJson(
                      baseUrl,
                      'DELETE',
                      `/api/admin/affiliations/${seedAffiliation}/grants/${code}`,
                      session.accessToken,
                      null,
                    ),
                ]
        await slowWrites(db)
        try {
          const responses = await Promise.all(requests.map((send) => send()))
          expect(responses.map((response) => response.status).sort()).toEqual([200, 409])
        } finally {
          await normalWrites(db)
        }
        expect(await enabledHolders(db, code)).toBe(1)
      } finally {
        clock.set({ epochMs: null })
        await app.close()
      }
    }, 120_000)
  }
})

describe('系统管理员不能授角色', () => {
  it('令牌被拒绝，且不带 STEP_UP_REQUIRED，归属不变', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'sysadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    await openWindow(app, session.sessionId, nowMs)
    const target = await temporaryPlain(app)
    const before = await grantsOf(app, target.id)

    const rejected = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
      userId: target.id,
      roleCode: 'auditadmin',
    })
    expect(rejected.status).toBe(403)
    expect(((await rejected.json()) as { code?: string }).code).not.toBe('STEP_UP_REQUIRED')
    expect(await grantsOf(app, target.id)).toEqual(before)
  })
})

describe('授予三员后按管理档重评', () => {
  it('口令不满足管理档时，旧访问令牌被拒绝，并且必须改密', async () => {
    const issuedAt = 1_700_400_800_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryField(app, issuedAt, { meetsAdminTier: false })
      const business = await businessLogin(baseUrl, target)
      expect(business.status).toBe(200)
      await clearRootGrants(app, target.id)

      const granted = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: target.id,
        roleCode: 'auditadmin',
      })
      expect(granted.status).toBe(200)
      const me = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${business.accessToken}` } })
      expect(me.status).toBe(401)
      const row = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: target.id },
        select: { mustChangePassword: true },
      })
      expect(row.mustChangePassword).toBe(true)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('已经满足管理档且未满 90 天时，已有会话继续有效，也不强制改密', async () => {
    const issuedAt = 1_700_400_900_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'secadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      expect(session.status).toBe(200)
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryField(app, issuedAt, { meetsAdminTier: true, changedAt: issuedAt - 10 * 24 * 60 * 60 * 1000 })
      const business = await businessLogin(baseUrl, target)
      expect(business.status).toBe(200)
      await clearRootGrants(app, target.id)

      const granted = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: target.id,
        roleCode: 'auditadmin',
      })
      expect(granted.status).toBe(200)
      const me = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${business.accessToken}` } })
      expect(me.status).toBe(200)
      const row = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: target.id },
        select: { mustChangePassword: true },
      })
      expect(row.mustChangePassword).toBe(false)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('审计写不进去则授予回滚', () => {
  it('下一次审计失败时，归属、授予、改密标记和会话都保持原样', async () => {
    const issuedAt = 1_700_401_000_000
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
      await openWindow(app, session.sessionId, issuedAt)
      const target = await temporaryField(app, issuedAt, { meetsAdminTier: false })
      const business = await businessLogin(baseUrl, target)
      expect(business.status).toBe(200)
      const before = await grantsOf(app, target.id)

      audit.arm(1)
      const granted = await postJson(baseUrl, '/api/admin/affiliations/grants', session.accessToken, {
        userId: target.id,
        roleCode: 'auditadmin',
      })
      expect(granted.status).toBe(500)
      expect(await grantsOf(app, target.id)).toEqual(before)
      const row = await app.get(PrismaService).user.findUniqueOrThrow({
        where: { id: target.id },
        select: { mustChangePassword: true },
      })
      expect(row.mustChangePassword).toBe(false)
      const me = await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${business.accessToken}` } })
      expect(me.status).toBe(200)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('失去最后的进入权限', () => {
  it('解除最后一份 business:enter 只结束业务会话，管理会话还在', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    await openWindow(app, session.sessionId, nowMs)
    const target = await temporaryField(app, nowMs, { meetsAdminTier: true })
    const org = await childOrg(app, `进入${target.loginName.slice(-6)}`)
    const role = await customRole(app, `t174e-${target.loginName.slice(-6)}`, ['business:enter'])
    const created = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: target.id,
      organizationId: org.id,
      dataScope: 'org',
      roleCodes: [role.code],
    })
    expect(created.status).toBe(201)
    const affiliation = (await created.json()) as { id: string }
    const business = await businessLogin(baseUrl, target)
    expect(business.status).toBe(200)
    const second = await businessLogin(baseUrl, target)
    expect(second.status).toBe(200)
    await clearRootGrants(app, target.id)

    const revoked = await sendJson(
      baseUrl,
      'DELETE',
      `/api/admin/affiliations/${affiliation.id}/grants/${role.code}`,
      session.accessToken,
      null,
    )
    expect(revoked.status).toBe(200)
    expect((await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${business.accessToken}` } })).status).toBe(401)
    expect((await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${second.accessToken}` } })).status).toBe(401)
    expect((await fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${session.accessToken}` } })).status).toBe(200)
    const ended = await app.get(PrismaService).session.findMany({
      where: { userId: target.id, revokedAt: { not: null } },
      select: { portal: true },
    })
    expect(ended).toEqual([{ portal: 'business' }, { portal: 'business' }])
  })
})

describe('验收不写死种子号码', () => {
  it('归属实现不把种子手机号写进源码', () => {
    const files = [
      new URL('../src/affiliation/affiliation.service.ts', import.meta.url),
      new URL('../src/affiliation/affiliation.controller.ts', import.meta.url),
    ]
    const source = files.map((file) => readFileSync(file, 'utf8')).join('\n')
    // 不复制种子手机号字面量（那会让本文件成为第二个事实源，并与 auth-distribution
    // 离线门禁冲突；容器里也读不到 devenv/lib/stack.sh）。改为更强的断言：归属实现
    // 不得写死任何大陆手机号。
    expect(source, '归属实现不应写死任何大陆手机号').not.toMatch(/1[3-9]\d{9}/)
  })
})

describe('两笔调动不改已有点位的所属组织', () => {
  it('解除再建立之后，点位仍指向原节点，创建人也不变', async () => {
    const app = ctx.app!
    const baseUrl = ctx.baseUrl!
    const nowMs = Date.now()
    const actor = await temporaryAdmin(app, nowMs, 'secadmin')
    const session = await adminLogin(app, baseUrl, actor, nowMs)
    expect(session.status).toBe(200)
    const target = await temporaryPlain(app)
    const origin = await childOrg(app, `原点${target.loginName.slice(-6)}`)
    const next = await childOrg(app, `新点${target.loginName.slice(-6)}`)
    const created = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: target.id,
      organizationId: origin.id,
      dataScope: 'org',
      roleCodes: [],
    })
    expect(created.status).toBe(201)
    const affiliation = (await created.json()) as { id: string }
    const pointId = await insertPoint(app, `点${target.loginName.slice(-6)}`, origin.id, target.id)

    const removed = await sendJson(
      baseUrl,
      'DELETE',
      `/api/admin/affiliations/${affiliation.id}`,
      session.accessToken,
      null,
    )
    expect(removed.status).toBe(200)
    const moved = await postJson(baseUrl, '/api/admin/affiliations', session.accessToken, {
      userId: target.id,
      organizationId: next.id,
      dataScope: 'self',
      roleCodes: [],
    })
    expect(moved.status).toBe(201)

    const point = await app.get(PrismaService).enforcementPoint.findUniqueOrThrow({
      where: { id: pointId },
      select: { organizationId: true, createdById: true },
    })
    expect(point).toEqual({ organizationId: origin.id, createdById: target.id })
  })
})

async function openWindow(app: INestApplication, sessionId: string, nowMs: number): Promise<void> {
  await app.get(PrismaService).session.update({
    where: { id: sessionId },
    data: { stepUpExpiresAt: new Date(nowMs + 5 * 60 * 1000) },
  })
}

async function clearRootGrants(app: INestApplication, userId: string): Promise<void> {
  const db = app.get(PrismaService)
  const root = await db.organizationAffiliation.findFirst({
    where: { userId, organization: { isRoot: true } },
    select: { id: true },
  })
  if (!root) return
  await db.roleGrant.deleteMany({ where: { affiliationId: root.id } })
  await db.organizationAffiliation.delete({ where: { id: root.id } })
}

async function rootAffiliationId(app: INestApplication, userId: string): Promise<string> {
  const row = await app.get(PrismaService).organizationAffiliation.findFirstOrThrow({
    where: { userId, organization: { isRoot: true } },
    select: { id: true },
  })
  return row.id
}

/** 把真实的预置三员角色授到用户在指定组织（缺省是根组织）上的归属；没有归属就一并建立。 */
async function grantPresetRole(
  app: INestApplication,
  userId: string,
  code: PresetAdminRoleCode,
  organizationId?: string,
  dataScope: 'all' | 'org' = 'all',
): Promise<void> {
  const db = app.get(PrismaService)
  const organization =
    organizationId ??
    (await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })).id
  const role = await db.role.findUniqueOrThrow({ where: { code }, select: { id: true } })
  const affiliation = await db.organizationAffiliation.findFirst({
    where: { userId, organizationId: organization },
    select: { id: true },
  })
  if (affiliation) {
    await db.roleGrant.create({ data: { affiliationId: affiliation.id, roleId: role.id } })
    return
  }
  await db.organizationAffiliation.create({
    data: { userId, organizationId: organization, dataScope, grants: { create: { roleId: role.id } } },
  })
}

async function grantsOf(
  app: INestApplication,
  userId: string,
): Promise<Array<{ organizationId: string; dataScope: string; roles: string[] }>> {
  const rows = await app.get(PrismaService).organizationAffiliation.findMany({
    where: { userId },
    include: { grants: { include: { role: { select: { code: true } } } } },
    orderBy: { id: 'asc' },
  })
  return rows.map((row) => ({
    organizationId: row.organizationId,
    dataScope: row.dataScope,
    roles: row.grants.map((grant) => grant.role.code).sort(),
  }))
}

/** 全库仍启用的三员持有者人数，与服务里的计数同一口径。 */
async function enabledHolders(db: PrismaService, code: PresetAdminRoleCode): Promise<number> {
  return db.user.count({
    where: {
      enabled: true,
      affiliations: { some: { grants: { some: { role: { code, preset: true } } } } },
    },
  })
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

async function temporaryField(
  app: INestApplication,
  nowMs: number,
  options: { meetsAdminTier: boolean; changedAt?: number },
): Promise<PlainUser> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const password = options.meetsAdminTier ? TEMP_PASSWORD : FIELD_PASSWORD
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `一线${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(password),
      mustChangePassword: false,
      passwordChangedAt: new Date(options.changedAt ?? nowMs),
      passwordMeetsAdminTier: options.meetsAdminTier,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'org',
          grants: {
            create: {
              role: {
                create: {
                  code: `t174f-${loginName}`,
                  displayName: `一线${loginName}`,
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
  return { id, loginName, password }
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

async function childOrg(
  app: INestApplication,
  displayName: string,
  enabled = true,
): Promise<{ id: string; displayName: string }> {
  const db = app.get(PrismaService)
  const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
  return db.organization.create({
    data: { displayName, parentId: root.id, enabled },
    select: { id: true, displayName: true },
  })
}

async function customRole(
  app: INestApplication,
  code: string,
  permissions: string[],
): Promise<{ id: string; code: string }> {
  const db = app.get(PrismaService)
  return db.role.create({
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
): Promise<number> {
  const rows = await app.get(PrismaService).$queryRaw<{ id: number }[]>`
    INSERT INTO "EnforcementPoint"
      ("name", "location", "organizationId", "createdById", "clearance", "categories")
    VALUES (
      ${name},
      ST_SetSRID(ST_Point(113.27, 23.14), 4326)::geography,
      ${organizationId},
      ${createdById},
      'routine',
      ARRAY[]::TEXT[]
    )
    RETURNING id`
  const id = rows[0]?.id
  if (id === undefined) throw new Error('点位没有写上')
  return id
}

void CountingAuditFailure
void MutableClock
