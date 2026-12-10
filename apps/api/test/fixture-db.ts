// 集成测试的库隔离。测试不再写共享开发库：
//
// 1. 每轮先保证一个模板库存在——迁移到最新、播过一次种子，没有别的连接；
// 2. 每个测试文件从模板库克隆一个自己的库，文件结束整库删除。
//
// 「保证模板 + 克隆」整段在同一个建议锁里，锁由一条专用连接持有（见 withTemplateLock）：
// 多个 spec 同时启动时，重建和克隆互相排队，不会出现一个 worker 重建、另一个正在克隆
// 同一份模板库的情况。
//
// 夹具随文件生灭，不需要任何登记。模板库的内容由 prisma/ 与 src/ 的指纹决定，
// 指纹变了（迁移、种子或它们的依赖改了）就重建，否则直接复用。
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../src/generated/client/client.js'

/** 模板库。只在重建时被连一下，其余时间没有连接，克隆才不会被拒绝。 */
export const TEMPLATE_DB = 'ne_fixture_tmpl'
/** 每个测试文件的克隆库。 */
export const SANDBOX_PREFIX = 'ne_fixture_t_'
/** 克隆库的创建时刻记在库注释里；早于这个时长且没有连接的，视为上次崩溃留下的，清掉。 */
const STALE_SANDBOX_MS = 2 * 60 * 60 * 1000
/** 保证模板库与克隆沙箱时串行化用的建议锁键。 */
export const TEMPLATE_LOCK_KEY = 8_472_910_531

const API_ROOT = fileURLToPath(new URL('..', import.meta.url))

export type CommandResult = { code: number; stdout: string; stderr: string }

/** 连接池参数。默认与原来一样：最多两条连接，空闲十秒回收。 */
export interface PoolOptions {
  max?: number
  idleTimeoutMillis?: number
}

export function openPrisma(url: string, pool: PoolOptions = {}): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 2, ...pool }) })
}

export function runCommand(
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: API_ROOT, env })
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

/** 把连接串里的库名换掉，保留凭据、主机和查询参数。 */
export function withDatabase(base: string, name: string): string {
  const queryAt = base.indexOf('?')
  const query = queryAt === -1 ? '' : base.slice(queryAt)
  const withoutQuery = queryAt === -1 ? base : base.slice(0, queryAt)
  const slash = withoutQuery.lastIndexOf('/')
  if (slash < 'postgresql://'.length) throw new Error('DATABASE_URL 缺少库名')
  return `${withoutQuery.slice(0, slash + 1)}${name}${query}`
}

/** 库名要拼进 SQL 标识符，先过一遍白名单。 */
export function assertDatabaseName(name: string): void {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`库名非法：${name}`)
}

/** 连到同实例的 postgres 库，用来建库、删库。 */
export function openAdmin(): PrismaClient {
  const base = process.env.DATABASE_URL
  if (!base) throw new Error('DATABASE_URL 未设置')
  return openPrisma(withDatabase(base, 'postgres'))
}

/**
 * 在建议锁内跑完这一段。锁由一条专用连接持有：只开一条连接，并且关掉连接池的空闲回收
 * （idleTimeoutMillis: 0），所以临界区里别的连接被回收、进程里跑着别的查询，锁都不会丢。
 * 锁是会话级的：这段结束、连接断开或进程退出时自动释放。
 */
export async function withAdvisoryLock<T>(key: number, run: () => Promise<T>): Promise<T> {
  const base = process.env.DATABASE_URL
  if (!base) throw new Error('DATABASE_URL 未设置')
  const holder = openPrisma(withDatabase(base, 'postgres'), { max: 1, idleTimeoutMillis: 0 })
  try {
    // pg_advisory_lock 返回 void，Prisma 读不了，转成文本。
    await holder.$queryRawUnsafe(`SELECT pg_advisory_lock(${key})::text`)
    return await run()
  } finally {
    await holder.$disconnect()
  }
}

/** 模板锁：保证模板库与克隆沙箱两段都在同一把锁里。 */
export function withTemplateLock<T>(run: () => Promise<T>): Promise<T> {
  return withAdvisoryLock(TEMPLATE_LOCK_KEY, run)
}

