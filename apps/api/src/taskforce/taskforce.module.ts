import { Module } from '@nestjs/common'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { TaskforceController } from './taskforce.controller.js'
import { TaskforceGuard } from './taskforce.guard.js'
import { TaskforceService } from './taskforce.service.js'

// 会话、时钟和审计桩来自全局 AuthModule。不在这里再导入静态 AuthModule。
@Module({
  controllers: [TaskforceController],
  providers: [TaskforceService, TaskforceGuard, StepUpGuard],
})
export class TaskforceModule {}
