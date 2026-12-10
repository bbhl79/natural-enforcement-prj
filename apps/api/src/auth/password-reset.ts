// 初始口令、口令到期、管理员重置口令都走这一处：先结束全部会话，再要求改密。
// 管理员重置没有 HTTP 入口。授权动作以后调用同一个函数。
import { Redis } from 'ioredis'
import { redisUrl } from '../queue/evidence-queue.constants.js'
import type { PrismaService } from '../prisma/prisma.service.js'

export async function endSessionsForPasswordReset(
  db: PrismaService,
  userId: string,
  nowMs: number,
  options: { mustChangePassword?: boolean } = {},
): Promise<number> {
  const now = new Date(nowMs)
  const generation = await db.$transaction(async (tx) => {
    const user = await tx.user.update({
      where: { id: userId },
      data: {
        generation: { increment: 1 },
        ...(options.mustChangePassword === undefined ? {} : { mustChangePassword: options.mustChangePassword }),
      },
      select: { generation: true, loginName: true, displayName: true },
    })
    await tx.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: now, generation: user.generation },
    })
    await tx.stepCredential.deleteMany({ where: { userId } })
    await tx.auditRecord.create({
      data: {
        occurredAt: now,
        eventType: 'session.ended-all',
        success: true,
        actorLogin: user.loginName,
        actorDisplay: user.displayName,
        targetLogin: user.loginName,
        targetDisplay: user.displayName,
        afterSnapshot: { generation: user.generation, reason: 'password-reset' },
      },
    })
    return user.generation
  })
  await writeGeneration(userId, generation)
  return generation
}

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
