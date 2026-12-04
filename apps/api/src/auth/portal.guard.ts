// 端隔离。管理接口只接受管理会话，业务接口只接受业务会话。
// 阶段 1 没有真实业务守卫和管理接口。这个守卫只挂在测试文件自己的路由上，不进 AppModule。
import {
  ForbiddenException,
  Injectable,
  type CanActivate,
  type ExecutionContext,
  type Type,
} from '@nestjs/common'
import type { Portal } from '@ne/contracts'
import { SessionService } from './session.service.js'

export function portalGuard(required: Portal): Type<CanActivate> {
  @Injectable()
  class PortalGuard implements CanActivate {
    constructor(private readonly sessions: SessionService) {}

    async canActivate(context: ExecutionContext): Promise<boolean> {
      const request = context.switchToHttp().getRequest<{ headers: { authorization?: string } }>()
      const user = await this.sessions.currentUser(request.headers.authorization)
      if (user.portal !== required) throw new ForbiddenException('端不符')
      await this.sessions.touchActivity(request.headers.authorization)
      return true
    }
  }
  return PortalGuard
}
