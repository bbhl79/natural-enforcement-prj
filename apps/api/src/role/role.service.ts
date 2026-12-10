// 自定义角色的建立。标识创建后不能改。预置角色不经这里建立。
import { ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common'
import {
  CATEGORIES,
  CLEARANCES,
  PERMISSIONS,
  type Category,
  type Clearance,
  type CreateRoleRequest,
  type PermissionId,
  type RoleDefinition,
  type RoleGrantBlocker,
  type RoleList,
  type UpdateRoleRequest,
} from '@ne/contracts'
import { PrismaService } from '../prisma/prisma.service.js'
import { AUDIT_FAILURE, type AuditFailure } from '../auth/audit-failure.js'
import { CLOCK, type Clock } from '../auth/clock.js'
import { STEP_UP_REQUIRED } from '../auth/step-up.js'

const CUSTOM_ALLOWED = new Set<string>(
  PERMISSIONS.filter((item) => item.customRoleAllowed).map((item) => item.id),
)

export class RoleRejected extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RoleRejected'
  }
}

export class RoleStillGranted extends Error {
  constructor(readonly grants: RoleGrantBlocker[]) {
    super('还有授予挡着，不能停用')
    this.name = 'RoleStillGranted'
  }
}

export class RoleMissing extends Error {
  constructor() {
    super('角色不存在')
    this.name = 'RoleMissing'
  }
}

interface Actor {
  loginName: string
  displayName: string
  stepUpOpen: boolean
}

interface StoredRole {
  code: string
  displayName: string
  enabled: boolean
  preset: boolean
  clearance: string
  categories: string[]
  permissions: { permissionId: string }[]
}

@Injectable()
export class RoleService {
  constructor(
    private readonly db: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  async list(): Promise<RoleList> {
    const rows = await this.db.role.findMany({
      include: { permissions: { select: { permissionId: true } } },
      orderBy: { code: 'asc' },
    })
    return { roles: rows.map((row) => toDefinition(row)) }
  }

  async create(actor: Actor, body: CreateRoleRequest): Promise<RoleDefinition> {
    assertCustomPermissions(body.permissions)
    assertClearance(body.clearance, body.categories)
    const now = new Date(this.clock.now())
    try {
      const created = await this.db.$transaction(async (tx) => {
        if (this.auditFailure.failNext()) throw new Error('审计写入失败')
        const role = await tx.role.create({
          data: {
            code: body.code,
            displayName: body.displayName,
            preset: false,
            clearance: body.clearance,
            categories: [...body.categories],
            enabled: true,
            permissions: {
              create: body.permissions.map((permissionId) => ({ permissionId })),
            },
          },
          include: { permissions: { select: { permissionId: true } } },
        })
        const definition = toDefinition(role)
        await tx.auditRecord.create({
          data: {
            occurredAt: now,
            eventType: 'role.created',
            success: true,
            actorLogin: actor.loginName,
            actorDisplay: actor.displayName,
            targetLogin: null,
            targetDisplay: definition.displayName,
            afterSnapshot: roleSnapshot(definition),
          },
        })
        return role
      })
      return toDefinition(created)
    } catch (error) {
      if (isUnique(error)) throw new ConflictException('角色标识已存在')
      throw error
    }
  }

  async update(actor: Actor, code: string, body: UpdateRoleRequest): Promise<RoleDefinition> {
    const existing = await this.db.role.findUnique({
      where: { code },
      include: { permissions: { select: { permissionId: true } } },
    })
    if (!existing) throw new RoleMissing()
    if (existing.preset) throw new RoleRejected('预置角色不能改')
    assertCustomPermissions(body.permissions)
    assertClearance(body.clearance, body.categories)
    const before = toDefinition(existing)
    const touchesPermission =
      before.clearance !== body.clearance ||
      !sameSet(before.categories, body.categories) ||
      !sameSet(before.permissions, body.permissions)
    if (touchesPermission && !actor.stepUpOpen) throw stepUpClosed()
    const now = new Date(this.clock.now())
    const updated = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const held = await enterByHolder(tx, existing.id)
      await tx.rolePermission.deleteMany({ where: { roleId: existing.id } })
      const role = await tx.role.update({
        where: { id: existing.id },
        data: {
          displayName: body.displayName,
          clearance: body.clearance,
          categories: [...body.categories],
          permissions: {
            create: body.permissions.map((permissionId) => ({ permissionId })),
          },
        },
        include: { permissions: { select: { permissionId: true } } },
      })
      await endSessionsLosingEnter(tx, held, now)
      const definition = toDefinition(role)
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'role.updated',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: null,
          targetDisplay: definition.displayName,
          beforeSnapshot: roleSnapshot(before),
          afterSnapshot: roleSnapshot(definition),
        },
      })
      return role
    })
    return toDefinition(updated)
  }

  async disable(actor: Actor, code: string): Promise<RoleDefinition> {
    const existing = await this.db.role.findUnique({ where: { code } })
    if (!existing) throw new RoleMissing()
    if (existing.preset) throw new RoleRejected('预置角色不能改')
    if (!actor.stepUpOpen) throw stepUpClosed()
    const grants = await blockingGrants(this.db, existing.id, existing.code)
    if (grants.length > 0) throw new RoleStillGranted(grants)
    const now = new Date(this.clock.now())
    const updated = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const held = await enterByHolder(tx, existing.id)
      const role = await tx.role.update({
        where: { id: existing.id },
        data: { enabled: false },
        include: { permissions: { select: { permissionId: true } } },
      })
      await endSessionsLosingEnter(tx, held, now)
      const definition = toDefinition(role)
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'role.disabled',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: null,
          targetDisplay: definition.displayName,
          afterSnapshot: roleSnapshot(definition),
        },
      })
      return role
    })
    return toDefinition(updated)
  }

  async enable(actor: Actor, code: string): Promise<RoleDefinition> {
    const existing = await this.db.role.findUnique({
      where: { code },
      include: { permissions: { select: { permissionId: true } } },
    })
    if (!existing) throw new RoleMissing()
    if (existing.preset) throw new RoleRejected('预置角色不能改')
    const now = new Date(this.clock.now())
    const updated = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const role = await tx.role.update({
        where: { id: existing.id },
        data: { enabled: true },
        include: { permissions: { select: { permissionId: true } } },
      })
      const definition = toDefinition(role)
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'role.enabled',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: null,
          targetDisplay: definition.displayName,
          afterSnapshot: roleSnapshot(definition),
        },
      })
      return role
    })
    return toDefinition(updated)
  }
}

