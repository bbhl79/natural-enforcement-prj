// 开发栈与 e2e 的幂等种子（规格 §19）。没有 NE_SEED_MARK=dev|e2e 就整笔拒绝，
// 不写用户，也不写初始化审计。登录名只从环境变量读，不回退到默认值。
// 既有执法点仍在这颗种子里直接落库。
import { randomUUID } from 'node:crypto'
import { type Clearance, type DataScope, type PermissionId } from '@ne/contracts'
import { rejectLoginName } from '../identity/login-name.js'
import { createPasswordHasher, type PasswordHasher } from '../identity/password-hasher.js'
import { createTotpSecretCipher, type TotpSecretCipher } from '../identity/totp-secret-cipher.js'
import { PrismaService } from '../prisma/prisma.service.js'

const DATA_SCOPE_ALL = 'all' satisfies DataScope
const CLEARANCE_ROUTINE = 'routine' satisfies Clearance
const FIELD_PERMISSIONS = [
  'business:enter',
  'point:create',
  'point:read',
  'evidence:create',
  'evidence:read',
] as const satisfies readonly PermissionId[]

const PRESET_PERMISSIONS = {
  sysadmin: ['admin:enter', 'org:manage', 'user:manage'],
  secadmin: [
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
  auditadmin: ['admin:enter', 'audit:read', 'audit:export'],
} as const satisfies Record<string, readonly PermissionId[]>

const POINTS = [
  { name: '越秀公园执法点', lat: 23.136, lng: 113.265 },
  { name: '沙面执法点', lat: 23.109, lng: 113.243 },
  { name: '珠江新城执法点', lat: 23.1197, lng: 113.321 },
  { name: '广州塔执法点', lat: 23.1065, lng: 113.3245 },
  { name: '天河体育中心执法点', lat: 23.135, lng: 113.322 },
]

// 根组织下按真实机构名预置的直属组织。界面上的组织树和组织选择器只有名字才有业务含义，
// 所以开发与 e2e 栈不靠运行期手工建组织。幂等：同名直属组织已存在就跳过。
const CHILD_ORGANIZATIONS = [
  '执法监督处',
  '越秀分局',
  '海珠分局',
  '荔湾分局',
  '天河分局',
  '白云分局',
  '黄埔分局',
  '番禺分局',
  '花都分局',
  '南沙分局',
  '从化分局',
  '增城分局',
] as const

type AccountSpec = {
  loginEnv: string
  passwordEnv: string
  totpEnv: string | null
  legacy: string
  roleCode: string
  displayName: string
}

const ACCOUNT_SPECS: readonly AccountSpec[] = [
  {
    loginEnv: 'NE_SEED_FIELD_LOGIN',
    passwordEnv: 'NE_SEED_FIELD_PASSWORD',
    totpEnv: null,
    legacy: 'field',
    roleCode: 'seed-field',
    displayName: '种子一线',
  },
  {
    loginEnv: 'NE_SEED_SYSADMIN_LOGIN',
    passwordEnv: 'NE_SEED_SYSADMIN_PASSWORD',
    totpEnv: 'NE_SEED_SYSADMIN_TOTP',
    legacy: 'sysadmin',
    roleCode: 'sysadmin',
    displayName: '系统管理员',
  },
  {
    loginEnv: 'NE_SEED_SECADMIN_LOGIN',
    passwordEnv: 'NE_SEED_SECADMIN_PASSWORD',
    totpEnv: 'NE_SEED_SECADMIN_TOTP',
    legacy: 'secadmin',
    roleCode: 'secadmin',
    displayName: '安全管理员',
  },
  {
    loginEnv: 'NE_SEED_AUDITADMIN_LOGIN',
    passwordEnv: 'NE_SEED_AUDITADMIN_PASSWORD',
    totpEnv: 'NE_SEED_AUDITADMIN_TOTP',
    legacy: 'auditadmin',
    roleCode: 'auditadmin',
    displayName: '审计管理员',
  },
]

type Account = {
  login: string
  password: string
  /** Base32 解码后的原始字节，与产品绑定流程落库的形态一致。 */
  totp: Buffer | null
  legacy: string
  roleCode: string
  displayName: string
}

class SeedRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SeedRefused'
  }
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]
  if (value === undefined || value === '') {
    throw new SeedRefused(`缺少环境变量 ${name}，种子拒绝运行`)
  }
  return value
}

