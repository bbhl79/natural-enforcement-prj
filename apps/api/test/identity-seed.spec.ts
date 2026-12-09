// 种子进程（与 devenv seed 同一条 pnpm 入口）。登录名从 NE_SEED_* 读，不写死号码。
import { argon2Sync, timingSafeEqual } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { signInAdmin } from '@ne/auth-testkit'
import { createApp } from '../src/bootstrap.js'
import {
  createTempDatabase,
  invokeSeed,
  migrateDatabase,
  openPrisma,
  seedEnv,
  wipeSeedUsers,
  withDatabaseUrl,
} from './seed-harness.js'

const TOTP_KEY = 'ab'.repeat(32)
const POINT_NAMES = [
  '越秀公园执法点',
  '沙面执法点',
  '珠江新城执法点',
  '广州塔执法点',
  '天河体育中心执法点',
]

const LOGINS = {
  NE_SEED_FIELD_LOGIN: '13900000001',
  NE_SEED_SYSADMIN_LOGIN: '13900000002',
  NE_SEED_SECADMIN_LOGIN: '13900000003',
  NE_SEED_AUDITADMIN_LOGIN: '13900000004',
} as const

const PASSWORDS = {
  NE_SEED_FIELD_PASSWORD: 'FieldPassw0rd!x',
  NE_SEED_SYSADMIN_PASSWORD: 'SysAdminPass1!x',
  NE_SEED_SECADMIN_PASSWORD: 'SecAdminPass1!x',
  NE_SEED_AUDITADMIN_PASSWORD: 'AuditAdminPas1!x',
} as const

const TOTPS = {
  NE_SEED_SYSADMIN_TOTP: 'AAAQEAYEAUDAOCAJBIFQYDIOB4IBCEQT',
  NE_SEED_SECADMIN_TOTP: 'DPEHXAQ25GITO4P6V2JFJNEZDIA3ZKNI',
  NE_SEED_AUDITADMIN_TOTP: 'XWQT6UMS23LKU6QDT7L4ZZLOSZJZSNFL',
} as const

function validSeed(mark: 'dev' | 'e2e' = 'dev'): Record<string, string> {
  return { NE_SEED_MARK: mark, ...LOGINS, ...PASSWORDS, ...TOTPS, TOTP_ENCRYPTION_KEY: TOTP_KEY }
}

function verifyPhc(phc: string, password: string): boolean {
  const parts = phc.split('$')
  if (parts.length !== 6) return false
  if (parts[1] !== 'argon2id' || parts[2] !== 'v=19' || parts[3] !== 'm=19456,t=2,p=1') return false
  const salt = decodePhc(parts[4] ?? '')
  const expected = decodePhc(parts[5] ?? '')
  const actual = argon2Sync('argon2id', {
    message: Buffer.from(password),
    nonce: salt,
    parallelism: 1,
    tagLength: expected.length,
    memory: 19456,
    passes: 2,
  })
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

function decodePhc(value: string): Buffer {
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4))
  return Buffer.from(value + pad, 'base64')
}

