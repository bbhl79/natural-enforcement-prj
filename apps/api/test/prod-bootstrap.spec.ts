// 生产引导与主机解绑（#179，规格 §17–§20）。
// 只在临时库上跑这两条命令和种子，用完销毁。不触共享开发库，也不清空共享审计表。
import { randomInt, randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it } from 'vitest'
import { Redis } from 'ioredis'
import { createApp } from '../src/bootstrap.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import {
  createTempDatabase,
  invokeSeed,
  migrateDatabase,
  openPrisma,
  runCommand,
  seedEnv,
  type CommandResult,
} from './seed-harness.js'
import { fixtures } from './fixture-ledger.js'

const SLOW_QEMU_TIMEOUT_MS = 60_000
const TOTP_KEY = 'ab'.repeat(32)
const ROLES = ['sysadmin', 'secadmin', 'auditadmin'] as const
const DISPLAY = {
  sysadmin: '系统管理员',
  secadmin: '安全管理员',
  auditadmin: '审计管理员',
} as const
const NEXT_PASSWORD = 'ChangedAdmin1!x'

const drops: Array<() => Promise<void>> = []

afterAll(async () => {
  for (const drop of drops) await drop()
  // 本文件的数据都造在临时库里，开发库里没有可删的夹具；账上记的只是这些临时用户在共享 Redis 里留下的键。
  await fixtures.cleanup()
}, SLOW_QEMU_TIMEOUT_MS * 2)

/** 每条用例自己的空库。审计只追加，不在用例之间删行。 */
async function freshDatabase(): Promise<string> {
  const created = await createTempDatabase()
  drops.push(created.drop)
  const migrated = await migrateDatabase(created.url)
  if (migrated.code !== 0) {
    await created.drop()
    throw new Error(migrated.stderr || migrated.stdout)
  }
  return created.url
}

