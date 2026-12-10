// 专班的建立、改名单、成员、赋权和归档。每一笔状态变更和它的审计在同一个事务里。
// 建立、移除组织、调整成员但不改角色，凭当前管理会话。新增触达组织和归档要免问窗口。
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import {
  type AddTaskforceMemberRequest,
  type CreateTaskforceRequest,
  type GrantTaskforceRoleRequest,
  type SetTaskforceOrganizationsRequest,
  type Taskforce,
  type TaskforceList,
  type TaskforceMember,
} from '@ne/contracts'
import { AUDIT_FAILURE, type AuditFailure } from '../auth/audit-failure.js'
import { CLOCK, type Clock } from '../auth/clock.js'
import { STEP_UP_REQUIRED } from '../auth/step-up.js'
import { PrismaService } from '../prisma/prisma.service.js'

export interface TaskforceActor {
  userId: string
  loginName: string
  displayName: string
  stepUpOpen: boolean
}

interface NamedOrg {
  id: string
  displayName: string
  enabled: boolean
  lead: boolean
}

interface TaskforceTx {
  taskforce: PrismaService['taskforce']
  taskforceOrganization: PrismaService['taskforceOrganization']
  taskforceMembership: PrismaService['taskforceMembership']
  taskforceGrant: PrismaService['taskforceGrant']
  organization: PrismaService['organization']
  organizationAffiliation: PrismaService['organizationAffiliation']
  role: PrismaService['role']
  user: PrismaService['user']
  session: PrismaService['session']
  auditRecord: PrismaService['auditRecord']
}

const taskforceInclude = {
  organizations: {
    include: { organization: { select: { displayName: true, enabled: true } } },
    orderBy: [{ lead: 'desc' as const }, { organizationId: 'asc' as const }],
  },
  memberships: {
    include: {
      user: { select: { loginName: true, displayName: true } },
      grants: { include: { role: { select: { code: true, preset: true } } }, orderBy: { id: 'asc' as const } },
    },
    orderBy: { id: 'asc' as const },
  },
}

type StoredTaskforce = {
  id: string
  displayName: string
  status: string
  organizations: {
    organizationId: string
    lead: boolean
    organization: { displayName: string; enabled: boolean }
  }[]
  memberships: {
    id: string
    userId: string
    user: { loginName: string; displayName: string }
    grants: { role: { code: string; preset: boolean } }[]
  }[]
}

