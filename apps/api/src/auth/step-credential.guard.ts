// 步骤凭证不是访问令牌。业务或管理路由若把它放进 Authorization，直接拒绝。
// 阶段 1 没有真实业务守卫；这条守卫只挂在测试文件自己的模块上，不进 AppModule。
import { Inject, Injectable, UnauthorizedException, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { createHash } from 'node:crypto'
import { PrismaService } from '../prisma/prisma.service.js'
import { CLOCK, type Clock } from './clock.js'

@Injectable()
export class StepCredentialGuard implements CanActivate {
  constructor(
    private readonly db: PrismaService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ headers: { authorization?: string } }>()
    const token = bearerValue(request.headers.authorization)
    if (!token) return true
    const row = await this.db.stepCredential.findFirst({
      where: { tokenHash: createHash('sha256').update(token).digest('hex') },
      select: { id: true, user: { select: { lockedUntil: true } } },
    })
    if (!row) return true
    if (row.user.lockedUntil && row.user.lockedUntil.getTime() > this.clock.now()) {
      throw new UnauthorizedException('登录失败')
    }
    throw new UnauthorizedException('步骤凭证不能调用业务或管理接口')
  }
}

function bearerValue(authorization: string | undefined): string | undefined {
  if (!authorization) return undefined
  const [scheme, token] = authorization.split(' ')
  if (scheme !== 'Bearer' || !token) return undefined
  return token
}
