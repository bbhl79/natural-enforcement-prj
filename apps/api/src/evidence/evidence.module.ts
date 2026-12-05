import { Module } from '@nestjs/common'
import { EnforcementPointRepo } from '../enforcement-point/enforcement-point.repo.js'
import { PointGuard } from '../enforcement-point/point.guard.js'
import { QueueModule } from '../queue/queue.module.js'
import { StorageModule } from '../storage/storage.module.js'
import { EvidenceController } from './evidence.controller.js'
import { EvidenceRepo } from './evidence.repo.js'
import { EvidenceService } from './evidence.service.js'

// 会话、时钟和审计桩来自全局 AuthModule。不在这里再导入静态 AuthModule，
// 否则那份 NoAuditFailure 会盖住 createApp 经 forRoot 注入的审计桩。
@Module({
  imports: [QueueModule, StorageModule],
  controllers: [EvidenceController],
  providers: [EvidenceRepo, EvidenceService, EnforcementPointRepo, PointGuard],
})
export class EvidenceModule {}
