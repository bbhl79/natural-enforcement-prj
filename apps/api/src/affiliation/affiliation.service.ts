// 组织归属与角色授权。每一笔状态变更和它的审计在同一个事务里。
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import {
  DATA_SCOPES,
  type Affiliation,
  type AffiliationList,
  type CreateAffiliationRequest,
  type DataScope,
  type GrantAffiliationRoleRequest,
  type RoleGrantBlocker,
  type SetAffiliationScopeRequest,
} from '@ne/contracts'
import { AUDIT_FAILURE, type AuditFailure } from '../auth/audit-failure.js'
import { CLOCK, type Clock } from '../auth/clock.js'
import { lockPresetHolders } from '../auth/preset-holder-lock.js'
import { STEP_UP_REQUIRED } from '../auth/step-up.js'
import { Redis } from 'ioredis'
import { reevaluateAdminQualification } from '../identity/password-policy.js'
import { PrismaService } from '../prisma/prisma.service.js'
import { redisUrl } from '../queue/evidence-queue.constants.js'

const SCOPE_RANK: Record<DataScope, number> = { all: 0, subtree: 1, org: 2, self: 3 }

export const ADMIN_ROLE_GRANT_BLOCKED = 'ADMIN_ROLE_GRANT_BLOCKED'

export function adminRoleGrantBlocked(blockers: RoleGrantBlocker[]): ConflictException {
  return new ConflictException({
    message: '还有挡路关系，不能授三员',
    code: ADMIN_ROLE_GRANT_BLOCKED,
    grants: blockers,
  })
}

/**
 * 反方向的不变量：持有预置三员角色的用户只有根组织那一条归属（数据范围全部），
 * 任何归属和专班上都没有自定义角色授予。授三员时由 ADMIN_ROLE_GRANT_BLOCKED 清场，
 * 这一侧由本码挡住。
 */
export const PRESET_HOLDER_BLOCKED = 'PRESET_HOLDER_BLOCKED'

export function presetHolderBlocked(message: string): ConflictException {
  return new ConflictException({ message, code: PRESET_HOLDER_BLOCKED })
}

export interface AffiliationActor {
  userId: string
  loginName: string
  displayName: string
  stepUpOpen: boolean
}

interface StoredAffiliation {
  id: string
  userId: string
  organizationId: string
  dataScope: string
  grants: { role: { code: string; preset: boolean } }[]
}

interface AffiliationTx {
  organization: PrismaService['organization']
  organizationAffiliation: PrismaService['organizationAffiliation']
  roleGrant: PrismaService['roleGrant']
  role: PrismaService['role']
  user: PrismaService['user']
  session: PrismaService['session']
  auditRecord: PrismaService['auditRecord']
  taskforceMembership: PrismaService['taskforceMembership']
}

