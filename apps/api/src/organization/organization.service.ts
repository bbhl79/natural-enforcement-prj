import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common'
import type { CreateOrganizationDto, OrganizationList, OrganizationNode, RenameOrganizationDto } from '@ne/contracts'
import { AUDIT_FAILURE, type AuditFailure } from '../auth/audit-failure.js'
import { CLOCK, type Clock } from '../auth/clock.js'
import { writeAuthzDenied, type DenialSnapshot } from '../auth/denial-audit.js'
import { PrismaService } from '../prisma/prisma.service.js'

export interface OrganizationActor {
  loginName: string
  displayName: string
  permissions: readonly string[]
}

@Injectable()
export class OrganizationService {
  private readonly logger = new Logger(OrganizationService.name)

  constructor(
    private readonly db: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  /**
   * 组织树。列表要求 `org:read` 或 `org:manage`（规格 §17）：审计管理员两样都没有。
   * 停用与重新启用之后回读整棵树时已经查过 `org:manage`，不再重复判定。
   */
  async list(actor?: OrganizationActor): Promise<OrganizationList> {
    if (actor) await this.requireRead(actor)
    const rows = await this.db.organization.findMany({
      select: orgSelect,
      orderBy: { createdAt: 'asc' },
    })
    return { organizations: rows.map(toNode) }
  }

  /**
   * 停用整枝。被点名的组织记自身停用；当时仍启用的下级只因这次级联。
   * 已经自身停用的节点保持原样，它的下级也不再往下走。根不更新。
   * 变更与审计同一事务。
   */
  async disable(actor: OrganizationActor, id: string): Promise<OrganizationList> {
    await this.requireManage(actor)
    const rows = await this.db.organization.findMany({ select: orgSelect })
    const named = rows.find((row) => row.id === id)
    if (!named) throw new NotFoundException('组织不存在')
    if (named.isRoot) throw new ConflictException('根组织不可停用')
    const changes = disableBranch(rows, named.id)
    const now = new Date(this.clock.now())
    await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      for (const change of changes) {
        await tx.organization.update({
          where: { id: change.id },
          data: { enabled: false, disabledReason: change.disabledReason },
        })
      }
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'organization.disabled',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetDisplay: named.displayName,
          beforeSnapshot: {
            id: named.id,
            enabled: named.enabled,
            disabledReason: named.disabledReason,
          },
          afterSnapshot: {
            id: named.id,
            organizations: changes.map((change) => ({
              id: change.id,
              disabledReason: change.disabledReason,
            })),
          },
        },
      })
    })
    return this.list()
  }

  /**
   * 重新启用。上级仍停用时拒绝。自身恢复，只因级联停用的下级一起恢复。
   * 走到自身停用的节点就停。变更与审计同一事务。
   */
  async enable(actor: OrganizationActor, id: string): Promise<OrganizationList> {
    await this.requireManage(actor)
    const rows = await this.db.organization.findMany({ select: orgSelect })
    const named = rows.find((row) => row.id === id)
    if (!named) throw new NotFoundException('组织不存在')
    if (named.isRoot) throw new ConflictException('根组织不可停用')
    const parent = named.parentId === null ? undefined : rows.find((row) => row.id === named.parentId)
    if (parent && !parent.enabled) throw new ConflictException('上级仍停用，不能单独启用')
    const restored = enableBranch(rows, named.id)
    const now = new Date(this.clock.now())
    await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      for (const restoredId of restored) {
        await tx.organization.update({
          where: { id: restoredId },
          data: { enabled: true, disabledReason: null },
        })
      }
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'organization.enabled',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetDisplay: named.displayName,
          beforeSnapshot: {
            id: named.id,
            enabled: named.enabled,
            disabledReason: named.disabledReason,
          },
          afterSnapshot: { id: named.id, organizations: restored.map((restoredId) => ({ id: restoredId })) },
        },
      })
    })
    return this.list()
  }

  /** 建立和改名凭当前管理会话。变更与审计同一事务。 */
  async create(actor: OrganizationActor, dto: CreateOrganizationDto): Promise<OrganizationNode> {
    await this.requireManage(actor)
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
        select: orgSelect,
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
    return toNode(created)
  }

  async rename(actor: OrganizationActor, id: string, dto: RenameOrganizationDto): Promise<OrganizationNode> {
    await this.requireManage(actor)
    const current = await this.db.organization.findUnique({
      where: { id },
      select: orgSelect,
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
        select: orgSelect,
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
    return toNode(renamed)
  }

  private async requireManage(actor: OrganizationActor): Promise<void> {
    if (actor.permissions.includes('org:manage')) return
    await this.noteDenied(actor, { reason: 'permission', permission: 'org:manage' })
    throw new ForbiddenException('没有这个权限')
  }

  /** 没有权限点的 403 不带 STEP_UP_REQUIRED，形态与 OrganizationManageGuard 一致。 */
  private async requireRead(actor: OrganizationActor): Promise<void> {
    if (actor.permissions.includes('org:manage') || actor.permissions.includes('org:read')) return
    await this.noteDenied(actor, { reason: 'permission', anyOf: ['org:manage', 'org:read'] })
    throw new ForbiddenException('没有这个权限')
  }

  /** 越权拒绝的尽力追加（规格 §20）。写不进去只记服务日志，不改变这次拒绝。 */
  private async noteDenied(actor: OrganizationActor, snapshot: DenialSnapshot): Promise<void> {
    await writeAuthzDenied(this.db, this.auditFailure, this.clock, this.logger, actor, snapshot)
  }
}

type DisabledReason = 'self' | 'cascade'

interface OrgRow {
  id: string
  displayName: string
  parentId: string | null
  enabled: boolean
  disabledReason: string | null
  isRoot: boolean
}

const orgSelect = {
  id: true,
  displayName: true,
  parentId: true,
  enabled: true,
  disabledReason: true,
  isRoot: true,
} as const

function toNode(row: OrgRow): OrganizationNode {
  if (!row.isRoot && row.parentId === null) throw new Error('组织没有上级')
  return {
    id: row.id,
    displayName: row.displayName,
    parentId: row.parentId,
    enabled: row.enabled,
    isRoot: row.isRoot,
    disabledReason: reasonOf(row),
  }
}

function reasonOf(row: Pick<OrgRow, 'enabled' | 'disabledReason'>): DisabledReason | null {
  if (row.enabled) return null
  return row.disabledReason === 'self' || row.disabledReason === 'cascade' ? row.disabledReason : null
}

/** 被点名的节点记 self。仍启用的下级记 cascade。自身停用的节点挡住它下面的整枝。 */
function disableBranch(rows: readonly OrgRow[], namedId: string): { id: string; disabledReason: DisabledReason }[] {
  const children = childrenOf(rows)
  const changes: { id: string; disabledReason: DisabledReason }[] = [{ id: namedId, disabledReason: 'self' }]
  const pending = [...(children.get(namedId) ?? [])]
  const seen = new Set<string>([namedId])
  while (pending.length > 0) {
    const row = pending.shift()
    if (!row || seen.has(row.id) || row.isRoot) continue
    seen.add(row.id)
    if (!row.enabled) continue
    changes.push({ id: row.id, disabledReason: 'cascade' })
    pending.push(...(children.get(row.id) ?? []))
  }
  return changes
}

function childrenOf(rows: readonly OrgRow[]): Map<string, OrgRow[]> {
  const children = new Map<string, OrgRow[]>()
  for (const row of rows) {
    if (row.parentId === null || row.isRoot) continue
    const list = children.get(row.parentId) ?? []
    list.push(row)
    children.set(row.parentId, list)
  }
  return children
}

/** 自身恢复。下级里只因级联停用的一起恢复。自身停用的节点挡住它下面的整枝。 */
function enableBranch(rows: readonly OrgRow[], namedId: string): string[] {
  const children = childrenOf(rows)
  const restored = [namedId]
  const pending = [...(children.get(namedId) ?? [])]
  const seen = new Set<string>([namedId])
  while (pending.length > 0) {
    const row = pending.shift()
    if (!row || seen.has(row.id) || row.isRoot) continue
    seen.add(row.id)
    if (row.disabledReason !== 'cascade') continue
    restored.push(row.id)
    pending.push(...(children.get(row.id) ?? []))
  }
  return restored
}
