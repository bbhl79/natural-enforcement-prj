// 清单内操作的窗口守卫。只挂在需要它的路由上，不进 AppModule。
// 窗口未开或已过期是 403，code 为 STEP_UP_REQUIRED。没有权限点的 403 不带这个 code。
// 探测路由把操作标识放在 params.operation。真实路由的路径参数是资源标识，操作标识写在路由元数据上。
import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { SessionService } from './session.service.js'
import { STEP_UP_REQUIRED, stepUpPermission } from './step-up.js'

export const STEP_UP_OPERATION = 'stepUpOperation'

interface StepUpRequest {
  headers: { authorization?: string }
  params: { operation?: string }
}

@Injectable()
export class StepUpGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<StepUpRequest>()
    const fromRoute = this.reflector.get<string | undefined>(STEP_UP_OPERATION, context.getHandler())
    const operation = request.params.operation ?? fromRoute ?? ''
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