@Injectable()
export class AffiliationService {
  constructor(
    private readonly db: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  async list(userId: string): Promise<AffiliationList> {
    const rows = await this.db.organizationAffiliation.findMany({
      where: { userId },
      include: grantInclude,
      orderBy: { id: 'asc' },
    })
    return { affiliations: rows.map(toAffiliation) }
  }

  async create(actor: AffiliationActor, body: CreateAffiliationRequest): Promise<Affiliation> {
    if (body.roleCodes.length > 0 && !actor.stepUpOpen) throw stepUpClosed()
    const now = new Date(this.clock.now())
    const created = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const user = await tx.user.findUnique({
        where: { id: body.userId },
        select: { id: true, loginName: true, displayName: true },
      })
      if (!user) throw new NotFoundException('用户不存在')
      if (await holdsPresetRole(tx, user.id)) {
        throw presetHolderBlocked('持有三员角色的用户只有根组织这一条归属，不能再建归属')
      }
      const organization = await tx.organization.findUnique({
        where: { id: body.organizationId },
        select: { id: true, displayName: true, isRoot: true },
      })
      if (!organization) throw new NotFoundException('组织不存在')
      const existing = await tx.organizationAffiliation.findUnique({
        where: { userId_organizationId: { userId: user.id, organizationId: organization.id } },
        select: { id: true },
      })
      if (existing) throw new ConflictException('这个组织上已经有归属')
      const roles = await loadRoles(tx, body.roleCodes)
      const affiliation = await tx.organizationAffiliation.create({
        data: {
          userId: user.id,
          organizationId: organization.id,
          dataScope: body.dataScope,
          grants: { create: roles.map((role) => ({ roleId: role.id })) },
        },
        include: grantInclude,
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'affiliation.created',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: user.loginName,
          targetDisplay: user.displayName,
          afterSnapshot: snapshot(toAffiliation(affiliation), organization.displayName),
        },
      })
      return affiliation
    })
    return toAffiliation(created)
  }

  async remove(actor: AffiliationActor, id: string): Promise<{ id: string; removed: true }> {
    const now = new Date(this.clock.now())
    await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await lockPresetHolders(tx)
      const affiliation = await tx.organizationAffiliation.findUnique({
        where: { id },
        include: {
          ...grantInclude,
          user: { select: { loginName: true, displayName: true, enabled: true } },
          organization: { select: { displayName: true, isRoot: true, enabled: true } },
        },
      })
      if (!affiliation) throw new NotFoundException('归属不存在')
      // 解除归属等于解除这条归属上的全部授予：带三员授予的自己的归属不能解除，形态同 revoke。
      if (actor.userId === affiliation.userId && affiliation.grants.some((grant) => grant.role.preset)) {
        throw new ForbiddenException('不能改自己的三员授予')
      }
      if (affiliation.user.enabled) {
        for (const grant of affiliation.grants) {
          if (!grant.role.preset) continue
          const holders = await tx.user.count({
            where: {
              enabled: true,
              affiliations: { some: { grants: { some: { role: { code: grant.role.code, preset: true } } } } },
            },
          })
          if (holders <= 1) throw new ConflictException('至少留一名启用中的用户')
        }
      }
      const held = await effectiveEnter(tx, affiliation.userId)
      await tx.roleGrant.deleteMany({ where: { affiliationId: affiliation.id } })
      await tx.organizationAffiliation.delete({ where: { id: affiliation.id } })
      await endSessionsLosingEnter(tx, affiliation.userId, held, now)
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'affiliation.removed',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: affiliation.user.loginName,
          targetDisplay: affiliation.user.displayName,
          beforeSnapshot: snapshot(toAffiliation(affiliation), affiliation.organization.displayName),
          afterSnapshot: { removed: true },
        },
      })
    })
    return { id, removed: true }
  }

  async setScope(
    actor: AffiliationActor,
    id: string,
    body: SetAffiliationScopeRequest,
  ): Promise<Affiliation> {
    const now = new Date(this.clock.now())
    const updated = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const affiliation = await loadOne(tx, id)
      const current = asScope(affiliation.dataScope)
      const next = body.dataScope
      if (SCOPE_RANK[next] < SCOPE_RANK[current] && !actor.stepUpOpen) throw stepUpClosed()
      const preset = affiliation.grants.some((grant) => grant.role.preset)
      if (preset && affiliation.organization.isRoot && SCOPE_RANK[next] > SCOPE_RANK[current]) {
        throw new ConflictException('三员的根归属不能改窄')
      }
      const row = await tx.organizationAffiliation.update({
        where: { id },
        data: { dataScope: next },
        include: grantInclude,
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: SCOPE_RANK[next] < SCOPE_RANK[current] ? 'data-scope.widened' : 'data-scope.narrowed',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: affiliation.user.loginName,
          targetDisplay: affiliation.user.displayName,
          beforeSnapshot: { dataScope: current },
          afterSnapshot: snapshot(toAffiliation(row), affiliation.organization.displayName),
        },
      })
      return row
    })
    return toAffiliation(updated)
  }

  async grant(
    actor: AffiliationActor,
    id: string,
    body: GrantAffiliationRoleRequest,
  ): Promise<{ affiliation: Affiliation; endSessionsFor: string | null }> {
    if (!actor.stepUpOpen) throw stepUpClosed()
    const now = new Date(this.clock.now())
    const result = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const role = await tx.role.findUnique({
        where: { code: body.roleCode },
        select: { id: true, code: true, preset: true, enabled: true },
      })
      if (!role || !role.enabled) throw new NotFoundException('角色不存在')
      const placed = role.preset
        ? await placePresetGrant(tx, actor, id, role)
        : await placeCustomGrant(tx, id, role)
      let endSessionsFor: string | null = null
      if (role.preset) {
        const target = await tx.user.findUniqueOrThrow({
          where: { id: placed.userId },
          select: { passwordMeetsAdminTier: true, passwordChangedAt: true },
        })
        const review = reevaluateAdminQualification({
          meetsAdminTier: target.passwordMeetsAdminTier,
          changedAt: target.passwordChangedAt?.getTime() ?? 0,
          now: now.getTime(),
        })
        if (review.endSessions) {
          const bumped = await tx.user.update({
            where: { id: placed.userId },
            data: { mustChangePassword: true, generation: { increment: 1 } },
            select: { generation: true },
          })
          await tx.session.updateMany({
            where: { userId: placed.userId, revokedAt: null },
            data: { revokedAt: now, generation: bumped.generation },
          })
          endSessionsFor = placed.userId
        }
      }
      const row = await tx.organizationAffiliation.findUniqueOrThrow({
        where: { id: placed.affiliationId },
        include: grantInclude,
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'role.granted',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: placed.loginName,
          targetDisplay: placed.displayName,
          afterSnapshot: { ...snapshot(toAffiliation(row), placed.organizationName), roleCode: role.code },
        },
      })
      return { affiliation: row, endSessionsFor }
    })
    if (result.endSessionsFor) await writeGeneration(this.db, result.endSessionsFor)
    return { affiliation: toAffiliation(result.affiliation), endSessionsFor: result.endSessionsFor }
  }

  async revoke(
    actor: AffiliationActor,
    id: string,
    roleCode: string,
  ): Promise<Affiliation> {
    const now = new Date(this.clock.now())
    const updated = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await lockPresetHolders(tx)
      const affiliation = await loadOne(tx, id)
      const grant = affiliation.grants.find((item) => item.role.code === roleCode)
      if (!grant) throw new NotFoundException('授予不存在')
      if (grant.role.preset) {
        if (!actor.stepUpOpen) throw stepUpClosed()
        if (actor.userId === affiliation.userId) throw new ForbiddenException('不能改自己的三员授予')
        const holders = await tx.user.count({
          where: {
            enabled: true,
            affiliations: { some: { grants: { some: { role: { code: roleCode, preset: true } } } } },
          },
        })
        if (holders <= 1) throw new ConflictException('至少留一名启用中的用户')
      }
      const held = await effectiveEnter(tx, affiliation.userId)
      await tx.roleGrant.delete({
        where: { affiliationId_roleId: { affiliationId: affiliation.id, roleId: grant.role.id } },
      })
      await endSessionsLosingEnter(tx, affiliation.userId, held, now)
      const row = await tx.organizationAffiliation.findUniqueOrThrow({
        where: { id: affiliation.id },
        include: grantInclude,
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: grant.role.preset ? 'admin-role.revoked' : 'role.revoked',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: affiliation.user.loginName,
          targetDisplay: affiliation.user.displayName,
          afterSnapshot: { ...snapshot(toAffiliation(row), affiliation.organization.displayName), roleCode },
        },
      })
      return row
    })
    return toAffiliation(updated)
  }
}

