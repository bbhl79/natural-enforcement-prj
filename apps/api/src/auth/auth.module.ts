import { Module, type DynamicModule } from '@nestjs/common'
import { AUDIT_FAILURE, NoAuditFailure, type AuditFailure } from './audit-failure.js'
import { AuthController } from './auth.controller.js'
import { CLOCK, SystemClock, type Clock } from './clock.js'
import { ENTRY_MODE } from './entry-mode.js'
import { FailureCounter } from './failure-counter.js'
import { LoginService } from './login.service.js'
import { SessionService } from './session.service.js'
import { TotpReplay } from './totp-replay.js'

@Module({
  controllers: [AuthController],
  providers: [
    LoginService,
    SessionService,
    FailureCounter,
    TotpReplay,
    { provide: CLOCK, useClass: SystemClock },
    { provide: AUDIT_FAILURE, useClass: NoAuditFailure },
    {
      provide: ENTRY_MODE,
      useFactory: () => process.env.AUTH_ENTRY_MODE ?? null,
    },
  ],
})
export class AuthModule {
  /**
   * `entryMode: null` 表示这份应用没有入口配置。省略则读进程环境。
   * 只有传入时钟实例时才替换 CLOCK，否则仍用真实时钟。
   */
  static forRoot(
    options: { entryMode?: string | null; clock?: Clock; auditFailure?: AuditFailure } = {},
  ): DynamicModule {
    return {
      module: AuthModule,
      providers: [
        {
          provide: ENTRY_MODE,
          useValue:
            options.entryMode === undefined ? (process.env.AUTH_ENTRY_MODE ?? null) : options.entryMode,
        },
        ...(options.clock ? [{ provide: CLOCK, useValue: options.clock }] : []),
        ...(options.auditFailure ? [{ provide: AUDIT_FAILURE, useValue: options.auditFailure }] : []),
      ],
    }
  }
}
