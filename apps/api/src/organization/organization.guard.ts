// 组织接口只接受管理会话。活动时间在这里往后拨。
import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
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

/** 停用和重新启用先看权限。没有权限点的 403 不带 STEP_UP_REQUIRED。 */
@Injectable()
export class OrganizationManageGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<OrganizationRequest>()
    if (!request.admin?.permissions.includes('org:manage')) {
      await this.sessions.noteAuthzDenied(request.headers.authorization, {
        reason: 'permission',
        permission: 'org:manage',
      })
      throw new ForbiddenException('没有这个权限')
    }
    return true
  }
}

/** 把这条路由对应到免问窗口清单上的操作。窗口本身由 StepUpGuard 判定。 */
@Injectable()
export class DisableOrganizationStep implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ params: { operation?: string } }>()
    request.params.operation = 'organization.disable'
    return true
  }
}

@Injectable()
export class EnableOrganizationStep implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ params: { operation?: string } }>()
    request.params.operation = 'organization.enable'
    return true
  }
}
