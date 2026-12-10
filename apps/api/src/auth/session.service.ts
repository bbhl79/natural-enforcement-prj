// 当前用户、刷新与登出。刷新只认 Cookie；访问令牌里的 sid 只用于当前用户和登出。
import { createHash, randomBytes } from 'node:crypto'
import { ForbiddenException, Inject, Injectable, Logger, UnauthorizedException, type OnModuleDestroy } from '@nestjs/common'
import { Redis } from 'ioredis'
import {
  CATEGORIES,
  CLEARANCES,
  DATA_SCOPES,
  PERMISSIONS,
  type CallerScopes,
  type Category,
  type Clearance,
  type CurrentUser,
  type DataScope,
  type LogoutRequest,
  type PermissionId,
  type Portal,
} from '@ne/contracts'
import { organizationsInScope } from '../enforcement-point/allowance.js'
import { redisUrl } from '../queue/evidence-queue.constants.js'
import { PrismaService } from '../prisma/prisma.service.js'
import { AUDIT_FAILURE, type AuditFailure } from './audit-failure.js'
import {
  ACCESS_TTL_MS,
  accessIssuer,
  authRunId,
  jwtIssuerName,
  jwtSecret,
  verifyAccessToken,
} from './access-token.js'
import { CLOCK, type Clock } from './clock.js'
import { writeAuthzDenied, type DenialActor, type DenialSnapshot } from './denial-audit.js'
import { STEP_UP_MS } from './step-up.js'

@Injectable()
export class SessionService implements OnModuleDestroy {
  private readonly logger = new Logger(SessionService.name)
  private redisConnection?: Redis

  constructor(
    private readonly db: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
  ) {}

  /** 自愿改密认的是已建立的会话。两端都接受，不查权限点，也不更新空闲。 */
  async openForPassword(
    authorization: string | undefined,
  ): Promise<{ id: string; userId: string; loginName: string; portal: Portal }> {
    const session = await this.openSession(authorization)
    return {
      id: session.id,
      userId: session.userId,
      loginName: session.user.loginName,
      portal: session.portal,
    }
  }

  /** 数满 5 次时只结束这一条。其他会话留到它们自己的寿命。 */
  async endOne(sessionId: string): Promise<void> {
    await this.db.session.update({
      where: { id: sessionId },
      data: { revokedAt: new Date(this.clock.now()) },
    })
  }

  async currentUser(authorization: string | undefined): Promise<CurrentUser> {
    const session = await this.openSession(authorization)
    const permissions = await this.portalPermissions(session.userId, session.portal)
    const open = this.stepUpOpen(session.stepUpExpiresAt)
    return {
      loginName: session.user.loginName,
      displayName: session.user.displayName,
      portal: session.portal,
      mfaBound: session.user.totpSecret !== null,
      stepUpExpiresAt: session.portal === 'admin' && open ? session.stepUpExpiresAt!.toISOString() : null,
      permissions,
    }
  }

  /** 窗口开着只看记下的时刻是否晚于当前时钟。空或已到点都是关着。 */
  private stepUpOpen(expiresAt: Date | null): boolean {
    return expiresAt !== null && expiresAt.getTime() > this.clock.now()
  }

  /** 当前端上仍有效的权限点。停用的组织、角色和另一端的权限点不计入。 */
  private async portalPermissions(userId: string, portal: Portal): Promise<PermissionId[]> {
    const affiliations = await this.db.organizationAffiliation.findMany({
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
    })
    const memberships = await this.db.taskforceMembership.findMany({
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
    })
    const held = new Set<PermissionId>()
    const grants = [
      ...affiliations.flatMap((affiliation) => affiliation.grants),
      ...memberships.flatMap((membership) => membership.grants),
    ]
    for (const grant of grants) {
      if (!grant.role.enabled) continue
      for (const item of grant.role.permissions) {
        if (!isPermission(item.permissionId)) continue
        const catalog = PERMISSIONS.find((entry) => entry.id === item.permissionId)
        if (catalog?.portal === portal) held.add(item.permissionId)
      }
    }
    return PERMISSIONS.map((entry) => entry.id).filter((id) => held.has(id))
  }