function phone(): string {
  return `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
}

function adminPassword(): string {
  return `Aa1!${randomUUID().replace(/-/g, '')}zZ`
}

function trio(): { sysadmin: string; secadmin: string; auditadmin: string; passwords: Record<string, string> } {
  const sysadmin = phone()
  const secadmin = phone()
  const auditadmin = phone()
  return {
    sysadmin,
    secadmin,
    auditadmin,
    passwords: {
      NE_BOOTSTRAP_SYSADMIN_PASSWORD: adminPassword(),
      NE_BOOTSTRAP_SECADMIN_PASSWORD: adminPassword(),
      NE_BOOTSTRAP_AUDITADMIN_PASSWORD: adminPassword(),
    },
  }
}

function commandEnv(url: string, overrides: Record<string, string | undefined>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: url }
  for (const key of Object.keys(env)) {
    if (key.startsWith('NE_BOOTSTRAP_') || key.startsWith('NE_HOST_') || key.startsWith('NE_SEED_')) {
      delete env[key]
    }
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return env
}

function invokeBootstrap(url: string, overrides: Record<string, string | undefined>): Promise<CommandResult> {
  return runCommand('pnpm', ['--filter', '@ne/api', 'run', 'bootstrap'], commandEnv(url, overrides))
}

function invokeHostUnbind(url: string, overrides: Record<string, string | undefined>): Promise<CommandResult> {
  return runCommand('pnpm', ['--filter', '@ne/api', 'run', 'host-unbind'], commandEnv(url, overrides))
}

function material(operator?: string): Record<string, string | undefined> {
  const names = trio()
  return {
    NE_BOOTSTRAP_SYSADMIN_LOGIN: names.sysadmin,
    NE_BOOTSTRAP_SECADMIN_LOGIN: names.secadmin,
    NE_BOOTSTRAP_AUDITADMIN_LOGIN: names.auditadmin,
    ...names.passwords,
    NE_BOOTSTRAP_OPERATOR: operator,
  }
}

async function counts(url: string): Promise<{ users: number; affiliations: number; grants: number; audits: number }> {
  const db = openPrisma(url)
  try {
    const [users, affiliations, grants, audits] = await Promise.all([
      db.user.count(),
      db.organizationAffiliation.count(),
      db.roleGrant.count(),
      db.auditRecord.count(),
    ])
    return { users, affiliations, grants, audits }
  } finally {
    await db.$disconnect()
  }
}

describe('生产引导', () => {
  it('库里已有任何用户时拒绝，该用户不变，也不写初始化审计', async () => {
    const url = await freshDatabase()
    const db = openPrisma(url)
    const existingLogin = phone()
    const existingHash = await createPasswordHasher().hash(adminPassword())
    try {
      await db.user.create({
        data: {
          loginName: existingLogin,
          displayName: '已有用户',
          enabled: true,
          passwordHash: existingHash,
          mustChangePassword: false,
          totpSecret: 'kept-secret',
        },
      })
    } finally {
      await db.$disconnect()
    }

    const result = await invokeBootstrap(url, material())
    expect(result.code, result.stderr).not.toBe(0)
    expect(result.stdout + result.stderr).not.toContain('NE_BOOTSTRAP_SYSADMIN_PASSWORD')

    const after = openPrisma(url)
    try {
      const users = await after.user.findMany()
      expect(users).toHaveLength(1)
      expect(users[0]?.loginName).toBe(existingLogin)
      expect(users[0]?.passwordHash).toBe(existingHash)
      expect(users[0]?.totpSecret).toBe('kept-secret')
      expect(users[0]?.mustChangePassword).toBe(false)
      expect(await after.auditRecord.count({ where: { eventType: 'initialized' } })).toBe(0)
      expect(await after.organizationAffiliation.count()).toBe(0)
      expect(await after.roleGrant.count()).toBe(0)
    } finally {
      await after.$disconnect()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('空库引导一次：三名用户、根归属、预置授予、一条空操作者的初始化审计；首次登录先改密再绑定，当次看到恢复码明文，之后读不到', async () => {
    const url = await freshDatabase()
    const names = material('值班操作者')
    const started = Date.now()
    const result = await invokeBootstrap(url, names)
    expect(result.code, `${result.stderr}\n${result.stdout}`).toBe(0)
    expect(result.stdout).toContain('"bootstrapped":true')
    for (const key of [
      'NE_BOOTSTRAP_SYSADMIN_PASSWORD',
      'NE_BOOTSTRAP_SECADMIN_PASSWORD',
      'NE_BOOTSTRAP_AUDITADMIN_PASSWORD',
    ]) {
      expect(result.stdout).not.toContain(names[key])
      expect(result.stderr).not.toContain(names[key])
    }

    const db = openPrisma(url)
    try {
      const users = await db.user.findMany({
        include: {
          affiliations: { include: { organization: true, grants: { include: { role: true } } } },
          passwordHistory: true,
        },
      })
      expect(users).toHaveLength(3)
      const expected = [
        { login: names.NE_BOOTSTRAP_SYSADMIN_LOGIN!, role: 'sysadmin' as const },
        { login: names.NE_BOOTSTRAP_SECADMIN_LOGIN!, role: 'secadmin' as const },
        { login: names.NE_BOOTSTRAP_AUDITADMIN_LOGIN!, role: 'auditadmin' as const },
      ]
      for (const want of expected) {
        const user = users.find((row) => row.loginName === want.login)
        expect(user, want.role).toBeTruthy()
        if (!user) continue
        expect(user.displayName).toBe(DISPLAY[want.role])
        expect(user.enabled).toBe(true)
        expect(user.totpSecret).toBeNull()
        expect(user.mustChangePassword).toBe(true)
        expect(user.passwordMeetsAdminTier).toBe(true)
        expect(user.passwordChangedAt).not.toBeNull()
        expect(user.passwordHash.startsWith('$argon2id$')).toBe(true)
        expect(user.passwordHistory.map((row) => row.passwordHash)).toEqual([user.passwordHash])
        expect(user.affiliations).toHaveLength(1)
        expect(user.affiliations[0]?.organization.isRoot).toBe(true)
        expect(user.affiliations[0]?.organization.displayName).toBe('广州市规划和自然资源局')
        expect(user.affiliations[0]?.dataScope).toBe('all')
        expect(user.affiliations[0]?.grants.map((grant) => grant.role.code)).toEqual([want.role])
      }
      const roots = await db.organization.count({ where: { isRoot: true } })
      expect(roots).toBe(1)
      const audits = await db.auditRecord.findMany({ where: { eventType: 'initialized' } })
      expect(audits).toHaveLength(1)
      const audit = audits[0]!
      expect(audit.success).toBe(true)
      expect(audit.actorLogin).toBeNull()
      expect(audit.actorDisplay).toBeNull()
      expect(audit.targetLogin).toBeNull()
      expect(audit.targetDisplay).toBeNull()
      expect(audit.sourceNote).toBe('值班操作者')
      expect(audit.occurredAt.getTime()).toBeGreaterThanOrEqual(started - 5_000)
      const snapshot = JSON.stringify(audit.afterSnapshot)
      for (const want of expected) {
        expect(snapshot).toContain(want.login)
        expect(snapshot).toContain(DISPLAY[want.role])
        expect(snapshot).toContain(want.role)
      }
      for (const key of [
        'NE_BOOTSTRAP_SYSADMIN_PASSWORD',
        'NE_BOOTSTRAP_SECADMIN_PASSWORD',
        'NE_BOOTSTRAP_AUDITADMIN_PASSWORD',
      ] as const) {
        expect(snapshot).not.toContain(names[key])
      }
      expect(snapshot).not.toMatch(/argon2|totp|recovery/i)
    } finally {
      await db.$disconnect()
    }

    await expectFirstLogin(url, names.NE_BOOTSTRAP_SYSADMIN_LOGIN!, names.NE_BOOTSTRAP_SYSADMIN_PASSWORD!)
    await expectFirstLogin(url, names.NE_BOOTSTRAP_SECADMIN_LOGIN!, names.NE_BOOTSTRAP_SECADMIN_PASSWORD!)
    await expectFirstLogin(url, names.NE_BOOTSTRAP_AUDITADMIN_LOGIN!, names.NE_BOOTSTRAP_AUDITADMIN_PASSWORD!)
  }, SLOW_QEMU_TIMEOUT_MS * 4)

  it('没有操作者变量时来源说明为空', async () => {
    const url = await freshDatabase()
    const result = await invokeBootstrap(url, material(undefined))
    expect(result.code, result.stderr).toBe(0)
    const db = openPrisma(url)
    try {
      const audit = await db.auditRecord.findFirstOrThrow({ where: { eventType: 'initialized' } })
      expect(audit.sourceNote).toBeNull()
    } finally {
      await db.$disconnect()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('拒绝保留登录名，也拒绝不是大陆手机号或至少两个小写字母的登录名', async () => {
    const url = await freshDatabase()
    const reserved = ['admin', 'root', 'field', 'sysadmin', 'secadmin', 'auditadmin', 'A', '138-0000', '1', '张三']
    for (const bad of reserved) {
      const names = material()
      const slots = ['NE_BOOTSTRAP_SYSADMIN_LOGIN', 'NE_BOOTSTRAP_SECADMIN_LOGIN', 'NE_BOOTSTRAP_AUDITADMIN_LOGIN']
      names[slots[reserved.indexOf(bad) % slots.length]!] = bad
      const result = await invokeBootstrap(url, names)
      expect(result.code, `${bad}: ${result.stderr}`).not.toBe(0)
      expect(await counts(url)).toEqual({ users: 0, affiliations: 0, grants: 0, audits: 0 })
    }
  }, SLOW_QEMU_TIMEOUT_MS * 6)

  it('三名登录名有任何两个相同就整笔拒绝', async () => {
    const url = await freshDatabase()
    const names = material()
    names.NE_BOOTSTRAP_AUDITADMIN_LOGIN = names.NE_BOOTSTRAP_SYSADMIN_LOGIN
    const result = await invokeBootstrap(url, names)
    expect(result.code, result.stderr).not.toBe(0)
    expect(await counts(url)).toEqual({ users: 0, affiliations: 0, grants: 0, audits: 0 })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('初始口令达不到管理档就拒绝', async () => {
    const url = await freshDatabase()
    const weak = ['short', 'alllowercase1', 'NOLOWERHERE!!', 'n0specialchar', 'a'.repeat(129) + 'A1!']
    for (const password of weak) {
      const names = material()
      names.NE_BOOTSTRAP_SECADMIN_PASSWORD = password
      const result = await invokeBootstrap(url, names)
      expect(result.code, password).not.toBe(0)
      expect(await counts(url)).toEqual({ users: 0, affiliations: 0, grants: 0, audits: 0 })
    }
  }, SLOW_QEMU_TIMEOUT_MS * 3)

  it('缺任一登录名或口令都拒绝，不写任何东西', async () => {
    const url = await freshDatabase()
    const required = [
      'NE_BOOTSTRAP_SYSADMIN_LOGIN',
      'NE_BOOTSTRAP_SYSADMIN_PASSWORD',
      'NE_BOOTSTRAP_SECADMIN_LOGIN',
      'NE_BOOTSTRAP_SECADMIN_PASSWORD',
      'NE_BOOTSTRAP_AUDITADMIN_LOGIN',
      'NE_BOOTSTRAP_AUDITADMIN_PASSWORD',
    ]
    for (const key of required) {
      for (const value of [undefined, '']) {
        const names = material()
        names[key] = value
        const result = await invokeBootstrap(url, names)
        expect(result.code, `${key}=${String(value)}`).not.toBe(0)
        expect(await counts(url)).toEqual({ users: 0, affiliations: 0, grants: 0, audits: 0 })
      }
    }
  }, SLOW_QEMU_TIMEOUT_MS * 4)

  it('第二次引导被拒绝，第一次的哈希、绑定、强制改密和授予保持不变', async () => {
    const url = await freshDatabase()
    const names = material()
    const first = await invokeBootstrap(url, names)
    expect(first.code, first.stderr).toBe(0)
    const before = await fingerprint(url)
    const second = await invokeBootstrap(url, material())
    expect(second.code, second.stderr).not.toBe(0)
    expect(await fingerprint(url)).toEqual(before)
    const db = openPrisma(url)
    try {
      expect(await db.auditRecord.count({ where: { eventType: 'initialized' } })).toBe(1)
    } finally {
      await db.$disconnect()
    }
  }, SLOW_QEMU_TIMEOUT_MS * 2)

  it('种子在已经引导的库上不改这三名用户，也不写初始化审计', async () => {
    const url = await freshDatabase()
    const names = material()
    const boot = await invokeBootstrap(url, names)
    expect(boot.code, boot.stderr).toBe(0)
    const before = await fingerprint(url)
    const seeded = await invokeSeed(
      seedEnv(url, {
        NE_SEED_MARK: 'dev',
        NE_SEED_FIELD_LOGIN: phone(),
        NE_SEED_SYSADMIN_LOGIN: phone(),
        NE_SEED_SECADMIN_LOGIN: phone(),
        NE_SEED_AUDITADMIN_LOGIN: phone(),
        NE_SEED_FIELD_PASSWORD: 'FieldPassw0rd!x',
        NE_SEED_SYSADMIN_PASSWORD: adminPassword(),
        NE_SEED_SECADMIN_PASSWORD: adminPassword(),
        NE_SEED_AUDITADMIN_PASSWORD: adminPassword(),
        NE_SEED_SYSADMIN_TOTP: 'sysadmin-totp-secret',
        NE_SEED_SECADMIN_TOTP: 'secadmin-totp-secret',
        NE_SEED_AUDITADMIN_TOTP: 'auditadmin-totp-secret',
        TOTP_ENCRYPTION_KEY: TOTP_KEY,
      }),
    )
    expect(seeded.code, seeded.stderr).toBe(0)
    const after = await fingerprint(url)
    for (const login of [
      names.NE_BOOTSTRAP_SYSADMIN_LOGIN!,
      names.NE_BOOTSTRAP_SECADMIN_LOGIN!,
      names.NE_BOOTSTRAP_AUDITADMIN_LOGIN!,
    ]) {
      expect(after.get(login)).toEqual(before.get(login))
    }
    const db = openPrisma(url)
    try {
      expect(await db.auditRecord.count({ where: { eventType: 'initialized' } })).toBe(1)
      expect(await db.user.count()).toBe(7)
    } finally {
      await db.$disconnect()
    }
  }, SLOW_QEMU_TIMEOUT_MS * 3)

  it('引导事务里审计写失败时不留用户、归属、授予和审计，根与预置角色还在', async () => {
    const url = await freshDatabase()
    const result = await invokeBootstrap(url, { ...material(), NE_BOOTSTRAP_AUDIT_FAIL: '1' })
    expect(result.code, result.stderr).not.toBe(0)
    expect(await counts(url)).toEqual({ users: 0, affiliations: 0, grants: 0, audits: 0 })
    const db = openPrisma(url)
    try {
      expect(await db.organization.count({ where: { isRoot: true, displayName: '广州市规划和自然资源局' } })).toBe(1)
      const roles = await db.role.findMany({ where: { preset: true }, select: { code: true } })
      expect(roles.map((role) => role.code).sort()).toEqual([...ROLES].sort())
    } finally {
      await db.$disconnect()
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('主机解绑', () => {
  it('只解除一名启用中已绑定的安全管理员：作废恢复码、结束活跃会话，不改口令、锁定和角色；审计操作者为空；提交后才写 Redis', async () => {
    const url = await freshDatabase()
    const now = new Date()
    const future = new Date(now.getTime() + 60 * 60 * 1000)
    const past = new Date(now.getTime() - 60 * 60 * 1000)
    const secadmin = await insertBound(url, 'secadmin', { lockedUntil: future, live: true, expired: true })
    const hashBefore = secadmin.passwordHash
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379', { maxRetriesPerRequest: 1 })
    const key = `${prefix}:auth:generation:${secadmin.id}`
    await redis.del(key)
    try {
      const ok = await invokeHostUnbind(url, {
        NE_HOST_UNBIND_LOGIN: secadmin.loginName,
        NE_HOST_OPERATOR: '机房值班',
      })
      expect(ok.code, `${ok.stderr}\n${ok.stdout}`).toBe(0)
      expect(ok.stdout + ok.stderr).not.toContain(secadmin.secretText)

      const db = openPrisma(url)
      try {
        const user = await db.user.findUniqueOrThrow({ where: { id: secadmin.id } })
        expect(user.totpSecret).toBeNull()
        expect(user.passwordHash).toBe(hashBefore)
        expect(user.mustChangePassword).toBe(false)
        expect(user.lockedUntil?.toISOString()).toBe(future.toISOString())
        expect(user.generation).toBe(secadmin.generation + 1)
        const codes = await db.recoveryCode.findMany({ where: { userId: secadmin.id } })
        expect(codes).toHaveLength(2)
        expect(codes.every((row) => row.consumedAt !== null)).toBe(true)
        const sessions = await db.session.findMany({ where: { userId: secadmin.id } })
        const live = sessions.find((row) => row.refreshHash === 'live')
        const expired = sessions.find((row) => row.refreshHash === 'expired')
        expect(live?.revokedAt).not.toBeNull()
        expect(live?.generation).toBe(user.generation)
        expect(expired?.revokedAt).toBeNull()
        const grants = await db.roleGrant.findMany({
          where: { affiliation: { userId: secadmin.id } },
          include: { role: true },
        })
        expect(grants.map((grant) => grant.role.code)).toEqual(['secadmin'])
        const audits = await db.auditRecord.findMany({ where: { eventType: 'mfa.unbound' } })
        expect(audits).toHaveLength(1)
        expect(audits[0]?.actorLogin).toBeNull()
        expect(audits[0]?.actorDisplay).toBeNull()
        expect(audits[0]?.targetLogin).toBe(secadmin.loginName)
        expect(audits[0]?.targetDisplay).toBe(DISPLAY.secadmin)
        expect(audits[0]?.sourceNote).toBe('机房值班')
        const snapshot = audits[0]?.afterSnapshot as {
          recoveryCodesVoided?: boolean
          sessionsEnded?: boolean
          generation?: number
        }
        expect(snapshot).toMatchObject({
          recoveryCodesVoided: true,
          sessionsEnded: true,
          generation: user.generation,
        })
        expect(JSON.stringify(audits[0])).not.toContain(secadmin.secretText)
      } finally {
        await db.$disconnect()
      }
      expect(await redis.get(key)).toBe(String(secadmin.generation + 1))
      void past
    } finally {
      redis.disconnect()
    }
  }, SLOW_QEMU_TIMEOUT_MS * 2)

  it('没有操作者变量时解绑审计的来源说明为空', async () => {
    const url = await freshDatabase()
    const secadmin = await insertBound(url, 'secadmin', { live: true })
    const result = await invokeHostUnbind(url, { NE_HOST_UNBIND_LOGIN: secadmin.loginName })
    expect(result.code, result.stderr).toBe(0)
    const db = openPrisma(url)
    try {
      const audit = await db.auditRecord.findFirstOrThrow({ where: { eventType: 'mfa.unbound' } })
      expect(audit.sourceNote).toBeNull()
    } finally {
      await db.$disconnect()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('点名审计管理员、系统管理员或非三员都拒绝，绑定不变，不新增审计', async () => {
    const url = await freshDatabase()
    const auditadmin = await insertBound(url, 'auditadmin', { live: true })
    const sysadmin = await insertBound(url, 'sysadmin', { live: true })
    const field = await insertBound(url, null, { live: true })
    for (const person of [auditadmin, sysadmin, field]) {
      const before = await boundState(url, person.id)
      const result = await invokeHostUnbind(url, { NE_HOST_UNBIND_LOGIN: person.loginName, NE_HOST_OPERATOR: '机房' })
      expect(result.code, person.loginName).not.toBe(0)
      expect(await boundState(url, person.id)).toEqual(before)
      const db = openPrisma(url)
      try {
        expect(await db.auditRecord.count({ where: { eventType: 'mfa.unbound' } })).toBe(0)
      } finally {
        await db.$disconnect()
      }
    }
  }, SLOW_QEMU_TIMEOUT_MS * 2)

  it('停用的安全管理员，以及尚未绑定的启用安全管理员，都拒绝且不写审计', async () => {
    const url = await freshDatabase()
    const disabled = await insertBound(url, 'secadmin', { enabled: false, live: true })
    const unbound = await insertBound(url, 'secadmin', { totp: false, live: true })
    for (const person of [disabled, unbound]) {
      const before = await boundState(url, person.id)
      const result = await invokeHostUnbind(url, { NE_HOST_UNBIND_LOGIN: person.loginName })
      expect(result.code, person.loginName).not.toBe(0)
      expect(await boundState(url, person.id)).toEqual(before)
    }
    const db = openPrisma(url)
    try {
      expect(await db.auditRecord.count()).toBe(0)
    } finally {
      await db.$disconnect()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('停用组织上的安全管理员授予仍算持有该角色', async () => {
    const url = await freshDatabase()
    const db = openPrisma(url)
    const secadmin = await insertBound(url, 'secadmin', { live: true })
    try {
      const root = await db.organization.findFirstOrThrow({ where: { isRoot: true } })
      await db.$executeRaw`ALTER TABLE "Organization" DISABLE TRIGGER USER`
      try {
        await db.organization.update({
          where: { id: root.id },
          data: { enabled: false, disabledReason: 'self' },
        })
      } finally {
        await db.$executeRaw`ALTER TABLE "Organization" ENABLE TRIGGER USER`
      }
    } finally {
      await db.$disconnect()
    }
    try {
      const result = await invokeHostUnbind(url, { NE_HOST_UNBIND_LOGIN: secadmin.loginName })
      expect(result.code, result.stderr).toBe(0)
      const after = openPrisma(url)
      try {
        const user = await after.user.findUniqueOrThrow({ where: { id: secadmin.id } })
        expect(user.totpSecret).toBeNull()
      } finally {
        await after.$disconnect()
      }
    } finally {
      const restore = openPrisma(url)
      try {
        const root = await restore.organization.findFirstOrThrow({ where: { isRoot: true } })
        await restore.$executeRaw`ALTER TABLE "Organization" DISABLE TRIGGER USER`
        try {
          await restore.organization.update({
            where: { id: root.id },
            data: { enabled: true, disabledReason: null },
          })
        } finally {
          await restore.$executeRaw`ALTER TABLE "Organization" ENABLE TRIGGER USER`
        }
      } finally {
        await restore.$disconnect()
      }
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('缺少点名、点名不存在时拒绝，已有绑定不变', async () => {
    const url = await freshDatabase()
    const secadmin = await insertBound(url, 'secadmin', { live: true })
    const before = await boundState(url, secadmin.id)
    const missing = await invokeHostUnbind(url, { NE_HOST_UNBIND_LOGIN: phone() })
    expect(missing.code).not.toBe(0)
    const empty = await invokeHostUnbind(url, { NE_HOST_UNBIND_LOGIN: '' })
    expect(empty.code).not.toBe(0)
    const absent = await invokeHostUnbind(url, {})
    expect(absent.code).not.toBe(0)
    expect(await boundState(url, secadmin.id)).toEqual(before)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('解绑事务里审计写失败时种子、恢复码、会话和世代号都保持，也不写 Redis', async () => {
    const url = await freshDatabase()
    const secadmin = await insertBound(url, 'secadmin', { live: true, lockedUntil: new Date(Date.now() + 60_000) })
    const before = await boundState(url, secadmin.id)
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    const redis = new Redis(process.env.REDIS_URL ?? 'redis://redis:6379', { maxRetriesPerRequest: 1 })
    const key = `${prefix}:auth:generation:${secadmin.id}`
    await redis.del(key)
    try {
      const result = await invokeHostUnbind(url, {
        NE_HOST_UNBIND_LOGIN: secadmin.loginName,
        NE_HOST_UNBIND_AUDIT_FAIL: '1',
      })
      expect(result.code, result.stderr).not.toBe(0)
      expect(await boundState(url, secadmin.id)).toEqual(before)
      expect(await redis.get(key)).toBeNull()
    } finally {
      redis.disconnect()
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})

async function fingerprint(url: string): Promise<Map<string, { passwordHash: string; totpSecret: string | null; mustChangePassword: boolean; grants: string[] }>> {
  const db = openPrisma(url)
  try {
    const users = await db.user.findMany({
      include: { affiliations: { include: { grants: { include: { role: true } } } } },
    })
    return new Map(
      users.map((user) => [
        user.loginName,
        {
          passwordHash: user.passwordHash,
          totpSecret: user.totpSecret,
          mustChangePassword: user.mustChangePassword,
          grants: user.affiliations.flatMap((affiliation) => affiliation.grants.map((grant) => grant.role.code)).sort(),
        },
      ]),
    )
  } finally {
    await db.$disconnect()
  }
}

async function expectFirstLogin(url: string, loginName: string, password: string): Promise<void> {
  const previousUrl = process.env.DATABASE_URL
  const previousEntry = process.env.AUTH_ENTRY_MODE
  process.env.DATABASE_URL = url
  process.env.AUTH_ENTRY_MODE = 'static-internet'
  const issuedAt = Date.now()
  const clock = new MutableClock()
  clock.set({ epochMs: issuedAt })
  const app = await createApp({ logger: false, clock, entryMode: 'static-internet' })
  try {
    await app.listen(0)
    const baseUrl = await app.getUrl()
    const person = await app
      .get(PrismaService)
      .user.findUniqueOrThrow({ where: { loginName }, select: { id: true } })
    fixtures.transient(person.id, loginName)
    const login = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal: 'admin' }),
    })
    expect(login.status).toBe(200)
    const first = (await login.json()) as { step?: string; stepToken?: string; accessToken?: string }
    expect(first.accessToken).toBeUndefined()
    expect(first.step).toBe('changePassword')

    const changed = await fetch(`${baseUrl}/auth/login/password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stepToken: first.stepToken, password: NEXT_PASSWORD }),
    })
    expect(changed.status).toBe(200)
    const bind = (await changed.json()) as { step?: string; stepToken?: string; secret?: string; accessToken?: string }
    expect(bind.accessToken).toBeUndefined()
    expect(bind.step).toBe('bindSecondFactor')
    expect(bind.secret?.length).toBeGreaterThan(0)

    const completed = await fetch(`${baseUrl}/auth/login/second-factor`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stepToken: bind.stepToken, totp: codeFor(bind.secret!, issuedAt) }),
    })
    expect(completed.status).toBe(200)
    const session = (await completed.json()) as { accessToken?: string; recoveryCodes?: string[] }
    expect(session.accessToken?.length).toBeGreaterThan(0)
    expect(session.recoveryCodes).toHaveLength(10)
    const plaintext = session.recoveryCodes!

    const again = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password: NEXT_PASSWORD, portal: 'admin' }),
    })
    const second = (await again.json()) as { step?: string; recoveryCodes?: string[]; secret?: string }
    expect(second.step).toBe('secondFactor')
    expect(second.recoveryCodes).toBeUndefined()
    expect(second.secret).toBeUndefined()
    expect(JSON.stringify(second)).not.toContain(plaintext[0])

    const me = await fetch(`${baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    expect(me.status).toBe(200)
    const profile = JSON.stringify(await me.json())
    for (const code of plaintext) expect(profile).not.toContain(code)

    const stored = await app.get(PrismaService).recoveryCode.findMany({
      where: { user: { loginName } },
      select: { codeHash: true },
    })
    expect(stored).toHaveLength(10)
    for (const code of plaintext) expect(stored.some((row) => row.codeHash === code)).toBe(false)
  } finally {
    clock.set({ epochMs: null })
    process.env.DATABASE_URL = previousUrl
    if (previousEntry === undefined) delete process.env.AUTH_ENTRY_MODE
    else process.env.AUTH_ENTRY_MODE = previousEntry
    await app.close()
  }
}

function codeFor(secret: string, nowMs: number): string {
  return totpCode(base32Decode(secret), totpStep(nowMs))
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function base32Decode(encoded: string): Buffer {
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const char of encoded.toUpperCase()) {
    const index = BASE32.indexOf(char)
    if (index < 0) throw new Error('临时种子不是 Base32')
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

type BoundPerson = {
  id: string
  loginName: string
  passwordHash: string
  generation: number
  secretText: string
}

async function insertBound(
  url: string,
  roleCode: 'sysadmin' | 'secadmin' | 'auditadmin' | null,
  options: { enabled?: boolean; totp?: boolean; live?: boolean; expired?: boolean; lockedUntil?: Date | null } = {},
): Promise<BoundPerson> {
  const db = openPrisma(url)
  try {
    const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
    const id = randomUUID()
    const loginName = phone()
    const passwordHash = await createPasswordHasher().hash(adminPassword())
    const secretText = `secret-${loginName}`
    const cipher = createTotpSecretCipher(Buffer.from(TOTP_KEY, 'hex'))
    const role = roleCode ? await db.role.findUnique({ where: { code: roleCode }, select: { id: true } }) : null
    if (roleCode && !role) throw new Error(`${roleCode} 角色不存在`)
    const now = new Date()
    const displayName = roleCode ? DISPLAY[roleCode] : `一线${loginName}`
    await db.user.create({
      data: {
        id,
        loginName,
        displayName,
        enabled: options.enabled ?? true,
        passwordHash,
        mustChangePassword: false,
        passwordChangedAt: now,
        passwordMeetsAdminTier: roleCode !== null,
        lockedUntil: options.lockedUntil ?? null,
        totpSecret: options.totp === false ? null : cipher.encrypt(Buffer.from(secretText), id),
        affiliations: {
          create: {
            organizationId: root.id,
            dataScope: 'all',
            grants: role
              ? { create: { roleId: role.id } }
              : {
                  create: {
                    role: {
                      create: {
                        code: `t179-${loginName}`,
                        displayName,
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
        recoveryCodes: {
          create: [
            { codeHash: `hash-a-${loginName}`, createdAt: now },
            { codeHash: `hash-b-${loginName}`, createdAt: now, consumedAt: now },
          ],
        },
      },
    })
    if (options.live) {
      await db.session.create({
        data: {
          userId: id,
          portal: 'admin',
          generation: 0,
          refreshHash: 'live',
          createdAt: now,
          lastActivityAt: now,
          absoluteExpiresAt: new Date(now.getTime() + 60 * 60 * 1000),
          idleExpiresAt: new Date(now.getTime() + 30 * 60 * 1000),
        },
      })
    }
    if (options.expired) {
      await db.session.create({
        data: {
          userId: id,
          portal: 'business',
          generation: 0,
          refreshHash: 'expired',
          createdAt: now,
          lastActivityAt: now,
          absoluteExpiresAt: new Date(now.getTime() - 1_000),
          idleExpiresAt: new Date(now.getTime() + 30 * 60 * 1000),
        },
      })
    }
    const stored = await db.user.findUniqueOrThrow({ where: { id }, select: { generation: true } })
    fixtures.transient(id, loginName)
    return { id, loginName, passwordHash, generation: stored.generation, secretText }
  } finally {
    await db.$disconnect()
  }
}

async function boundState(
  url: string,
  userId: string,
): Promise<{
  totpSecret: string | null
  passwordHash: string
  mustChangePassword: boolean
  lockedUntil: string | null
  generation: number
  codes: { codeHash: string; consumed: boolean }[]
  sessions: { refreshHash: string; revoked: boolean; generation: number }[]
  grants: string[]
}> {
  const db = openPrisma(url)
  try {
    const user = await db.user.findUniqueOrThrow({ where: { id: userId } })
    const codes = await db.recoveryCode.findMany({ where: { userId }, orderBy: { codeHash: 'asc' } })
    const sessions = await db.session.findMany({ where: { userId }, orderBy: { refreshHash: 'asc' } })
    const grants = await db.roleGrant.findMany({
      where: { affiliation: { userId } },
      include: { role: true },
      orderBy: { role: { code: 'asc' } },
    })
    return {
      totpSecret: user.totpSecret,
      passwordHash: user.passwordHash,
      mustChangePassword: user.mustChangePassword,
      lockedUntil: user.lockedUntil?.toISOString() ?? null,
      generation: user.generation,
      codes: codes.map((row) => ({ codeHash: row.codeHash, consumed: row.consumedAt !== null })),
      sessions: sessions.map((row) => ({
        refreshHash: row.refreshHash,
        revoked: row.revokedAt !== null,
        generation: row.generation,
      })),
      grants: grants.map((grant) => grant.role.code),
    }
  } finally {
    await db.$disconnect()
  }
}
