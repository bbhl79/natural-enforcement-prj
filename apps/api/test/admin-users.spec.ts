// 用户管理（#172，规格 §3、§12、§17、§22）。
// 系统管理员建立、改显示名、停用、重新启用、重置口令。安全管理员只读。
// 停用、重新启用、重置口令要免问窗口。临时用户不是四名种子用户。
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
import {
  PRESET_ADMIN_ROLE_CODES,
  createSeededTempDatabase,
  seedAdminUser,
  temporaryManager,
  withDatabaseUrl,
} from './seed-harness.js'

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

describe('建立用户时校验登录名', () => {
  it('不符合第 17 节、命中保留名，或与已停用用户相同，都拒绝且不新增用户；登录名由操作者填写，不从显示名生成，此时没有角色', async () => {
    const app = ctx.app
    const baseUrl = ctx.baseUrl
    if (!app || !baseUrl) throw new Error('应用未启动')
    const issuedAt = 1_700_300_100_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const local = await createApp({ logger: false, clock })
    try {
      await local.listen(0)
      const url = await local.getUrl()
      const db = local.get(PrismaService)
      const actor = await temporaryAdmin(local, issuedAt, 'sysadmin')
      const session = await adminLogin(local, url, actor, issuedAt)
      const taken = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
      const takenId = randomUUID()
      await db.user.create({
        data: {
          id: takenId,
          loginName: taken,
          displayName: '已停用占名',
          enabled: false,
          passwordHash: await createPasswordHasher().hash(TEMP_PASSWORD),
          mustChangePassword: false,
          passwordChangedAt: new Date(issuedAt),
        },
      })
      fixtures.user(takenId)
      const fresh = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
      const watched = ['zhangsan', 'ZhangSan', 'admin', 'root', 'field', 'sysadmin', 'secadmin', 'auditadmin', taken, fresh]

      for (const loginName of ['ZhangSan', '张三', 'a', '1380013800', '12345678901', 'ab c', ...['admin', 'root', 'field', 'sysadmin', 'secadmin', 'auditadmin'], taken]) {
        const before = await db.user.count({ where: { loginName } })
        const rejected = await postJson(url, '/api/admin/users', session.accessToken, {
          loginName,
          displayName: 'zhangsan',
          password: 'Abcd1234!',
        })
        expect(rejected.ok, loginName).toBe(false)
        expect(await rejected.text()).not.toContain('Abcd1234!')
        expect(await db.user.count({ where: { loginName } }), loginName).toBe(before)
      }
      expect(await db.user.count({ where: { loginName: { in: ['zhangsan', 'ZhangSan'] } } })).toBe(0)

      const created = await postJson(url, '/api/admin/users', session.accessToken, {
        loginName: fresh,
        displayName: 'zhangsan',
        password: 'Abcd1234!',
      })
      expect(created.status).toBe(201)
      const body = (await created.json()) as {
        id?: string
        loginName?: string
        displayName?: string
        enabled?: boolean
        password?: string
        passwordHash?: string
      }
      if (body.id) fixtures.user(body.id)
      expect(body.loginName).toBe(fresh)
      expect(body.displayName).toBe('zhangsan')
      expect(body.enabled).toBe(true)
      expect(body.password).toBeUndefined()
      expect(body.passwordHash).toBeUndefined()
      expect(JSON.stringify(body)).not.toContain('Abcd1234!')
      const row = await db.user.findUniqueOrThrow({
        where: { loginName: fresh },
        select: {
          enabled: true,
          mustChangePassword: true,
          affiliations: { select: { grants: { select: { roleId: true } } } },
        },
      })
      expect(row.enabled).toBe(true)
      expect(row.mustChangePassword).toBe(true)
      expect(row.affiliations).toEqual([])
      expect(watched.includes(fresh)).toBe(true)
    } finally {
      clock.set({ epochMs: null })
      await local.close()
    }
  })
})