describe('身份种子', () => {
  const ctx: { url?: string; drop?: () => Promise<void> } = {}

  beforeAll(async () => {
    const created = await createTempDatabase()
    ctx.url = created.url
    ctx.drop = created.drop
    const migrated = await migrateDatabase(created.url)
    if (migrated.code !== 0) throw new Error(migrated.stderr || migrated.stdout)
  }, 180_000)

  afterAll(async () => {
    await ctx.drop?.()
  }, 60_000)

  beforeEach(async () => {
    await wipeSeedUsers(ctx.url!)
  })

  async function auditCount(): Promise<number> {
    const db = openPrisma(ctx.url!)
    try {
      return await db.auditRecord.count()
    } finally {
      await db.$disconnect()
    }
  }

  async function userCount(): Promise<number> {
    const db = openPrisma(ctx.url!)
    try {
      return await db.user.count()
    } finally {
      await db.$disconnect()
    }
  }

  it('没有 dev 或 e2e 标记时拒绝，不写用户也不写审计', async () => {
    for (const mark of [undefined, '', 'prod', 'DEV', 'development']) {
      const result = await invokeSeed(seedEnv(ctx.url!, { ...validSeed(), NE_SEED_MARK: mark }))
      expect(result.code, result.stderr).not.toBe(0)
      expect(await userCount()).toBe(0)
      expect(await auditCount()).toBe(0)
    }
  }, 120_000)

  it('有标记时四名用户按环境变量出现，重复运行不改口令、绑定和角色', async () => {
    const env = seedEnv(ctx.url!, validSeed('dev'))
    const first = await invokeSeed(env)
    expect(first.code, first.stderr).toBe(0)
    const db = openPrisma(ctx.url!)
    try {
      const users = await db.user.findMany({
        include: {
          affiliations: {
            include: {
              organization: true,
              grants: { include: { role: { include: { permissions: true } } } },
            },
          },
        },
      })
      expect(users).toHaveLength(4)
      const expected = [
        {
          login: LOGINS.NE_SEED_FIELD_LOGIN,
          password: PASSWORDS.NE_SEED_FIELD_PASSWORD,
          totp: null,
          role: 'seed-field',
          preset: false,
          permissions: ['business:enter', 'point:create', 'point:read', 'evidence:create', 'evidence:read'],
        },
        {
          login: LOGINS.NE_SEED_SYSADMIN_LOGIN,
          password: PASSWORDS.NE_SEED_SYSADMIN_PASSWORD,
          totp: TOTPS.NE_SEED_SYSADMIN_TOTP,
          role: 'sysadmin',
          preset: true,
          permissions: ['admin:enter', 'org:manage', 'user:manage'],
        },
        {
          login: LOGINS.NE_SEED_SECADMIN_LOGIN,
          password: PASSWORDS.NE_SEED_SECADMIN_PASSWORD,
          totp: TOTPS.NE_SEED_SECADMIN_TOTP,
          role: 'secadmin',
          preset: true,
          permissions: [
            'admin:enter',
            'user:read',
            'org:read',
            'role:manage',
            'grant:manage',
            'taskforce:manage',
            'session:revoke',
            'lock:clear',
            'mfa:unbind',
          ],
        },
        {
          login: LOGINS.NE_SEED_AUDITADMIN_LOGIN,
          password: PASSWORDS.NE_SEED_AUDITADMIN_PASSWORD,
          totp: TOTPS.NE_SEED_AUDITADMIN_TOTP,
          role: 'auditadmin',
          preset: true,
          permissions: ['admin:enter', 'audit:read', 'audit:export'],
        },
      ]
      const snapshot = new Map<string, { passwordHash: string; totpSecret: string | null; grantId: string }>()
      for (const want of expected) {
        const user = users.find((row) => row.loginName === want.login)
        expect(user, want.role).toBeTruthy()
        if (!user) continue
        expect(user.enabled).toBe(true)
        expect(user.mustChangePassword).toBe(false)
        expect(user.passwordHash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true)
        expect(verifyPhc(user.passwordHash, want.password)).toBe(true)
        expect(user.affiliations).toHaveLength(1)
        const affiliation = user.affiliations[0]
        expect(affiliation?.dataScope).toBe('all')
        expect(affiliation?.organization.isRoot).toBe(true)
        expect(affiliation?.grants).toHaveLength(1)
        const grant = affiliation?.grants[0]
        expect(grant?.role.code).toBe(want.role)
        expect(grant?.role.preset).toBe(want.preset)
        expect(grant?.role.clearance).toBe('routine')
        expect(grant?.role.categories).toEqual([])
        expect(grant?.role.permissions.map((row) => row.permissionId).sort()).toEqual(
          [...want.permissions].sort(),
        )
        if (want.totp === null) {
          expect(user.totpSecret).toBeNull()
        } else {
          expect(user.totpSecret).toBeTruthy()
          expect(user.totpSecret?.includes(want.totp)).toBe(false)
        }
        snapshot.set(user.id, {
          passwordHash: user.passwordHash,
          totpSecret: user.totpSecret,
          grantId: grant?.id ?? '',
        })
      }
      const points = await db.enforcementPoint.findMany({ select: { name: true } })
      expect(points.map((point) => point.name).sort()).toEqual([...POINT_NAMES].sort())
      expect(await db.auditRecord.count()).toBe(0)

      const second = await invokeSeed(env)
      expect(second.code, second.stderr).toBe(0)
      const again = await db.user.findMany({
        include: { affiliations: { include: { grants: true } } },
      })
      expect(again).toHaveLength(4)
      for (const user of again) {
        const before = snapshot.get(user.id)
        expect(before).toBeTruthy()
        expect(user.passwordHash).toBe(before?.passwordHash)
        expect(user.totpSecret).toBe(before?.totpSecret)
        expect(user.affiliations[0]?.grants.map((grant) => grant.id)).toEqual([before?.grantId])
      }
      expect(await db.auditRecord.count()).toBe(0)
    } finally {
      await db.$disconnect()
    }
  }, 180_000)

  it('e2e 标记同样落下四名用户且不写审计', async () => {
    const result = await invokeSeed(seedEnv(ctx.url!, validSeed('e2e')))
    expect(result.code, result.stderr).toBe(0)
    expect(await userCount()).toBe(4)
    expect(await auditCount()).toBe(0)
  }, 120_000)

  it('变量缺失或登录名不合第 17 节时拒绝，且不落用户', async () => {
    const missing = [
      'NE_SEED_FIELD_LOGIN',
      'NE_SEED_SYSADMIN_PASSWORD',
      'NE_SEED_SECADMIN_TOTP',
      'TOTP_ENCRYPTION_KEY',
    ]
    for (const key of missing) {
      const result = await invokeSeed(seedEnv(ctx.url!, { ...validSeed(), [key]: undefined }))
      expect(result.code, `${key} ${result.stderr}`).not.toBe(0)
      expect(await userCount()).toBe(0)
      expect(await auditCount()).toBe(0)
    }
    const illegal = [
      'admin',
      'root',
      'field',
      'sysadmin',
      'secadmin',
      'auditadmin',
      'a',
      'Zhang',
      'zhang san',
      'zhang3',
      '12345678901',
      '1390000000',
      '139000000011',
      '139-0000-0001',
      '+8613900000001',
    ]
    for (const login of illegal) {
      const result = await invokeSeed(
        seedEnv(ctx.url!, { ...validSeed(), NE_SEED_FIELD_LOGIN: login }),
      )
      expect(result.code, `${login} ${result.stderr}`).not.toBe(0)
      expect(await userCount()).toBe(0)
    }
    const duplicate = await invokeSeed(
      seedEnv(ctx.url!, { ...validSeed(), NE_SEED_SYSADMIN_LOGIN: LOGINS.NE_SEED_FIELD_LOGIN }),
    )
    expect(duplicate.code, duplicate.stderr).not.toBe(0)
    expect(await userCount()).toBe(0)
  }, 120_000)

  it('三员动态口令密钥不是 Base32 时拒绝，不落用户', async () => {
    for (const secret of ['sysadmin-totp-secret', 'not base32!', 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ0']) {
      const result = await invokeSeed(
        seedEnv(ctx.url!, { ...validSeed(), NE_SEED_SYSADMIN_TOTP: secret }),
      )
      expect(result.code, `${secret} ${result.stderr}`).not.toBe(0)
      expect(await userCount()).toBe(0)
      expect(await auditCount()).toBe(0)
    }
  }, 120_000)

  it('旧登录名还在且新名字空闲时只改登录名', async () => {
    const db = openPrisma(ctx.url!)
    try {
      const root = await db.organization.findFirstOrThrow({ where: { isRoot: true } })
      const role = await db.role.create({
        data: {
          code: 'keep-me',
          displayName: '保持',
          preset: false,
          clearance: 'routine',
          categories: [],
          enabled: true,
        },
      })
      const legacy = await db.user.create({
        data: {
          loginName: 'field',
          displayName: '旧一线',
          passwordHash: 'legacy-hash',
          totpSecret: 'legacy-totp',
          affiliations: {
            create: {
              organizationId: root.id,
              dataScope: 'self',
              grants: { create: { roleId: role.id } },
            },
          },
        },
        include: { affiliations: { include: { grants: true } } },
      })
      const grantId = legacy.affiliations[0]?.grants[0]?.id
      const result = await invokeSeed(seedEnv(ctx.url!, validSeed()))
      expect(result.code, result.stderr).toBe(0)
      expect(await db.user.findUnique({ where: { loginName: 'field' } })).toBeNull()
      const renamed = await db.user.findUnique({
        where: { loginName: LOGINS.NE_SEED_FIELD_LOGIN },
        include: { affiliations: { include: { grants: { include: { role: true } } } } },
      })
      expect(renamed?.id).toBe(legacy.id)
      expect(renamed?.passwordHash).toBe('legacy-hash')
      expect(renamed?.totpSecret).toBe('legacy-totp')
      expect(renamed?.affiliations).toHaveLength(1)
      expect(renamed?.affiliations[0]?.dataScope).toBe('self')
      expect(renamed?.affiliations[0]?.grants.map((grant) => grant.role.code)).toEqual(['keep-me'])
      expect(renamed?.affiliations[0]?.grants[0]?.id).toBe(grantId)
      const again = await invokeSeed(seedEnv(ctx.url!, validSeed()))
      expect(again.code, again.stderr).toBe(0)
      const stable = await db.user.findUnique({ where: { id: legacy.id } })
      expect(stable?.loginName).toBe(LOGINS.NE_SEED_FIELD_LOGIN)
      expect(stable?.passwordHash).toBe('legacy-hash')
      expect(stable?.totpSecret).toBe('legacy-totp')
    } finally {
      await db.$disconnect()
    }
  }, 180_000)

  it('新登录名已被占用时拒绝，不新建不删除不改口令', async () => {
    const db = openPrisma(ctx.url!)
    try {
      await db.user.create({
        data: { loginName: 'sysadmin', displayName: '旧系统', passwordHash: 'old-sys' },
      })
      await db.user.create({
        data: {
          loginName: LOGINS.NE_SEED_SYSADMIN_LOGIN,
          displayName: '占名',
          passwordHash: 'taken-hash',
        },
      })
      const result = await invokeSeed(seedEnv(ctx.url!, validSeed()))
      expect(result.code, result.stderr).not.toBe(0)
      const rows = await db.user.findMany({ orderBy: { loginName: 'asc' } })
      expect(rows.map((row) => [row.loginName, row.passwordHash])).toEqual([
        [LOGINS.NE_SEED_SYSADMIN_LOGIN, 'taken-hash'],
        ['sysadmin', 'old-sys'],
      ])
      expect(await db.auditRecord.count()).toBe(0)
    } finally {
      await db.$disconnect()
    }
  }, 120_000)
})

describe('已有开发库', () => {
  it('迁移成功，种子后五个执法点仍在，且不改已有审计', async () => {
    const migrated = await migrateDatabase(process.env.DATABASE_URL ?? '')
    expect(migrated.code, migrated.stderr).toBe(0)
    const db = openPrisma(process.env.DATABASE_URL ?? '')
    try {
      const beforeAudit = await db.auditRecord.count()
      const first = await invokeSeed(process.env)
      expect(first.code, first.stderr).toBe(0)
      const hashes = new Map<string, { passwordHash: string; totpSecret: string | null }>()
      for (const key of Object.keys(LOGINS) as (keyof typeof LOGINS)[]) {
        const login = process.env[key]
        expect(login, key).toBeTruthy()
        const user = await db.user.findUnique({ where: { loginName: login ?? '' } })
        expect(user, key).toBeTruthy()
        if (user) hashes.set(user.id, { passwordHash: user.passwordHash, totpSecret: user.totpSecret })
      }
      const second = await invokeSeed(process.env)
      expect(second.code, second.stderr).toBe(0)
      for (const [id, before] of hashes) {
        const user = await db.user.findUnique({ where: { id } })
        expect(user?.passwordHash).toBe(before.passwordHash)
        expect(user?.totpSecret).toBe(before.totpSecret)
      }
      const names = (await db.enforcementPoint.findMany({ select: { name: true } })).map(
        (point) => point.name,
      )
      for (const name of POINT_NAMES) expect(names).toContain(name)
      expect(await db.auditRecord.count()).toBe(beforeAudit)
    } finally {
      await db.$disconnect()
    }
  }, 180_000)
})

describe('种子三员能过第二因子', () => {
  it('按注入的 Base32 密钥用 signInAdmin 登录三名三员，都建立管理会话', async () => {
    const created = await createTempDatabase()
    const restored = new Map<string, string | undefined>()
    let app: INestApplication | undefined
    try {
      const migrated = await migrateDatabase(created.url)
      expect(migrated.code, migrated.stderr).toBe(0)
      const seeded = await invokeSeed(seedEnv(created.url, validSeed('dev')))
      expect(seeded.code, seeded.stderr).toBe(0)

      // 帮手只读 NE_SEED_*；应用要用同一把加密密钥解种子落库的密文。
      for (const [key, value] of Object.entries({
        ...LOGINS,
        ...PASSWORDS,
        ...TOTPS,
        TOTP_ENCRYPTION_KEY: TOTP_KEY,
      })) {
        if (!restored.has(key)) restored.set(key, process.env[key])
        process.env[key] = value
      }
      app = await withDatabaseUrl(created.url, () => createApp({ logger: false }))
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const sessionDir = await mkdtemp(join(tmpdir(), 'ne-seed-admin-'))

      for (const persona of ['sysadmin', 'secadmin', 'auditadmin'] as const) {
        const session = await signInAdmin(persona, {
          baseUrl,
          database: created.url,
          fetch: (input, init) => fetch(input, init),
          clock: { now: () => Date.now() },
          sessionDir,
        })
        expect(session.portal, persona).toBe('admin')
        const me = await fetch(`${baseUrl}/auth/me`, {
          headers: { authorization: `Bearer ${session.accessToken}` },
        })
        expect(me.status, persona).toBe(200)
      }
    } finally {
      await app?.close()
      for (const [key, value] of restored) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await created.drop()
    }
  }, 180_000)
})
