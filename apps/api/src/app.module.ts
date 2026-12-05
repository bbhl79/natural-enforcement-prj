import { Module, type DynamicModule } from '@nestjs/common'
import { HealthController } from './health/health.controller.js'
import { PrismaModule } from './prisma/prisma.module.js'
import { EnforcementPointModule } from './enforcement-point/enforcement-point.module.js'
import { AdminSessionsModule } from './admin-sessions/admin-sessions.module.js'
import { AuthModule } from './auth/auth.module.js'
import type { AuditFailure } from './auth/audit-failure.js'
import type { Clock } from './auth/clock.js'
import { AdminUserModule } from './admin-user/admin-user.module.js'
import { EvidenceModule } from './evidence/evidence.module.js'
import { OrganizationModule } from './organization/organization.module.js'
import { RoleModule } from './role/role.module.js'
import { AffiliationModule } from './affiliation/affiliation.module.js'
import { TaskforceModule } from './taskforce/taskforce.module.js'
// @gen:module-import

@Module({
  imports: [
    PrismaModule,
    EnforcementPointModule,
    EvidenceModule,
    AdminSessionsModule,
    OrganizationModule,
    AdminUserModule,
    RoleModule,
    AffiliationModule,
    TaskforceModule,
    // @gen:module-entry
  ],
  controllers: [HealthController],
})
export class AppModule {
  /** `entryMode: null` 覆盖进程环境，表示这份应用没有入口配置。时钟只在传入实例时替换。 */
  static forRoot(
    options: {
      entryMode?: string | null
      clock?: Clock
      auditFailure?: AuditFailure
      allowedOrigins?: readonly string[]
    } = {},
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [AuthModule.forRoot(options)],
    }
  }
}
