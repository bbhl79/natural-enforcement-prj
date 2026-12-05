// 清单内操作的窗口守卫。只挂在需要它的路由上，不进 AppModule。
// 窗口未开或已过期是 403，code 为 STEP_UP_REQUIRED。没有权限点的 403 不带这个 code。
import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { SessionService } from './session.service.js'
import { STEP_UP_REQUIRED, stepUpPermission } from './step-up.js'

interface StepUpRequest {
  headers: { authorization?: string }
  params: { operation?: string }
  stepUpOperation?: string
}

@Injectable()
export class StepUpGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<StepUpRequest>()
    const operation = request.stepUpOperation ?? request.params.operation ?? ''
    const permission = stepUpPermission(operation)
    if (!permission) throw new ForbiddenException('没有这个权限')
    const session = await this.sessions.openAdmin(request.headers.authorization)
    if (!session.stepUpOpen) {
      const denied = new ForbiddenException('免问窗口未开')
      const body = denied.getResponse()
      if (typeof body === 'object' && body !== null) {
        Object.assign(body, { code: STEP_UP_REQUIRED })
      }
      throw denied
    }
    if (!session.permissions.includes(permission)) throw new ForbiddenException('没有这个权限')
    return true
  }
}
