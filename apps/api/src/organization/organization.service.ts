import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common'
import type { CreateOrganizationDto, OrganizationList, OrganizationNode, RenameOrganizationDto } from '@ne/contracts'
import { AUDIT_FAILURE, type AuditFailure } from '../auth/audit-failure.js'
import { CLOCK, type Clock } from '../auth/clock.js'
import { PrismaService } from '../prisma/prisma.service.js'

export interface OrganizationActor {
  loginName: string
  displayName: string
  permissions: readonly string[]
}

@Injectable()
export class OrganizationService {
  constructor(
    private readonly db: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  async list(): Promise<OrganizationList> {
    const rows = await this.db.organization.findMany({
      select: {
        id: true,
        displayName: true,
        parentId: true,
        enabled: true,
        isRoot: true,
      },
      orderBy: { createdAt: 'asc' },
    })
    const organizations: OrganizationNode[] = rows.map((row) => ({
      id: row.id,
      displayName: row.displayName,
      parentId: row.parentId,
      enabled: row.enabled,
      isRoot: row.isRoot,
      disabledReason: row.enabled ? null : 'self',
    }))
    return { organizations }
  }

  /** 建立和改名凭当前管理会话。变更与审计同一事务。 */
  async create(actor: OrganizationActor, dto: CreateOrganizationDto): Promise<OrganizationNode> {
    this.requireManage(actor)
    const parent = await this.db.organization.findUnique({
      where: { id: dto.parentId },
      select: { id: true, enabled: true },
    })
    if (!parent) throw new NotFoundException('上级组织不存在')
    if (!parent.enabled) throw new ConflictException('停用组织下面不能新建下级')
    const taken = await this.db.organization.findFirst({
      where: { parentId: parent.id, displayName: dto.displayName },
      select: { id: true },
    })
    if (taken) throw new ConflictException('同一上级下已有这个显示名')
    const now = new Date(this.clock.now())
    const created = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const row = await tx.organization.create({
        data: { displayName: dto.displayName, parentId: parent.id, enabled: true, isRoot: false },
        select: { id: true, displayName: true, parentId: true, enabled: true, isRoot: true },
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'organization.created',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetDisplay: row.displayName,
          afterSnapshot: { id: row.id, parentId: row.parentId, displayName: row.displayName },
        },
      })
      return row
    })
    if (created.parentId === null) throw new Error('新建组织没有上级')
    return {
      id: created.id,
      displayName: created.displayName,
      parentId: created.parentId,
      enabled: created.enabled,
      isRoot: created.isRoot,
      disabledReason: null,
    }
  }

  async rename(actor: OrganizationActor, id: string, dto: RenameOrganizationDto): Promise<OrganizationNode> {
    this.requireManage(actor)
    const current = await this.db.organization.findUnique({
      where: { id },
      select: { id: true, displayName: true, parentId: true, enabled: true, isRoot: true },
    })
    if (!current || current.isRoot || current.parentId === null) throw new NotFoundException('组织不存在')
    if (current.displayName !== dto.displayName) {
      const taken = await this.db.organization.findFirst({
        where: { parentId: current.parentId, displayName: dto.displayName, NOT: { id: current.id } },
        select: { id: true },
      })
      if (taken) throw new ConflictException('同一上级下已有这个显示名')
    }
    const now = new Date(this.clock.now())
    const renamed = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const row = await tx.organization.update({
        where: { id: current.id },
        data: { displayName: dto.displayName },
        select: { id: true, displayName: true, parentId: true, enabled: true, isRoot: true },
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'organization.renamed',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetDisplay: row.displayName,
          beforeSnapshot: { id: current.id, displayName: current.displayName },
          afterSnapshot: { id: row.id, displayName: row.displayName, parentId: row.parentId },
        },
      })
      return row
    })
    if (renamed.parentId === null) throw new Error('组织没有上级')
    return {
      id: renamed.id,
      displayName: renamed.displayName,
      parentId: renamed.parentId,
      enabled: renamed.enabled,
      isRoot: renamed.isRoot,
      disabledReason: renamed.enabled ? null : 'self',
    }
  }

  private requireManage(actor: OrganizationActor): void {
    if (!actor.permissions.includes('org:manage')) throw new ForbiddenException('没有这个权限')
  }
}
