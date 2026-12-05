// 会话、时钟和审计桩来自全局 AuthModule。不在这里再导入静态 AuthModule。
import { Module } from '@nestjs/common'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { AdminUserController } from './admin-user.controller.js'
import { AdminUserService } from './admin-user.service.js'

@Module({
  controllers: [AdminUserController],
  providers: [AdminUserService, StepUpGuard],
})
export class AdminUserModule {}