function readAccounts(env: NodeJS.ProcessEnv): Account[] {
  const mark = env.NE_SEED_MARK
  if (mark !== 'dev' && mark !== 'e2e') {
    throw new SeedRefused('NE_SEED_MARK 须为 dev 或 e2e，种子拒绝运行')
  }
  const accounts = ACCOUNT_SPECS.map((spec) => {
    const login = required(env, spec.loginEnv)
    const reason = rejectLoginName(login)
    if (reason) throw new SeedRefused(`${spec.loginEnv} ${reason}，种子拒绝运行`)
    const totp = spec.totpEnv === null ? null : totpSecretBytes(required(env, spec.totpEnv), spec.totpEnv)
    return {
      login,
      password: required(env, spec.passwordEnv),
      totp,
      legacy: spec.legacy,
      roleCode: spec.roleCode,
      displayName: spec.displayName,
    }
  })
  if (new Set(accounts.map((account) => account.login)).size !== accounts.length) {
    throw new SeedRefused('四名种子登录名重复，种子拒绝运行')
  }
  return accounts
}

function totpKey(raw: string): Buffer {
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new SeedRefused('TOTP_ENCRYPTION_KEY 必须是 64 位十六进制')
  }
  return Buffer.from(raw, 'hex')
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/**
 * 环境变量里的三员动态口令密钥是无填充 Base32，落库的是解码后的原始字节。
 * 产品绑定流程存的就是 `freshTotpSecret().raw`，校验端直接拿它当 HMAC 密钥；
 * 种子按 Base32 原文的 UTF-8 字节落库会让真实鉴权 App 和 @ne/auth-testkit 都登不上。
 */
function totpSecretBytes(value: string, envName: string): Buffer {
  const normalized = value.replace(/=+$/u, '').toUpperCase()
  const bytes: number[] = []
  let bits = 0
  let acc = 0
  for (const char of normalized) {
    const index = BASE32.indexOf(char)
    if (index < 0) throw new SeedRefused(`${envName} 不是 Base32，种子拒绝运行`)
    acc = (acc << 5) | index
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((acc >>> bits) & 0xff)
    }
  }
  if (bytes.length === 0) throw new SeedRefused(`${envName} 不是 Base32，种子拒绝运行`)
  return Buffer.from(bytes)
}

type SeedTx = {
  user: PrismaService['user']
  role: PrismaService['role']
  rolePermission: PrismaService['rolePermission']
  organization: PrismaService['organization']
  $executeRaw: PrismaService['$executeRaw']
}

async function insertPoints(tx: SeedTx): Promise<void> {
  for (const point of POINTS) {
    await tx.$executeRaw`
      INSERT INTO "EnforcementPoint"
        ("name", "location", "organizationId", "createdById", "clearance", "categories")
      SELECT ${point.name},
             ST_SetSRID(ST_Point(${point.lng}, ${point.lat}), 4326)::geography,
             root."id",
             NULL,
             'routine',
             ARRAY[]::TEXT[]
      FROM (SELECT "id" FROM "Organization" WHERE "isRoot") AS root
      ON CONFLICT ("name") DO NOTHING`
  }
}

async function ensureChildOrganizations(tx: SeedTx): Promise<void> {
  for (const displayName of CHILD_ORGANIZATIONS) {
    await tx.$executeRaw`
      INSERT INTO "Organization" ("id", "displayName", "parentId", "enabled", "isRoot")
      SELECT gen_random_uuid()::text, ${displayName}, root."id", true, false
      FROM (SELECT "id" FROM "Organization" WHERE "isRoot") AS root
      WHERE NOT EXISTS (
        SELECT 1 FROM "Organization" AS child
        WHERE child."parentId" = root."id" AND child."displayName" = ${displayName}
      )`
  }
}

async function ensurePresetPermissions(tx: SeedTx): Promise<void> {
  const roles = await tx.role.findMany({
    where: { code: { in: Object.keys(PRESET_PERMISSIONS) }, preset: true },
    include: { permissions: { select: { permissionId: true } } },
  })
  const missing: { roleId: string; permissionId: string }[] = []
  for (const role of roles) {
    const wanted = PRESET_PERMISSIONS[role.code as keyof typeof PRESET_PERMISSIONS]
    const held = new Set(role.permissions.map((item) => item.permissionId))
    for (const permissionId of wanted) {
      if (!held.has(permissionId)) missing.push({ roleId: role.id, permissionId })
    }
  }
  if (missing.length === 0) return
  await tx.$executeRaw`ALTER TABLE "RolePermission" DISABLE TRIGGER role_permission_immutable`
  try {
    await tx.rolePermission.createMany({ data: missing, skipDuplicates: true })
  } finally {
    await tx.$executeRaw`ALTER TABLE "RolePermission" ENABLE TRIGGER role_permission_immutable`
  }
}

