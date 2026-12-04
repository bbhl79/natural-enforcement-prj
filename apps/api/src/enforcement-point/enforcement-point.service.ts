import { ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common'
import {
  CATEGORIES,
  CLEARANCES,
  DATA_SCOPES,
  PERMISSIONS,
  type Category,
  type Clearance,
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
  decidePointAllowance,
  type AllowanceAffiliation,
  type AllowanceReason,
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

  // 创建人只取当前会话。作用域只用请求里点名的那一条归属。
  async create(userId: string, dto: CreateEnforcementPointDto): Promise<CreateEnforcementPointResult> {
    const { affiliations, parents } = await this.access(userId)
    const named = affiliations.find((item) => item.id === dto.scopeId)
    const org = named ? await this.repo.organizationOf(dto.orgId) : null
    if (!named || !org) throw new ForbiddenException('不能建立点位')
    const decision = decidePointAllowance(
      [named],
      {
        orgId: org.id,
        createdBy: userId,
        mark: { clearance: 'routine', categories: [] },
        orgEnabled: org.enabled,
      },
      'point:create',
      userId,
      parents,
    )
    if (!decision.allowed) throw new ForbiddenException('不能建立点位')
    try {
      return await this.repo.create(
        dto.name,
        { lat: dto.lat, lng: dto.lng },
        { organizationId: org.id, createdById: userId },
      )
    } catch (err) {
      if (err instanceof DuplicateEnforcementPointNameError) {
        throw new ConflictException(err.message)
      }
      throw err
    }
  }

  async nearby(userId: string, q: NearbyQueryDto): Promise<NearbyResult> {
    const { affiliations, parents } = await this.access(userId)
    if (!hasPermission(affiliations, 'point:read')) throw new ForbiddenException('没有这个权限')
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
    if (!hasPermission(affiliations, 'point:read')) throw new ForbiddenException('没有这个权限')
    const row = await this.repo.findById(id)
    if (!row) throw new NotFoundException('执法点位不存在')
    const target = targetOf(row)
    const decision = decidePointAllowance(affiliations, target, 'point:read', userId, parents)
    if (!decision.allowed) {
      if (decision.reason === 'permission') throw new ForbiddenException('没有这个权限')
      await this.recordHidden(userId, id, decision.reason)
      throw new NotFoundException('执法点位不存在')
    }
    return toDto(row, target, null)
  }

  /** 对外仍是不存在。审计写失败不改变这次拒绝。 */
  private async recordHidden(userId: string, pointId: number, reason: AllowanceReason): Promise<void> {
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
  }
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
