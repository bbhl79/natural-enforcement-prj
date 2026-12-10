// 审计查询（规格 §20）。这次查询自己的审计写不进去，就不返回记录。
import { BadRequestException, ForbiddenException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common'
import {
  AUDIT_EXPORT_LIMIT,
  AUDIT_PAGE_LIMIT,
  EXPORT_TOO_LARGE,
  type AuditQuery,
  type AuditQueryResult,
  type AuditRecordView,
  type PermissionId,
} from '@ne/contracts'
import { PrismaService } from '../prisma/prisma.service.js'
import { AUDIT_FAILURE, type AuditFailure } from './audit-failure.js'
import { CLOCK, type Clock } from './clock.js'
import { SessionService } from './session.service.js'

const SECRET_KEYS = ['password', 'token', 'totpSecret', 'recoveryCode', 'passwordHash', 'refreshHash']

/** 导出批次大小：每批读入即写出，内存占用与导出行数解耦。 */
const AUDIT_EXPORT_BATCH = 1000

@Injectable()
export class AuditQueryService {
  constructor(
    private readonly db: PrismaService,
    private readonly sessions: SessionService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  async query(authorization: string | undefined, filter: AuditQuery): Promise<AuditQueryResult> {
    const session = await this.requireAudit(authorization, 'audit:read')
    const where = auditWhere(filter)
    const rows = await this.db.auditRecord.findMany({
      where,
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      take: AUDIT_PAGE_LIMIT,
    })
    const now = new Date(this.clock.now())
    try {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await this.db.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'audit.queried',
          success: true,
          actorLogin: session.loginName,
          actorDisplay: session.displayName,
          afterSnapshot: {
            from: filter.from,
            to: filter.to,
            returned: rows.length,
          },
        },
      })
    } catch {
      throw new ServiceUnavailableException('审计写入失败')
    }
    return { records: rows.map(toView) }
  }

  /**
   * 导出按批读出、按批交给 emit（规格 §20：服务端流式写出）——任一时刻只持有一批，
   * 上限 AUDIT_EXPORT_LIMIT 行不把内存撑满。批次间表可能新增行：导出快照以
   * 「导出审计已写入」为界，读侧固定 matched 行数，与一次性 findMany 语义一致。
   */
  async exportRecords(
    authorization: string | undefined,
    filter: AuditQuery,
    emit: (batch: AuditRecordView[]) => void,
  ): Promise<void> {
    const session = await this.requireAudit(authorization, 'audit:export')
    const where = auditWhere(filter)
    const matched = await this.db.auditRecord.count({ where })
    if (matched > AUDIT_EXPORT_LIMIT) {
      const denied = new BadRequestException('匹配的审计记录超过导出上限')
      const body = denied.getResponse()
      if (typeof body === 'object' && body !== null) Object.assign(body, { code: EXPORT_TOO_LARGE })
      throw denied
    }
    const now = new Date(this.clock.now())
    try {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await this.db.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'audit.exported',
          success: true,
          actorLogin: session.loginName,
          actorDisplay: session.displayName,
          afterSnapshot: {
            from: filter.from,
            to: filter.to,
            returned: matched,
          },
        },
      })
    } catch {
      throw new ServiceUnavailableException('审计写入失败')
    }
    for (let skip = 0; skip < matched; skip += AUDIT_EXPORT_BATCH) {
      const rows = await this.db.auditRecord.findMany({
        where,
        orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
        take: AUDIT_EXPORT_BATCH,
        skip,
      })
      if (rows.length === 0) break
      emit(rows.map(toView))
    }
  }

  private async requireAudit(
    authorization: string | undefined,
    permission: PermissionId,
  ): Promise<{
    loginName: string
    displayName: string
    permissions: PermissionId[]
  }> {
    const opened = await this.sessions.openAdmin(authorization)
    await this.sessions.touchActivity(authorization)
    if (!opened.permissions.includes(permission)) {
      await this.sessions.noteAuthzDenied(authorization, { reason: 'permission', permission })
      throw new ForbiddenException('没有这个权限')
    }
    const user = await this.db.user.findUniqueOrThrow({
      where: { id: opened.userId },
      select: { loginName: true, displayName: true },
    })
    return { ...user, permissions: opened.permissions }
  }
}

export function auditWhere(filter: AuditQuery): {
  occurredAt: { gte: Date; lte: Date }
  actorLogin?: string
  targetLogin?: string
  eventType?: string
  success?: boolean
} {
  return {
    occurredAt: { gte: new Date(filter.from), lte: new Date(filter.to) },
    ...(filter.operator ? { actorLogin: filter.operator } : {}),
    ...(filter.target ? { targetLogin: filter.target } : {}),
    ...(filter.eventType ? { eventType: filter.eventType } : {}),
    ...(filter.success === undefined ? {} : { success: filter.success === 'true' }),
  }
}

function toView(row: {
  occurredAt: Date
  eventType: string
  success: boolean
  actorLogin: string | null
  actorDisplay: string | null
  targetLogin: string | null
  targetDisplay: string | null
  sourceNote: string | null
  beforeSnapshot: unknown
  afterSnapshot: unknown
}): AuditRecordView {
  return {
    occurredAt: row.occurredAt.toISOString(),
    eventType: row.eventType,
    success: row.success,
    actorLogin: row.actorLogin,
    actorDisplay: row.actorDisplay,
    targetLogin: row.targetLogin,
    targetDisplay: row.targetDisplay,
    sourceNote: row.sourceNote,
    beforeSnapshot: publicSnapshot(row.beforeSnapshot),
    afterSnapshot: publicSnapshot(row.afterSnapshot),
  }
}

function publicSnapshot(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'object' || Array.isArray(value)) return null
  const copy: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (SECRET_KEYS.includes(key)) continue
    copy[key] = item
  }
  return copy
}
