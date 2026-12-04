// 种子进程与临时库。拒绝、改名不碰共享开发库，用完即删。
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../src/generated/client/client.js'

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
