import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module.js'
import { EnforcementPointRepo } from '../enforcement-point/enforcement-point.repo.js'
import { PointGuard } from '../enforcement-point/point.guard.js'
import { QueueModule } from '../queue/queue.module.js'
import { StorageModule } from '../storage/storage.module.js'
import { EvidenceController } from './evidence.controller.js'
import { EvidenceRepo } from './evidence.repo.js'
import { EvidenceService } from './evidence.service.js'

@Module({
  imports: [AuthModule, QueueModule, StorageModule],
  controllers: [EvidenceController],
  providers: [EvidenceRepo, EvidenceService, EnforcementPointRepo, PointGuard],
})
export class EvidenceModule {}