describe('重置口令按目标当前档位', () => {
  it('没有管理资格按一线档接受 8 位；有管理资格拒绝这 8 位并接受 12 位，旧访问令牌作废，下次登录必须先改密', async () => {
    const issuedAt = 1_700_300_200_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const actor = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const actorSession = await adminLogin(app, baseUrl, actor, issuedAt)
      await openWindow(baseUrl, actorSession.accessToken, actor.secret, issuedAt)
      const fieldUser = await temporaryBusiness(app)
      const fieldSession = await businessLogin(baseUrl, fieldUser)
      const adminUser = await temporaryAdmin(app, issuedAt, 'secadmin')
      const adminSession = await adminLogin(app, baseUrl, adminUser, issuedAt)

      const shortForAdmin = await postJson(baseUrl, `/api/admin/users/${adminUser.id}/reset-password`, actorSession.accessToken, {
        password: 'Abcd123!',
      })
      expect(shortForAdmin.ok).toBe(false)
      expect(await (await currentUser(baseUrl, adminSession.accessToken)).status).toBe(200)

      const fieldReset = await postJson(baseUrl, `/api/admin/users/${fieldUser.id}/reset-password`, actorSession.accessToken, {
        password: 'Abcd123!',
      })
      expect(fieldReset.status).toBe(200)
      expect(await fieldReset.text()).not.toContain('Abcd123!')
      expect(await (await currentUser(baseUrl, fieldSession.accessToken)).status).toBe(401)
      const fieldAgain = await businessLoginResponse(baseUrl, fieldUser.loginName, 'Abcd123!')
      expect(fieldAgain.status).toBe(200)
      const fieldBody = (await fieldAgain.json()) as { accessToken?: string; step?: string }
      expect(fieldBody.accessToken).toBeUndefined()
      expect(fieldBody.step).toBe('changePassword')

      const adminReset = await postJson(
        baseUrl,
        `/api/admin/users/${adminUser.id}/reset-password`,
        actorSession.accessToken,
        { password: 'Abcdef12345!' },
      )
      expect(adminReset.status).toBe(200)
      expect(await adminReset.text()).not.toContain('Abcdef12345!')
      expect(await (await currentUser(baseUrl, adminSession.accessToken)).status).toBe(401)
      const adminAgain = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: adminUser.loginName, password: 'Abcdef12345!', portal: 'admin' }),
      })
      expect(adminAgain.status).toBe(200)
      const adminStep = (await adminAgain.json()) as { stepToken?: string; step?: string }
      expect(adminStep.step).toBe('secondFactor')
      const afterFactor = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stepToken: adminStep.stepToken,
          totp: totpCode(adminUser.secret, totpStep(issuedAt) - 1),
        }),
      })
      expect(afterFactor.status).toBe(200)
      const forced = (await afterFactor.json()) as { accessToken?: string; step?: string }
      expect(forced.accessToken).toBeUndefined()
      expect(forced.step).toBe('changePassword')
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('审计写不进去则重置不生效', () => {
  it('口令不变，会话不结束', async () => {
    const issuedAt = 1_700_300_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const audit = new CountingAuditFailure(0)
    const app = await createApp({ logger: false, clock, auditFailure: audit })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const db = app.get(PrismaService)
      const actor = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const actorSession = await adminLogin(app, baseUrl, actor, issuedAt)
      await openWindow(baseUrl, actorSession.accessToken, actor.secret, issuedAt)
      const target = await temporaryBusiness(app)
      const targetSession = await businessLogin(baseUrl, target)
      const before = await db.user.findUniqueOrThrow({
        where: { id: target.id },
        select: { passwordHash: true, generation: true },
      })

      audit.arm(1)
      const blocked = await postJson(baseUrl, `/api/admin/users/${target.id}/reset-password`, actorSession.accessToken, {
        password: 'Abcd123!',
      })
      expect(blocked.ok).toBe(false)
      const after = await db.user.findUniqueOrThrow({
        where: { id: target.id },
        select: { passwordHash: true, generation: true, mustChangePassword: true },
      })
      expect(after.passwordHash).toBe(before.passwordHash)
      expect(after.generation).toBe(before.generation)
      expect(after.mustChangePassword).toBe(false)
      const session = await db.session.findFirstOrThrow({
        where: { userId: target.id },
        select: { revokedAt: true },
      })
      expect(session.revokedAt).toBeNull()
      expect(await (await currentUser(baseUrl, targetSession.accessToken)).status).toBe(200)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('改显示名和重新启用', () => {
  it('改显示名凭当前管理会话即可，登录名不变；重新启用要免问窗口，窗口未开时仍停用', async () => {
    const issuedAt = 1_700_300_600_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const db = app.get(PrismaService)
      const actor = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const session = await adminLogin(app, baseUrl, actor, issuedAt)
      const target = await temporaryPlain(app)

      const renamed = await postJson(baseUrl, `/api/admin/users/${target.id}/rename`, session.accessToken, {
        displayName: '新的显示名',
      })
      expect(renamed.status).toBe(200)
      const renamedBody = (await renamed.json()) as { loginName?: string; displayName?: string }
      expect(renamedBody).toEqual({ id: target.id, loginName: target.loginName, displayName: '新的显示名' })
      const row = await db.user.findUniqueOrThrow({
        where: { id: target.id },
        select: { loginName: true, displayName: true },
      })
      expect(row).toEqual({ loginName: target.loginName, displayName: '新的显示名' })

      const lockedName = await postJson(baseUrl, `/api/admin/users/${target.id}/rename`, session.accessToken, {
        loginName: `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`,
        displayName: '另一显示名',
      })
      expect(lockedName.status).toBe(400)
      expect(
        await db.user.findUniqueOrThrow({ where: { id: target.id }, select: { loginName: true, displayName: true } }),
      ).toEqual(row)

      await db.user.update({ where: { id: target.id }, data: { enabled: false } })
      const closed = await postJson(baseUrl, `/api/admin/users/${target.id}/enable`, session.accessToken, {})
      expect(closed.status).toBe(403)
      expect(await closed.json()).toMatchObject({ code: 'STEP_UP_REQUIRED' })
      expect(await enabledOf(db, target.id)).toBe(false)

      await openWindow(baseUrl, session.accessToken, actor.secret, issuedAt)
      const enabled = await postJson(baseUrl, `/api/admin/users/${target.id}/enable`, session.accessToken, {})
      expect(enabled.status).toBe(200)
      expect(await enabled.json()).toEqual({ id: target.id, enabled: true })
      expect(await enabledOf(db, target.id)).toBe(true)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('停用用户', () => {
  it('结束全部会话并作废步骤凭证；每个三员角色的最后一名启用用户不能停，也不能停自己', async () => {
    const issuedAt = 1_700_300_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    // 名额按全库计数。共享开发库里有其他文件留下的持有者，停用他们会互相打断；种子用户又不能动。
    // 这一条在临时库里跑：迁移后按当前种子变量播种，每个三员角色只有一名种子持有者。
    const database = await createSeededTempDatabase()
    const app = await withDatabaseUrl(database.url, () => createApp({ logger: false, clock })).catch(
      async (error: unknown) => {
        await database.drop()
        throw error
      },
    )
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const db = app.get(PrismaService)
      // 操作者只持有自定义角色，不占任何三员名额。
      const actor = await temporaryManager(db, issuedAt, ['user:manage'])
      const actorSession = await adminLogin(app, baseUrl, actor, issuedAt)
      await openWindow(baseUrl, actorSession.accessToken, actor.secret, issuedAt)

      const self = await postJson(baseUrl, `/api/admin/users/${actor.id}/disable`, actorSession.accessToken, {})
      expect(self.ok).toBe(false)
      expect(await enabledOf(db, actor.id)).toBe(true)

      for (const code of PRESET_ADMIN_ROLE_CODES) {
        const seed = await seedAdminUser(db, code)
        expect(await enabledPresetHolders(db, code), code).toEqual([seed.id])
        const rejected = await postJson(baseUrl, `/api/admin/users/${seed.id}/disable`, actorSession.accessToken, {})
        expect(rejected.status, code).toBe(409)
        expect(await enabledOf(db, seed.id), code).toBe(true)

        // 另有一名启用持有者时，临时持有者可以停。
        const other = await temporaryAdmin(app, issuedAt, code)
        const allowed = await postJson(baseUrl, `/api/admin/users/${other.id}/disable`, actorSession.accessToken, {})
        expect(allowed.status, code).toBe(200)
        expect(await enabledOf(db, other.id), code).toBe(false)
        expect(await enabledPresetHolders(db, code), code).toEqual([seed.id])
      }

      const target = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const targetSession = await adminLogin(app, baseUrl, target, issuedAt)
      const pending = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: target.loginName, password: target.password, portal: 'admin' }),
      })
      const step = (await pending.json()) as { stepToken?: string; step?: string }
      expect(step.step).toBe('secondFactor')
      const disabled = await postJson(baseUrl, `/api/admin/users/${target.id}/disable`, actorSession.accessToken, {})
      expect(disabled.status).toBe(200)
      expect(await enabledOf(db, target.id)).toBe(false)
      expect(await (await currentUser(baseUrl, targetSession.accessToken)).status).toBe(401)
      const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, totp: totpCode(target.secret, totpStep(issuedAt) - 1) }),
      })
      expect(submitted.status).toBe(401)
      const again = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: target.loginName, password: target.password, portal: 'admin' }),
      })
      expect(again.status).toBe(401)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
      await database.drop()
    }
  }, 180_000)
})