  /** 两端已建立的会话都能看自己的作用域。不查权限点，也不拨空闲。 */
  async scopes(authorization: string | undefined): Promise<CallerScopes> {
    const session = await this.openSession(authorization)
    const [affiliations, organizations, memberships] = await Promise.all([
      this.db.organizationAffiliation.findMany({
        where: { userId: session.userId },
        select: {
          id: true,
          dataScope: true,
          organizationId: true,
          organization: { select: { enabled: true } },
          grants: {
            select: {
              role: {
                select: {
                  id: true,
                  code: true,
                  enabled: true,
                  clearance: true,
                  categories: true,
                  permissions: { select: { permissionId: true } },
                },
              },
            },
          },
        },
      }),
      this.db.organization.findMany({
        select: { id: true, displayName: true, parentId: true, enabled: true },
      }),
      this.db.taskforceMembership.findMany({
        where: { userId: session.userId, taskforce: { status: 'active' } },
        select: {
          id: true,
          taskforce: {
            select: {
              organizations: {
                select: {
                  organizationId: true,
                  organization: { select: { displayName: true, enabled: true } },
                },
                orderBy: [{ lead: 'desc' }, { organizationId: 'asc' }],
              },
            },
          },
          grants: {
            select: {
              role: {
                select: {
                  id: true,
                  code: true,
                  enabled: true,
                  clearance: true,
                  categories: true,
                  permissions: { select: { permissionId: true } },
                },
              },
            },
          },
        },
      }),
    ])
    const scopes = []
    for (const affiliation of affiliations) {
      if (!affiliation.organization.enabled || !isDataScope(affiliation.dataScope)) continue
      scopes.push({
        scopeKind: 'orgAffiliation' as const,
        scopeId: affiliation.id,
        dataScope: affiliation.dataScope,
        roles: scopeRoles(affiliation.grants),
        orgs: organizationsInScope(affiliation.dataScope, affiliation.organizationId, organizations),
      })
    }
    for (const membership of memberships) {
      scopes.push({
        scopeKind: 'taskforce' as const,
        scopeId: membership.id,
        dataScope: null,
        roles: scopeRoles(membership.grants),
        orgs: membership.taskforce.organizations
          .filter((org) => org.organization.enabled)
          .map((org) => ({ orgId: org.organizationId, displayName: org.organization.displayName })),
      })
    }
    return { scopes }
  }

