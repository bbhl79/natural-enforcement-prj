// 当前用户与登出。会话以访问令牌里的 sid 为准，并核对声明的端。
import { createHash } from 'node:crypto'
import { ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common'
import type { CurrentUser, LogoutRequest, Portal } from '@ne/contracts'
import { PrismaService } from '../prisma/prisma.service.js'
import { authRunId, jwtIssuerName, jwtSecret, verifyAccessToken } from './access-token.js'
import { CLOCK, type Clock } from './clock.js'

@Injectable()
export class SessionService {
  constructor(
    private readonly db: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async currentUser(authorization: string | undefined): Promise<CurrentUser> {
    const session = await this.openSession(authorization)
    return {
      loginName: session.user.loginName,
      displayName: session.user.displayName,
      portal: session.portal,
    }
  }

  async logout(
    authorization: string | undefined,
    body: LogoutRequest,
    refreshCookie: string | undefined,
  ): Promise<{ clearRefresh: boolean }> {
    const session = await this.openSession(authorization)
    if (session.portal !== body.portal) throw new ForbiddenException('端不符')
    const now = new Date(this.clock.now())
    await this.db.session.update({ where: { id: session.id }, data: { revokedAt: now } })
    const cookieMatches =
      refreshCookie !== undefined && sha256(refreshCookie) === session.refreshHash && session.portal === body.portal
    return { clearRefresh: cookieMatches }
  }

  private async openSession(authorization: string | undefined): Promise<{
    id: string
    portal: Portal
    refreshHash: string
    user: { loginName: string; displayName: string }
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
        user: { select: { loginName: true, displayName: true, enabled: true } },
      },
    })
    if (
      !session ||
      session.userId !== verified.sub ||
      session.generation !== verified.ver ||
      session.revokedAt !== null ||
      !session.user.enabled ||
      (session.portal !== 'business' && session.portal !== 'admin')
    ) {
      throw new UnauthorizedException('访问令牌无效')
    }
    return {
      id: session.id,
      portal: session.portal,
      refreshHash: session.refreshHash,
      user: session.user,
    }
  }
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
