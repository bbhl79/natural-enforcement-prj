import { Module } from '@nestjs/common'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { OrganizationController } from './organization.controller.js'
import {
  DisableOrganizationStep,
  EnableOrganizationStep,
  OrganizationGuard,
  OrganizationManageGuard,
} from './organization.guard.js'
import { OrganizationService } from './organization.service.js'

// 会话来自全局 AuthModule。不在这里再导入静态 AuthModule。
@Module({
  controllers: [OrganizationController],
  providers: [
    OrganizationGuard,
    OrganizationManageGuard,
    DisableOrganizationStep,
    EnableOrganizationStep,
    StepUpGuard,
    OrganizationService,
  ],
})
export class OrganizationModule {}