@Injectable()
export class TaskforceService {
  constructor(
    private readonly db: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  async list(): Promise<TaskforceList> {
    const rows = await this.db.taskforce.findMany({
      include: taskforceInclude,
      orderBy: { id: 'asc' },
    })
    return { taskforces: rows.map(toTaskforce) }
  }

  async create(actor: TaskforceActor, body: CreateTaskforceRequest): Promise<Taskforce> {
    const now = new Date(this.clock.now())
    const created = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const organizations = await enabledReach(tx, body.leadOrganizationId, body.cooperatingOrganizationIds)
      const taskforce = await tx.taskforce.create({
        data: {
          displayName: body.displayName,
          status: 'active',
          organizations: {
            create: organizations.map((org) => ({ organizationId: org.id, lead: org.lead })),
          },
        },
        include: taskforceInclude,
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'taskforce.created',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetDisplay: taskforce.displayName,
          afterSnapshot: snapshot(toTaskforce(taskforce)),
        },
      })
      return taskforce
    })
    return toTaskforce(created)
  }

  async setOrganizations(
    actor: TaskforceActor,
    id: string,
    body: SetTaskforceOrganizationsRequest,
  ): Promise<Taskforce> {
    const now = new Date(this.clock.now())
    const updated = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const current = await loadActive(tx, id)
      const next = await enabledReach(
        tx,
        body.leadOrganizationId,
        body.cooperatingOrganizationIds,
        new Set(current.organizations.map((org) => org.organizationId)),
      )
      const beforeIds = new Set(current.organizations.map((org) => org.organizationId))
      const introduces = next.some((org) => !beforeIds.has(org.id))
      if (introduces && !actor.stepUpOpen) throw stepUpClosed()
      await tx.taskforceOrganization.deleteMany({ where: { taskforceId: id } })
      await tx.taskforceOrganization.createMany({
        data: next.map((org) => ({ taskforceId: id, organizationId: org.id, lead: org.lead })),
      })
      const taskforce = await loadOne(tx, id)
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'taskforce.organizations-set',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetDisplay: taskforce.displayName,
          beforeSnapshot: snapshot(toTaskforce(current)),
          afterSnapshot: snapshot(toTaskforce(taskforce)),
        },
      })
      return taskforce
    })
    return toTaskforce(updated)
  }

  async addMember(actor: TaskforceActor, id: string, body: AddTaskforceMemberRequest): Promise<TaskforceMember> {
    const now = new Date(this.clock.now())
    const created = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await loadActive(tx, id)
      const user = await tx.user.findUnique({
        where: { id: body.userId },
        select: {
          id: true,
          loginName: true,
          displayName: true,
          affiliations: { select: { grants: { select: { role: { select: { preset: true } } } } } },
        },
      })
      if (!user) throw new NotFoundException('用户不存在')
      if (user.affiliations.some((affiliation) => affiliation.grants.some((grant) => grant.role.preset))) {
        throw new ConflictException('持有三员角色的用户不能编入专班')
      }
      const existing = await tx.taskforceMembership.findUnique({
        where: { taskforceId_userId: { taskforceId: id, userId: user.id } },
        select: { id: true },
      })
      if (existing) throw new ConflictException('这个用户已经在专班里')
      const membership = await tx.taskforceMembership.create({
        data: { taskforceId: id, userId: user.id },
        include: memberInclude,
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'taskforce.member-added',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: user.loginName,
          targetDisplay: user.displayName,
          afterSnapshot: { taskforceId: id, membershipId: membership.id },
        },
      })
      return membership
    })
    return toMember(created)
  }

  async removeMember(
    actor: TaskforceActor,
    id: string,
    membershipId: string,
  ): Promise<{ id: string; removed: true }> {
    const now = new Date(this.clock.now())
    try {
      await this.db.$transaction(async (tx) => {
        if (this.auditFailure.failNext()) throw new Error('审计写入失败')
        const membership = await tx.taskforceMembership.findFirst({
          where: { id: membershipId, taskforceId: id },
          include: { user: { select: { loginName: true, displayName: true } } },
        })
        if (!membership) throw new NotFoundException('成员不存在')
        const held = await effectiveEnter(tx, membership.userId)
        await tx.taskforceGrant.deleteMany({ where: { membershipId } })
        // 已有点位和证据保留专班关联。外键是 RESTRICT，有关联时这次删除失败，不清空关联。
        await tx.taskforceMembership.delete({ where: { id: membershipId } })
        await endSessionsLosingEnter(tx, membership.userId, held, now)
        await tx.auditRecord.create({
          data: {
            occurredAt: now,
            eventType: 'taskforce.member-removed',
            success: true,
            actorLogin: actor.loginName,
            actorDisplay: actor.displayName,
            targetLogin: membership.user.loginName,
            targetDisplay: membership.user.displayName,
            beforeSnapshot: { taskforceId: id, membershipId },
            afterSnapshot: { removed: true },
          },
        })
      })
    } catch (error) {
      // 外键 RESTRICT 挡下的删除是 409：整笔回滚，成员关系、授予和关联都还在。
      if (isForeignKeyViolation(error)) {
        throw new ConflictException('这个成员还有点位或证据记录挂着，不能移除')
      }
      throw error
    }
    return { id: membershipId, removed: true }
  }

  async grant(
    actor: TaskforceActor,
    id: string,
    membershipId: string,
    body: GrantTaskforceRoleRequest,
  ): Promise<TaskforceMember> {
    const now = new Date(this.clock.now())
    const updated = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await loadActive(tx, id)
      const membership = await tx.taskforceMembership.findFirst({
        where: { id: membershipId, taskforceId: id },
        include: memberInclude,
      })
      if (!membership) throw new NotFoundException('成员不存在')
      const role = await tx.role.findUnique({
        where: { code: body.roleCode },
        select: { id: true, code: true, preset: true, enabled: true },
      })
      if (!role || !role.enabled) throw new NotFoundException('角色不存在')
      if (role.preset) throw new ConflictException('专班上不能授三员角色')
      const already = membership.grants.some((grant) => grant.role.code === role.code)
      if (!already) {
        await tx.taskforceGrant.create({ data: { membershipId, roleId: role.id } })
      }
      const next = await tx.taskforceMembership.findUniqueOrThrow({
        where: { id: membershipId },
        include: memberInclude,
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'taskforce.role-granted',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: membership.user.loginName,
          targetDisplay: membership.user.displayName,
          afterSnapshot: { taskforceId: id, membershipId, roleCode: role.code },
        },
      })
      return next
    })
    return toMember(updated)
  }

  async revoke(
    actor: TaskforceActor,
    id: string,
    membershipId: string,
    roleCode: string,
  ): Promise<TaskforceMember> {
    const now = new Date(this.clock.now())
    const updated = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const membership = await tx.taskforceMembership.findFirst({
        where: { id: membershipId, taskforceId: id },
        include: { ...memberInclude, taskforce: { select: { status: true } } },
      })
      if (!membership) throw new NotFoundException('成员不存在')
      const grant = membership.grants.find((item) => item.role.code === roleCode)
      if (!grant) throw new NotFoundException('授予不存在')
      const held = await effectiveEnter(tx, membership.userId)
      await tx.taskforceGrant.deleteMany({
        where: { membershipId, role: { code: roleCode } },
      })
      await endSessionsLosingEnter(tx, membership.userId, held, now)
      const next = await tx.taskforceMembership.findUniqueOrThrow({
        where: { id: membershipId },
        include: memberInclude,
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'taskforce.role-revoked',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: membership.user.loginName,
          targetDisplay: membership.user.displayName,
          beforeSnapshot: { roleCode },
          afterSnapshot: { taskforceId: id, membershipId, roles: next.grants.map((item) => item.role.code) },
        },
      })
      return next
    })
    return toMember(updated)
  }

  async archive(actor: TaskforceActor, id: string): Promise<Taskforce> {
    const now = new Date(this.clock.now())
    const updated = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const current = await tx.taskforce.findUnique({
        where: { id },
        include: { memberships: { select: { userId: true } } },
      })
      if (!current) throw new NotFoundException('专班不存在')
      if (current.status !== 'active') throw new ConflictException('已归档的专班不能再打开')
      const held = new Map<string, Set<EnterPermission>>()
      for (const membership of current.memberships) {
        if (!held.has(membership.userId)) held.set(membership.userId, await effectiveEnter(tx, membership.userId))
      }
      const taskforce = await tx.taskforce.update({
        where: { id },
        data: { status: 'archived' },
        include: taskforceInclude,
      })
      for (const [userId, before] of held) {
        await endSessionsLosingEnter(tx, userId, before, now)
      }
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'taskforce.archived',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetDisplay: taskforce.displayName,
          afterSnapshot: snapshot(toTaskforce(taskforce)),
        },
      })
      return taskforce
    })
    return toTaskforce(updated)
  }
}

