// 用户管理写接口。停用在免问窗口清单里，窗口未开时用户保持原样。
import { Body, Controller, Get, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common'
import { ApiBearerAuth, ApiForbiddenResponse, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger'
import {
  ADMIN_USER_ROUTES,
  AdminPasswordResetSchema,
  AdminUserCreatedSchema,
  AdminUserDisabledSchema,
  AdminUserEnabledSchema,
  AdminUserIdParamsSchema,
  AdminUserListSchema,
  AdminUserRenamedSchema,
  CreateAdminUserSchema,
  HttpErrorSchema,
  RenameAdminUserSchema,
  ResetAdminPasswordSchema,
  ValidationErrorSchema,
  type AdminPasswordReset,
  type AdminUserCreated,
  type AdminUserDisabled,
  type AdminUserEnabled,
  type AdminUserIdParams,
  type AdminUserList,
  type AdminUserRenamed,
  type CreateAdminUser,
  type RenameAdminUser,
  type ResetAdminPassword,
} from '@ne/contracts'
import { ApiBadRequestResponse, ApiConflictResponse, ApiNotFoundResponse, ApiResponse } from '@nestjs/swagger'
import { StepUpOperation } from '../auth/step-up-operation.js'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { ApiContractResponse } from '../common/api-contract.decorator.js'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { AdminUserService } from './admin-user.service.js'

const zodPipe = new ZodValidationPipe()

@ApiTags('admin-users')
@ApiBearerAuth('bearer')
@Controller()
export class AdminUserController {
  constructor(private readonly users: AdminUserService) {}

  @Get(ADMIN_USER_ROUTES.list)
  @ApiContractResponse({
    status: 200,
    description: '用户列表',
    schema: AdminUserListSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有这个权限', standardSchema: HttpErrorSchema })
  async list(@Headers('authorization') authorization: string | undefined): Promise<AdminUserList> {
    return this.users.list(authorization)
  }

  @Post(ADMIN_USER_ROUTES.create)
  @ApiContractResponse({
    status: 201,
    description: '用户已建立',
    schema: AdminUserCreatedSchema,
  })
  @ApiBadRequestResponse({ description: '请求体不合契约', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有这个权限', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '登录名已存在', standardSchema: HttpErrorSchema })
  @ApiResponse({ status: 422, description: '登录名不合规，或口令不符合一线档', standardSchema: HttpErrorSchema })
  async create(
    @Headers('authorization') authorization: string | undefined,
    @Body({ schema: CreateAdminUserSchema, pipes: [zodPipe] }) body: CreateAdminUser,
  ): Promise<AdminUserCreated> {
    return this.users.create(authorization, body)
  }

  @Post(ADMIN_USER_ROUTES.rename)
  @HttpCode(200)
  @ApiContractResponse({
    status: 200,
    description: '显示名已修改',
    schema: AdminUserRenamedSchema,
  })
  @ApiBadRequestResponse({ description: '请求体不合契约', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有这个权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '用户不存在', standardSchema: HttpErrorSchema })
  async rename(
    @Headers('authorization') authorization: string | undefined,
    @Param({ schema: AdminUserIdParamsSchema, pipes: [zodPipe] }) params: AdminUserIdParams,
    @Body({ schema: RenameAdminUserSchema, pipes: [zodPipe] }) body: RenameAdminUser,
  ): Promise<AdminUserRenamed> {
    return this.users.rename(authorization, params.id, body)
  }

  @Post(ADMIN_USER_ROUTES.enable)
  @HttpCode(200)
  @UseGuards(StepUpGuard)
  @StepUpOperation('user.enable')
  @ApiContractResponse({
    status: 200,
    description: '用户已重新启用',
    schema: AdminUserEnabledSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开或没有这个权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '用户不存在', standardSchema: HttpErrorSchema })
  async enable(
    @Headers('authorization') authorization: string | undefined,
    @Param({ schema: AdminUserIdParamsSchema, pipes: [zodPipe] }) params: AdminUserIdParams,
  ): Promise<AdminUserEnabled> {
    return this.users.enable(authorization, params.id)
  }

  @Post(ADMIN_USER_ROUTES.resetPassword)
  @HttpCode(200)
  @UseGuards(StepUpGuard)
  @StepUpOperation('password.reset')
  @ApiContractResponse({
    status: 200,
    description: '口令已重置',
    schema: AdminPasswordResetSchema,
  })
  @ApiBadRequestResponse({ description: '请求体不合契约', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开或没有这个权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '用户不存在', standardSchema: HttpErrorSchema })
  @ApiResponse({ status: 422, description: '口令不符合当前档位', standardSchema: HttpErrorSchema })
  async resetPassword(
    @Headers('authorization') authorization: string | undefined,
    @Param({ schema: AdminUserIdParamsSchema, pipes: [zodPipe] }) params: AdminUserIdParams,
    @Body({ schema: ResetAdminPasswordSchema, pipes: [zodPipe] }) body: ResetAdminPassword,
  ): Promise<AdminPasswordReset> {
    return this.users.resetPassword(authorization, params.id, body)
  }

  @Post(ADMIN_USER_ROUTES.disable)
  @HttpCode(200)
  @UseGuards(StepUpGuard)
  @StepUpOperation('user.disable')
  @ApiContractResponse({
    status: 200,
    description: '用户已停用',
    schema: AdminUserDisabledSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开或没有这个权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '用户不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '会拆掉该三员角色的最后一名启用用户', standardSchema: HttpErrorSchema })
  async disable(
    @Headers('authorization') authorization: string | undefined,
    @Param({ schema: AdminUserIdParamsSchema, pipes: [zodPipe] }) params: AdminUserIdParams,
  ): Promise<AdminUserDisabled> {
    return this.users.disable(authorization, params.id)
  }
}
