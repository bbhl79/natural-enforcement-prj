// 口令登录（#157，路径 1 与需要后续步骤时只发步骤凭证）。
// 登录成功与审计同一事务，提交之后才发令牌。
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { Inject, Injectable, Logger, UnauthorizedException } from '@nestjs/common'
import type {
  ChangePasswordRequest,
  LoginRequest,
  LoginResult,
  PasswordChanged,
  Portal,
  SecondFactorRequest,
  VoluntaryPasswordRequest,
} from '@ne/contracts'
import { createPasswordHasher, type PasswordHasher } from '../identity/password-hasher.js'
import {
  ADMIN_ROTATION_DAYS,
  evaluatePassword,
  FIELD_ROTATION_DAYS,
  PASSWORD_HISTORY,
  type PasswordTier,
} from '../identity/password-policy.js'
import { endSessionsForPasswordReset } from './password-reset.js'
import { createTotpSecretCipher, type TotpSecretCipher } from '../identity/totp-secret-cipher.js'
import { PrismaService } from '../prisma/prisma.service.js'
import { accessIssuer, authRunId, jwtIssuerName, jwtSecret, type AccessTokenIssuer } from './access-token.js'
import { AUDIT_FAILURE, type AuditFailure } from './audit-failure.js'
import { CLOCK, type Clock } from './clock.js'
import { ENTRY_MODE, classifyZone } from './entry-mode.js'
import { FailureCounter } from './failure-counter.js'
import { SessionService } from './session.service.js'
import { TotpReplay } from './totp-replay.js'
import { verifyTotp } from './totp.js'

const BUSINESS_ENTER = 'business:enter'
const ADMIN_ENTER = 'admin:enter'
const STEP_TTL_MS = 5 * 60 * 1000
const PASSWORD_STEP_ATTEMPTS = 5
const BUSINESS_IDLE_MS = 30 * 60 * 1000
const ADMIN_IDLE_MS = 15 * 60 * 1000
const BUSINESS_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000
const ADMIN_ABSOLUTE_MS = 12 * 60 * 60 * 1000
const LOGIN_FAILED = '登录失败'

export class PasswordRejected extends Error {
  constructor() {
    super('新口令未通过')
    this.name = 'PasswordRejected'
  }
}

export class AuditWriteFailed extends Error {
  constructor() {
    super('审计写入失败')
    this.name = 'AuditWriteFailed'
  }
}

interface QualifiedUser {
  id: string
  loginName: string
  displayName: string
  passwordHash: string
  mustChangePassword: boolean
  passwordChangedAt: Date | null
  passwordMeetsAdminTier: boolean
  totpSecret: string | null
  enabled: boolean
  generation: number
  lockedUntil: Date | null
  business: boolean
  admin: boolean
}

@Injectable()
export class LoginService {
  private readonly logger = new Logger(LoginService.name)
  private readonly hasher: PasswordHasher = createPasswordHasher()
  private readonly totpCipher: TotpSecretCipher = createTotpSecretCipher(totpEncryptionKey())

