// 口令登录（#157，路径 1 与需要后续步骤时只发步骤凭证）。
// 登录成功与审计同一事务，提交之后才发令牌。
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common'
import type {
  ChangePasswordRequest,
  LoginRequest,
  LoginResult,
  PasswordChanged,
  Portal,
  RecoveryCodesIssued,
  RegenerateRecoveryCodesRequest,
  SecondFactorRequest,
  StepUpOpened,
  StepUpRequest,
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
import {
  ACCESS_TTL_MS,
  accessIssuer,
  authRunId,
  jwtIssuerName,
  jwtSecret,
  type AccessTokenIssuer,
} from './access-token.js'
import { AUDIT_FAILURE, type AuditFailure } from './audit-failure.js'
import { CLOCK, type Clock } from './clock.js'
import { clientAddress } from './client-address.js'
import { ENTRY_MODE, classifyZone } from './entry-mode.js'
import { FailureCounter } from './failure-counter.js'
import { SessionService } from './session.service.js'
import { TotpReplay } from './totp-replay.js'
import { freshTotpSecret, otpauthUri, verifyTotp } from './totp.js'

const BUSINESS_ENTER = 'business:enter'
const ADMIN_ENTER = 'admin:enter'
const STEP_TTL_MS = 5 * 60 * 1000
const PASSWORD_STEP_ATTEMPTS = 5
const BUSINESS_IDLE_MS = 30 * 60 * 1000
const ADMIN_IDLE_MS = 15 * 60 * 1000
const BUSINESS_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000
const ADMIN_ABSOLUTE_MS = 12 * 60 * 60 * 1000
const LOGIN_FAILED = '登录失败'
const LOCK_AFTER = 5
const LOCK_MS = 15 * 60 * 1000

class RecoveryCodeLost extends Error {
  constructor() {
    super('恢复码已被使用')
    this.name = 'RecoveryCodeLost'
  }
}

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
    zone?: { peer?: string; header?: string; forwardedFor?: string },
  ): Promise<{ body: LoginResult; refresh: string | null }> {
    await this.rejectBackoff(zone)
    const user = await this.findQualified(input.loginName)
    if (user && (await this.observeUnlock(user))) user.lockedUntil = null
    const passwordCheck = await this.hasher.verify(input.password, user?.passwordHash ?? null)
    if (user?.lockedUntil && user.lockedUntil.getTime() > this.clock.now()) {
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    if (!user || !user.enabled || !passwordCheck.ok) {
      await this.failAuthentication(user, input.loginName, zone)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const qualified = input.portal === 'admin' ? user.admin : user.business
    if (!qualified) {
      await this.failAuthentication(user, input.loginName, zone)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const fresh = await this.applyPasswordAge(user)
    if (passwordCheck.needsRehash && !fresh.mustChangePassword) await this.rehash(fresh.id, input.password)
    const step = this.nextStep(fresh, input.portal, zone)
    if (step) return { body: await this.issueStep(fresh, input.portal, step), refresh: null }
    await this.failures.clear(fresh.loginName)
    return this.establish(fresh, input.portal)
  }

  async submitSecondFactor(
    input: SecondFactorRequest,
    zone?: { peer?: string; forwardedFor?: string },
  ): Promise<{ body: LoginResult; refresh: string | null }> {
    await this.rejectBackoff(zone)
    const now = this.clock.now()
    const credential = await this.db.stepCredential.findFirst({
      where: {
        tokenHash: sha256(input.stepToken),
        step: { in: ['secondFactor', 'bindSecondFactor'] },
      },
      select: {
        id: true,
        step: true,
        portal: true,
        expiresAt: true,
        generation: true,
        pendingTotpSecret: true,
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
      (credential.step === 'bindSecondFactor' ? !credential.pendingTotpSecret : !qualified.totpSecret) ||
      (portal === 'admin' ? !qualified.admin : !qualified.business)
    ) {
      await this.invalidateStep(credential.id)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    if ('recoveryCode' in input) {
      if (credential.step !== 'secondFactor') {
        await this.failAuthentication(qualified, qualified.loginName, zone)
        throw new UnauthorizedException(LOGIN_FAILED)
      }
      return this.acceptRecoveryCode(qualified, credential.id, portal, input.recoveryCode, zone)
    }
    const storedSecret = credential.step === 'bindSecondFactor' ? credential.pendingTotpSecret : qualified.totpSecret
    let secret: Buffer
    try {
      secret = this.totpCipher.decrypt(storedSecret!, qualified.id)
    } catch {
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const match = verifyTotp(secret, input.totp, now)
    if (!match.ok) {
      await this.failAuthentication(qualified, qualified.loginName, zone)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const fresh = await this.totpReplay.claim(qualified.id, match.step)
    if (!fresh) {
      await this.failAuthentication(qualified, qualified.loginName, zone)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const aged = await this.applyPasswordAge(qualified)
    if (aged.mustChangePassword) {
      await this.invalidateStep(credential.id)
      return { body: await this.issueStep(aged, portal, 'changePassword'), refresh: null }
    }
    await this.failures.clear(qualified.loginName)
    if (credential.step === 'bindSecondFactor') {
      return this.establish(aged, portal, {
        pendingTotpSecret: credential.pendingTotpSecret!,
        stepCredentialId: credential.id,
      })
    }
    await this.db.stepCredential.delete({ where: { id: credential.id } })
    return this.establish(aged, portal)
  }

  /**
   * 这一次鉴别接受了这枚码，才把它和这张步骤凭证一起作废。没对上则什么都不改。
   * 作废与使用审计同一事务（规格 §20）：审计写不进去则这枚码不作废。
   */
  private async consumeRecoveryCode(
    user: QualifiedUser,
    recoveryCodeId: string,
    stepCredentialId: string,
  ): Promise<boolean> {
    const now = this.clock.now()
    try {
      await this.db.$transaction(async (tx) => {
        if (this.auditFailure.failNext()) throw new AuditWriteFailed()
        const consumed = await tx.recoveryCode.updateMany({
          where: { id: recoveryCodeId, userId: user.id, consumedAt: null },
          data: { consumedAt: new Date(now) },
        })
        if (consumed.count !== 1) throw new RecoveryCodeLost()
        // 口令到期时这张步骤凭证可能已被结束全部会话那一处删掉；删不动就当它已经作废。
        await tx.stepCredential.deleteMany({ where: { id: stepCredentialId } })
        await tx.auditRecord.create({
          data: {
            occurredAt: new Date(now),
            eventType: 'recovery-codes.consumed',
            success: true,
            actorLogin: user.loginName,
            actorDisplay: user.displayName,
            targetLogin: user.loginName,
            targetDisplay: user.displayName,
            afterSnapshot: { recoveryCodeId },
          },
        })
      })
      return true
    } catch (error) {
      if (error instanceof RecoveryCodeLost) return false
      throw error
    }
  }

  /** 步骤凭证已经决定这是在校验已绑定的因素。作废与建会话同一事务；对不上则一枚都不作废。 */
  private async acceptRecoveryCode(
    user: QualifiedUser,
    stepCredentialId: string,
    portal: Portal,
    recoveryCode: string,
    zone: { peer?: string; forwardedFor?: string } | undefined,
  ): Promise<{ body: LoginResult; refresh: string | null }> {
    const row = await this.db.recoveryCode.findFirst({
      where: { userId: user.id, codeHash: sha256(recoveryCode), consumedAt: null },
      select: { id: true },
    })
    if (!row) {
      await this.failAuthentication(user, user.loginName, zone)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const aged = await this.applyPasswordAge(user)
    if (aged.mustChangePassword) {
      const accepted = await this.consumeRecoveryCode(user, row.id, stepCredentialId)
      if (!accepted) {
        await this.failAuthentication(user, user.loginName, zone)
        throw new UnauthorizedException(LOGIN_FAILED)
      }
      return { body: await this.issueStep(aged, portal, 'changePassword'), refresh: null }
    }
    try {
      const established = await this.establish(aged, portal, undefined, {
        recoveryCodeId: row.id,
        stepCredentialId,
      })
      await this.failures.clear(user.loginName)
      return established
    } catch (error) {
      if (!(error instanceof RecoveryCodeLost)) throw error
      await this.failAuthentication(user, user.loginName, zone)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
  }

  /**
   * 打开这条管理会话的免问窗口。动态口令错误计入该用户的鉴别失败和地址退避。
   * 打开窗口用掉的时间步与登录共用防重放。失败不打开窗口，响应里没有到期时刻。
   */
  async openStepUp(
    authorization: string | undefined,
    input: StepUpRequest,
    zone?: { peer?: string; forwardedFor?: string },
  ): Promise<StepUpOpened> {
    await this.rejectBackoff(zone)
    const session = await this.sessions.openForPassword(authorization)
    const user = await this.findQualified(session.loginName)
    if (!user || user.id !== session.userId || !user.admin) {
      await this.sessions.noteAuthzDenied(authorization, { reason: 'portal', portal: session.portal })
      throw new ForbiddenException('端不符')
    }
    if (await this.observeUnlock(user)) user.lockedUntil = null
    if (user.lockedUntil && user.lockedUntil.getTime() > this.clock.now()) {
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    let secret: Buffer | null = null
    if (user.totpSecret) {
      try {
        secret = this.totpCipher.decrypt(user.totpSecret, user.id)
      } catch {
        secret = null
      }
    }
    const match = secret ? verifyTotp(secret, input.totp, this.clock.now()) : { ok: false as const }
    if (!match.ok) {
      await this.failAuthentication(user, user.loginName, zone, session.id)
      await this.sessions.noteStepUpFailed(authorization)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const fresh = await this.totpReplay.claim(user.id, match.step)
    if (!fresh) {
      await this.failAuthentication(user, user.loginName, zone, session.id)
      await this.sessions.noteStepUpFailed(authorization)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    await this.failures.clear(user.loginName)
    return this.sessions.openStepUp(authorization)
  }

  /**
   * 重新生成这一名用户自己的恢复码。只认当前动态口令，不打开免问窗口。
   * 整组作废和新的一组、审计同一事务。成功不清零失败计数。
   */
  async regenerateRecoveryCodes(
    authorization: string | undefined,
    input: RegenerateRecoveryCodesRequest,
    zone?: { peer?: string; forwardedFor?: string },
  ): Promise<RecoveryCodesIssued> {
    await this.rejectBackoff(zone)
    const session = await this.sessions.openForPassword(authorization)
    const user = await this.findQualified(session.loginName)
    if (!user || user.id !== session.userId) throw new UnauthorizedException(LOGIN_FAILED)
    if (await this.observeUnlock(user)) user.lockedUntil = null
    if (user.lockedUntil && user.lockedUntil.getTime() > this.clock.now()) {
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    let secret: Buffer | null = null
    if (user.totpSecret) {
      try {
        secret = this.totpCipher.decrypt(user.totpSecret, user.id)
      } catch {
        secret = null
      }
    }
    const match = secret ? verifyTotp(secret, input.totp, this.clock.now()) : { ok: false as const }
    if (!match.ok) {
      await this.failAuthentication(user, user.loginName, zone, session.id)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const fresh = await this.totpReplay.claim(user.id, match.step)
    if (!fresh) {
      await this.failAuthentication(user, user.loginName, zone, session.id)
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const now = this.clock.now()
    const recoveryCodes = freshRecoveryCodes()
    await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new AuditWriteFailed()
      await tx.recoveryCode.deleteMany({ where: { userId: user.id } })
      await tx.recoveryCode.createMany({
        data: recoveryCodes.map((code) => ({
          userId: user.id,
          codeHash: sha256(code),
          createdAt: new Date(now),
        })),
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: new Date(now),
          eventType: 'recovery-codes.regenerated',
          success: true,
          actorLogin: user.loginName,
          actorDisplay: user.displayName,
          targetLogin: user.loginName,
          targetDisplay: user.displayName,
          afterSnapshot: { count: recoveryCodes.length },
        },
      })
    })
    return { recoveryCodes }
  }

  async changePassword(
    authorization: string | undefined,
    input: VoluntaryPasswordRequest,
    zone?: { peer?: string; forwardedFor?: string },
  ): Promise<PasswordChanged> {
    await this.rejectBackoff(zone)
    const session = await this.sessions.openForPassword(authorization)
    const user = await this.findQualified(session.loginName)
    if (!user || user.id !== session.userId) throw new UnauthorizedException(LOGIN_FAILED)
    if (await this.observeUnlock(user)) user.lockedUntil = null
    if (user.lockedUntil && user.lockedUntil.getTime() > this.clock.now()) {
      throw new UnauthorizedException(LOGIN_FAILED)
    }
    const current = await this.hasher.verify(input.currentPassword, user.passwordHash)
    if (!current.ok) {
      await this.failAuthentication(user, user.loginName, zone, session.id)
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
    const generation = await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new AuditWriteFailed()
      const changed = await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          mustChangePassword: false,
          passwordChangedAt: new Date(now),
          passwordMeetsAdminTier: evaluation.meetsAdminTier,
          generation: { increment: 1 },
        },
        select: { generation: true, loginName: true, displayName: true },
      })
      await this.rememberHash(tx, user.id, user.passwordHash, new Date(now - 1))
      await tx.passwordHistory.create({
        data: { userId: user.id, passwordHash, createdAt: new Date(now) },
      })
      await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date(now), generation: changed.generation },
      })
      await tx.auditRecord.create({
        data: {
          occurredAt: new Date(now),
          eventType: 'password.changed',
          success: true,
          actorLogin: changed.loginName,
          actorDisplay: changed.displayName,
          targetLogin: changed.loginName,
          targetDisplay: changed.displayName,
          afterSnapshot: {
            passwordChanged: true,
            sessionsEnded: true,
            generation: changed.generation,
          },
        },
      })
      return changed.generation
    })
    await this.sessions.publishGeneration(user.id, generation)
    return {}
  }

  async submitPassword(
    input: ChangePasswordRequest,
    zone?: { peer?: string; header?: string },
  ): Promise<{ body: LoginResult; refresh: string | null }> {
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
    // 强制改密与它的审计同一事务（规格 §20）：审计写不进去，新口令不生效，改密凭证也还在。
    await this.db.$transaction(async (tx) => {
      if (this.auditFailure.failNext()) throw new AuditWriteFailed()
      const changed = await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          mustChangePassword: false,
          passwordChangedAt: new Date(now),
          passwordMeetsAdminTier: evaluation.meetsAdminTier,
        },
        select: { loginName: true, displayName: true },
      })
      await this.rememberHash(tx, user.id, user.passwordHash, new Date(now - 1))
      await tx.passwordHistory.create({
        data: { userId: user.id, passwordHash, createdAt: new Date(now) },
      })
      await tx.stepCredential.delete({ where: { id: credential.id } })
      await tx.auditRecord.create({
        data: {
          occurredAt: new Date(now),
          eventType: 'password.changed',
          success: true,
          actorLogin: changed.loginName,
          actorDisplay: changed.displayName,
          targetLogin: changed.loginName,
          targetDisplay: changed.displayName,
          afterSnapshot: {
            passwordChanged: true,
            forced: true,
            stepCredentialEnded: true,
          },
        },
      })
    })
    const changed: QualifiedUser = {
      ...user,
      passwordHash,
      mustChangePassword: false,
      passwordChangedAt: new Date(now),
      passwordMeetsAdminTier: evaluation.meetsAdminTier,
    }
    if (!changed.totpSecret && this.factorRequired(changed, zone)) {
      return { body: await this.issueStep(changed, portal, 'bindSecondFactor'), refresh: null }
    }
    await this.failures.clear(user.loginName)
    return this.establish(changed, portal)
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

  private async rejectBackoff(zone: { peer?: string; forwardedFor?: string } | undefined): Promise<void> {
    const address = this.addressOf(zone)
    if (address && (await this.failures.backingOff(address, this.clock.now()))) {
      throw new HttpException('请求过于频繁', HttpStatus.TOO_MANY_REQUESTS)
    }
  }

  /** 地址累计到 60 次时这次不计入用户，也不锁定。已经在退避中的请求同样不计入。 */
  private async failAuthentication(
    user: QualifiedUser | null,
    loginName: string,
    zone: { peer?: string; forwardedFor?: string } | undefined,
    endSessionId?: string,
  ): Promise<void> {
    const address = this.addressOf(zone)
    if (address && (await this.failures.noteAddress(address, this.clock.now())) === 'backoff') {
      throw new HttpException('请求过于频繁', HttpStatus.TOO_MANY_REQUESTS)
    }
    await this.recordFailure(user, loginName, endSessionId)
  }

  private addressOf(zone: { peer?: string; forwardedFor?: string } | undefined): string | undefined {
    return clientAddress({
      trustedProxies: process.env.TRUSTED_PROXIES,
      peer: zone?.peer,
      forwardedFor: zone?.forwardedFor,
    })
  }

  /** 管理资格每次都要双因素。一线只在入口不是内网时要。改密完成按当次请求的网络标记判（proxy 下看对端与声明头）。 */
  private factorRequired(user: QualifiedUser, zone?: { peer?: string; header?: string }): boolean {
    const network = classifyZone({
      mode: this.entryMode,
      trustedProxies: process.env.TRUSTED_PROXIES,
      peer: zone?.peer,
      header: zone?.header,
    })
    return user.admin || network !== 'intranet'
  }

  private nextStep(
    user: QualifiedUser,
    portal: Portal,
    zone: { peer?: string; header?: string } | undefined,
  ): 'changePassword' | 'secondFactor' | 'bindSecondFactor' | null {
    const network = classifyZone({
      mode: this.entryMode,
      trustedProxies: process.env.TRUSTED_PROXIES,
      peer: zone?.peer,
      header: zone?.header,
    })
    const secondFactor = user.admin || network !== 'intranet'
    if (secondFactor && user.mustChangePassword) return user.totpSecret ? 'secondFactor' : 'changePassword'
    if (user.mustChangePassword) return 'changePassword'
    if (secondFactor && !user.totpSecret) return 'bindSecondFactor'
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
        taskforceMemberships: {
          where: { taskforce: { status: 'active' } },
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
    const permissions = new Set([
      ...row.affiliations.flatMap((affiliation) =>
        affiliation.grants.flatMap((grant) => grant.role.permissions.map((item) => item.permissionId)),
      ),
      ...row.taskforceMemberships.flatMap((membership) =>
        membership.grants.flatMap((grant) => grant.role.permissions.map((item) => item.permissionId)),
      ),
    ])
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
    bind?: { pendingTotpSecret: string; stepCredentialId: string },
    consume?: { recoveryCodeId: string; stepCredentialId: string },
  ): Promise<{ body: LoginResult; refresh: string }> {
    const now = this.clock.now()
    const sessionId = randomUUID()
    const refresh = randomBytes(32).toString('base64url')
    const recoveryCodes = bind ? freshRecoveryCodes() : null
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
      if (bind && recoveryCodes) {
        await tx.user.update({
          where: { id: user.id },
          data: { totpSecret: bind.pendingTotpSecret },
        })
        await tx.recoveryCode.deleteMany({ where: { userId: user.id } })
        await tx.recoveryCode.createMany({
          data: recoveryCodes.map((code) => ({
            userId: user.id,
            codeHash: sha256(code),
            createdAt: new Date(now),
          })),
        })
        await tx.stepCredential.delete({ where: { id: bind.stepCredentialId } })
        // 恢复码的首次生成单独记审计（规格 §20：覆盖恢复码的生成与使用和作废）。
        await tx.auditRecord.create({
          data: {
            occurredAt: new Date(now),
            eventType: 'recovery-codes.generated',
            success: true,
            actorLogin: user.loginName,
            actorDisplay: user.displayName,
            targetLogin: user.loginName,
            targetDisplay: user.displayName,
            afterSnapshot: { count: recoveryCodes.length },
          },
        })
      }
      if (consume) {
        const consumed = await tx.recoveryCode.updateMany({
          where: { id: consume.recoveryCodeId, userId: user.id, consumedAt: null },
          data: { consumedAt: new Date(now) },
        })
        if (consumed.count !== 1) throw new RecoveryCodeLost()
        await tx.stepCredential.delete({ where: { id: consume.stepCredentialId } })
        await tx.auditRecord.create({
          data: {
            occurredAt: new Date(now),
            eventType: 'recovery-codes.consumed',
            success: true,
            actorLogin: user.loginName,
            actorDisplay: user.displayName,
            targetLogin: user.loginName,
            targetDisplay: user.displayName,
            afterSnapshot: { recoveryCodeId: consume.recoveryCodeId },
          },
        })
      }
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
        expMs: Math.min(now + ACCESS_TTL_MS, now + idle, now + absolute),
      },
      now,
    )
    return {
      body: recoveryCodes ? { accessToken, recoveryCodes } : { accessToken },
      refresh,
    }
  }

  private async issueStep(
    user: QualifiedUser,
    portal: Portal,
    step: 'changePassword' | 'secondFactor' | 'bindSecondFactor',
  ): Promise<LoginResult> {
    const now = this.clock.now()
    const token = randomBytes(32).toString('base64url')
    const pending = step === 'bindSecondFactor' ? freshTotpSecret() : null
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
        pendingTotpSecret: pending ? this.totpCipher.encrypt(pending.raw, user.id) : null,
      },
      update: {
        step,
        tokenHash: sha256(token),
        expiresAt: new Date(now + STEP_TTL_MS),
        createdAt: new Date(now),
        generation: user.generation,
        failures: 0,
        pendingTotpSecret: pending ? this.totpCipher.encrypt(pending.raw, user.id) : null,
      },
    })
    if (step !== 'bindSecondFactor' || !pending) return { stepToken: token, step: step === 'changePassword' ? 'changePassword' : 'secondFactor' }
    return {
      stepToken: token,
      step: 'bindSecondFactor',
      otpauthUri: otpauthUri(pending.base32, user.loginName),
      secret: pending.base32,
    }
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

  /** 恢复码兑换还没有 HTTP 入口。这一类失败和口令、动态口令走同一个计数。 */
  async recordAuthenticationFailure(loginName: string): Promise<void> {
    const user = await this.findQualified(loginName)
    await this.recordFailure(user, loginName)
  }

  private async recordFailure(
    user: QualifiedUser | null,
    loginName: string,
    endSessionId?: string,
  ): Promise<void> {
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
    const count = await this.failures.increment(loginName)
    // 第 5 次失败锁定并结束当次出错的会话；其他已建立的会话继续有效（规格 §4）。
    if (user && count >= LOCK_AFTER) {
      await this.lockUser(user)
      if (endSessionId) await this.sessions.endOne(endSessionId)
    }
  }

  /** 第 5 次失败记下解锁时刻。审计写不进去，锁定仍然生效。 */
  private async lockUser(user: QualifiedUser): Promise<void> {
    const until = new Date(this.clock.now() + LOCK_MS)
    user.lockedUntil = until
    await this.db.user.update({ where: { id: user.id }, data: { lockedUntil: until } })
    try {
      if (this.auditFailure.failNext()) throw new AuditWriteFailed()
      await this.db.auditRecord.create({
        data: {
          occurredAt: new Date(this.clock.now()),
          eventType: 'login.locked',
          success: false,
          actorLogin: user.loginName,
          actorDisplay: user.displayName,
          targetLogin: user.loginName,
          targetDisplay: user.displayName,
          afterSnapshot: { lockedUntil: until.toISOString() },
        },
      })
    } catch (error) {
      this.logger.error(`锁定审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /** 记下的解锁时刻已经到了就放开。解开与否只比这个时刻和当前时钟。 */
  private async observeUnlock(user: QualifiedUser): Promise<boolean> {
    if (!user.lockedUntil || user.lockedUntil.getTime() > this.clock.now()) return false
    await this.db.user.update({ where: { id: user.id }, data: { lockedUntil: null } })
    await this.failures.clear(user.loginName)
    try {
      if (this.auditFailure.failNext()) throw new AuditWriteFailed()
      await this.db.auditRecord.create({
        data: {
          occurredAt: new Date(this.clock.now()),
          eventType: 'login.unlocked',
          success: true,
          actorLogin: user.loginName,
          actorDisplay: user.displayName,
          targetLogin: user.loginName,
          targetDisplay: user.displayName,
        },
      })
    } catch (error) {
      this.logger.error(`解锁审计未写入：${error instanceof Error ? error.message : String(error)}`)
    }
    return true
  }
}

const RECOVERY_CODE_COUNT = 10

function freshRecoveryCodes(): string[] {
  const codes = new Set<string>()
  while (codes.size < RECOVERY_CODE_COUNT) codes.add(randomBytes(16).toString('base64url'))
  return [...codes]
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function totpEncryptionKey(): Buffer {
  const raw = process.env.TOTP_ENCRYPTION_KEY
  if (!raw || !/^[0-9a-fA-F]{64}$/.test(raw)) throw new Error('TOTP_ENCRYPTION_KEY 必须是 64 位十六进制')
  return Buffer.from(raw, 'hex')
}
