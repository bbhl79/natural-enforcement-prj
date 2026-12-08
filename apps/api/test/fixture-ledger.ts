// 测试夹具账本。一个文件自己造的临时用户、自定义角色、组织、专班记在这里，
// 测试结束后按外键顺序删干净，连同这些用户在 Redis 里留下的键。
// Redis 是共享的，临时库随用例销毁，所以另外三类也记：临时库里登录过的用户、
// 试过的不存在的登录名、用过的合成客户端地址——它们的键同样不设过期。
//
// vitest 每个文件一个进程，所以模块级的账本天然按文件隔离；并发文件各删各的 id，
// 不会碰到别的文件或开发库里手工建的数据。种子用户、预置角色、根组织不进账本：
// cleanup 开头会核对，记账记错了就报错，不删。
// 审计表只追加，删不掉；指向已删用户的审计行留着。
import { PrismaPg } from '@prisma/adapter-pg'
import { Redis } from 'ioredis'
import { PrismaClient } from '../src/generated/client/client.js'
import { redisUrl } from '../src/queue/evidence-queue.constants.js'

export function openPrisma(url: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 2 }) })
}

const SEED_LOGIN_KEYS = [
  'NE_SEED_FIELD_LOGIN',
  'NE_SEED_SYSADMIN_LOGIN',
  'NE_SEED_SECADMIN_LOGIN',
  'NE_SEED_AUDITADMIN_LOGIN',
]

class FixtureLedger {
  private readonly users = new Set<string>()
  // 临时库里的用户在开发库里查不到登录名，试过的不存在的登录名也没有用户可查；
  // 记账时一并记下名字，Redis 的失败计数才能删干净。
  private readonly loginNames = new Set<string>()
  // 只在临时库里存在、却用过共享 Redis 的用户：库随临时库一起销毁，这里只清它们的 Redis 键。
  private readonly transientUsers = new Set<string>()
  private readonly roles = new Set<string>()
  private readonly organizations = new Set<string>()
  private readonly taskforces = new Set<string>()
  // 合成客户端地址（测试专用的 198.51.100.x 之类）。地址失败窗口与退避键同样不设过期。
  private readonly addresses = new Set<string>()

  /** 记下这个文件造的用户。返回 id，方便直接写进返回值。 */
  user(id: string, loginName?: string): string {
    this.users.add(id)
    if (loginName !== undefined) this.loginNames.add(loginName)
    return id
  }

  /**
   * 记下只在临时库里存在、但登录过共享 Redis 的用户。临时库随用例销毁，开发库里没有这行可删；
   * 世代号、已用时间步、失败计数却写在共享 Redis 里，不记就会一直堆着。
   */
  transient(id: string, loginName?: string): string {
    this.transientUsers.add(id)
    if (loginName !== undefined) this.loginNames.add(loginName)
    return id
  }

  /** 记下这个文件用过的合成客户端地址。回环地址不记：别的并发文件也在用它，删了会互相干扰。 */
  address(address: string): string {
    this.addresses.add(address)
    return address
  }

  /**
   * 记下这个文件试过、但库里并不存在的登录名。失败计数键同样不设过期，
   * 用户本来就不存在，查库删不掉，只能记账时把名字带上。
   */
  loginName(name: string): string {
    this.loginNames.add(name)
    return name
  }

  /** 记下这个文件造的自定义角色。 */
  role(id: string): string {
    this.roles.add(id)
    return id
  }

  /** 角色是嵌套在用户里一起建的、拿不到 id 时，按唯一的 code 查一次。 */
  async roleByCode(db: Pick<PrismaClient, 'role'>, code: string): Promise<string> {
    const role = await db.role.findUniqueOrThrow({ where: { code }, select: { id: true, preset: true } })
    if (role.preset) throw new Error(`夹具账本不能记预置角色 ${code}`)
    return this.role(role.id)
  }

  /** 记下这个文件造的组织。 */
  organization(id: string): string {
    this.organizations.add(id)
    return id
  }

  /** 记下这个文件造的专班。 */
  taskforce(id: string): string {
    this.taskforces.add(id)
    return id
  }

