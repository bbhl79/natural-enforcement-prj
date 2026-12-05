import { Module } from '@nestjs/common'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { AffiliationController } from './affiliation.controller.js'
import { AffiliationGuard } from './affiliation.guard.js'
import { AffiliationService } from './affiliation.service.js'

// 会话、时钟和审计桩来自全局 AuthModule。不在这里再导入静态 AuthModule。
@Module({
  controllers: [AffiliationController],
  providers: [AffiliationService, AffiliationGuard, StepUpGuard],
})
export class AffiliationModule {}
