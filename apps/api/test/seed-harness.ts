// 种子进程与临时库。拒绝、改名不碰共享开发库，用完即删。
import { spawn } from 'node:child_process'
import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { expect } from 'vitest'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../src/generated/client/client.js'
import { totpCode, totpStep } from '../src/auth/totp.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { createTotpSecretCipher } from '../src/identity/totp-secret-cipher.js'
import { PrismaService } from '../src/prisma/prisma.service.js'

const WORKSPACE = '/workspace'

export type CommandResult = { code: number; stdout: string; stderr: string }

export function openPrisma(url: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 2 }) })
}

export function runCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: WORKSPACE, env })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

export function invokeSeed(env: NodeJS.ProcessEnv): Promise<CommandResult> {
  return runCommand('pnpm', ['--filter', '@ne/api', 'run', 'seed'], env)
}

export function migrateDatabase(url: string): Promise<CommandResult> {
  return runCommand('pnpm', ['--filter', '@ne/api', 'exec', 'prisma', 'migrate', 'deploy'], {
    ...process.env,
    DATABASE_URL: url,
  })
}

/** 去掉容器里注入的种子变量，再叠上本用例自己的值。空字符串与缺省都是删除。 */
export function seedEnv(
  databaseUrl: string,
  overrides: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: databaseUrl }
  for (const key of Object.keys(env)) {
    if (key.startsWith('NE_SEED_') || key === 'TOTP_ENCRYPTION_KEY') delete env[key]
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return env
}

function withDatabase(base: string, name: string): string {
  const queryAt = base.indexOf('?')
  const query = queryAt === -1 ? '' : base.slice(queryAt)
  const withoutQuery = queryAt === -1 ? base : base.slice(0, queryAt)
  const slash = withoutQuery.lastIndexOf('/')
  if (slash < 'postgresql://'.length) throw new Error('DATABASE_URL 缺少库名')
  return `${withoutQuery.slice(0, slash + 1)}${name}${query}`
}