function assertCustomPermissions(permissions: readonly string[]): void {
  const unknown = permissions.filter((id) => !CUSTOM_ALLOWED.has(id))
  if (unknown.length > 0) {
    throw new RoleRejected('自定义角色不能选用这个权限点')
  }
}

function assertClearance(clearance: string, categories: readonly string[]): void {
  if (!(CLEARANCES as readonly string[]).includes(clearance)) {
    throw new RoleRejected('主体许可不合契约')
  }
  if (clearance === 'routine' && categories.length > 0) {
    throw new RoleRejected('常规许可的范畴必须为空')
  }
  if (categories.some((item) => !(CATEGORIES as readonly string[]).includes(item))) {
    throw new RoleRejected('主体许可不合契约')
  }
}

function toDefinition(row: StoredRole): RoleDefinition {
  const known = new Set<PermissionId>(PERMISSIONS.map((item) => item.id))
  const permissions = row.permissions
    .map((item) => item.permissionId)
    .filter((id): id is PermissionId => known.has(id as PermissionId))
    .sort((a, b) => catalogOrder(a) - catalogOrder(b))
  return {
    code: row.code,
    displayName: row.displayName,
    enabled: row.enabled,
    permissions,
    clearance: row.clearance as Clearance,
    categories: [...row.categories].sort() as Category[],
    preset: row.preset,
  }
}

function catalogOrder(id: PermissionId): number {
  return PERMISSIONS.findIndex((item) => item.id === id)
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  const seen = new Set(right)
  return left.every((item) => seen.has(item))
}

function stepUpClosed(): ForbiddenException {
  const denied = new ForbiddenException('免问窗口未开')
  const body = denied.getResponse()
  if (typeof body === 'object' && body !== null) {
    Object.assign(body, { code: STEP_UP_REQUIRED })
  }
  return denied
}

const ENTER_PORTAL = {
  'business:enter': 'business',
  'admin:enter': 'admin',
} as const

type EnterPermission = keyof typeof ENTER_PORTAL

interface EnterTx {
  roleGrant: PrismaService['roleGrant']
  organizationAffiliation: PrismaService['organizationAffiliation']
  taskforceMembership: PrismaService['taskforceMembership']
  taskforceGrant: PrismaService['taskforceGrant']
  session: PrismaService['session']
}