  /**
   * 删除账上全部夹具。自己开一条数据库连接，不依赖测试应用是否还开着。
   * 在临时库里造的 id 在开发库里不存在，删不到东西，不会误伤。
   */
  async cleanup(): Promise<void> {
    if (
      this.users.size === 0 &&
      this.loginNames.size === 0 &&
      this.transientUsers.size === 0 &&
      this.roles.size === 0 &&
      this.organizations.size === 0 &&
      this.taskforces.size === 0 &&
      this.addresses.size === 0
    ) {
      return
    }
    const url = process.env.DATABASE_URL
    if (!url) throw new Error('DATABASE_URL 未设置，夹具清理不了')
    const db = openPrisma(url)
    let loginNames: string[]
    try {
      loginNames = await this.sweep(db)
    } finally {
      await db.$disconnect()
    }
    await this.forgetRedis(loginNames)
    this.users.clear()
    this.loginNames.clear()
    this.transientUsers.clear()
    this.roles.clear()
    this.organizations.clear()
    this.taskforces.clear()
    this.addresses.clear()
  }

  private async sweep(db: PrismaClient): Promise<string[]> {
    const userIds = [...this.users]
    const roleIds = [...this.roles]
    const organizationIds = [...this.organizations]
    const taskforceIds = [...this.taskforces]
    const seedLogins = SEED_LOGIN_KEYS.map((key) => process.env[key]).filter(
      (value): value is string => value !== undefined && value.length > 0,
    )
    return db.$transaction(async (tx) => {
      if (userIds.length > 0) {
        const seeds = await tx.user.findMany({
          where: { id: { in: userIds }, loginName: { in: seedLogins } },
          select: { loginName: true },
        })
        if (seeds.length > 0) {
          throw new Error(`夹具账本记了种子用户：${seeds.map((seed) => seed.loginName).join('、')}`)
        }
      }
      if (roleIds.length > 0) {
        const presets = await tx.role.findMany({
          where: { id: { in: roleIds }, preset: true },
          select: { code: true },
        })
        if (presets.length > 0) {
          throw new Error(`夹具账本记了预置角色：${presets.map((role) => role.code).join('、')}`)
        }
      }
      if (organizationIds.length > 0) {
        const roots = await tx.organization.count({ where: { id: { in: organizationIds }, isRoot: true } })
        if (roots > 0) throw new Error('夹具账本记了根组织')
      }

      const memberships = await tx.taskforceMembership.findMany({
        where: { OR: [{ userId: { in: userIds } }, { taskforceId: { in: taskforceIds } }] },
        select: { id: true },
      })
      const membershipIds = memberships.map((membership) => membership.id)

      // 点位与证据先走：它们的创建人、组织、专班成员关系都拒绝删除。
      const points = await tx.enforcementPoint.findMany({
        where: {
          OR: [
            { createdById: { in: userIds } },
            { organizationId: { in: organizationIds } },
            { taskforceMembershipId: { in: membershipIds } },
          ],
        },
        select: { id: true },
      })
      const pointIds = points.map((point) => point.id)
      await tx.evidenceRecord.deleteMany({
        where: {
          OR: [
            { createdById: { in: userIds } },
            { pointId: { in: pointIds } },
            { organizationId: { in: organizationIds } },
            { taskforceMembershipId: { in: membershipIds } },
          ],
        },
      })
      await tx.enforcementPoint.deleteMany({ where: { id: { in: pointIds } } })

      await tx.taskforceGrant.deleteMany({
        where: { OR: [{ membershipId: { in: membershipIds } }, { roleId: { in: roleIds } }] },
      })
      await tx.taskforceMembership.deleteMany({ where: { id: { in: membershipIds } } })
      await tx.taskforceOrganization.deleteMany({
        where: { OR: [{ taskforceId: { in: taskforceIds } }, { organizationId: { in: organizationIds } }] },
      })
      await tx.taskforce.deleteMany({ where: { id: { in: taskforceIds } } })

      await tx.roleGrant.deleteMany({
        where: {
          OR: [
            { affiliation: { userId: { in: userIds } } },
            { affiliation: { organizationId: { in: organizationIds } } },
            { roleId: { in: roleIds } },
          ],
        },
      })
      await tx.organizationAffiliation.deleteMany({
        where: { OR: [{ userId: { in: userIds } }, { organizationId: { in: organizationIds } }] },
      })

      const doomed = await tx.user.findMany({ where: { id: { in: userIds } }, select: { loginName: true } })
      await tx.session.deleteMany({ where: { userId: { in: userIds } } })
      await tx.stepCredential.deleteMany({ where: { userId: { in: userIds } } })
      await tx.passwordHistory.deleteMany({ where: { userId: { in: userIds } } })
      await tx.recoveryCode.deleteMany({ where: { userId: { in: userIds } } })
      await tx.user.deleteMany({ where: { id: { in: userIds } } })

      await tx.rolePermission.deleteMany({ where: { roleId: { in: roleIds } } })
      await tx.role.deleteMany({ where: { id: { in: roleIds } } })

      // 组织树：先子后父。账上的组织下还有没记账的子组织就报错，不强删。
      const remaining = new Set(organizationIds)
      while (remaining.size > 0) {
        const children = await tx.organization.findMany({
          where: { parentId: { in: [...remaining] } },
          select: { id: true, parentId: true },
        })
        const untracked = children.filter((child) => !remaining.has(child.id))
        if (untracked.length > 0) {
          throw new Error(`夹具账本里的组织下还有没记账的子组织：${untracked.map((child) => child.id).join('、')}`)
        }
        const parents = new Set(children.map((child) => child.parentId))
        const leaves = [...remaining].filter((id) => !parents.has(id))
        await tx.organization.deleteMany({ where: { id: { in: leaves } } })
        for (const id of leaves) remaining.delete(id)
      }
      return doomed.map((user) => user.loginName)
    })
  }