  /**
   * 越权拒绝的尽力追加（规格 §20）：没有权限点、端不对、免问窗口未开而对外拒绝的，
   * 都留一条 authz.denied。
   * 写不进去只记服务日志，不改变这次拒绝。
   */
  async noteAuthzDenied(authorization: string | undefined, snapshot: DenialSnapshot): Promise<void> {
    try {
      const session = await this.openSession(authorization)
      await writeAuthzDenied(this.db, this.auditFailure, this.clock, this.logger, session.user, snapshot)
    } catch (error) {
      this.logger.error(`authz.denied 审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 点位路由只接受业务会话。活动时间在这里往后拨。 */
  async openBusiness(authorization: string | undefined): Promise<{ userId: string }> {
    const session = await this.openSession(authorization)
    if (session.portal !== 'business') await this.rejectPortal(session)
    await this.touchActivity(authorization)
    return { userId: session.userId }
  }

  /** 管理接口只接受管理会话。免问窗口是否开着拿记下的时刻和当前时钟比。 */
  async openAdmin(authorization: string | undefined): Promise<{
    id: string
    userId: string
    loginName: string
    displayName: string
    permissions: PermissionId[]
    stepUpOpen: boolean
  }> {
    const session = await this.openSession(authorization)
    if (session.portal !== 'admin') await this.rejectPortal(session)
    const permissions = await this.portalPermissions(session.userId, 'admin')
    return {
      id: session.id,
      userId: session.userId,
      loginName: session.user.loginName,
      displayName: session.user.displayName,
      permissions,
      stepUpOpen: this.stepUpOpen(session.stepUpExpiresAt),
    }
  }

  /**
   * 打开这条管理会话的免问窗口。窗口标记和审计同一事务；审计写不进去则窗口不开。
   * 不拨空闲，也不改 12 小时绝对寿命。
   */
  async openStepUp(authorization: string | undefined): Promise<{ stepUpExpiresAt: string }> {
    const session = await this.openSession(authorization)
    if (session.portal !== 'admin') await this.rejectPortal(session)
    const now = this.clock.now()
    const expiresAt = new Date(now + STEP_UP_MS)
    await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await tx.session.update({
        where: { id: session.id },
        data: { stepUpExpiresAt: expiresAt },
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: new Date(now),
          eventType: 'step-up.opened',
          success: true,
          actorLogin: session.user.loginName,
          actorDisplay: session.user.displayName,
          targetLogin: session.user.loginName,
          targetDisplay: session.user.displayName,
          afterSnapshot: { sessionId: session.id, stepUpExpiresAt: expiresAt.toISOString() },
        },
      })
    })
    return { stepUpExpiresAt: expiresAt.toISOString() }
  }

  /** 确认失败尽力写审计。写不进去不把这次拒绝改成通过。 */
  async noteStepUpFailed(authorization: string | undefined): Promise<void> {
    try {
      const session = await this.openSession(authorization)
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await this.db.auditRecord.create({
        data: {
          occurredAt: new Date(this.clock.now()),
          eventType: 'step-up.failed',
          success: false,
          actorLogin: session.user.loginName,
          actorDisplay: session.user.displayName,
          targetLogin: session.user.loginName,
          targetDisplay: session.user.displayName,
          afterSnapshot: { sessionId: session.id },
        },
      })
    } catch (error) {
      this.logger.error(`二次确认失败审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 只认刷新 Cookie。声明的端不符时在旋转之前拒绝并留一条 authz.denied：哈希不变，会话仍可用。
   * 访问令牌不参与这次判定。
   */
  async refresh(
    refreshCookie: string | undefined,
    portal: Portal,
  ): Promise<{ accessToken: string; refresh: string }> {
    if (!refreshCookie) throw new UnauthorizedException('刷新令牌无效')
    const presented = sha256(refreshCookie)
    const replayed = await this.db.session.findFirst({
      where: { previousRefreshHash: presented },
      select: { id: true, revokedAt: true },
    })
    if (replayed) {
      if (replayed.revokedAt === null) {
        const now = new Date(this.clock.now())
        await this.db.session.update({
          where: { id: replayed.id },
          data: { revokedAt: now, refreshHash: sha256(randomBytes(32).toString('base64url')) },
        })
        await bestEffortAudit(this.db, this.auditFailure, this.logger, replayed.id, 'refresh.replayed', false, now)
      }
      throw new UnauthorizedException('刷新令牌无效')
    }
    const session = await this.db.session.findFirst({
      where: { refreshHash: presented, revokedAt: null },
      select: {
        id: true,
        userId: true,
        portal: true,
        generation: true,
        idleExpiresAt: true,
        absoluteExpiresAt: true,
        user: { select: { enabled: true, generation: true, loginName: true, displayName: true } },
      },
    })
    if (
      !session ||
      !session.user.enabled ||
      session.user.generation !== session.generation ||
      (session.portal !== 'business' && session.portal !== 'admin')
    ) {
      throw new UnauthorizedException('刷新令牌无效')
    }
    if (session.portal !== portal) {
      // 令牌有效但端不对：和登出、管理接口的端不符同一类，留一条 authz.denied。
      await writeAuthzDenied(this.db, this.auditFailure, this.clock, this.logger, session.user, {
        reason: 'portal',
        portal: session.portal,
      })
      throw new UnauthorizedException('端不符')
    }

    const now = this.clock.now()
    if (session.idleExpiresAt.getTime() <= now || session.absoluteExpiresAt.getTime() <= now) {
      await this.db.session.update({
        where: { id: session.id },
        data: { revokedAt: new Date(now) },
      })
      throw new UnauthorizedException('刷新令牌无效')
    }
    const refresh = randomBytes(32).toString('base64url')
    await this.db.session.update({
      where: { id: session.id },
      data: { refreshHash: sha256(refresh), previousRefreshHash: presented },
    })
    const run = authRunId()
    const accessToken = await accessIssuer(jwtSecret(), jwtIssuerName(), run).issue(
      {
        sub: session.userId,
        sid: session.id,
        ver: session.generation,
        run,
        portal,
        expMs: Math.min(
          now + ACCESS_TTL_MS,
          session.idleExpiresAt.getTime(),
          session.absoluteExpiresAt.getTime(),
        ),
      },
      now,
    )
    return { accessToken, refresh }
  }

  async logout(
    authorization: string | undefined,
    body: LogoutRequest,
    refreshCookie: string | undefined,
  ): Promise<{ clearRefresh: boolean }> {
    const session = await this.openSession(authorization)
    if (session.portal !== body.portal) await this.rejectPortal(session)
    const now = new Date(this.clock.now())
    await this.db.session.update({ where: { id: session.id }, data: { revokedAt: now } })
    await bestEffortAudit(this.db, this.auditFailure, this.logger, session.id, 'session.ended', true, now)
    const cookieMatches =
      refreshCookie !== undefined && sha256(refreshCookie) === session.refreshHash && session.portal === body.portal
    return { clearRefresh: cookieMatches }
  }

  /** 端不对：留痕之后照旧 403。快照记这条会话实际所在的端。 */
  private async rejectPortal(session: { portal: Portal; user: DenialActor }): Promise<never> {
    await writeAuthzDenied(this.db, this.auditFailure, this.clock, this.logger, session.user, {
      reason: 'portal',
      portal: session.portal,
    })
    throw new ForbiddenException('端不符')
  }

  /** 只有通过业务或管理端守卫的请求才拨动最后活动。空闲从这次活动重新算。 */
  async touchActivity(authorization: string | undefined): Promise<void> {
    const session = await this.openSession(authorization)
    const now = this.clock.now()
    const idle = session.portal === 'admin' ? 15 * 60 * 1000 : 30 * 60 * 1000
    await this.db.session.update({
      where: { id: session.id },
      data: {
        lastActivityAt: new Date(now),
        idleExpiresAt: new Date(now + idle),
      },
    })
  }

  /** 两端已建立的会话都能调用。结束该用户的全部会话，不查权限点。审计写不进去会话照样结束。 */
  async logoutAll(authorization: string | undefined): Promise<void> {
    const session = await this.openSession(authorization)
    const now = new Date(this.clock.now())
    const ended = await this.db.$transaction(async (tx) => {
      const user = await tx.user.update({
        where: { id: session.userId },
        data: { generation: { increment: 1 } },
        select: { generation: true, loginName: true, displayName: true },
      })
      await tx.session.updateMany({
        where: { userId: session.userId, revokedAt: null },
        data: { revokedAt: now, generation: user.generation },
      })
      return user
    })
    await this.writeGeneration(session.userId, ended.generation)
    try {
      if (this.auditFailure.failNext()) throw new Error('审计写入失败')
      await this.db.auditRecord.create({
        data: {
          occurredAt: now,
          eventType: 'session.ended-all',
          success: true,
          actorLogin: ended.loginName,
          actorDisplay: ended.displayName,
          targetLogin: ended.loginName,
          targetDisplay: ended.displayName,
          afterSnapshot: { generation: ended.generation },
        },
      })
    } catch (error) {
      this.logger.error(`session.ended-all 审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 数据库事务已经提交之后才写。写失败只记日志：Redis 是缓存不是真相源，读侧会按库对齐回填。 */
  async publishGeneration(userId: string, generation: number): Promise<void> {
    await this.writeGeneration(userId, generation)
  }

  async onModuleDestroy(): Promise<void> {
    await this.redisConnection?.quit()
  }

  /**
   * 世代号以数据库为准（规格 §5）。缓存缺失或与令牌一致都直接放行；缓存落后
   *（库提交后写 Redis 失败留下的旧值）时与数据库对齐：库值等于令牌世代号即回填后放行。
   * 缓存超前于库属异常，拒绝。Redis 读失败降级为库比对；回填尽力而为，失败不挡请求。
   */
  private async requireGeneration(userId: string, generation: number): Promise<void> {
    const key = this.generationKey(userId)
    const cached = await this.redis().get(key).catch(() => null)
    if (cached === String(generation)) return
    if (cached !== null) {
      const current = await this.db.user.findUnique({ where: { id: userId }, select: { generation: true } })
      if (current && current.generation === generation && Number(cached) < current.generation) {
        await this.redis().set(key, String(generation)).catch(() => undefined)
        return
      }
      throw new UnauthorizedException('访问令牌无效')
    }
    // 键缺失：读数据库回填（Redis 没有就以库为准）。
    const current = await this.db.user.findUnique({ where: { id: userId }, select: { generation: true } })
    if (!current || current.generation !== generation) throw new UnauthorizedException('访问令牌无效')
    await this.redis().set(key, String(current.generation)).catch(() => undefined)
  }

  private generationKey(userId: string): string {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    return `${prefix}:auth:generation:${userId}`
  }

  /** 数据库事务已经提交之后才写。失败只记日志：读侧按库对齐，陈旧值会被回填覆盖。 */
  private async writeGeneration(userId: string, generation: number): Promise<void> {
    await this.redis()
      .set(this.generationKey(userId), String(generation))
      .catch((error: Error) => {
        this.logger.error(`会话世代号写 Redis 失败（以数据库为准）：${error.message}`)
      })
  }

  private redis(): Redis {
    if (this.redisConnection) return this.redisConnection
    const connection = new Redis(redisUrl(), {
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      lazyConnect: true,
    })
    connection.on('error', (err: Error) => {
      this.logger.error(`会话世代号连接错误：${err.message}`)
    })
    this.redisConnection = connection
    return connection
  }

  private async openSession(authorization: string | undefined): Promise<{
    id: string
    userId: string
    portal: Portal
    refreshHash: string
    stepUpExpiresAt: Date | null
    user: { loginName: string; displayName: string; totpSecret: string | null }
  }> {
    const token = bearer(authorization)
    let verified: { sub: string; sid: string; ver: number }
    try {
      verified = await verifyAccessToken(token, jwtSecret(), jwtIssuerName(), authRunId(), this.clock.now())
    } catch {
      throw new UnauthorizedException('访问令牌无效')
    }
    const session = await this.db.session.findUnique({
      where: { id: verified.sid },
      select: {
        id: true,
        userId: true,
        portal: true,
        generation: true,
        refreshHash: true,
        revokedAt: true,
        idleExpiresAt: true,
        absoluteExpiresAt: true,
        stepUpExpiresAt: true,
        user: { select: { loginName: true, displayName: true, enabled: true, generation: true, totpSecret: true } },
      },
    })
    if (session && session.userId === verified.sub) {
      await this.requireGeneration(session.userId, session.user.generation)
    }
    if (
      !session ||
      session.userId !== verified.sub ||
      session.generation !== verified.ver ||
      session.revokedAt !== null ||
      session.idleExpiresAt.getTime() <= this.clock.now() ||
      session.absoluteExpiresAt.getTime() <= this.clock.now() ||
      !session.user.enabled ||
      (session.portal !== 'business' && session.portal !== 'admin')
    ) {
      throw new UnauthorizedException('访问令牌无效')
    }
    return {
      id: session.id,
      userId: session.userId,
      portal: session.portal,
      refreshHash: session.refreshHash,
      stepUpExpiresAt: session.stepUpExpiresAt,
      user: session.user,
    }
  }
}

interface AuditedSession {
  id: string
  portal: string
  user: { loginName: string; displayName: string }
}

async function bestEffortAudit(
  db: PrismaService,
  auditFailure: AuditFailure,
  logger: Logger,
  sessionId: string,
  eventType: 'session.ended' | 'refresh.replayed',
  success: boolean,
  now: Date,
): Promise<void> {
  try {
    if (auditFailure.failNext()) throw new Error('审计写入失败')
    const session = await db.session.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        portal: true,
        user: { select: { loginName: true, displayName: true } },
      },
    })
    if (!session) return
    await writeAudit(db, session, eventType, success, now)
  } catch (error) {
    logger.error(`${eventType} 审计未写入：${error instanceof Error ? error.message : String(error)}`)
  }
}

async function writeAudit(
  db: PrismaService,
  session: AuditedSession,
  eventType: 'session.ended' | 'refresh.replayed',
  success: boolean,
  now: Date,
): Promise<void> {
  await db.auditRecord.create({
    data: {
      occurredAt: now,
      eventType,
      success,
      actorLogin: session.user.loginName,
      actorDisplay: session.user.displayName,
      targetLogin: session.user.loginName,
      targetDisplay: session.user.displayName,
      afterSnapshot: { portal: session.portal, sessionId: session.id },
    },
  })
}

type ScopeGrant = {
  role: {
    id: string
    code: string
    enabled: boolean
    clearance: string
    categories: string[]
    permissions: { permissionId: string }[]
  }
}

function scopeRoles(grants: readonly ScopeGrant[]) {
  const roles = []
  for (const grant of grants) {
    const role = grant.role
    if (!role.enabled || !isClearance(role.clearance)) continue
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
    for (const item of role.permissions) {
      if (isPermission(item.permissionId)) permissions.push(item.permissionId)
    }
    roles.push({ id: role.id, code: role.code, permissions, clearance: role.clearance, categories })
  }
  return roles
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

function bearer(authorization: string | undefined): string {
  if (!authorization) throw new UnauthorizedException('访问令牌无效')
  const [scheme, token] = authorization.split(' ')
  if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('访问令牌无效')
  return token
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}