export async function createTempDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const base = process.env.DATABASE_URL
  if (!base) throw new Error('DATABASE_URL 未设置')
  const name = `ne155_${randomBytes(6).toString('hex')}`
  if (!/^ne155_[0-9a-f]{12}$/.test(name)) throw new Error(`临时库名非法：${name}`)
  const url = withDatabase(base, name)
  const admin = openPrisma(base)
  try {
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`)
  } finally {
    await admin.$disconnect()
  }
  return {
    url,
    drop: async () => {
      const again = openPrisma(base)
      try {
        await again.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      } finally {
        await again.$disconnect()
      }
    },
  }
}

export async function wipeSeedUsers(url: string): Promise<void> {
  const db = openPrisma(url)
  try {
    await db.roleGrant.deleteMany()
    await db.organizationAffiliation.deleteMany()
    await db.user.deleteMany()
    await db.rolePermission.deleteMany({ where: { role: { preset: false } } })
    await db.role.deleteMany({ where: { preset: false } })
  } finally {
    await db.$disconnect()
  }
}

/**
 * 临时库：迁移后按当前进程里的种子变量播种一次，用完由调用方 drop。
 * 库里的每个三员角色只有一名种子持有者，没有其他文件留下的数据。
 */
export async function createSeededTempDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const created = await createTempDatabase()
  try {
    const migrated = await migrateDatabase(created.url)
    if (migrated.code !== 0) throw new Error(migrated.stderr || migrated.stdout)
    const seeded = await invokeSeed({ ...process.env, DATABASE_URL: created.url })
    if (seeded.code !== 0) throw new Error(seeded.stderr || seeded.stdout)
    return created
  } catch (error) {
    await created.drop()
    throw error
  }
}

/**
 * 只在 run 期间把 DATABASE_URL 指向临时库。PrismaService 在构造时读它，所以 createApp
 * 返回后恢复原值，同一进程里已经启动的应用不受影响。
 */
export async function withDatabaseUrl<T>(url: string, run: () => Promise<T>): Promise<T> {
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = url
  try {
    return await run()
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previous
  }
}

export const PRESET_ADMIN_ROLE_CODES = ['sysadmin', 'secadmin', 'auditadmin'] as const
export type PresetAdminRoleCode = (typeof PRESET_ADMIN_ROLE_CODES)[number]

const SEED_LOGIN_ENV: Record<PresetAdminRoleCode, string> = {
  sysadmin: 'NE_SEED_SYSADMIN_LOGIN',
  secadmin: 'NE_SEED_SECADMIN_LOGIN',
  auditadmin: 'NE_SEED_AUDITADMIN_LOGIN',
}

/** 临时库里按当前种子变量播出来的三员用户。登录名只从 NE_SEED_* 读。 */
export async function seedAdminUser(
  db: PrismaService,
  code: PresetAdminRoleCode,
): Promise<{ id: string; loginName: string }> {
  const loginName = process.env[SEED_LOGIN_ENV[code]]
  if (!loginName) throw new Error(`缺少 ${SEED_LOGIN_ENV[code]}`)
  return db.user.findUniqueOrThrow({ where: { loginName }, select: { id: true, loginName: true } })
}

const MANAGER_PASSWORD = 'Temp-Manager-Pass1!'
/**
 * 只持有自定义角色的临时管理员，权限点由调用方给，不持有任何预置角色。
 * 三员名额按预置角色全库计数，操作者自己不能算进被保护的名额里。
 */
export async function temporaryManager(
  db: PrismaService,
  nowMs: number,
  permissions: readonly string[],
): Promise<{ id: string; loginName: string; password: string; secret: Uint8Array }> {
  const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
  const raw = process.env.TOTP_ENCRYPTION_KEY
  if (!raw) throw new Error('缺少 TOTP_ENCRYPTION_KEY')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const secret = new TextEncoder().encode(`secret-${loginName}`)
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(MANAGER_PASSWORD),
      mustChangePassword: false,
      passwordChangedAt: new Date(nowMs),
      passwordMeetsAdminTier: true,
      totpSecret: createTotpSecretCipher(Buffer.from(raw, 'hex')).encrypt(Buffer.from(secret), id),
      affiliations: {
        create: {
          organizationId: root.id,
          dataScope: 'all',
          grants: {
            create: {
              role: {
                create: {
                  code: `tmgr-${loginName}`,
                  displayName: `临时管理${loginName}`,
                  preset: false,
                  clearance: 'routine',
                  categories: [],
                  enabled: true,
                  permissions: {
                    create: [
                      { permissionId: 'admin:enter' },
                      ...permissions.map((permissionId) => ({ permissionId })),
                    ],
                  },
                },
              },
            },
          },
        },
      },
    },
  })
  return { id, loginName, password: MANAGER_PASSWORD, secret }
}

const ADMIN_PASSWORD = 'Temp-Admin-Pass1!'

/** 持有真实预置三员角色的临时用户。角色行是库里那三行，权限点与种子用户拿到的完全相同。 */
export async function temporaryAdmin(
  db: PrismaService,
  nowMs: number,
  roleCode: PresetAdminRoleCode,
): Promise<{ id: string; loginName: string; password: string; secret: Uint8Array }> {
  const root = await db.organization.findFirstOrThrow({ where: { isRoot: true }, select: { id: true } })
  const role = await db.role.findUnique({ where: { code: roleCode }, select: { id: true } })
  if (!role) throw new Error(`${roleCode} 角色不存在`)
  const raw = process.env.TOTP_ENCRYPTION_KEY
  if (!raw) throw new Error('缺少 TOTP_ENCRYPTION_KEY')
  const id = randomUUID()
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const secret = new TextEncoder().encode(`secret-${loginName}`)
  await db.user.create({
    data: {
      id,
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(ADMIN_PASSWORD),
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
  return { id, loginName, password: ADMIN_PASSWORD, secret }
}

/** 口令加当前时间步的动态口令，建立管理会话。不开免问窗口。 */
export async function temporaryAdminLogin(
  baseUrl: string,
  user: { loginName: string; password: string; secret: Uint8Array },
  nowMs: number,
): Promise<{ accessToken: string; loginName: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: user.loginName, password: user.password, portal: 'admin' }),
  })
  expect(login.status).toBe(200)
  const step = (await login.json()) as { stepToken?: string; step?: string }
  expect(step.step).toBe('secondFactor')
  const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      stepToken: step.stepToken,
      totp: totpCode(user.secret, totpStep(nowMs)),
    }),
  })
  expect(submitted.status).toBe(200)
  const body = (await submitted.json()) as { accessToken?: string }
  expect(body.accessToken).toBeTruthy()
  return { accessToken: body.accessToken ?? '', loginName: user.loginName }
}
