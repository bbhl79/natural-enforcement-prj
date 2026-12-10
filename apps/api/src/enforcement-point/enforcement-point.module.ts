import { Module } from '@nestjs/common'
import { EnforcementPointController } from './enforcement-point.controller.js'
import { EnforcementPointRepo } from './enforcement-point.repo.js'
import { EnforcementPointService } from './enforcement-point.service.js'
import { PointGuard } from './point.guard.js'

// 会话、时钟和审计桩来自全局 AuthModule。不在这里再导入静态 AuthModule，
// 否则那份 NoAuditFailure 会盖住 createApp 经 forRoot 注入的审计桩。
@Module({
  controllers: [EnforcementPointController],
  providers: [EnforcementPointRepo, EnforcementPointService, PointGuard],
})
export class EnforcementPointModule {}