describe('安全管理员只读，审计管理员不能改', () => {
  it('两人的令牌都不能建立、改显示名、停用、重新启用或重置口令；只读结果不含口令哈希、动态口令种子和恢复码', async () => {
    const issuedAt = 1_700_300_500_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const db = app.get(PrismaService)
      const target = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const before = await db.user.findUniqueOrThrow({
        where: { id: target.id },
        select: { displayName: true, enabled: true, passwordHash: true },
      })
      const fresh = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`

      for (const code of ['secadmin', 'auditadmin'] as const) {
        const actor = await temporaryAdmin(app, issuedAt, code)
        const session = await adminLogin(app, baseUrl, actor, issuedAt)
        await openWindow(baseUrl, session.accessToken, actor.secret, issuedAt)
        const writes = [
          postJson(baseUrl, '/api/admin/users', session.accessToken, {
            loginName: fresh,
            displayName: '不应建立',
            password: 'Abcd1234!',
          }),
          postJson(baseUrl, `/api/admin/users/${target.id}/rename`, session.accessToken, { displayName: '被改过' }),
          postJson(baseUrl, `/api/admin/users/${target.id}/disable`, session.accessToken, {}),
          postJson(baseUrl, `/api/admin/users/${target.id}/enable`, session.accessToken, {}),
          postJson(baseUrl, `/api/admin/users/${target.id}/reset-password`, session.accessToken, {
            password: 'Abcd1234!',
          }),
        ]
        for (const pending of writes) {
          const response = await pending
          expect(response.ok, `${code} ${response.status}`).toBe(false)
        }
      }

      const reader = await temporaryAdmin(app, issuedAt, 'secadmin')
      const readerSession = await adminLogin(app, baseUrl, reader, issuedAt)
      const listed = await fetch(`${baseUrl}/api/admin/users`, {
        headers: { authorization: `Bearer ${readerSession.accessToken}` },
      })
      expect(listed.status).toBe(200)
      const text = await listed.text()
      expect(text).not.toContain(before.passwordHash)
      expect(text).not.toMatch(/totpSecret|recoveryCodes|passwordHash/)
      const rows = JSON.parse(text) as { users: { id: string; loginName: string; presetAdminRole: string | null }[] }
      const found = rows.users.find((row) => row.id === target.id)
      expect(found).toMatchObject({ loginName: target.loginName, presetAdminRole: 'sysadmin' })

      const after = await db.user.findUniqueOrThrow({
        where: { id: target.id },
        select: { displayName: true, enabled: true, passwordHash: true },
      })
      expect(after).toEqual(before)
      expect(await db.user.findUnique({ where: { loginName: fresh }, select: { id: true } })).toBeNull()
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

describe('停用用户要过免问窗口', () => {
  it('窗口未开时返回 403 且 code 为 STEP_UP_REQUIRED，用户仍启用；没有 user:manage 的会话做同一件事，403 的 code 不是 STEP_UP_REQUIRED', async () => {
    const issuedAt = 1_700_300_000_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const db = app.get(PrismaService)
      const actor = await temporaryAdmin(app, issuedAt, 'sysadmin')
      const target = await temporaryPlain(app)
      const session = await adminLogin(app, baseUrl, actor, issuedAt)

      const closed = await postJson(baseUrl, `/api/admin/users/${target.id}/disable`, session.accessToken, {})
      const closedBody = (await closed.json()) as { code?: string }
      expect(closed.status).toBe(403)
      expect(closedBody.code).toBe('STEP_UP_REQUIRED')
      expect(await enabledOf(db, target.id)).toBe(true)

      const reader = await temporaryAdmin(app, issuedAt, 'secadmin')
      const readerSession = await adminLogin(app, baseUrl, reader, issuedAt)
      const opened = await postJson(baseUrl, '/api/admin/step-up', readerSession.accessToken, {
        totp: totpCode(reader.secret, totpStep(issuedAt) + 1),
      })
      expect(opened.status).toBe(200)
      const denied = await postJson(baseUrl, `/api/admin/users/${target.id}/disable`, readerSession.accessToken, {})
      const deniedBody = (await denied.json()) as { code?: string }
      expect(denied.status).toBe(403)
      expect(deniedBody.code).not.toBe('STEP_UP_REQUIRED')
      expect(await enabledOf(db, target.id)).toBe(true)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

function currentUser(baseUrl: string, accessToken: string): Promise<Response> {
  return fetch(`${baseUrl}/auth/me`, { headers: { authorization: `Bearer ${accessToken}` } })
}

function businessLoginResponse(baseUrl: string, loginName: string, password: string): Promise<Response> {
  return fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName, password, portal: 'business' }),
  })
}

async function businessLogin(
  baseUrl: string,
  user: { loginName: string; password: string },
): Promise<{ accessToken: string }> {
  const login = await businessLoginResponse(baseUrl, user.loginName, user.password)
  expect(login.status).toBe(200)
  const body = (await login.json()) as { accessToken?: string }
  expect(body.accessToken).toBeTruthy()
  return { accessToken: body.accessToken ?? '' }
}

async function openWindow(baseUrl: string, accessToken: string, secret: Uint8Array, nowMs: number): Promise<void> {
  const opened = await postJson(baseUrl, '/api/admin/step-up', accessToken, {
    totp: totpCode(secret, totpStep(nowMs) + 1),
  })
  expect(opened.status).toBe(200)
}

function postJson(baseUrl: string, path: string, accessToken: string, body: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify(body),
  })
}

async function enabledPresetHolders(db: PrismaService, code: string): Promise<string[]> {
  const rows = await db.user.findMany({
    where: {
      enabled: true,
      affiliations: { some: { grants: { some: { role: { code, preset: true } } } } },
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  })
  return rows.map((row) => row.id)
}

async function enabledOf(db: PrismaService, userId: string): Promise<boolean> {
  const row = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { enabled: true } })
  return row.enabled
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
  expect(login.status).toBe(200)
  const step = (await login.json()) as { stepToken?: string }
  const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stepToken: step.stepToken, totp: totpCode(user.secret, totpStep(nowMs)) }),
  })
  expect(submitted.status).toBe(200)
  const body = (await submitted.json()) as { accessToken?: string }
  const row = await app.get(PrismaService).session.findFirstOrThrow({
    where: { userId: user.id, revokedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  })
  return { accessToken: body.accessToken ?? '', sessionId: row.id }
}

async function temporaryAdmin(
  app: INestApplication,
  nowMs: number,
  roleCode: 'sysadmin' | 'secadmin' | 'auditadmin',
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
  fixtures.user(id, loginName)
  return { id, loginName, password: TEMP_PASSWORD, secret }
}

async function temporaryBusiness(app: INestApplication): Promise<{ id: string; loginName: string; password: string }> {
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
      passwordMeetsAdminTier: true,
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `t172-${loginName}`,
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
  fixtures.user(id, loginName)
  await fixtures.roleByCode(db, `t172-${loginName}`)
  return { id, loginName, password: TEMP_PASSWORD }
}

async function temporaryPlain(app: INestApplication): Promise<{ id: string; loginName: string }> {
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
    },
  })
  fixtures.user(id, loginName)
  return { id, loginName }
}