/** 每个测试文件拿自己的沙箱：保证模板库是当前版本，再从它克隆。重建和克隆都在锁内。 */
export async function provisionSandbox(admin: PrismaClient, name: string): Promise<void> {
  assertDatabaseName(name)
  await withTemplateLock(async () => {
    await ensureTemplate(admin)
    await createSandbox(admin, name)
  })
}

/**
 * 保证模板库是当前代码对应的那个版本。调用方必须在 withTemplateLock 里：
 * 只包住这一段不够，克隆也要在锁内，否则别的 worker 重建时会把正在克隆的模板库删掉。
 */
export async function ensureTemplate(admin: PrismaClient): Promise<void> {
  await dropStaleSandboxes(admin)
  const fingerprint = sourceFingerprint()
  const rows = await admin.$queryRawUnsafe<{ note: string | null }[]>(
    `SELECT shobj_description(oid, 'pg_database') AS note FROM pg_database WHERE datname = $1`,
    TEMPLATE_DB,
  )
  if (rows[0]?.note === fingerprint) return
  await rebuildTemplate(admin, fingerprint)
}

/** 从模板库克隆。调用方必须在 withTemplateLock 里。 */
export async function createSandbox(admin: PrismaClient, name: string): Promise<void> {
  assertDatabaseName(name)
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${TEMPLATE_DB}"`)
  await admin.$executeRawUnsafe(`COMMENT ON DATABASE "${name}" IS '${Date.now()}'`)
}

export async function dropSandbox(admin: PrismaClient, name: string): Promise<void> {
  assertDatabaseName(name)
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
}

async function rebuildTemplate(admin: PrismaClient, fingerprint: string): Promise<void> {
  assertDatabaseName(TEMPLATE_DB)
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${TEMPLATE_DB}" WITH (FORCE)`)
  await admin.$executeRawUnsafe(`CREATE DATABASE "${TEMPLATE_DB}"`)
  const url = withDatabase(process.env.DATABASE_URL ?? '', TEMPLATE_DB)
  const migrated = await runCommand('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
    ...process.env,
    DATABASE_URL: url,
  })
  if (migrated.code !== 0) throw new Error(`模板库迁移失败：${migrated.stderr || migrated.stdout}`)
  const seeded = await runCommand('pnpm', ['run', 'seed'], { ...process.env, DATABASE_URL: url })
  if (seeded.code !== 0) throw new Error(`模板库播种失败：${seeded.stderr || seeded.stdout}`)
  await admin.$executeRawUnsafe(`COMMENT ON DATABASE "${TEMPLATE_DB}" IS '${fingerprint}'`)
}

async function dropStaleSandboxes(admin: PrismaClient): Promise<void> {
  const rows = await admin.$queryRawUnsafe<{ datname: string; note: string | null; connections: bigint }[]>(
    `SELECT d.datname, shobj_description(d.oid, 'pg_database') AS note,
            (SELECT count(*) FROM pg_stat_activity a WHERE a.datname = d.datname) AS connections
       FROM pg_database d WHERE starts_with(d.datname, '${SANDBOX_PREFIX}')`,
  )
  const cutoff = Date.now() - STALE_SANDBOX_MS
  for (const row of rows) {
    // 还有连接的库是仍在跑的 worker（可能跑过两小时），不碰。
    if (Number(row.connections) > 0) continue
    const createdAt = Number(row.note)
    if (Number.isFinite(createdAt) && createdAt >= cutoff) continue
    await dropSandbox(admin, row.datname)
  }
}

/** 迁移、schema 和全部 api 源码的指纹。种子脚本依赖谁都在 src/ 里，所以不必逐个挑。 */
function sourceFingerprint(): string {
  const files = [...walk(join(API_ROOT, 'prisma')), ...walk(join(API_ROOT, 'src'))].sort()
  const hash = createHash('sha256')
  for (const file of files) {
    hash.update(relative(API_ROOT, file))
    hash.update('\0')
    hash.update(readFileSync(file))
    hash.update('\0')
  }
  return hash.digest('hex')
}

function walk(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) found.push(...walk(path))
    else if (entry.isFile()) found.push(path)
  }
  return found
}
