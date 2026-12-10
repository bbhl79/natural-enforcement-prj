// 审计查询路由（规格 §20、§21）。只接受管理会话。
import { Body, Controller, Get, Headers, HttpCode, Module, Post, Query, RequestMethod, Res, UseGuards } from '@nestjs/common'
import type { MiddlewareConsumer, NestModule } from '@nestjs/common'
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger'
import {
  ADMIN_AUDIT_ROUTES,
  AUDIT_EXPORT_CONTENT_TYPE,
  AuditExportBodySchema,
  AuditQueryResultSchema,
  AuditQuerySchema,
  HttpErrorSchema,
  ValidationErrorSchema,
  type AuditQuery,
  type AuditQueryResult,
} from '@ne/contracts'
import { ApiContractMediaResponse, ApiContractResponse } from '../common/api-contract.decorator.js'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { AuditQueryService } from './audit-query.js'
import { StepUpGuard } from './step-up.guard.js'

const zodPipe = new ZodValidationPipe()

@ApiTags('admin-audit')
@ApiBearerAuth('bearer')
@Controller()
export class AuditController {
  constructor(private readonly audit: AuditQueryService) {}

  @Get(ADMIN_AUDIT_ROUTES.query)
  @ApiContractResponse({
    status: 200,
    description: '按筛选返回至多一百条审计记录',
    schema: AuditQueryResultSchema,
  })
  @ApiBadRequestResponse({ description: '筛选不合契约', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '不能查询审计', standardSchema: HttpErrorSchema })
  @ApiServiceUnavailableResponse({ description: '这次查询自己的审计写不进去', standardSchema: HttpErrorSchema })
  query(
    @Headers('authorization') authorization: string | undefined,
    @Query({ schema: AuditQuerySchema, pipes: [zodPipe] }) filter: AuditQuery,
  ): Promise<AuditQueryResult> {
    return this.audit.query(authorization, filter)
  }

  @Post(ADMIN_AUDIT_ROUTES.export)
  @HttpCode(200)
  @UseGuards(StepUpGuard)
  @ApiContractMediaResponse({
    status: 200,
    description: '按筛选流式返回 JSONL',
    contentType: AUDIT_EXPORT_CONTENT_TYPE,
    schema: AuditExportBodySchema,
  })
  @ApiBadRequestResponse({ description: '筛选不合契约', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '不能导出审计', standardSchema: HttpErrorSchema })
  @ApiServiceUnavailableResponse({ description: '这次导出自己的审计写不进去', standardSchema: HttpErrorSchema })
  async exportRecords(
    @Headers('authorization') authorization: string | undefined,
    @Body({ schema: AuditQuerySchema, pipes: [zodPipe] }) filter: AuditQuery,
    @Res() res: AuditDownloadResponse,
  ): Promise<void> {
    res.status(200)
    res.setHeader('content-type', `${AUDIT_EXPORT_CONTENT_TYPE}; charset=utf-8`)
    await this.audit.exportRecords(authorization, filter, (batch) => {
      for (const record of batch) res.write(`${JSON.stringify(record)}\n`)
    })
    res.end()
  }
}

interface AuditDownloadResponse {
  status(code: number): void
  setHeader(name: string, value: string): void
  write(chunk: string): void
  end(): void
}

function markAuditExport(req: { stepUpOperation?: string }, _res: unknown, next: () => void): void {
  req.stepUpOperation = 'audit.export'
  next()
}

@Module({
  controllers: [AuditController],
  providers: [AuditQueryService, StepUpGuard],
})
export class AuditModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(markAuditExport).forRoutes({ path: 'api/admin/audit/export', method: RequestMethod.POST })
  }
}
