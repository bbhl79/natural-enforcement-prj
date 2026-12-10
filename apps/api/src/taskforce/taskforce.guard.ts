// 专班只接受持有 taskforce:manage 的管理会话。没有这个权限点时 403 不带 STEP_UP_REQUIRED。
import { ForbiddenException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { SessionService } from '../auth/session.service.js'
import type { TaskforceActor } from './taskforce.service.js'

export interface TaskforceRequest {
  headers: { authorization?: string }
  taskforceActor?: TaskforceActor
}

@Injectable()
export class TaskforceGuard implements CanActivate {
  constructor(private readonly sessions: SessionService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<TaskforceRequest>()
    const session = await this.sessions.openAdmin(request.headers.authorization)
    await this.sessions.touchActivity(request.headers.authorization)
    if (!session.permissions.includes('taskforce:manage')) {
      await this.sessions.noteAuthzDenied(request.headers.authorization, {
        reason: 'permission',
        permission: 'taskforce:manage',
      })
      throw new ForbiddenException('没有这个权限')
    }
    const current = await this.sessions.currentUser(request.headers.authorization)
    request.taskforceActor = {
      userId: session.userId,
      loginName: current.loginName,
      displayName: current.displayName,
      stepUpOpen: session.stepUpOpen,
    }
    return true
  }
}