  constructor(
    private readonly db: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AUDIT_FAILURE) private readonly auditFailure: AuditFailure,
    @Inject(ENTRY_MODE) private readonly entryMode: string | null,
    private readonly failures: FailureCounter,
    private readonly totpReplay: TotpReplay,
    private readonly sessions: SessionService,
  ) {}

  private issuer(): { tokens: AccessTokenIssuer; run: string } {
    const run = authRunId()
    return { tokens: accessIssuer(jwtSecret(), jwtIssuerName(), run), run }
  }

  async login(
    input: LoginRequest,
    zone?: { peer?: string; header?: string },
  ): Promise<{ body: LoginResult; refresh: string | null }> {
    const user = await this.findQualified(input.loginName)
    const passwordCheck = await this.hasher.verify(input.password, user?.passwordHash ?? null)
    if (!user || !user.enabled || !passwordCheck.ok) {
      await this.recordFailure(user, input.loginName)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const qualified = input.portal === 'admin' ? user.admin : user.business
    if (!qualified) {
      await this.recordFailure(user, input.loginName)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const fresh = await this.applyPasswordAge(user)
    if (passwordCheck.needsRehash && !fresh.mustChangePassword) await this.rehash(fresh.id, input.password)
    const step = this.nextStep(fresh, input.portal, zone)
    if (step) return { body: await this.issueStep(fresh, input.portal, step), refresh: null }
    return this.establish(fresh, input.portal)
  }

  async submitSecondFactor(
    input: SecondFactorRequest,
  ): Promise<{ body: LoginResult; refresh: string | null }> {
    const now = this.clock.now()
    const credential = await this.db.stepCredential.findFirst({
      where: { tokenHash: sha256(input.stepToken), step: 'secondFactor' },
      select: {
        id: true,
        portal: true,
        expiresAt: true,
        generation: true,
        user: {
          select: {
            id: true,
            loginName: true,
            displayName: true,
            passwordHash: true,
            mustChangePassword: true,
            totpSecret: true,
            enabled: true,
          },
        },
      },
    })
    const portal = credential?.portal
    if (!credential || (portal !== 'admin' && portal !== 'business') || credential.expiresAt.getTime() <= now) {
      if (credential) await this.invalidateStep(credential.id)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const qualified = await this.findQualified(credential.user.loginName)
    const locked = qualified?.lockedUntil !== null && qualified !== null && qualified.lockedUntil.getTime() > now
    if (
      !qualified ||
      qualified.id !== credential.user.id ||
      !qualified.enabled ||
      qualified.generation !== credential.generation ||
      locked ||
      !qualified.totpSecret ||
      (portal === 'admin' ? !qualified.admin : !qualified.business)
    ) {
      await this.invalidateStep(credential.id)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    let secret: Buffer
    try {
      secret = this.totpCipher.decrypt(qualified.totpSecret, qualified.id)
    } catch {
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const match = verifyTotp(secret, input.totp, now)
    if (!match.ok) throw new UnauthorizedException(LOGIN_FAILED)
    const fresh = await this.totpReplay.claim(qualified.id, match.step)
    if (!fresh) throw new UnauthorizedException(LOGIN_FAILED)
    await this.db.stepCredential.delete({ where: { id: credential.id } })
    const aged = await this.applyPasswordAge(qualified)
    if (aged.mustChangePassword) return { body: await this.issueStep(aged, portal, 'changePassword'), refresh: null }
    return this.establish(aged, portal)
  }

  async changePassword(
    authorization: string | undefined,
    input: VoluntaryPasswordRequest,
  ): Promise<PasswordChanged> {
    const session = await this.sessions.openForPassword(authorization)
    const user = await this.findQualified(session.loginName)
    if (!user || user.id !== session.userId) throw new UnauthorizedException(LOGIN_FAILED)
    const current = await this.hasher.verify(input.currentPassword, user.passwordHash)
    if (!current.ok) {
      await this.recordFailure(user, user.loginName)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const tier: PasswordTier = user.admin ? 'admin' : 'field'
    const recent = await this.recentHashes(user.id, user.passwordHash)
    let matched: string | undefined
    for (const hash of recent) {
      if ((await this.hasher.verify(input.password, hash)).ok) {
        matched = hash
        break
      }
    }
    const evaluation = evaluatePassword(input.password, { tier, history: recent, matchesHistory: matched })
    if (!evaluation.ok) throw new PasswordRejected()
    const now = this.clock.now()
    const passwordHash = await this.hasher.hash(input.password)
    await this.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          mustChangePassword: false,
          passwordChangedAt: new Date(now),
          passwordMeetsAdminTier: evaluation.meetsAdminTier,
        },
      })
      await this.rememberHash(tx, user.id, user.passwordHash, new Date(now - 1))
      await tx.passwordHistory.create({
        data: { userId: user.id, passwordHash, createdAt: new Date(now) },
      })
    })
    await endSessionsForPasswordReset(this.db, user.id, now, { mustChangePassword: false })
    return {}
  }

  async submitPassword(input: ChangePasswordRequest): Promise<{ body: LoginResult; refresh: string }> {
    const now = this.clock.now()
    const credential = await this.db.stepCredential.findFirst({
      where: { tokenHash: sha256(input.stepToken), step: 'changePassword' },
      select: {
        id: true,
        portal: true,
        expiresAt: true,
        generation: true,
        failures: true,
        user: { select: { id: true, loginName: true } },
      },
    })
    const portal = credential?.portal
    if (
      !credential ||
      (portal !== 'admin' && portal !== 'business') ||
      credential.expiresAt.getTime() <= now ||
      credential.failures >= PASSWORD_STEP_ATTEMPTS
    ) {
      if (credential) await this.invalidateStep(credential.id)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const user = await this.findQualified(credential.user.loginName)
    const locked = user?.lockedUntil !== null && user !== null && user.lockedUntil.getTime() > now
    if (
      !user ||
      user.id !== credential.user.id ||
      !user.enabled ||
      user.generation !== credential.generation ||
      locked ||
      (portal === 'admin' ? !user.admin : !user.business)
    ) {
      await this.invalidateStep(credential.id)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const tier: PasswordTier = user.admin ? 'admin' : 'field'
    const recent = await this.recentHashes(user.id, user.passwordHash)
    let matched: string | undefined
    for (const hash of recent) {
      if ((await this.hasher.verify(input.password, hash)).ok) {
        matched = hash
        break
      }
    }
    const evaluation = evaluatePassword(input.password, {
      tier,
      history: recent,
      matchesHistory: matched,
    })
    if (!evaluation.ok) {
      await this.recordPasswordStepFailure(credential.id, credential.failures)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const passwordHash = await this.hasher.hash(input.password)
    await this.db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          mustChangePassword: false,
          passwordChangedAt: new Date(now),
          passwordMeetsAdminTier: evaluation.meetsAdminTier,
        },
      })
      await this.rememberHash(tx, user.id, user.passwordHash, new Date(now - 1))
      await tx.passwordHistory.create({
        data: { userId: user.id, passwordHash, createdAt: new Date(now) },
      })
      await tx.stepCredential.delete({ where: { id: credential.id } })
    })
    return this.establish(user, portal)
  }

  /** 初始口令或到期口令先结束全部会话。到期拿记下的更换时刻加档位周期，和注入时钟比。 */
  private async applyPasswordAge(user: QualifiedUser): Promise<QualifiedUser> {
    const now = this.clock.now()
    const period = (user.admin ? ADMIN_ROTATION_DAYS : FIELD_ROTATION_DAYS) * 24 * 60 * 60 * 1000
    const expired =
      user.passwordChangedAt !== null && user.passwordChangedAt.getTime() + period <= now
    if (!user.mustChangePassword && !expired) return user
    const generation = await endSessionsForPasswordReset(this.db, user.id, now, { mustChangePassword: true })
    return { ...user, mustChangePassword: true, generation }
  }

  private async rehash(userId: string, password: string): Promise<void> {
    const passwordHash = await this.hasher.hash(password)
    await this.db.user.update({ where: { id: userId }, data: { passwordHash } })
  }

  private nextStep(
    user: QualifiedUser,
    portal: Portal,
    zone: { peer?: string; header?: string } | undefined,
  ): 'changePassword' | 'secondFactor' | null {
    const network = classifyZone({
      mode: this.entryMode,
      trustedProxies: process.env.TRUSTED_PROXIES,
      peer: zone?.peer,
      header: zone?.header,
    })
    const secondFactor = user.admin || network !== 'intranet'
    if (secondFactor && user.mustChangePassword) return user.totpSecret ? 'secondFactor' : 'changePassword'
    if (user.mustChangePassword) return 'changePassword'
    if (secondFactor) return 'secondFactor'
    if (portal === 'admin') return 'secondFactor'
    return null
  }

  private async findQualified(loginName: string): Promise<QualifiedUser | null> {
    const row = await this.db.user.findUnique({
      where: { loginName },
      select: {
        id: true,
        loginName: true,
        displayName: true,
        passwordHash: true,
        mustChangePassword: true,
        passwordChangedAt: true,
        passwordMeetsAdminTier: true,
        totpSecret: true,
        enabled: true,
        generation: true,
        lockedUntil: true,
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
    if (!row) return null
    const permissions = new Set(
      row.affiliations.flatMap((affiliation) =>
        affiliation.grants.flatMap((grant) => grant.role.permissions.map((item) => item.permissionId)),
      ),
    )
    return {
      id: row.id,
      loginName: row.loginName,
      displayName: row.displayName,
      passwordHash: row.passwordHash,
      mustChangePassword: row.mustChangePassword,
      passwordChangedAt: row.passwordChangedAt,
      passwordMeetsAdminTier: row.passwordMeetsAdminTier,
      totpSecret: row.totpSecret,
      enabled: row.enabled,
      generation: row.generation,
      lockedUntil: row.lockedUntil,
      business: permissions.has(BUSINESS_ENTER),
      admin: permissions.has(ADMIN_ENTER),
    }
  }

  private async establish(
    user: QualifiedUser,
    portal: Portal,
  ): Promise<{ body: LoginResult; refresh: string }> {
    const now = this.clock.now()
    const sessionId = randomUUID()
    const refresh = randomBytes(32).toString('base64url')
    const idle = portal === 'admin' ? ADMIN_IDLE_MS : BUSINESS_IDLE_MS
    const absolute = portal === 'admin' ? ADMIN_ABSOLUTE_MS : BUSINESS_ABSOLUTE_MS
    const generation = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new AuditWriteFailed()
      const live = await tx.session.findMany({
        where: {
          userId: user.id,
          revokedAt: null,
          idleExpiresAt: { gt: new Date(now) },
          absoluteExpiresAt: { gt: new Date(now) },
        },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      })
      const overflow = live.slice(0, Math.max(0, live.length - 9))
      if (overflow.length > 0) {
        await tx.session.updateMany({
          where: { id: { in: overflow.map((row) => row.id) } },
          data: { revokedAt: new Date(now) },
        })
      }
      const current = await tx.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { generation: true },
      })
      await tx.session.create({
        data: {
          id: sessionId,
          userId: user.id,
          portal,
          generation: current.generation,
          refreshHash: sha256(refresh),
          createdAt: new Date(now),
          lastActivityAt: new Date(now),
          absoluteExpiresAt: new Date(now + absolute),
          idleExpiresAt: new Date(now + idle),
        },
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: new Date(now),
          eventType: 'login.succeeded',
          success: true,
          actorLogin: user.loginName,
          actorDisplay: user.displayName,
          targetLogin: user.loginName,
          targetDisplay: user.displayName,
          afterSnapshot: { portal, sessionId },
        },
      })
      return current.generation
    })
    const { tokens, run } = this.issuer()
    const accessToken = await tokens.issue(
      {
        sub: user.id,
        sid: sessionId,
        ver: generation,
        run,
        portal,
        expMs: Math.min(now + 5 * 60 * 1000, now + idle, now + absolute),
      },
      now,
    )
    return { body: { accessToken }, refresh }
  }

  private async issueStep(
    user: QualifiedUser,
    portal: Portal,
    step: 'changePassword' | 'secondFactor',
  ): Promise<LoginResult> {
    const now = this.clock.now()
    const token = randomBytes(32).toString('base64url')
    await this.db.stepCredential.upsert({
      where: { userId_portal: { userId: user.id, portal } },
      create: {
        userId: user.id,
        portal,
        step,
        tokenHash: sha256(token),
        expiresAt: new Date(now + STEP_TTL_MS),
        createdAt: new Date(now),
        generation: user.generation,
      },
      update: {
        step,
        tokenHash: sha256(token),
        expiresAt: new Date(now + STEP_TTL_MS),
        createdAt: new Date(now),
        generation: user.generation,
      },
    })
    return { stepToken: token, step }
  }

  private async rememberHash(
    tx: { passwordHistory: PrismaService['passwordHistory'] },
    userId: string,
    passwordHash: string,
    createdAt: Date,
  ): Promise<void> {
    const known = await tx.passwordHistory.findFirst({
      where: { userId, passwordHash },
      select: { id: true },
    })
    if (known) return
    await tx.passwordHistory.create({ data: { userId, passwordHash, createdAt } })
  }

  /** 复杂度或历史防重没通过也算。记满 5 次就作废，但不计入登录失败计数。 */
  private async recordPasswordStepFailure(id: string, failures: number): Promise<void> {
    if (failures + 1 >= PASSWORD_STEP_ATTEMPTS) {
      await this.invalidateStep(id)
      return
    }
    await this.db.stepCredential.update({ where: { id }, data: { failures: { increment: 1 } } })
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

  private async invalidateStep(id: string): Promise<void> {
    await this.db.stepCredential.delete({ where: { id } }).catch(() => undefined)
  }

  private async recordFailure(user: QualifiedUser | null, loginName: string): Promise<void> {
    const now = this.clock.now()
    try {
      if (this.auditFailure.failNext()) throw new AuditWriteFailed()
      await this.db.auditRecord.create({
        data: {
          occurredAt: new Date(now),
          eventType: 'login.failed',
          success: false,
          actorLogin: user?.loginName ?? null,
          actorDisplay: user?.displayName ?? null,
          targetLogin: user?.loginName ?? null,
          targetDisplay: user?.displayName ?? null,
        },
      })
    } catch (error) {
      this.logger.error(`登录失败审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
    await this.failures.increment(loginName)
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function totpEncryptionKey(): Buffer {
  const raw = process.env.TOTP_ENCRYPTION_KEY
  if (!raw || !/^[0-9a-fA-F]{64}$/.test(raw)) throw new Error('TOTP_ENCRYPTION_KEY 必须是 64 位十六进制')
  return Buffer.from(raw, 'hex')
}
