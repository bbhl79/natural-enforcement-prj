import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common'
import {
  CATEGORIES,
  CLEARANCES,
  DATA_SCOPES,
  PERMISSIONS,
  type Category,
  type Clearance,
  type AssignMarkDto,
  type AssignMarkResult,
  type CreateEnforcementPointDto,
  type CreateEnforcementPointResult,
  type DataScope,
  type EnforcementPointDto,
  type NearbyQueryDto,
  type NearbyResult,
  type PermissionId,
  type SecurityMark,
} from '@ne/contracts'
import { AUDIT_FAILURE, type AuditFailure } from '../auth/audit-failure.js'
import { CLOCK, type Clock } from '../auth/clock.js'
import {
  decideJointAllowance,
  decideMarkAssignment,
  decidePointAllowance,
  type AllowanceAffiliation,
  type AllowanceReason,
  type AllowanceRequirement,
  type AllowanceRole,
  type AllowanceTarget,
} from './allowance.js'
import {
  DuplicateEnforcementPointNameError,
  EnforcementPointRepo,
  type PointAffiliationRow,
  type PointRow,
} from './enforcement-point.repo.js'

@Injectable()
export class EnforcementPointService {
  private readonly logger = new Logger(EnforcementPointService.name)

  constructor(
    private readonly repo: EnforcementPointRepo,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  // 创建人只取当前会话。作用域只用请求里点名的那一条。
  // 组织归属不写专班关联。专班作用域把成员关系写上，所属组织必须在仍启用的触达名单上。
  // 不写标记或写常规标记只要求 point:create。非常规标记还要同一角色持有 mark:assign。
  async create(userId: string, dto: CreateEnforcementPointDto): Promise<CreateEnforcementPointResult> {
    const mark = dto.mark ?? { clearance: 'routine', categories: [] }
    const { affiliations, parents } = await this.access(userId)
    const named = namedScope(affiliations, dto.scopeKind, dto.scopeId)
    const org = named ? await this.repo.organizationOf(dto.orgId) : null
    if (!named || !org) {
      await this.recordHidden(userId, null, 'scope')
      throw new ForbiddenException('不能建立点位')
    }
    const target = {
      orgId: org.id,
      createdBy: userId,
      mark,
      orgEnabled: org.enabled,
    }
    // 非常规标记要同一个角色既建点位又持有 mark:assign；两个角色各持一半不算。
    const requirements: AllowanceRequirement[] = [{ permission: 'point:create', target }]
    if (!isRoutine(mark)) requirements.push({ permission: 'mark:assign', target })
    const decision = decideJointAllowance([named], requirements, userId, parents)
    if (!decision.allowed) {
      await this.recordHidden(userId, null, decision.reason)
      throw new ForbiddenException('不能建立点位')
    }
    try {
      return await this.repo.create(
        dto.name,
        { lat: dto.lat, lng: dto.lng },
        {
          organizationId: org.id,
          createdById: userId,
          taskforceMembershipId: named.reachOrganizationIds ? named.id : null,
        },
        mark,
      )
    } catch (err) {
      if (err instanceof DuplicateEnforcementPointNameError) {
        throw new ConflictException(err.message)
      }
      throw err
    }
  }

  /** 只改这一条点位的标记。范围或标记不通过时对外与记录不存在相同。 */
  async assignMark(userId: string, id: number, dto: AssignMarkDto): Promise<AssignMarkResult> {
    const { affiliations, parents } = await this.access(userId)
    const named = namedScope(affiliations, dto.scopeKind, dto.scopeId)
    if (!named || !hasPermission([named], 'mark:assign')) {
      await this.recordHidden(userId, null, named ? 'permission' : 'scope')
      throw new ForbiddenException('没有这个权限')
    }
    const row = await this.repo.findById(id)
    if (!row) throw new NotFoundException('执法点位不存在')
    const current = toMark(row.clearance, row.categories)
    const decision = decideMarkAssignment(
      [named],
      { orgId: row.organizationId, createdBy: row.createdById, orgEnabled: row.organizationEnabled },
      current,
      dto.mark,
      userId,
      parents,
    )
    if (!decision.allowed) {
      if (decision.reason === 'permission') {
        await this.recordHidden(userId, null, 'permission')
        throw new ForbiddenException('没有这个权限')
      }
      await this.recordHidden(userId, id, decision.reason)
      throw new NotFoundException('执法点位不存在')
    }
    const actor = await this.repo.actorOf(userId)
    if (!actor) throw new NotFoundException('执法点位不存在')
    await this.repo.assignMark(
      {
        pointId: id,
        before: current,
        after: dto.mark,
        occurredAt: new Date(this.clock.now()),
        actorLogin: actor.loginName,
        actorDisplay: actor.displayName,
      },
      this.auditFailure,
    )
    return { id, mark: dto.mark }
  }

  async nearby(userId: string, q: NearbyQueryDto): Promise<NearbyResult> {
    const { affiliations, parents } = await this.access(userId)
    if (!hasPermission(affiliations, 'point:read')) {
      await this.recordHidden(userId, null, 'permission')
      throw new ForbiddenException('没有这个权限')
    }
    const rows = await this.repo.findNearby({ lat: q.lat, lng: q.lng }, q.radiusM)
    const points: EnforcementPointDto[] = []
    for (const row of rows) {
      const target = targetOf(row)
      const decision = decidePointAllowance(affiliations, target, 'point:read', userId, parents)
      if (!decision.allowed) continue
      points.push(toDto(row, target, row.distance_m))
    }
    return {
      center: { lat: q.lat, lng: q.lng },
      radiusM: q.radiusM,
      points,
    }
  }

  async get(userId: string, id: number): Promise<EnforcementPointDto> {
    const { affiliations, parents } = await this.access(userId)
    if (!hasPermission(affiliations, 'point:read')) {
      await this.recordHidden(userId, null, 'permission')
      throw new ForbiddenException('没有这个权限')
    }
    const row = await this.repo.findById(id)
    if (!row) throw new NotFoundException('执法点位不存在')
    const target = targetOf(row)
    const decision = decidePointAllowance(affiliations, target, 'point:read', userId, parents)
    if (!decision.allowed) {
      if (decision.reason === 'permission') {
        await this.recordHidden(userId, null, 'permission')
        throw new ForbiddenException('没有这个权限')
      }
      await this.recordHidden(userId, id, decision.reason)
      throw new NotFoundException('执法点位不存在')
    }
    return toDto(row, target, null)
  }

  /**
   * 越权拒绝的尽力追加（规格 §20）。范围或标记不通过时对外仍是不存在；
   * 没有权限点时是 403，此时还没有点位 id。审计写失败不改变这次拒绝。
   */
  private async recordHidden(userId: string, pointId: number | null, reason: AllowanceReason): Promise<void> {
    try {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const actor = await this.repo.actorOf(userId)
      if (!actor) return
      await this.repo.recordDenial({
        occurredAt: new Date(this.clock.now()),
        actorLogin: actor.loginName,
        actorDisplay: actor.displayName,
        pointId,
        reason,
      })
    } catch (error) {
      this.logger.error(`point.denied 审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  private async access(userId: string): Promise<{
    affiliations: AllowanceAffiliation[]
    parents: Map<string, string | null>
  }> {
    const [rows, parents] = await Promise.all([
      this.repo.affiliationsFor(userId),
      this.repo.parentMap(),
    ])
    const affiliations: AllowanceAffiliation[] = []
    for (const row of rows) {
      const affiliation = toAffiliation(row, userId)
      if (affiliation) affiliations.push(affiliation)
    }
    return { affiliations, parents }
  }
}

function toDto(
  row: PointRow,
  target: Omit<AllowanceTarget, 'writable'>,
  distanceM: number | null,
): EnforcementPointDto {
  return {
    id: row.id,
    name: row.name,
    lat: row.lat,
    lng: row.lng,
    distanceM,
    createdAt: new Date(row.createdAt).toISOString(),
    orgId: row.organizationId,
    mark: { clearance: target.mark.clearance, categories: [...target.mark.categories] },
    createdBy: row.createdById,
  }
}

function targetOf(row: PointRow): Omit<AllowanceTarget, 'writable'> {
  return {
    orgId: row.organizationId,
    createdBy: row.createdById,
    mark: toMark(row.clearance, row.categories),
    orgEnabled: row.organizationEnabled,
  }
}

function toAffiliation(row: PointAffiliationRow, userId: string): AllowanceAffiliation | undefined {
  if (!isDataScope(row.dataScope)) return undefined
  const roles: AllowanceRole[] = []
  for (const role of row.roles) {
    if (!isClearance(role.clearance)) continue
    const categories: Category[] = []
    let categoriesOk = true
    for (const category of role.categories) {
      if (!isCategory(category)) {
        categoriesOk = false
        break
      }
      categories.push(category)
    }
    if (!categoriesOk) continue
    const permissions: PermissionId[] = []
    for (const permission of role.permissions) {
      if (isPermission(permission)) permissions.push(permission)
    }
    roles.push({
      id: role.id,
      enabled: role.enabled,
      permissions,
      clearance: role.clearance,
      categories,
    })
  }
  return {
    id: row.id,
    enabled: row.organizationEnabled,
    organizationId: row.organizationId,
    dataScope: row.dataScope,
    userId,
    roles,
    ...(row.reachOrganizationIds ? { reachOrganizationIds: row.reachOrganizationIds } : {}),
  }
}

/** 点名的作用域必须种类相符。用组织归属的标识去套专班，或反过来，都当没点到。 */
function namedScope(
  affiliations: readonly AllowanceAffiliation[],
  scopeKind: string,
  scopeId: string,
): AllowanceAffiliation | undefined {
  const named = affiliations.find((item) => item.id === scopeId)
  if (!named) return undefined
  const taskforce = named.reachOrganizationIds !== undefined
  if (scopeKind === 'taskforce') return taskforce ? named : undefined
  if (scopeKind === 'orgAffiliation') return taskforce ? undefined : named
  return undefined
}

function hasPermission(affiliations: readonly AllowanceAffiliation[], permission: PermissionId): boolean {
  return affiliations.some(
    (affiliation) =>
      affiliation.enabled &&
      affiliation.roles.some((role) => role.enabled && role.permissions.includes(permission)),
  )
}

function toMark(clearance: string, categories: readonly string[]): SecurityMark {
  if (!isClearance(clearance) || !categories.every(isCategory)) {
    throw new Error('点位安全标记无法识别')
  }
  return { clearance, categories: [...categories] }
}

function isRoutine(mark: SecurityMark): boolean {
  return mark.clearance === 'routine' && mark.categories.length === 0
}

function isDataScope(value: string): value is DataScope {
  return (DATA_SCOPES as readonly string[]).includes(value)
}

function isPermission(value: string): value is PermissionId {
  return PERMISSIONS.some((item) => item.id === value)
}

function isClearance(value: string): value is Clearance {
  return (CLEARANCES as readonly string[]).includes(value)
}

function isCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value)
}
