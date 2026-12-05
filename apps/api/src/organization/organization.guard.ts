// 组织接口只接受管理会话。活动时间在这里往后拨。
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import type { PermissionId } from '@ne/contracts'
import { SessionService } from '../auth/session.service.js'

export interface OrganizationRequest {
  headers: { authorization?: string }
  admin?: {
    userId: string
    loginName: string
    displayName: string
    permissions: readonly PermissionId[]
  }
}

@Injectable()
export class OrganizationGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<OrganizationRequest>()
    const session = await this.sessions.openAdmin(request.headers.authorization)
    await this.sessions.touchActivity(request.headers.authorization)
    request.admin = {
      userId: session.userId,
      loginName: session.loginName,
      displayName: session.displayName,
      permissions: session.permissions,
    }
    return true
  }
}
