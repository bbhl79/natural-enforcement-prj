// 越权拒绝的尽力追加（规格 §20）。没有权限点、端不对、免问窗口未开而对外拒绝的，
// 都留一条 authz.denied。
// 写法沿用 login.failed、step-up.failed、point.denied / evidence.denied 这一套：
// 先过审计失败桩，再写 success: false；写不进去只记服务日志，不改变这次拒绝。
import type { Logger } from '@nestjs/common'
import type { PrismaService } from '../prisma/prisma.service.js'
import type { AuditFailure } from './audit-failure.js'
import type { Clock } from './clock.js'

export interface DenialActor {
  loginName: string
  displayName: string
}

/** 权限点不够时写明缺哪一个（或哪几个之一）；端不对时写明会话所在的端；窗口未开时写明这次要做的清单项。 */
export interface DenialSnapshot {
  reason: 'permission' | 'portal' | 'step-up'
  permission?: string
  anyOf?: readonly string[]
  portal?: string
  operation?: string
}

export async function writeAuthzDenied(
  db: PrismaService,
  auditFailure: AuditFailure,
  clock: Clock,
  logger: Logger,
  actor: DenialActor,
  snapshot: DenialSnapshot,
): Promise<void> {
  try {
    if (auditFailure.failNext()) throw new Error('审计写入失败')
    await db.auditRecord.create({
      data: {
        occurredAt: new Date(clock.now()),
        eventType: 'authz.denied',
        success: false,
        actorLogin: actor.loginName,
        actorDisplay: actor.displayName,
        afterSnapshot: { ...snapshot },
      },
    })
  } catch (error) {
    logger.error(`authz.denied 审计未写入：${error instanceof Error ? error.message : String(error)}`)
  }
}
