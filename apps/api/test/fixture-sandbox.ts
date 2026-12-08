// 每个集成测试文件自己的沙箱：一个从模板库克隆出来的库，一个 Redis 键前缀。
// 文件里随便造用户、角色、组织、专班和 Redis 键；文件结束整库删除、整段键删除，
// 不需要任何登记。开发库全程不被写入。
//
// 本文件是 vitest 的 setupFile，顶层 await 在测试文件被导入之前执行，
// 所以测试文件里 createApp 读到的 DATABASE_URL 和 AUTH_REDIS_PREFIX 已经是沙箱的。
import { randomBytes } from 'node:crypto'
import { afterAll } from 'vitest'
import { Redis } from 'ioredis'
import { redisUrl } from '../src/queue/evidence-queue.constants.js'
import { SANDBOX_PREFIX, createSandbox, dropSandbox, ensureTemplate, openAdmin, withDatabase } from './fixture-db.js'

/** 活着的沙箱在这个键上留一个两小时的标记；没有标记的前缀是上次崩溃留下的。 */
const LIVE_MARKER = 'fixture-live'
const LIVE_TTL_SECONDS = 2 * 60 * 60

const base = process.env.DATABASE_URL
if (!base) throw new Error('DATABASE_URL 未设置，集成测试要用它来建沙箱库')
const name = `${SANDBOX_PREFIX}${randomBytes(6).toString('hex')}`
if (!new RegExp(`^${SANDBOX_PREFIX}[0-9a-f]{12}$`).test(name)) throw new Error(`沙箱库名非法：${name}`)
const basePrefix = process.env.AUTH_REDIS_PREFIX
const prefix = basePrefix ? `${basePrefix}-t-${randomBytes(4).toString('hex')}` : null

const admin = openAdmin()
try {
  await ensureTemplate(admin)
  await createSandbox(admin, name)
} finally {
  await admin.$disconnect()
}
process.env.DATABASE_URL = withDatabase(base, name)
if (prefix) {
  // 标记先于任何业务键写入：清扫只删「有键但没有标记」的前缀，不会误删刚建的沙箱。
  await withRedis((redis) => redis.set(`${prefix}:${LIVE_MARKER}`, '1', 'EX', LIVE_TTL_SECONDS))
  await sweepAbandoned(basePrefix!)
  process.env.AUTH_REDIS_PREFIX = prefix
}

afterAll(async () => {
  const dropper = openAdmin()
  try {
    await dropSandbox(dropper, name)
  } finally {
    await dropper.$disconnect()
  }
  if (prefix) await withRedis((redis) => forgetKeys(redis, prefix))
}, 60_000)

async function withRedis<T>(run: (redis: Redis) => Promise<T>): Promise<T> {
  const redis = new Redis(redisUrl())
  try {
    return await run(redis)
  } finally {
    await redis.quit()
  }
}

/** 按前缀整段删。键不多，SCAN 一遍就够。 */
async function forgetKeys(redis: Redis, prefix: string): Promise<void> {
  let cursor = '0'
  do {
    const [next, found] = await redis.scan(cursor, 'MATCH', `${prefix}:*`, 'COUNT', 200)
    cursor = next
    if (found.length > 0) await redis.del(...found)
  } while (cursor !== '0')
}

/** 清掉没有存活标记的文件前缀：进程被强杀时 afterAll 不会跑。 */
async function sweepAbandoned(basePrefix: string): Promise<void> {
  await withRedis(async (redis) => {
    const prefixes = new Set<string>()
    let cursor = '0'
    do {
      const [next, found] = await redis.scan(cursor, 'MATCH', `${basePrefix}-t-*`, 'COUNT', 200)
      cursor = next
      for (const key of found) {
        const colon = key.indexOf(':', basePrefix.length)
        if (colon > 0) prefixes.add(key.slice(0, colon))
      }
    } while (cursor !== '0')
    for (const abandoned of prefixes) {
      if (await redis.exists(`${abandoned}:${LIVE_MARKER}`)) continue
      await forgetKeys(redis, abandoned)
    }
  })
}
