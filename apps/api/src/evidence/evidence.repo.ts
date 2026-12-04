import { Injectable } from '@nestjs/common'
import type { EvidenceStatus } from '@ne/contracts'
import { PrismaService } from '../prisma/prisma.service.js'

export interface CreateEvidenceRecordInput {
  readonly id: string
  readonly pointId: number | null
  readonly bucket: string
  readonly objectKey: string
  readonly originalName: string
  readonly contentType: string
}

export type EvidenceRecordRow = {
  id: string
  pointId: number | null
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
  constructor(private readonly db: PrismaService) {}

  async pointExists(id: number): Promise<boolean> {
    const point = await this.db.enforcementPoint.findUnique({
      where: { id },
      select: { id: true },
    })
    return point !== null
  }

  async create(input: CreateEvidenceRecordInput): Promise<EvidenceRecordRow> {
    // 证据路由的作用域与所属组织选择是 #164。在那之前，未挂守卫的上传仍要能落库：
    // 所属组织写根，创建人留空，标记保持常规。这与迁移给旧记录的形状相同。
    const root = await this.db.organization.findFirst({
      where: { isRoot: true },
      select: { id: true },
    })
    if (!root) throw new Error('根组织不存在')
    return toRow(
      await this.db.evidenceRecord.create({
        data: {
          id: input.id,
          pointId: input.pointId,
          organizationId: root.id,
          createdById: null,
          clearance: 'routine',
          categories: [],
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
