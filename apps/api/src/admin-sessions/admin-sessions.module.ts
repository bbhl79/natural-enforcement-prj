import { Module } from '@nestjs/common'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { AdminSessionsController } from './admin-sessions.controller.js'
import { AdminSessionsService } from './admin-sessions.service.js'

// 会话、时钟和审计桩来自全局 AuthModule。不在这里再导入静态 AuthModule。
@Module({
  controllers: [AdminSessionsController],
  providers: [AdminSessionsService, StepUpGuard],
})
export class AdminSessionsModule {}
