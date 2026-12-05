import { Injectable } from '@nestjs/common'
import type { EvidenceStatus, SecurityMark } from '@ne/contracts'
import { PrismaService } from '../prisma/prisma.service.js'

export interface CreateEvidenceRecordInput {
  readonly id: string
  readonly pointId: number | null
  readonly organizationId: string
  readonly createdById: string
  readonly bucket: string
  readonly objectKey: string
  readonly originalName: string
  readonly contentType: string
  readonly mark?: SecurityMark
}

export type EvidenceRecordRow = {
  id: string
  pointId: number | null
  organizationId: string
  createdById: string | null
  clearance: string
  categories: string[]
  bucket: string
  objectKey: string
  originalName: string
  contentType: string
  bytes: number | null
  sha256: string | null
  status: EvidenceStatus
  error: string | null
  createdAt: Date
}

type RawEvidenceRecord = Omit<EvidenceRecordRow, 'status'> & { status: string }

/** DB 里的 status 是 TEXT；在仓储边界收敛为契约枚举（未知值按 failed 处理） */
function toRow(row: RawEvidenceRecord): EvidenceRecordRow {
  const status: EvidenceStatus =
    row.status === 'pending' || row.status === 'ready' || row.status === 'failed'
      ? row.status
      : 'failed'
  return { ...row, status }
}

@Injectable()
export class EvidenceRepo {
  private markAuditShouldFail = false

  constructor(private readonly db: PrismaService) {}

  /** 下一次标记变更的审计写入失败。用尽后恢复。测试经本仓库调用，不挂 HTTP。 */
  failNextMarkAudit(): void {
    this.markAuditShouldFail = true
  }

  /** 注入的审计桩已经决定这次要失败时才记下。没失败不清除测试已经记下的那一次。 */
  failNextMarkAuditIf(shouldFail: boolean): void {
    if (shouldFail) this.markAuditShouldFail = true
  }

  async pointExists(id: number): Promise<boolean> {
    const point = await this.db.enforcementPoint.findUnique({
      where: { id },
      select: { id: true },
    })
    return point !== null
  }

  async create(input: CreateEvidenceRecordInput): Promise<EvidenceRecordRow> {
    return toRow(
      await this.db.evidenceRecord.create({
        data: {
          id: input.id,
          pointId: input.pointId,
          organizationId: input.organizationId,
          createdById: input.createdById,
          clearance: input.mark?.clearance ?? 'routine',
          categories: [...(input.mark?.categories ?? [])],
          bucket: input.bucket,
          objectKey: input.objectKey,
          originalName: input.originalName,
          contentType: input.contentType,
          status: 'pending',
        },
      }),
    )
  }

  async findById(id: string): Promise<EvidenceRecordRow | null> {
    const row = await this.db.evidenceRecord.findUnique({ where: { id } })
    return row ? toRow(row) : null
  }

  async markReady(id: string, bytes: number, sha256: string): Promise<void> {
    await this.db.evidenceRecord.update({
      where: { id },
      data: { status: 'ready', bytes, sha256, error: null },
    })
  }

  /** 标记与审计同一事务。审计写不进去时这一笔回滚，标记保持原样。 */
  async assignMark(input: {
    evidenceId: string
    before: SecurityMark
    after: SecurityMark
    occurredAt: Date
    actorLogin: string
    actorDisplay: string
  }): Promise<void> {
    await this.db.$transaction(async (tx) => {
      if (this.markAuditShouldFail) {
        this.markAuditShouldFail = false
        throw new Error('审计写入失败')
      }
      const current = await tx.evidenceRecord.findUnique({
        where: { id: input.evidenceId },
        select: { clearance: true, categories: true },
      })
      const unchanged =
        current?.clearance === input.before.clearance &&
        current.categories.length === input.before.categories.length &&
        current.categories.every((category, index) => category === input.before.categories[index])
      if (!unchanged) throw new Error('证据标记已变化')
      await tx.evidenceRecord.update({
        where: { id: input.evidenceId },
        data: { clearance: input.after.clearance, categories: [...input.after.categories] },
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: input.occurredAt,
          eventType: 'evidence.mark-assigned',
          success: true,
          actorLogin: input.actorLogin,
          actorDisplay: input.actorDisplay,
          beforeSnapshot: {
            mark: { clearance: input.before.clearance, categories: [...input.before.categories] },
          },
          afterSnapshot: {
            mark: { clearance: input.after.clearance, categories: [...input.after.categories] },
            evidenceId: input.evidenceId,
          },
        },
      })
    })
  }

  async markFailed(id: string, message: string): Promise<void> {
    await this.db.evidenceRecord.update({
      where: { id },
      data: { status: 'failed', error: message },
    })
  }

  /** 测试自清理：按记录 id 批量删除 */
  async deleteManyByIds(ids: readonly string[]): Promise<number> {
    if (ids.length === 0) return 0
    const result = await this.db.evidenceRecord.deleteMany({ where: { id: { in: [...ids] } } })
    return result.count
  }
}