async function ensureSeedFieldRole(tx: SeedTx): Promise<void> {
  const existing = await tx.role.findUnique({
    where: { code: 'seed-field' },
    include: { permissions: { select: { permissionId: true } } },
  })
  if (existing) {
    const held = new Set(existing.permissions.map((item) => item.permissionId))
    const missing = FIELD_PERMISSIONS.filter((permissionId) => !held.has(permissionId))
    if (missing.length === 0) return
    await tx.role.update({
      where: { id: existing.id },
      data: { permissions: { create: missing.map((permissionId) => ({ permissionId })) } },
    })
    return
  }
  await tx.role.create({
    data: {
      code: 'seed-field',
      displayName: '种子一线',
      preset: false,
      clearance: CLEARANCE_ROUTINE,
      categories: [],
      enabled: true,
      permissions: { create: FIELD_PERMISSIONS.map((permissionId) => ({ permissionId })) },
    },
  })
}

async function runSeed(
  db: PrismaService,
  env: NodeJS.ProcessEnv,
  hasher: PasswordHasher = createPasswordHasher(),
): Promise<void> {
  const accounts = readAccounts(env)
  const cipher: TotpSecretCipher = createTotpSecretCipher(totpKey(required(env, 'TOTP_ENCRYPTION_KEY')))
  await db.$transaction(
    async (tx) => {
      const names = accounts.flatMap((account) => [account.login, account.legacy])
      const rows = await tx.user.findMany({
        where: { loginName: { in: names } },
        select: { id: true, loginName: true },
      })
      const byName = new Map(rows.map((row) => [row.loginName, row]))
      const renames: { id: string; login: string }[] = []
      const creates: Account[] = []
      for (const account of accounts) {
        const current = byName.get(account.login)
        const legacy = byName.get(account.legacy)
        if (legacy && current && legacy.id !== current.id) {
          throw new SeedRefused(`目标登录名已被占用：${account.legacy}，种子拒绝运行`)
        }
        if (legacy && !current) renames.push({ id: legacy.id, login: account.login })
        else if (!current) creates.push(account)
      }
      const hashes = new Map<string, string>()
      for (const account of creates) {
        hashes.set(account.login, await hasher.hash(account.password))
      }
      await ensurePresetPermissions(tx)
      await ensureSeedFieldRole(tx)
      const roles = await tx.role.findMany({
        where: { code: { in: accounts.map((account) => account.roleCode) } },
        select: { id: true, code: true },
      })
      const roleByCode = new Map(roles.map((role) => [role.code, role.id]))
      for (const account of creates) {
        if (!roleByCode.has(account.roleCode)) {
          throw new SeedRefused(`角色不存在：${account.roleCode}`)
        }
      }
      const root = await tx.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
      if (!root) throw new SeedRefused('根组织不存在')
      await ensureChildOrganizations(tx)
      for (const rename of renames) {
        await tx.user.update({ where: { id: rename.id }, data: { loginName: rename.login } })
      }
      for (const account of creates) {
        const id = randomUUID()
        const roleId = roleByCode.get(account.roleCode)
        const passwordHash = hashes.get(account.login)
        if (!roleId || passwordHash === undefined) throw new SeedRefused('内部错误：种子计划不完整')
        await tx.user.create({
          data: {
            id,
            loginName: account.login,
            displayName: account.displayName,
            enabled: true,
            passwordHash,
            mustChangePassword: false,
            totpSecret: account.totp === null ? null : cipher.encrypt(account.totp, id),
            affiliations: {
              create: {
                organizationId: root.id,
                dataScope: DATA_SCOPE_ALL,
                grants: { create: { roleId } },
              },
            },
          },
        })
      }
      await insertPoints(tx)
    },
    { timeout: 120_000, maxWait: 10_000 },
  )
}

async function main(): Promise<void> {
  const db = new PrismaService()
  try {
    await runSeed(db, process.env)
    console.log(JSON.stringify({ seeded: POINTS.length, mode: 'idempotent' }))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  } finally {
    await db.$disconnect()
  }
}

void main()
