// 一次允许（规格 §14）。判定只看调用者交来的有效归属和目标，不读库。
// 有一条归属上的同一个角色同时盖住权限点、主体许可和数据范围，即允许。
import type { Category, Clearance, DataScope, PermissionId } from '@ne/contracts'

export interface AllowanceRole {
  id: string
  enabled: boolean
  permissions: readonly PermissionId[]
  clearance: Clearance
  categories: readonly Category[]
}

export interface AllowanceAffiliation {
  id: string
  enabled: boolean
  organizationId: string
  dataScope: DataScope
  userId: string
  roles: readonly AllowanceRole[]
  /**
   * 专班作用域。触达只认这份被点名的组织，不走数据范围，也不按创建人收窄。
   * 停用的组织仍在名单上，所以已有记录可以读；写由停用判定挡住。
   * 缺省时仍是组织归属。
   */
  reachOrganizationIds?: readonly string[]
}

export interface AllowanceTarget {
  orgId: string
  createdBy: string | null
  mark: { clearance: Clearance; categories: readonly Category[] }
  orgEnabled: boolean
  /** 这次是写。停用组织上的读不受它影响。 */
  writable: boolean
}

export type AllowanceReason = 'permission' | 'scope' | 'mark' | 'disabled-org'

export type AllowanceDecision = { allowed: true } | { allowed: false; reason: AllowanceReason }

/** 一次要同时满足的一项要求：权限点，加上它作用的目标。 */
export interface AllowanceRequirement {
  permission: PermissionId
  target: Omit<AllowanceTarget, 'writable'>
}

/**
 * 多项要求的判定。`failed` 是走得最远的那条候选卡在哪一项：
 * -1 表示没有任何一个角色同时持有全部权限点，n ≥ 0 表示卡在第 n 项的范围、停用组织或标记上。
 */
export type JointAllowanceDecision =
  | { allowed: true }
  | { allowed: false; reason: AllowanceReason; failed: number }

/** 同一项上走得越远越优先：范围 → 停用组织 → 标记，与单项判定的理由次序一致。 */
const REASON_RANK: Record<AllowanceReason, number> = {
  permission: 0,
  scope: 1,
  'disabled-org': 2,
  mark: 3,
}

const CLEARANCE_RANK: Record<Clearance, number> = {
  routine: 0,
  restricted: 1,
  controlled: 2,
}

/** `parents` 给出每个组织的直接上级。缺省时只认识目标组织自己，子树判定用不上它。 */
export function decidePointAllowance(
  affiliations: readonly AllowanceAffiliation[],
  point: Omit<AllowanceTarget, 'writable'>,
  permission: PermissionId,
  userId: string,
  parents?: ReadonlyMap<string, string | null>,
): AllowanceDecision {
  const decision = decideJointAllowance(affiliations, [{ permission, target: point }], userId, parents)
  return decision.allowed ? decision : { allowed: false, reason: decision.reason }
}

/**
 * 一次操作要满足多项要求时的允许（规格 §14、§15）。跨权限点的要求必须落在同一个角色上：
 * 只有同时持有全部权限点的那个角色才参加判定，它还要逐项盖住各自目标的范围、组织状态和标记。
 * 两条归属各有一个角色满足一半，或同一条归属上两个角色各持一半，都不成立。
 */
export function decideJointAllowance(
  affiliations: readonly AllowanceAffiliation[],
  requirements: readonly AllowanceRequirement[],
  userId: string,
  parents?: ReadonlyMap<string, string | null>,
): JointAllowanceDecision {
  const candidates = affiliations
    .filter((affiliation) => affiliation.enabled)
    .flatMap((affiliation) =>
      affiliation.roles
        .filter(
          (role) =>
            role.enabled && requirements.every((item) => role.permissions.includes(item.permission)),
        )
        .map((role) => ({ affiliation, role })),
    )
  if (candidates.length === 0) return { allowed: false, reason: 'permission', failed: -1 }

  let furthest: { reason: AllowanceReason; failed: number } | null = null
  for (const { affiliation, role } of candidates) {
    const failure = firstFailure(affiliation, role, requirements, userId, parents)
    if (!failure) return { allowed: true }
    if (
      !furthest ||
      failure.failed > furthest.failed ||
      (failure.failed === furthest.failed && REASON_RANK[failure.reason] > REASON_RANK[furthest.reason])
    ) {
      furthest = failure
    }
  }
  return { allowed: false, reason: furthest!.reason, failed: furthest!.failed }
}