const grantInclude = {
  grants: {
    include: { role: { select: { id: true, code: true, preset: true } } },
    orderBy: { id: 'asc' as const },
  },
}

async function loadOne(tx: AffiliationTx, id: string) {
  const affiliation = await tx.organizationAffiliation.findUnique({
    where: { id },
    include: {
      ...grantInclude,
      user: { select: { id: true, loginName: true, displayName: true } },
      organization: { select: { displayName: true, isRoot: true, enabled: true } },
    },
  })
  if (!affiliation) throw new NotFoundException('归属不存在')
  return affiliation
}

interface PlacedGrant {
  affiliationId: string
  userId: string
  loginName: string
  displayName: string
  organizationName: string
}

async function placeCustomGrant(
  tx: AffiliationTx,
  id: string,
  role: { id: string; code: string },
): Promise<PlacedGrant> {
  const affiliation = await loadOne(tx, id)
  if (await holdsPresetRole(tx, affiliation.userId)) {
    throw presetHolderBlocked('持有三员角色的用户不能再持有自定义角色')
  }
  const already = affiliation.grants.some((grant) => grant.role.code === role.code)
  if (!already) {
    await tx.roleGrant.create({ data: { affiliationId: affiliation.id, roleId: role.id } })
  }
  return {
    affiliationId: affiliation.id,
    userId: affiliation.userId,
    loginName: affiliation.user.loginName,
    displayName: affiliation.user.displayName,
    organizationName: affiliation.organization.displayName,
  }
}

