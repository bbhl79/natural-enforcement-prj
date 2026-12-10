// 归属与授权只接受持有 grant:manage 的管理会话。没有这个权限点时 403 不带 STEP_UP_REQUIRED。
import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { SessionService } from '../auth/session.service.js'
import type { AffiliationActor } from './affiliation.service.js'

export interface AffiliationRequest {
  headers: { authorization?: string }
  affiliationActor?: AffiliationActor
}

@Injectable()
export class AffiliationGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AffiliationRequest>()
    const session = await this.sessions.openAdmin(request.headers.authorization)
    await this.sessions.touchActivity(request.headers.authorization)
    if (!session.permissions.includes('grant:manage')) {
      await this.sessions.noteAuthzDenied(request.headers.authorization, {
        reason: 'permission',
        permission: 'grant:manage',
      })
      throw new ForbiddenException('没有这个权限')
    }
    const current = await this.sessions.currentUser(request.headers.authorization)
    request.affiliationActor = {
      userId: session.userId,
      loginName: current.loginName,
      displayName: current.displayName,
      stepUpOpen: session.stepUpOpen,
    }
    return true
  }
}
