import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module.js'
import { EnforcementPointController } from './enforcement-point.controller.js'
import { EnforcementPointRepo } from './enforcement-point.repo.js'
import { EnforcementPointService } from './enforcement-point.service.js'
import { PointGuard } from './point.guard.js'

@Module({
  imports: [AuthModule],
  controllers: [EnforcementPointController],
  providers: [EnforcementPointRepo, EnforcementPointService, PointGuard],
})
export class EnforcementPointModule {}