  /** 失败计数、世代号、已用动态口令时间步都不设过期，用户删了就该一起删。 */
  private async forgetRedis(loginNames: string[]): Promise<void> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    const redisUserIds = [...new Set([...this.users, ...this.transientUsers])]
    if (!prefix || (redisUserIds.length === 0 && this.loginNames.size === 0 && this.addresses.size === 0)) return
    const redis = new Redis(redisUrl())
    try {
      const keys = [
        ...[...new Set([...loginNames, ...this.loginNames])].map(
          (loginName) => `${prefix}:auth:login-failures:${loginName}`,
        ),
        ...redisUserIds.map((userId) => `${prefix}:auth:generation:${userId}`),
        ...[...this.addresses].flatMap((address) => [
          `${prefix}:auth:address-failures:${address}`,
          `${prefix}:auth:address-backoff:${address}`,
        ]),
      ]
      if (keys.length > 0) await redis.del(...keys)
      for (const userId of redisUserIds) await deleteTotpSteps(redis, prefix, userId)
    } finally {
      await redis.quit()
    }
  }
}

async function deleteTotpSteps(redis: Redis, prefix: string, userId: string): Promise<void> {
  let cursor = '0'
  do {
    const [next, found] = await redis.scan(cursor, 'MATCH', `${prefix}:auth:totp-used:${userId}:*`, 'COUNT', 100)
    cursor = next
    if (found.length > 0) await redis.del(...found)
  } while (cursor !== '0')
}

/**
 * 清掉某个登录名（通常是种子用户）已用过的动态口令时间步。种子用户本身不删，
 * 但测试为了不撞上重跑而用的远期时间步不会再用，留着只是堆积。
 */
export async function forgetTotpSteps(loginName: string): Promise<void> {
  const url = process.env.DATABASE_URL
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!url || !prefix) return
  const db = openPrisma(url)
  try {
    const user = await db.user.findUnique({ where: { loginName }, select: { id: true } })
    if (!user) return
    const redis = new Redis(redisUrl())
    try {
      await deleteTotpSteps(redis, prefix, user.id)
    } finally {
      await redis.quit()
    }
  } finally {
    await db.$disconnect()
  }
}

/** 本进程（= 本测试文件）的夹具账本。 */
export const fixtures = new FixtureLedger()
