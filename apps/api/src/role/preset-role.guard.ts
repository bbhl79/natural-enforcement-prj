// 预置角色没有修改、停用、重新启用。先于免问窗口拒绝，窗口关着也不是 STEP_UP_REQUIRED。
import { BadRequestException, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service.js'

@Injectable()
export class PresetRoleGuard implements CanActivate {
  constructor(private readonly db: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ params?: { code?: string } }>()
    const code = request.params?.code
    if (!code) return true
    const role = await this.db.role.findUnique({ where: { code }, select: { preset: true } })
    if (role?.preset) throw new BadRequestException('预置角色不能改')
    return true
  }
}
