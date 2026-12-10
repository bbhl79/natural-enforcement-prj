import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common'
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger'
import {
  ADMIN_ROLE_ROUTES,
  CreateRoleRequestSchema,
  HttpErrorSchema,
  RoleDefinitionSchema,
  RoleGrantBlockedSchema,
  RoleListSchema,
  UpdateRoleRequestSchema,
  ValidationErrorSchema,
  type CreateRoleRequest,
  type RoleDefinition,
  type RoleList,
  type UpdateRoleRequest,
} from '@ne/contracts'
import { StepUpOperation } from '../auth/step-up-operation.js'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { ApiContractResponse } from '../common/api-contract.decorator.js'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { PresetRoleGuard } from './preset-role.guard.js'
import { RoleGuard, type RoleRequest } from './role.guard.js'
import { RoleMissing, RoleRejected, RoleService, RoleStillGranted } from './role.service.js'

const zodPipe = new ZodValidationPipe()

@ApiTags('admin-roles')
@ApiBearerAuth('bearer')
@UseGuards(RoleGuard)
@Controller(ADMIN_ROLE_ROUTES.base)
export class RoleController {
  constructor(private readonly roles: RoleService) {}

  @Get()
  @ApiContractResponse({
    status: 200,
    description: '角色列表：标识、中文名、是否启用、权限点、主体许可',
    schema: RoleListSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理角色的权限', standardSchema: HttpErrorSchema })
  list(): Promise<RoleList> {
    return this.roles.list()
  }

  @Post()
  @HttpCode(201)
  @ApiContractResponse({
    status: 201,
    description: '建立自定义角色',
    schema: RoleDefinitionSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理角色的权限', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '角色标识已存在', standardSchema: HttpErrorSchema })
  create(
    @Req() req: RoleRequest,
    @Body({ schema: CreateRoleRequestSchema, pipes: [zodPipe] }) body: CreateRoleRequest,
  ): Promise<RoleDefinition> {
    const actor = req.roleActor
    if (!actor) throw new BadRequestException('没有操作者')
    return this.roles.create(actor, body).catch((error: unknown) => {
      if (error instanceof RoleRejected) throw new BadRequestException(error.message)
      throw error
    })
  }

  @Patch(':code')
  @UseGuards(PresetRoleGuard)
  @ApiContractResponse({
    status: 200,
    description: '修改自定义角色的中文名、权限点和主体许可',
    schema: RoleDefinitionSchema,
  })
  @ApiBadRequestResponse({ description: '预置角色或权限点不合契约', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理角色的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '角色不存在', standardSchema: HttpErrorSchema })
  update(
    @Req() req: RoleRequest,
    @Param('code') code: string,
    @Body({ schema: UpdateRoleRequestSchema, pipes: [zodPipe] }) body: UpdateRoleRequest,
  ): Promise<RoleDefinition> {
    const actor = req.roleActor
    if (!actor) throw new BadRequestException('没有操作者')
    return this.roles.update(actor, code, body).catch((error: unknown) => {
      if (error instanceof RoleRejected) throw new BadRequestException(error.message)
      if (error instanceof RoleMissing) throw new NotFoundException(error.message)
      throw error
    })
  }

  @Post(':code/disable')
  @HttpCode(200)
  @StepUpOperation('custom-role.disable')
  @UseGuards(PresetRoleGuard, StepUpGuard)
  @ApiContractResponse({
    status: 200,
    description: '停用自定义角色',
    schema: RoleDefinitionSchema,
  })
  @ApiBadRequestResponse({ description: '预置角色不能停用', standardSchema: HttpErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开或没有权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '角色不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '还有授予挡着', standardSchema: RoleGrantBlockedSchema })
  disable(@Req() req: RoleRequest, @Param('code') code: string): Promise<RoleDefinition> {
    const actor = req.roleActor
    if (!actor) throw new BadRequestException('没有操作者')
    return this.roles.disable(actor, code).catch((error: unknown) => {
      if (error instanceof RoleRejected) throw new BadRequestException(error.message)
      if (error instanceof RoleMissing) throw new NotFoundException(error.message)
      if (error instanceof RoleStillGranted) {
        throw new ConflictException({ message: error.message, grants: error.grants })
      }
      throw error
    })
  }

  @Post(':code/enable')
  @HttpCode(200)
  @UseGuards(PresetRoleGuard)
  @ApiContractResponse({
    status: 200,
    description: '重新启用自定义角色。不恢复已经解除的授予',
    schema: RoleDefinitionSchema,
  })
  @ApiBadRequestResponse({ description: '预置角色不能重新启用', standardSchema: HttpErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理角色的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '角色不存在', standardSchema: HttpErrorSchema })
  enable(@Req() req: RoleRequest, @Param('code') code: string): Promise<RoleDefinition> {
    const actor = req.roleActor
    if (!actor) throw new BadRequestException('没有操作者')
    return this.roles.enable(actor, code).catch((error: unknown) => {
      if (error instanceof RoleRejected) throw new BadRequestException(error.message)
      if (error instanceof RoleMissing) throw new NotFoundException(error.message)
      throw error
    })
  }
}
