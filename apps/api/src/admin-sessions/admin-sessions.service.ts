// 谁在线、谁被锁。只列登录名、显示名、锁定到期和仍有效的会话。不含口令、令牌、种子和恢复码。
import { ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common'
import { AdminSessionListSchema, type AdminSessionChanged, type AdminSessionList, type PermissionId } from '@ne/contracts'
import { PrismaService } from '../prisma/prisma.service.js'
import { AUDIT_FAILURE, type AuditFailure } from '../auth/audit-failure.js'
import { CLOCK, type Clock } from '../auth/clock.js'
import { FailureCounter } from '../auth/failure-counter.js'
import { SessionService } from '../auth/session.service.js'

const LIST_ANY_OF = ['session:revoke', 'lock:clear', 'mfa:unbind'] as const satisfies readonly PermissionId[]

@Injectable()
export class AdminSessionsService {
  private readonly logger = new Logger(AdminSessionsService.name)

  constructor(
    private readonly db: PrismaService,
    private readonly sessions: SessionService,
    private readonly failures: FailureCounter,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  async list(authorization: string | undefined): Promise<AdminSessionList> {
    const actor = await this.sessions.openAdmin(authorization)
    await this.sessions.touchActivity(authorization)
    if (!LIST_ANY_OF.some((permission) => actor.permissions.includes(permission))) {
      await this.sessions.noteAuthzDenied(authorization, { reason: 'permission', anyOf: LIST_ANY_OF })
      throw new ForbiddenException('没有这个权限')
    }
    const now = new Date(this.clock.now())
    const users = await this.db.user.findMany({
      where: {
        OR: [
          { lockedUntil: { gt: now } },
          {
            sessions: {
              some: {
                revokedAt: null,
                idleExpiresAt: { gt: now },
                absoluteExpiresAt: { gt: now },
              },
            },
          },
        ],
      },
      select: {
        loginName: true,
        displayName: true,
        lockedUntil: true,
        sessions: {
          where: {
            revokedAt: null,
            idleExpiresAt: { gt: now },
            absoluteExpiresAt: { gt: now },
          },
          orderBy: [{ portal: 'asc' }, { createdAt: 'asc' }],
          select: {
            portal: true,
            createdAt: true,
            lastActivityAt: true,
            absoluteExpiresAt: true,
          },
        },
      },
      orderBy: { loginName: 'asc' },
    })
    return AdminSessionListSchema.parse({
      people: users.map((user) => ({
        loginName: user.loginName,
        displayName: user.displayName,
        lockedUntil: user.lockedUntil && user.lockedUntil.getTime() > now.getTime() ? user.lockedUntil.toISOString() : null,
        sessions: user.sessions.map((session) => ({
          portal: session.portal,
          createdAt: session.createdAt.toISOString(),
          lastActivityAt: session.lastActivityAt.toISOString(),
          absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
        })),
      })),
    })
  }

  async unlock(authorization: string | undefined, userId: string): Promise<AdminSessionChanged> {
    const actor = await this.sessions.openAdmin(authorization)
    await this.sessions.touchActivity(authorization)
    const now = new Date(this.clock.now())
    const target = await this.findPerson(userId)
    if (!target || actor.userId === target.id) throw new ForbiddenException('不能给自己提前解锁')
    if (!target.lockedUntil || target.lockedUntil.getTime() <= now.getTime()) {
      throw new ForbiddenException('没有这场锁定')
    }
    const actorRow = await this.db.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { loginName: true, displayName: true },
    })
    await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await tx.user.update({ where: { id: target.id }, data: { lockedUntil: null } })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'lock.cleared',
          success: true,
          actorLogin: actorRow.loginName,
          actorDisplay: actorRow.displayName,
          targetLogin: target.loginName,
          targetDisplay: target.displayName,
          afterSnapshot: { lockedUntil: null },
        },
      })
    })
    await this.failures.clear(target.loginName)
    return {}
  }

  async revoke(authorization: string | undefined, userId: string): Promise<AdminSessionChanged> {
    const actor = await this.sessions.openAdmin(authorization)
    await this.sessions.touchActivity(authorization)
    const now = new Date(this.clock.now())
    const target = await this.findPerson(userId)
    if (!target || actor.userId === target.id) throw new ForbiddenException('不能结束自己的会话')
    const live = await this.db.session.count({
      where: {
        userId: target.id,
        revokedAt: null,
        idleExpiresAt: { gt: now },
        absoluteExpiresAt: { gt: now },
      },
    })
    if (live === 0) throw new ForbiddenException('没有活跃会话')
    const actorRow = await this.db.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { loginName: true, displayName: true },
    })
    const ended = await this.db.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: target.id },
        data: { generation: { increment: 1 } },
        select: { generation: true, loginName: true, displayName: true },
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
      return user
    })
    await this.sessions.publishGeneration(target.id, ended.generation)
    try {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await this.db.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'session.revoked',
          success: true,
          actorLogin: actorRow.loginName,
          actorDisplay: actorRow.displayName,
          targetLogin: ended.loginName,
          targetDisplay: ended.displayName,
          afterSnapshot: { generation: ended.generation },
        },
      })
    } catch (error) {
      this.logger.error(`session.revoked 审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
    return {}
  }

  async unbind(authorization: string | undefined, userId: string): Promise<AdminSessionChanged> {
    const actor = await this.sessions.openAdmin(authorization)
    await this.sessions.touchActivity(authorization)
    const now = new Date(this.clock.now())
    const target = await this.findPerson(userId)
    if (!target || actor.userId === target.id) throw new ForbiddenException('不能解除自己的绑定')
    if (!target.totpSecret) throw new ForbiddenException('没有这场绑定')
    const actorRow = await this.db.user.findUniqueOrThrow({
      where: { id: actor.userId },
      select: { loginName: true, displayName: true },
    })
    const generation = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const user = await tx.user.update({
        where: { id: target.id },
        data: { totpSecret: null, generation: { increment: 1 } },
        select: { generation: true, loginName: true, displayName: true },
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
          actorLogin: actorRow.loginName,
          actorDisplay: actorRow.displayName,
          targetLogin: user.loginName,
          targetDisplay: user.displayName,
          afterSnapshot: {
            recoveryCodesVoided: true,
            sessionsEnded: true,
            generation: user.generation,
          },
        },
      })
      return user.generation
    })
    await this.sessions.publishGeneration(target.id, generation)
    return {}
  }

  /** 看板只给登录名。路径上的标识可以是用户 id，也可以是这个登录名。 */
  private async findPerson(key: string): Promise<{
    id: string
    loginName: string
    displayName: string
    lockedUntil: Date | null
    totpSecret: string | null
  } | null> {
    const select = {
      id: true,
      loginName: true,
      displayName: true,
      lockedUntil: true,
      totpSecret: true,
    } as const
    const byId = await this.db.user.findUnique({ where: { id: key }, select })
    if (byId) return byId
    return this.db.user.findUnique({ where: { loginName: key }, select })
  }
}