const memberInclude = {
  user: { select: { loginName: true, displayName: true } },
  grants: { include: { role: { select: { code: true, preset: true } } }, orderBy: { id: 'asc' as const } },
}

async function loadOne(tx: TaskforceTx, id: string): Promise<StoredTaskforce> {
  const taskforce = await tx.taskforce.findUnique({ where: { id }, include: taskforceInclude })
  if (!taskforce) throw new NotFoundException('专班不存在')
  return taskforce
}

async function loadActive(tx: TaskforceTx, id: string): Promise<StoredTaskforce> {
  const taskforce = await loadOne(tx, id)
  if (taskforce.status !== 'active') throw new ConflictException('已归档的专班不能再改')
  return taskforce
}

async function enabledReach(
  tx: TaskforceTx,
  leadOrganizationId: string,
  cooperatingOrganizationIds: readonly string[],
  /** 已在名单上的组织（变更场景）：保留它们不要求仍启用，只查新加入的（规格 §13）。 */
  alreadyListed: ReadonlySet<string> = new Set(),
): Promise<NamedOrg[]> {
  const ids = [leadOrganizationId, ...cooperatingOrganizationIds]
  if (new Set(ids).size !== ids.length) throw new ConflictException('同一个组织不能在名单上出现两次')
  const rows = await tx.organization.findMany({
    where: { id: { in: [...ids] } },
    select: { id: true, displayName: true, enabled: true },
  })
  if (rows.length !== ids.length) throw new NotFoundException('组织不存在')
  if (rows.some((org) => !org.enabled && !alreadyListed.has(org.id))) {
    throw new ConflictException('加入名单的组织必须是启用的')
  }
  return ids.map((id) => {
    const org = rows.find((row) => row.id === id)
    if (!org) throw new NotFoundException('组织不存在')
    return { ...org, lead: id === leadOrganizationId }
  })
}

