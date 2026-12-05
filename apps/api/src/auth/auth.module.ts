import { Global, Module, RequestMethod, type DynamicModule, type MiddlewareConsumer, type NestModule } from '@nestjs/common'
import { AUDIT_FAILURE, NoAuditFailure, type AuditFailure } from './audit-failure.js'
import { AuditModule } from './audit.controller.js'
import { AuthController } from './auth.controller.js'
import { CLOCK, SystemClock, type Clock } from './clock.js'
import { ENTRY_MODE } from './entry-mode.js'
import { FailureCounter } from './failure-counter.js'
import { LoginService } from './login.service.js'
import { ALLOWED_ORIGINS, OriginCheckMiddleware, allowedOriginsFrom } from './origin-check.js'
import { SessionService } from './session.service.js'
import { TotpReplay } from './totp-replay.js'

@Module({})
class OriginCheckModule implements NestModule {
  static forRoot(allowedOrigins?: readonly string[]): DynamicModule {
    return {
      module: OriginCheckModule,
      providers: [
        {
          provide: ALLOWED_ORIGINS,
          useValue:
            allowedOrigins === undefined
              ? allowedOriginsFrom(process.env.AUTH_ALLOWED_ORIGINS)
              : new Set(allowedOrigins),
        },
      ],
    }
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(OriginCheckMiddleware).forRoutes({ path: '{*path}', method: RequestMethod.ALL })
  }
}

@Global()
@Module({
  controllers: [AuthController],
  imports: [AuditModule],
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
  exports: [SessionService, FailureCounter, CLOCK, AUDIT_FAILURE],
})
export class AuthModule {
  /**
   * `entryMode: null` 表示这份应用没有入口配置。省略则读进程环境。
   * 只有传入时钟实例时才替换 CLOCK，否则仍用真实时钟。
   * `allowedOrigins` 传入后不读 `AUTH_ALLOWED_ORIGINS`；空数组是空的合法源集合。
   */
  static forRoot(
    options: {
      entryMode?: string | null
      clock?: Clock
      auditFailure?: AuditFailure
      allowedOrigins?: readonly string[]
    } = {},
  ): DynamicModule {
    return {
      module: AuthModule,
      imports: [OriginCheckModule.forRoot(options.allowedOrigins), AuditModule],
      providers: [
        {
          provide: ENTRY_MODE,
          useValue:
            options.entryMode === undefined ? (process.env.AUTH_ENTRY_MODE ?? null) : options.entryMode,
        },
        ...(options.clock ? [{ provide: CLOCK, useValue: options.clock }] : []),
        ...(options.auditFailure ? [{ provide: AUDIT_FAILURE, useValue: options.auditFailure }] : []),
      ],
      exports: [SessionService, FailureCounter, CLOCK, AUDIT_FAILURE],
    }
  }
}