/** 这个角色按次序逐项检查，卡在哪一项就返回哪一项；全部通过返回 null。 */
function firstFailure(
  affiliation: AllowanceAffiliation,
  role: AllowanceRole,
  requirements: readonly AllowanceRequirement[],
  userId: string,
  parents: ReadonlyMap<string, string | null> | undefined,
): { reason: AllowanceReason; failed: number } | null {
  for (let index = 0; index < requirements.length; index += 1) {
    const item = requirements[index]!
    const target: AllowanceTarget = { ...item.target, writable: isWritable(item.permission) }
    if (!coversScope(affiliation, target, userId, parents)) return { reason: 'scope', failed: index }
    if (target.writable && !target.orgEnabled) return { reason: 'disabled-org', failed: index }
    if (!coversMark(role, target.mark)) return { reason: 'mark', failed: index }
  }
  return null
}

function isWritable(permission: PermissionId): boolean {
  return permission !== 'point:read' && permission !== 'evidence:read'
}

/**
 * 改标记的一次允许。同一个角色持有 mark:assign，许可同时盖住原标记和新标记，
 * 作用域的数据范围盖住目标。停用组织上不能改。
 */
export function decideMarkAssignment(
  affiliations: readonly AllowanceAffiliation[],
  point: Omit<AllowanceTarget, 'writable' | 'mark'>,
  current: AllowanceTarget['mark'],
  next: AllowanceTarget['mark'],
  userId: string,
  parents?: ReadonlyMap<string, string | null>,
): AllowanceDecision {
  const target: AllowanceTarget = { ...point, mark: current, writable: true }
  const active = affiliations.filter((affiliation) => affiliation.enabled)
  const holders = active.flatMap((affiliation) =>
    affiliation.roles
      .filter((role) => role.enabled && role.permissions.includes('mark:assign'))
      .map((role) => ({ affiliation, role })),
  )
  if (holders.length === 0) return { allowed: false, reason: 'permission' }

  let sawScope = false
  let sawDisabledOrg = false
  let sawCurrent = false
  for (const { affiliation, role } of holders) {
    if (!coversScope(affiliation, target, userId, parents)) continue
    sawScope = true
    if (!target.orgEnabled) {
      sawDisabledOrg = true
      continue
    }
    if (!coversMark(role, current)) continue
    sawCurrent = true
    if (coversMark(role, next)) return { allowed: true }
  }
  if (!sawScope) return { allowed: false, reason: 'scope' }
  if (sawDisabledOrg) return { allowed: false, reason: 'disabled-org' }
  if (!sawCurrent) return { allowed: false, reason: 'mark' }
  return { allowed: false, reason: 'mark' }
}

function coversScope(
  affiliation: AllowanceAffiliation,
  target: AllowanceTarget,
  userId: string,
  parents: ReadonlyMap<string, string | null> | undefined,
):
  boolean {
  if (affiliation.reachOrganizationIds) {
    return affiliation.reachOrganizationIds.includes(target.orgId)
  }
  if (!coversOrganization(affiliation.dataScope, affiliation.organizationId, target.orgId, parents)) return false
  if (affiliation.dataScope === 'self') return target.createdBy === userId
  return true
}

/** 这份归属能把哪些启用组织选成所属组织。仅本人与仅本组织的组织范围相同。 */
export function organizationsInScope(
  dataScope: DataScope,
  organizationId: string,
  organizations: readonly { id: string; displayName: string; parentId: string | null; enabled: boolean }[],
): { orgId: string; displayName: string }[] {
  const parents = new Map(organizations.map((org) => [org.id, org.parentId]))
  return organizations
    .filter((org) => org.enabled && coversOrganization(dataScope, organizationId, org.id, parents))
    .map((org) => ({ orgId: org.id, displayName: org.displayName }))
}

function coversOrganization(
  dataScope: DataScope,
  affiliationOrgId: string,
  orgId: string,
  parents: ReadonlyMap<string, string | null> | undefined,
): boolean {
  if (dataScope === 'all') return true
  if (dataScope === 'subtree') return inSubtree(affiliationOrgId, orgId, parents)
  return affiliationOrgId === orgId
}

function inSubtree(
  rootId: string,
  orgId: string,
  parents: ReadonlyMap<string, string | null> | undefined,
): boolean {
  let current: string | null = orgId
  const seen = new Set<string>()
  while (current !== null && !seen.has(current)) {
    if (current === rootId) return true
    seen.add(current)
    current = parents?.get(current) ?? null
  }
  return false
}

function coversMark(
  role: AllowanceRole,
  mark: AllowanceTarget['mark'],
): boolean {
  const held = CLEARANCE_RANK[role.clearance]
  const required = CLEARANCE_RANK[mark.clearance]
  if (held < required) return false
  if (mark.categories.length === 0) return true
  return mark.categories.every((category) => role.categories.includes(category))
}
