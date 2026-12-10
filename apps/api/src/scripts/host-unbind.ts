// 主机解绑（规格 §18）。只解除一名启用中的安全管理员的双因素绑定。
// 不是管理后台路由。不改口令、角色、归属，也不提前解锁。
import { Redis } from 'ioredis'
import { CountingAuditFailure, type AuditFailure } from '../auth/audit-failure.js'
import { PrismaService } from '../prisma/prisma.service.js'
import { redisUrl } from '../queue/evidence-queue.constants.js'

class HostUnbindRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HostUnbindRefused'
  }
}

function readOperator(env: NodeJS.ProcessEnv): string | null {
  const value = env.NE_HOST_OPERATOR
  if (value === undefined || value === '') return null
  return value
}

function readLogin(env: NodeJS.ProcessEnv): string {
  const login = env.NE_HOST_UNBIND_LOGIN
  if (login === undefined || login === '') throw new HostUnbindRefused('缺少环境变量 NE_HOST_UNBIND_LOGIN')
  return login
}

export async function runHostUnbind(
  db: PrismaService,
  env: NodeJS.ProcessEnv,
  auditFailure: AuditFailure = new CountingAuditFailure(env.NE_HOST_UNBIND_AUDIT_FAIL === '1' ? 1 : 0),
): Promise<void> {
  const loginName = readLogin(env)
  const sourceNote = readOperator(env)
  const target = await db.user.findUnique({
    where: { loginName },
    select: {
      id: true,
      enabled: true,
      totpSecret: true,
      loginName: true,
      displayName: true,
      affiliations: {
        select: {
          grants: {
            where: { role: { code: 'secadmin', preset: true } },
            select: { id: true },
          },
        },
      },
    },
  })
  const holdsSecadmin = target?.affiliations.some((affiliation) => affiliation.grants.length > 0) ?? false
  if (!target || !target.enabled || !target.totpSecret || !holdsSecadmin) {
    throw new HostUnbindRefused('只能解除一名启用中且已绑定的安全管理员')
  }

  const now = new Date()
  const generation = await db.$transaction(async (tx) => {
    if (auditFailure.failNext()) throw new Error('审计写入失败')
    const user = await tx.user.update({
      where: { id: target.id },
      data: { totpSecret: null, generation: { increment: 1 } },
      select: { generation: true },
    })
    await tx.recoveryCode.updateMany({
      where: { userId: target.id, consumedAt: null },
      data: { consumedAt: now },
    })
    await tx.session.updateMany({
      where: {
        userId: target.id,
        revokedAt: null,
        idleExpiresAt: { gt: now },
        absoluteExpiresAt: { gt: now },
      },
      data: { revokedAt: now, generation: user.generation },
    })
    await tx.auditRecord.create({
      data: {
        occurredAt: now,
        eventType: 'mfa.unbound',
        success: true,
        actorLogin: null,
        actorDisplay: null,
        targetLogin: target.loginName,
        targetDisplay: target.displayName,
        sourceNote,
        afterSnapshot: {
          recoveryCodesVoided: true,
          sessionsEnded: true,
          generation: user.generation,
        },
      },
    })
    return user.generation
  })
  await writeGeneration(target.id, generation)
}

/** 事务提交之后才写。写失败不回滚已经解除的绑定。 */
async function writeGeneration(userId: string, generation: number): Promise<void> {
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, connectTimeout: 2_000 })
  try {
    await redis.set(`${prefix}:auth:generation:${userId}`, String(generation))
  } finally {
    redis.disconnect()
  }
}

async function main(): Promise<void> {
  const db = new PrismaService()
  try {
    await runHostUnbind(db, process.env)
    console.log(JSON.stringify({ unbound: true }))
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  } finally {
    await db.$disconnect()
  }
}

void main()
