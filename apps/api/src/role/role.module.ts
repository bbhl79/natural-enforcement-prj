import { Module } from '@nestjs/common'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { PresetRoleGuard } from './preset-role.guard.js'
import { RoleController } from './role.controller.js'
import { RoleGuard } from './role.guard.js'
import { RoleService } from './role.service.js'

// 会话、时钟和审计桩来自全局 AuthModule。不在这里再导入静态 AuthModule。
@Module({
  controllers: [RoleController],
  providers: [RoleService, RoleGuard, PresetRoleGuard, StepUpGuard],
})
export class RoleModule {}
