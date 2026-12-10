// 角色管理只接受持有 role:manage 的管理会话。没有这个权限点时 403 不带 STEP_UP_REQUIRED。
import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { SessionService } from '../auth/session.service.js'

export interface RoleRequest {
  headers: { authorization?: string }
  roleActor?: {
    userId: string
    loginName: string
    displayName: string
    stepUpOpen: boolean
  }
}

@Injectable()
export class RoleGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RoleRequest>()
    const session = await this.sessions.openAdmin(request.headers.authorization)
    await this.sessions.touchActivity(request.headers.authorization)
    if (!session.permissions.includes('role:manage')) {
      await this.sessions.noteAuthzDenied(request.headers.authorization, {
        reason: 'permission',
        permission: 'role:manage',
      })
      throw new ForbiddenException('没有这个权限')
    }
    const current = await this.sessions.currentUser(request.headers.authorization)
    request.roleActor = {
      userId: session.userId,
      loginName: current.loginName,
      displayName: current.displayName,
      stepUpOpen: session.stepUpOpen,
    }
    return true
  }
}
