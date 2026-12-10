// 清单内操作的窗口守卫。只挂在需要它的路由上，不进 AppModule。
// 窗口未开或已过期是 403，code 为 STEP_UP_REQUIRED。没有权限点的 403 不带这个 code。
// 探测路由把操作标识放在 params.operation。真实路由把操作标识写在路由元数据上。
import { ForbiddenException, Inject, Injectable, Optional, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { SessionService } from './session.service.js'
import { STEP_UP_OPERATION, type StepUpOperationMeta } from './step-up-operation.js'
import { STEP_UP_REQUIRED, stepUpPermission } from './step-up.js'

interface StepUpRequest {
  headers: { authorization?: string }
  params: { operation?: string }
  stepUpOperation?: string
}

@Injectable()
export class StepUpGuard implements CanActivate {
  constructor(
    private readonly sessions: SessionService,
    @Optional() @Inject(Reflector) private readonly reflector?: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<StepUpRequest>()
    const declared = this.reflector?.get<StepUpOperationMeta | undefined>(
      STEP_UP_OPERATION,
      context.getHandler(),
    )
    const operation = declared ?? request.stepUpOperation ?? request.params.operation ?? ''
    const permission = stepUpPermission(operation)
    // 路由没写清单项、清单上没有这个操作：按没有权限点拒绝，同样留痕。
    if (!permission) {
      await this.sessions.noteAuthzDenied(request.headers.authorization, { reason: 'permission' })
      throw new ForbiddenException('没有这个权限')
    }
    const session = await this.sessions.openAdmin(request.headers.authorization)
    if (!session.permissions.includes(permission)) {
      await this.sessions.noteAuthzDenied(request.headers.authorization, { reason: 'permission', permission })
      throw new ForbiddenException('没有这个权限')
    }
    if (!session.stepUpOpen) {
      // 窗口未开也是越权拒绝：尽力留痕，写不进去不改变这次拒绝。
      await this.sessions.noteAuthzDenied(request.headers.authorization, {
        reason: 'step-up',
        operation,
        permission,
      })
      const denied = new ForbiddenException('免问窗口未开')
      const body = denied.getResponse()
      if (typeof body === 'object' && body !== null) {
        Object.assign(body, { code: STEP_UP_REQUIRED })
      }
      throw denied
    }
    return true
  }
}
