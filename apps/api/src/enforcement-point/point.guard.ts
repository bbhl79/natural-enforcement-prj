// 点位路由只接受业务会话。没有开关能把这个检查关掉。
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { SessionService } from '../auth/session.service.js'

export interface PointRequest {
  headers: { authorization?: string }
  pointUserId?: string
}

@Injectable()
export class PointGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<PointRequest>()
    const user = await this.sessions.openBusiness(request.headers.authorization)
    request.pointUserId = user.userId
    return true
  }
}