async function placePresetGrant(
  tx: AffiliationTx,
  actor: AffiliationActor,
  id: string,
  role: { id: string; code: string },
): Promise<PlacedGrant> {
  const requested = id === 'root' ? null : await loadOne(tx, id).catch((error: unknown) => {
    if (error instanceof NotFoundException) return null
    throw error
  })
  const userId = requested?.userId ?? (await userIdOfBareGrant(tx, id))
  if (!userId) throw new NotFoundException('归属不存在')
  const user = await tx.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, loginName: true, displayName: true },
  })
  if (actor.userId === user.id) throw new ForbiddenException('不能改自己的三员授予')
  if (requested && !requested.organization.isRoot) throw new ConflictException('三员角色不能授到下级')
  const blockers = await presetBlockers(tx, user.id, role.code)
  if (blockers.length > 0) throw adminRoleGrantBlocked(blockers)
  const root = await tx.organizationAffiliation.findFirst({
    where: { userId: user.id, organization: { isRoot: true } },
    select: { id: true, organization: { select: { displayName: true } } },
  })
  const rootOrg = await tx.organization.findFirstOrThrow({
    where: { isRoot: true },
    select: { id: true, displayName: true },
  })
  const affiliationId = root
    ? root.id
    : (
        await tx.organizationAffiliation.create({
          data: { userId: user.id, organizationId: rootOrg.id, dataScope: 'all' },
          select: { id: true },
        })
      ).id
  if (root) {
    await tx.organizationAffiliation.update({ where: { id: root.id }, data: { dataScope: 'all' } })
  }
  const already = await tx.roleGrant.findUnique({
    where: { affiliationId_roleId: { affiliationId, roleId: role.id } },
    select: { id: true },
  })
  if (!already) await tx.roleGrant.create({ data: { affiliationId, roleId: role.id } })
  return {
    affiliationId,
    userId: user.id,
    loginName: user.loginName,
    displayName: user.displayName,
    organizationName: root?.organization.displayName ?? rootOrg.displayName,
  }
}

async function userIdOfBareGrant(tx: AffiliationTx, id: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const user = await tx.user.findUnique({ where: { id }, select: { id: true } })
  return user?.id ?? null
}

async function loadRoles(
  tx: AffiliationTx,
  codes: readonly string[],
): Promise<{ id: string; code: string; preset: boolean }[]> {
  if (codes.length === 0) return []
  const roles = await tx.role.findMany({
    where: { code: { in: [...codes] }, enabled: true },
    select: { id: true, code: true, preset: true },
  })
  if (roles.length !== new Set(codes).size) throw new NotFoundException('角色不存在')
  if (roles.some((role) => role.preset)) throw new ConflictException('建立归属时不能授三员')
  return roles
}

/**
 * 这名用户是否已经持有任一预置三员角色。停用组织上暂停生效的授予也算：
 * 不变量说的是「持有」，不看组织当前是否启用。
 */
