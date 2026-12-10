// 建立用户不授角色、不建归属。登录名当场校验，口令按一线档，明文不回显。
import { randomUUID } from 'node:crypto'
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common'
import type { AdminUserList, CreateAdminUser, RenameAdminUser, ResetAdminPassword } from '@ne/contracts'
import { PRESET_ADMIN_ROLES } from '@ne/contracts'
import { Redis } from 'ioredis'
import { redisUrl } from '../queue/evidence-queue.constants.js'
import { AUDIT_FAILURE, type AuditFailure } from '../auth/audit-failure.js'
import { CLOCK, type Clock } from '../auth/clock.js'
import { lockPresetHolders } from '../auth/preset-holder-lock.js'
import { SessionService } from '../auth/session.service.js'
import { rejectLoginName } from '../identity/login-name.js'
import { createPasswordHasher } from '../identity/password-hasher.js'
import { evaluatePassword, PASSWORD_HISTORY, type PasswordTier } from '../identity/password-policy.js'
import { PrismaService } from '../prisma/prisma.service.js'

export interface CreatedUser {
  id: string
  loginName: string
  displayName: string
  enabled: true
}

@Injectable()
export class AdminUserService {
  private readonly hasher = createPasswordHasher()

  constructor(
    private readonly db: PrismaService,
    private readonly sessions: SessionService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  async list(authorization: string | undefined): Promise<AdminUserList> {
    await this.requireRead(authorization)
    const rows = await this.db.user.findMany({
      orderBy: { loginName: 'asc' },
      select: {
        id: true,
        loginName: true,
        displayName: true,
        enabled: true,
        affiliations: {
          select: {
            grants: {
              where: { role: { preset: true } },
              select: { role: { select: { code: true } } },
            },
          },
        },
      },
    })
    return {
      users: rows.map((row) => {
        const code = row.affiliations.flatMap((affiliation) => affiliation.grants.map((grant) => grant.role.code))[0]
        const presetAdminRole = PRESET_ADMIN_ROLES.find((item) => item === code) ?? null
        return {
          id: row.id,
          loginName: row.loginName,
          displayName: row.displayName,
          enabled: row.enabled,
          presetAdminRole,
        }
      }),
    }
  }

  async create(authorization: string | undefined, input: CreateAdminUser): Promise<CreatedUser> {
    const actor = await this.requireManage(authorization)
    const reason = rejectLoginName(input.loginName)
    if (reason) throw new UnprocessableEntityException(reason)
    const evaluation = evaluatePassword(input.password, { tier: 'field', history: [] })
    if (!evaluation.ok) throw new UnprocessableEntityException('口令不符合一线档')
    const existing = await this.db.user.findUnique({
      where: { loginName: input.loginName },
      select: { id: true },
    })
    if (existing) throw new ConflictException('登录名已存在')

    const now = new Date(this.clock.now())
    const id = randomUUID()
    const passwordHash = await this.hasher.hash(input.password)
    await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await tx.user.create({
        data: {
          id,
          loginName: input.loginName,
          displayName: input.displayName,
          enabled: true,
          passwordHash,
          mustChangePassword: true,
          passwordChangedAt: now,
          passwordMeetsAdminTier: evaluation.meetsAdminTier,
        },
      })
      await tx.passwordHistory.create({
        data: { userId: id, passwordHash, createdAt: now },
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'user.created',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: input.loginName,
          targetDisplay: input.displayName,
          afterSnapshot: { enabled: true },
        },
      })
    })
    return { id, loginName: input.loginName, displayName: input.displayName, enabled: true }
  }

  async rename(
    authorization: string | undefined,
    userId: string,
    input: RenameAdminUser,
  ): Promise<{ id: string; loginName: string; displayName: string }> {
    const actor = await this.requireManage(authorization)
    const now = new Date(this.clock.now())
    return this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const target = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, loginName: true, displayName: true },
      })
      if (!target) throw new NotFoundException('用户不存在')
      await tx.user.update({ where: { id: userId }, data: { displayName: input.displayName } })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'user.renamed',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: target.loginName,
          targetDisplay: input.displayName,
          beforeSnapshot: { displayName: target.displayName },
          afterSnapshot: { displayName: input.displayName },
        },
      })
      return { id: target.id, loginName: target.loginName, displayName: input.displayName }
    })
  }

  async enable(authorization: string | undefined, userId: string): Promise<{ id: string; enabled: true }> {
    const actor = await this.requireManage(authorization)
    const now = new Date(this.clock.now())
    await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const target = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, loginName: true, displayName: true, enabled: true },
      })
      if (!target) throw new NotFoundException('用户不存在')
      await tx.user.update({ where: { id: userId }, data: { enabled: true } })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'user.enabled',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: target.loginName,
          targetDisplay: target.displayName,
          beforeSnapshot: { enabled: target.enabled },
          afterSnapshot: { enabled: true },
        },
      })
    })
    return { id: userId, enabled: true }
  }

  async resetPassword(
    authorization: string | undefined,
    userId: string,
    input: ResetAdminPassword,
  ): Promise<{ id: string; mustChangePassword: true }> {
    const actor = await this.requireManage(authorization)
    const target = await this.db.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        loginName: true,
        displayName: true,
        passwordHash: true,
        affiliations: {
          where: { organization: { enabled: true } },
          select: {
            grants: {
              where: { role: { enabled: true } },
              select: { role: { select: { permissions: { select: { permissionId: true } } } } },
            },
          },
        },
      },
    })
    if (!target) throw new NotFoundException('用户不存在')
    if (target.id === actor.id) throw new ForbiddenException('不能重置自己的口令')
    const tier = this.tierOf(target)
    const recent = await this.recentHashes(target.id, target.passwordHash)
    let matched: string | undefined
    for (const hash of recent) {
      if ((await this.hasher.verify(input.password, hash)).ok) {
        matched = hash
        break
      }
    }
    const evaluation = evaluatePassword(input.password, { tier, history: recent, matchesHistory: matched })
    if (!evaluation.ok) throw new UnprocessableEntityException('口令不符合当前档位')

    const now = new Date(this.clock.now())
    const passwordHash = await this.hasher.hash(input.password)
    const generation = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      const user = await tx.user.update({
        where: { id: target.id },
        data: {
          passwordHash,
          mustChangePassword: true,
          passwordChangedAt: now,
          passwordMeetsAdminTier: evaluation.meetsAdminTier,
          generation: { increment: 1 },
        },
        select: { generation: true },
      })
      await tx.passwordHistory.create({ data: { userId: target.id, passwordHash, createdAt: now } })
      await tx.session.updateMany({
        where: { userId: target.id, revokedAt: null },
        data: { revokedAt: now, generation: user.generation },
      })
      await tx.stepCredential.deleteMany({ where: { userId: target.id } })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'password.reset',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: target.loginName,
          targetDisplay: target.displayName,
          afterSnapshot: { mustChangePassword: true, generation: user.generation },
        },
      })
      return user.generation
    })
    await this.writeGeneration(target.id, generation)
    return { id: target.id, mustChangePassword: true }
  }

  async disable(authorization: string | undefined, userId: string): Promise<{ id: string; enabled: false }> {
    const actor = await this.requireManage(authorization)
    if (actor.id === userId) throw new ForbiddenException('不能停用自己')
    const now = new Date(this.clock.now())
    const generation = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await lockPresetHolders(tx)
      const target = await tx.user.findUnique({
        where: { id: userId },
        select: { id: true, loginName: true, displayName: true, enabled: true },
      })
      if (!target) throw new NotFoundException('用户不存在')
      const presetRoles = await tx.role.findMany({
        where: { preset: true, grants: { some: { affiliation: { userId } } } },
        select: { id: true },
      })
      for (const role of presetRoles) {
        const holders = await tx.user.count({
          where: {
            enabled: true,
            affiliations: { some: { grants: { some: { roleId: role.id } } } },
          },
        })
        if (holders <= 1) throw new ConflictException('至少留一名启用中的用户')
      }
      const user = await tx.user.update({
        where: { id: userId },
        data: { enabled: false, generation: { increment: 1 } },
        select: { generation: true },
      })
      await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: now, generation: user.generation },
      })
      await tx.stepCredential.deleteMany({ where: { userId } })
      await tx.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'user.disabled',
          success: true,
          actorLogin: actor.loginName,
          actorDisplay: actor.displayName,
          targetLogin: target.loginName,
          targetDisplay: target.displayName,
          beforeSnapshot: { enabled: target.enabled },
          afterSnapshot: { enabled: false, generation: user.generation },
        },
      })
      return user.generation
    })
    await this.writeGeneration(userId, generation)
    return { id: userId, enabled: false }
  }

  private tierOf(user: {
    affiliations: { grants: { role: { permissions: { permissionId: string }[] } }[] }[]
  }): PasswordTier {
    const admin = user.affiliations.some((affiliation) =>
      affiliation.grants.some((grant) =>
        grant.role.permissions.some((item) => item.permissionId === 'admin:enter'),
      ),
    )
    return admin ? 'admin' : 'field'
  }

  private async recentHashes(userId: string, current: string): Promise<string[]> {
    const rows = await this.db.passwordHistory.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: PASSWORD_HISTORY,
      select: { passwordHash: true },
    })
    const hashes = [current]
    for (const row of rows) {
      if (!hashes.includes(row.passwordHash)) hashes.push(row.passwordHash)
      if (hashes.length === PASSWORD_HISTORY) break
    }
    return hashes
  }

  private async writeGeneration(userId: string, generation: number): Promise<void> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    const redis = new Redis(redisUrl(), { maxRetriesPerRequest: 1, connectTimeout: 2_000 })
    try {
      await redis.set(`${prefix}:auth:generation:${userId}`, String(generation))
    } finally {
      redis.disconnect()
    }
  }

  private async requireRead(authorization: string | undefined): Promise<void> {
    const session = await this.sessions.openAdmin(authorization)
    await this.sessions.touchActivity(authorization)
    const allowed = session.permissions.includes('user:manage') || session.permissions.includes('user:read')
    if (!allowed) {
      await this.sessions.noteAuthzDenied(authorization, {
        reason: 'permission',
        anyOf: ['user:manage', 'user:read'],
      })
      throw new ForbiddenException('没有这个权限')
    }
  }

  private async requireManage(
    authorization: string | undefined,
  ): Promise<{ id: string; loginName: string; displayName: string }> {
    const session = await this.sessions.openAdmin(authorization)
    await this.sessions.touchActivity(authorization)
    if (!session.permissions.includes('user:manage')) {
      await this.sessions.noteAuthzDenied(authorization, { reason: 'permission', permission: 'user:manage' })
      throw new ForbiddenException('没有这个权限')
    }
    const actor = await this.db.user.findUniqueOrThrow({
      where: { id: session.userId },
      select: { id: true, loginName: true, displayName: true },
    })
    return actor
  }
}
