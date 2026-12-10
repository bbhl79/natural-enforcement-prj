import { Body, Controller, Get, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common'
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
  ConflictErrorSchema,
  CreateOrganizationSchema,
  HttpErrorSchema,
  ORGANIZATION_ROUTES,
  OrganizationIdParamsSchema,
  OrganizationListSchema,
  OrganizationNodeSchema,
  RenameOrganizationSchema,
  ValidationErrorSchema,
  type CreateOrganizationDto,
  type OrganizationList,
  type OrganizationNode,
  type RenameOrganizationDto,
} from '@ne/contracts'
import { ApiContractPathParams, ApiContractResponse } from '../common/api-contract.decorator.js'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { StepUpGuard } from '../auth/step-up.guard.js'
import {
  DisableOrganizationStep,
  EnableOrganizationStep,
  OrganizationGuard,
  OrganizationManageGuard,
  type OrganizationRequest,
} from './organization.guard.js'
import { OrganizationService } from './organization.service.js'

const zodPipe = new ZodValidationPipe()

@ApiTags('admin-organizations')
@ApiBearerAuth('bearer')
@UseGuards(OrganizationGuard)
@Controller(ORGANIZATION_ROUTES.base)
export class OrganizationController {
  constructor(private readonly orgs: OrganizationService) {}

  @Get()
  @ApiContractResponse({
    status: 200,
    description: '组织树的全部节点',
    schema: OrganizationListSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '不是管理会话，或没有查看组织的权限', standardSchema: HttpErrorSchema })
  list(@Req() req: OrganizationRequest): Promise<OrganizationList> {
    return this.orgs.list(actorOf(req))
  }

  @Post()
  @ApiContractResponse({
    status: 201,
    description: '在启用的上级下建立组织',
    schema: OrganizationNodeSchema,
  })
  @ApiBadRequestResponse({ description: '显示名不合入口清洗', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理组织的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '上级组织不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '上级已停用，或同一上级下显示名已占用', standardSchema: ConflictErrorSchema })
  create(
    @Req() req: OrganizationRequest,
    @Body({ schema: CreateOrganizationSchema, pipes: [zodPipe] }) dto: CreateOrganizationDto,
  ): Promise<OrganizationNode> {
    return this.orgs.create(actorOf(req), dto)
  }

  @Post(':id/disable')
  @HttpCode(200)
  @UseGuards(OrganizationManageGuard, DisableOrganizationStep, StepUpGuard)
  @ApiContractPathParams(OrganizationIdParamsSchema)
  @ApiContractResponse({
    status: 200,
    description: '停用这个组织及其下级',
    schema: OrganizationListSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有权限，或免问窗口未开', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '组织不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '根组织不可停用', standardSchema: ConflictErrorSchema })
  disable(@Req() req: OrganizationRequest, @Param('id') id: string): Promise<OrganizationList> {
    return this.orgs.disable(actorOf(req), id)
  }

  @Post(':id/enable')
  @HttpCode(200)
  @UseGuards(OrganizationManageGuard, EnableOrganizationStep, StepUpGuard)
  @ApiContractPathParams(OrganizationIdParamsSchema)
  @ApiContractResponse({
    status: 200,
    description: '重新启用这个组织，以及只因这次级联而停用的下级',
    schema: OrganizationListSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有权限，或免问窗口未开', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '组织不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '上级仍停用，不能单独启用', standardSchema: ConflictErrorSchema })
  enable(@Req() req: OrganizationRequest, @Param('id') id: string): Promise<OrganizationList> {
    return this.orgs.enable(actorOf(req), id)
  }

  @Post(':id')
  @HttpCode(200)
  @ApiContractPathParams(OrganizationIdParamsSchema)
  @ApiContractResponse({
    status: 200,
    description: '只改组织的显示名',
    schema: OrganizationNodeSchema,
  })
  @ApiBadRequestResponse({ description: '显示名不合入口清洗', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理组织的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '组织不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '同一上级下显示名已占用，原显示名不变', standardSchema: ConflictErrorSchema })
  rename(
    @Req() req: OrganizationRequest,
    @Param('id') id: string,
    @Body({ schema: RenameOrganizationSchema, pipes: [zodPipe] }) dto: RenameOrganizationDto,
  ): Promise<OrganizationNode> {
    return this.orgs.rename(actorOf(req), id, dto)
  }
}

function actorOf(req: OrganizationRequest): {
  loginName: string
  displayName: string
  permissions: readonly string[]
} {
  if (!req.admin) throw new Error('组织守卫未写入操作者')
  return req.admin
}