function toTaskforce(row: StoredTaskforce): Taskforce {
  return {
    id: row.id,
    displayName: row.displayName,
    status: row.status === 'archived' ? 'archived' : 'active',
    organizations: row.organizations.map((org) => ({
      organizationId: org.organizationId,
      displayName: org.organization.displayName,
      lead: org.lead,
      enabled: org.organization.enabled,
    })),
    members: row.memberships.map(toMember),
  }
}

function toMember(row: StoredTaskforce['memberships'][number]): TaskforceMember {
  return {
    id: row.id,
    userId: row.userId,
    loginName: row.user.loginName,
    displayName: row.user.displayName,
    roles: row.grants.map((grant) => ({ code: grant.role.code })),
  }
}

function snapshot(taskforce: Taskforce) {
  return {
    taskforceId: taskforce.id,
    displayName: taskforce.displayName,
    status: taskforce.status,
    organizations: taskforce.organizations.map((org) => ({
      organizationId: org.organizationId,
      lead: org.lead,
    })),
    members: taskforce.members.map((member) => ({
      membershipId: member.id,
      userId: member.userId,
      roles: member.roles.map((role) => role.code),
    })),
  }
}

/** 外键约束失败：Prisma 的 P2003，或驱动适配器带回来的原始码 23503。 */
function isForeignKeyViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const candidate = err as {
    code?: unknown
    meta?: { driverAdapterError?: { cause?: { originalCode?: string } } }
  }
  return (
    candidate.code === 'P2003' ||
    candidate.meta?.driverAdapterError?.cause?.originalCode === '23503'
  )
}

function stepUpClosed(): ForbiddenException {
  const denied = new ForbiddenException('免问窗口未开')
  const body = denied.getResponse()
  if (typeof body === 'object' && body !== null) Object.assign(body, { code: STEP_UP_REQUIRED })
  return denied
}

const ENTER_PORTAL = {
  'business:enter': 'business',
  'admin:enter': 'admin',
} as const

type EnterPermission = keyof typeof ENTER_PORTAL

async function effectiveEnter(tx: TaskforceTx, userId: string): Promise<Set<EnterPermission>> {
  const held = new Set<EnterPermission>()
  const affiliations = await tx.organizationAffiliation.findMany({
    where: { userId, organization: { enabled: true } },
    select: {
      grants: {
        select: {
          role: { select: { enabled: true, permissions: { select: { permissionId: true } } } },
        },
      },
    },
  })
  collectEnter(held, affiliations.flatMap((affiliation) => affiliation.grants))
  const memberships = await tx.taskforceMembership.findMany({
    where: { userId, taskforce: { status: 'active' } },
    select: {
      grants: {
        select: {
          role: { select: { enabled: true, permissions: { select: { permissionId: true } } } },
        },
      },
    },
  })
  collectEnter(held, memberships.flatMap((membership) => membership.grants))
  return held
}

function collectEnter(
  held: Set<EnterPermission>,
  grants: { role: { enabled: boolean; permissions: { permissionId: string }[] } }[],
): void {
  for (const grant of grants) {
    if (!grant.role.enabled) continue
    for (const item of grant.role.permissions) {
      if (item.permissionId === 'business:enter' || item.permissionId === 'admin:enter') {
        held.add(item.permissionId)
      }
    }
  }
}

async function endSessionsLosingEnter(
  tx: TaskforceTx,
  userId: string,
  before: Set<EnterPermission>,
  now: Date,
): Promise<void> {
  const still = await effectiveEnter(tx, userId)
  for (const permission of before) {
    if (still.has(permission)) continue
    await tx.session.updateMany({
      where: { userId, portal: ENTER_PORTAL[permission], revokedAt: null },
      data: { revokedAt: now },
    })
  }
}