async function enterByHolder(tx: EnterTx, roleId: string): Promise<Map<string, Set<EnterPermission>>> {
  const [grants, taskforceGrants] = await Promise.all([
    tx.roleGrant.findMany({
      where: { roleId },
      select: { affiliation: { select: { userId: true } } },
    }),
    tx.taskforceGrant.findMany({
      where: { roleId, membership: { taskforce: { status: 'active' } } },
      select: { membership: { select: { userId: true } } },
    }),
  ])
  const held = new Map<string, Set<EnterPermission>>()
  const userIds = [
    ...grants.map((grant) => grant.affiliation.userId),
    ...taskforceGrants.map((grant) => grant.membership.userId),
  ]
  for (const userId of userIds) {
    if (!held.has(userId)) held.set(userId, await effectiveEnter(tx, userId))
  }
  return held
}

async function effectiveEnter(tx: EnterTx, userId: string): Promise<Set<EnterPermission>> {
  const [affiliations, memberships] = await Promise.all([
    tx.organizationAffiliation.findMany({
      where: { userId, organization: { enabled: true } },
      select: {
        grants: {
          select: {
            role: {
              select: {
                enabled: true,
                permissions: { select: { permissionId: true } },
              },
            },
          },
        },
      },
    }),
    tx.taskforceMembership.findMany({
      where: { userId, taskforce: { status: 'active' } },
      select: {
        grants: {
          select: {
            role: {
              select: {
                enabled: true,
                permissions: { select: { permissionId: true } },
              },
            },
          },
        },
      },
    }),
  ])
  const held = new Set<EnterPermission>()
  const grants = [
    ...affiliations.flatMap((affiliation) => affiliation.grants),
    ...memberships.flatMap((membership) => membership.grants),
  ]
  for (const grant of grants) {
    if (!grant.role.enabled) continue
    for (const item of grant.role.permissions) {
      if (item.permissionId === 'business:enter' || item.permissionId === 'admin:enter') {
        held.add(item.permissionId)
      }
    }
  }
  return held
}

async function endSessionsLosingEnter(
  tx: EnterTx,
  before: Map<string, Set<EnterPermission>>,
  now: Date,
): Promise<void> {
  for (const [userId, held] of before) {
    const still = await effectiveEnter(tx, userId)
    for (const permission of held) {
      if (still.has(permission)) continue
      await tx.session.updateMany({
        where: { userId, portal: ENTER_PORTAL[permission], revokedAt: null },
        data: { revokedAt: now },
      })
    }
  }
}

// 停用被挡住时列出的授予：每条指向一条归属上的一笔授予，或一条专班成员关系上的一笔授予。
async function blockingGrants(db: PrismaService, roleId: string, roleCode: string): Promise<RoleGrantBlocker[]> {
  const affiliations = await db.roleGrant.findMany({
    where: { roleId },
    select: {
      affiliation: {
        select: {
          id: true,
          user: { select: { loginName: true } },
          organization: { select: { displayName: true, isRoot: true } },
        },
      },
    },
    orderBy: { id: 'asc' },
  })
  const blockers: RoleGrantBlocker[] = affiliations.map((grant) => ({
    kind: 'affiliation',
    loginName: grant.affiliation.user.loginName,
    organizationName: grant.affiliation.organization.displayName,
    affiliationId: grant.affiliation.id,
    rootAffiliation: grant.affiliation.organization.isRoot,
    roleCodes: [roleCode],
  }))
  blockers.push(...(await blockingTaskforceGrants(db, roleId)))
  return blockers
}

// 进行中专班上的授予挡住停用。已归档的专班不挡。这里不删除授予。
async function blockingTaskforceGrants(db: PrismaService, roleId: string): Promise<RoleGrantBlocker[]> {
  const grants = await db.taskforceGrant.findMany({
    where: { roleId, membership: { taskforce: { status: 'active' } } },
    select: {
      membership: {
        select: {
          id: true,
          taskforce: { select: { id: true, displayName: true } },
          user: { select: { loginName: true } },
        },
      },
    },
    orderBy: { id: 'asc' },
  })
  return grants.map((grant) => ({
    kind: 'taskforce' as const,
    loginName: grant.membership.user.loginName,
    taskforceId: grant.membership.taskforce.id,
    taskforceName: grant.membership.taskforce.displayName,
    membershipId: grant.membership.id,
  }))
}

function roleSnapshot(role: RoleDefinition) {
  return {
    code: role.code,
    displayName: role.displayName,
    enabled: role.enabled,
    permissions: role.permissions,
    clearance: role.clearance,
    categories: role.categories,
    preset: role.preset,
  }
}

function isUnique(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  )
}
