import { Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiForbiddenResponse, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger'
import {
  ADMIN_SESSION_ROUTES,
  AdminSessionChangedSchema,
  AdminSessionListSchema,
  HttpErrorSchema,
  type AdminSessionChanged,
  type AdminSessionList,
} from '@ne/contracts'
import { ApiContractResponse } from '../common/api-contract.decorator.js'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { StepUpOperation } from '../auth/step-up-operation.js'
import { AdminSessionsService } from './admin-sessions.service.js'

@ApiTags('admin-sessions')
@ApiBearerAuth('bearer')
@Controller()
export class AdminSessionsController {
  constructor(private readonly board: AdminSessionsService) {}

  @Get(ADMIN_SESSION_ROUTES.list)
  @ApiContractResponse({
    status: 200,
    description: '被锁或仍有活跃会话的人，不含口令、令牌、种子和恢复码',
    schema: AdminSessionListSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有查询会话的权限点', standardSchema: HttpErrorSchema })
  list(@Headers('authorization') authorization: string | undefined): Promise<AdminSessionList> {
    return this.board.list(authorization)
  }

  @Post(ADMIN_SESSION_ROUTES.unlock)
  @HttpCode(200)
  @StepUpOperation('lock.clear')
  @UseGuards(StepUpGuard)
  @ApiContractResponse({
    status: 200,
    description: '提前解开别人的锁定，不结束会话',
    schema: AdminSessionChangedSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开，或不能提前解锁', standardSchema: HttpErrorSchema })
  unlock(
    @Headers('authorization') authorization: string | undefined,
    @Param('userId') userId: string,
  ): Promise<AdminSessionChanged> {
    return this.board.unlock(authorization, userId)
  }

  @Post(ADMIN_SESSION_ROUTES.revoke)
  @HttpCode(200)
  @StepUpOperation('session.revoke-all')
  @UseGuards(StepUpGuard)
  @ApiContractResponse({
    status: 200,
    description: '强制结束别人的全部活跃会话',
    schema: AdminSessionChangedSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开，或不能结束这次会话', standardSchema: HttpErrorSchema })
  revoke(
    @Headers('authorization') authorization: string | undefined,
    @Param('userId') userId: string,
  ): Promise<AdminSessionChanged> {
    return this.board.revoke(authorization, userId)
  }

  @Post(ADMIN_SESSION_ROUTES.unbind)
  @HttpCode(200)
  @StepUpOperation('mfa.unbind')
  @UseGuards(StepUpGuard)
  @ApiContractResponse({
    status: 200,
    description: '解除别人的双因素绑定，并作废恢复码、结束会话',
    schema: AdminSessionChangedSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开，或不能解除这次绑定', standardSchema: HttpErrorSchema })
  unbind(
    @Headers('authorization') authorization: string | undefined,
    @Param('userId') userId: string,
  ): Promise<AdminSessionChanged> {
    return this.board.unbind(authorization, userId)
  }
}