async function holdsPresetRole(tx: AffiliationTx, userId: string): Promise<boolean> {
  const grants = await tx.roleGrant.count({
    where: { affiliation: { userId }, role: { preset: true } },
  })
  return grants > 0
}

/**
 * 授三员之前必须先显式解除的关系（规格 §17）：自定义角色授予（含停用组织上暂停生效的）、
 * 非根组织归属（含停用组织上的）、进行中专班成员关系。这里只列出来，不删除。
 * 每条带够解除它需要的标识：哪一条归属、归属上的哪些角色授予、哪条专班的哪条成员关系。
 */
async function presetBlockers(
  tx: AffiliationTx,
  userId: string,
  roleCode: string,
): Promise<RoleGrantBlocker[]> {
  const affiliations = await tx.organizationAffiliation.findMany({
    where: { userId },
    select: {
      id: true,
      organization: { select: { displayName: true, isRoot: true } },
      user: { select: { loginName: true } },
      grants: { select: { role: { select: { code: true, preset: true } } } },
    },
    orderBy: { id: 'asc' },
  })
  const blockers: RoleGrantBlocker[] = []
  for (const affiliation of affiliations) {
    const roleCodes = affiliation.grants
      .filter((grant) => !grant.role.preset || grant.role.code !== roleCode)
      .map((grant) => grant.role.code)
    if (roleCodes.length > 0 || !affiliation.organization.isRoot) {
      blockers.push({
        kind: 'affiliation',
        loginName: affiliation.user.loginName,
        organizationName: affiliation.organization.displayName,
        affiliationId: affiliation.id,
        rootAffiliation: affiliation.organization.isRoot,
        roleCodes,
      })
    }
  }
  blockers.push(...(await blockingTaskforceGrants(tx, userId)))
  return blockers
}

// 进行中的专班成员挡住授三员。已归档的不挡。这里不删除成员关系。
async function blockingTaskforceGrants(tx: AffiliationTx, userId: string): Promise<RoleGrantBlocker[]> {
  const memberships = await tx.taskforceMembership.findMany({
    where: { userId, taskforce: { status: 'active' } },
    select: {
      id: true,
      taskforce: { select: { id: true, displayName: true } },
      user: { select: { loginName: true } },
    },
    orderBy: { id: 'asc' },
  })
  return memberships.map((membership) => ({
    kind: 'taskforce' as const,
    loginName: membership.user.loginName,
    taskforceId: membership.taskforce.id,
    taskforceName: membership.taskforce.displayName,
    membershipId: membership.id,
  }))
}

function toAffiliation(row: StoredAffiliation): Affiliation {
  return {
    id: row.id,
    userId: row.userId,
    organizationId: row.organizationId,
    dataScope: asScope(row.dataScope),
    roles: row.grants.map((grant) => ({ code: grant.role.code, preset: grant.role.preset })),
  }
}

function asScope(value: string): DataScope {
  if ((DATA_SCOPES as readonly string[]).includes(value)) return value as DataScope
  throw new ConflictException('数据范围不合契约')
}

function snapshot(affiliation: Affiliation, organizationName: string) {
  return {
    affiliationId: affiliation.id,
    organizationId: affiliation.organizationId,
    organizationName,
    dataScope: affiliation.dataScope,
    roles: affiliation.roles.map((role) => role.code),
  }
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

async function effectiveEnter(tx: AffiliationTx, userId: string): Promise<Set<EnterPermission>> {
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
  tx: AffiliationTx,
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

async function writeGeneration(db: PrismaService, userId: string): Promise<void> {
  const user = await db.user.findUniqueOrThrow({ where: { id: userId }, select: { generation: true } })
  const prefix = process.env.AUTH_REDIS_PREFIX
  if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
  const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, connectTimeout: 2_000 })
  try {
    await redis.set(`${prefix}:auth:generation:${userId}`, String(user.generation))
  } finally {
    redis.disconnect()
  }
}
