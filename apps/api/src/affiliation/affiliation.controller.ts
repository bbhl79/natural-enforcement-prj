import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  SerializeOptions,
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
  ADMIN_AFFILIATION_ROUTES,
  AffiliationListSchema,
  AffiliationRemovedSchema,
  AffiliationSchema,
  CreateAffiliationRequestSchema,
  GrantAffiliationRoleRequestSchema,
  GrantUserRoleRequestSchema,
  HttpErrorSchema,
  RoleGrantBlockedSchema,
  SetAffiliationScopeRequestSchema,
  ValidationErrorSchema,
  type Affiliation,
  type AffiliationList,
  type AffiliationRemoved,
  type CreateAffiliationRequest,
  type GrantAffiliationRoleRequest,
  type GrantUserRoleRequest,
  type SetAffiliationScopeRequest,
} from '@ne/contracts'
import { StepUpOperation } from '../auth/step-up-operation.js'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { ApiContractResponse } from '../common/api-contract.decorator.js'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { AffiliationGuard, type AffiliationRequest } from './affiliation.guard.js'
import { AffiliationService } from './affiliation.service.js'

const zodPipe = new ZodValidationPipe()

@ApiTags('admin-affiliations')
@ApiBearerAuth('bearer')
@UseGuards(AffiliationGuard)
@Controller()
export class AffiliationController {
  constructor(private readonly affiliations: AffiliationService) {}

  @Get(ADMIN_AFFILIATION_ROUTES.list)
  @ApiContractResponse({
    status: 200,
    description: '一名用户的组织归属',
    schema: AffiliationListSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理授权的权限', standardSchema: HttpErrorSchema })
  list(@Query('userId') userId: string): Promise<AffiliationList> {
    const parsed = userQueryPipe(userId)
    return this.affiliations.list(parsed)
  }

  @Post(ADMIN_AFFILIATION_ROUTES.create)
  @HttpCode(201)
  @ApiContractResponse({
    status: 201,
    description: '建立组织归属。数据范围和角色只来自这次请求',
    schema: AffiliationSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理授权的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '用户、组织或角色不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '这个组织上已经有归属', standardSchema: HttpErrorSchema })
  create(
    @Req() req: AffiliationRequest,
    @Body({ schema: CreateAffiliationRequestSchema, pipes: [zodPipe] }) body: CreateAffiliationRequest,
  ): Promise<Affiliation> {
    return this.affiliations.create(actorOf(req), body)
  }

  @Delete(ADMIN_AFFILIATION_ROUTES.remove)
  @ApiContractResponse({
    status: 200,
    description: '解除组织归属。解除之后这条归属不再存在',
    schema: AffiliationRemovedSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理授权的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '归属不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '三员归属还不能解除', standardSchema: HttpErrorSchema })
  remove(@Req() req: AffiliationRequest, @Param('id') id: string): Promise<AffiliationRemoved> {
    return this.affiliations.remove(actorOf(req), id)
  }

  @Post(ADMIN_AFFILIATION_ROUTES.scope)
  @HttpCode(200)
  @ApiContractResponse({
    status: 200,
    description: '设定数据范围。改宽要免问窗口，改窄凭当前管理会话',
    schema: AffiliationSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开或没有权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '归属不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '三员的根归属不能改窄', standardSchema: HttpErrorSchema })
  setScope(
    @Req() req: AffiliationRequest,
    @Param('id') id: string,
    @Body({ schema: SetAffiliationScopeRequestSchema, pipes: [zodPipe] }) body: SetAffiliationScopeRequest,
  ): Promise<Affiliation> {
    return this.affiliations.setScope(actorOf(req), id, body).catch(passThrough)
  }

  @Post(ADMIN_AFFILIATION_ROUTES.grantUser)
  @HttpCode(200)
  @StepUpOperation('role.grant')
  @UseGuards(StepUpGuard)
  @ApiContractResponse({
    status: 200,
    description: '给用户授予角色。没有归属时，授予三员会建立根归属',
    schema: AffiliationSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开、没有权限，或不能改自己的三员授予', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '用户或角色不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '授三员仍有挡路关系', standardSchema: RoleGrantBlockedSchema })
  @SerializeOptions({})
  grantUser(
    @Req() req: AffiliationRequest,
    @Body({ schema: GrantUserRoleRequestSchema, pipes: [zodPipe] }) body: GrantUserRoleRequest,
  ): Promise<Affiliation> {
    return grantRole(this.affiliations, actorOf(req), body.userId, { roleCode: body.roleCode })
  }

  @Post(ADMIN_AFFILIATION_ROUTES.grant)
  @HttpCode(200)
  @StepUpOperation('role.grant')
  @UseGuards(StepUpGuard)
  @ApiContractResponse({
    status: 200,
    description: '在归属上授予角色',
    schema: AffiliationSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开、没有权限，或不能改自己的三员授予', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '归属或角色不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '授三员仍有挡路关系', standardSchema: RoleGrantBlockedSchema })
  @SerializeOptions({})
  grant(
    @Req() req: AffiliationRequest,
    @Param('id') id: string,
    @Body({ schema: GrantAffiliationRoleRequestSchema, pipes: [zodPipe] }) body: GrantAffiliationRoleRequest,
  ): Promise<Affiliation> {
    return grantRole(this.affiliations, actorOf(req), id, body)
  }

  @Delete(ADMIN_AFFILIATION_ROUTES.revoke)
  @ApiContractResponse({
    status: 200,
    description: '解除归属上的角色。解除三员要免问窗口，解除自定义角色凭当前管理会话',
    schema: AffiliationSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开、没有权限，或不能改自己的三员授予', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '归属或授予不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '这是该三员角色最后一名启用用户', standardSchema: HttpErrorSchema })
  revoke(
    @Req() req: AffiliationRequest,
    @Param('id') id: string,
    @Param('roleCode') roleCode: string,
  ): Promise<Affiliation> {
    return this.affiliations.revoke(actorOf(req), id, roleCode).catch(passThrough)
  }
}

function grantRole(
  affiliations: AffiliationService,
  actor: ReturnType<typeof actorOf>,
  id: string,
  body: GrantAffiliationRoleRequest,
): Promise<Affiliation> {
  return affiliations.grant(actor, id, body).then((result) => result.affiliation)
}

function actorOf(req: AffiliationRequest) {
  const actor = req.affiliationActor
  if (!actor) throw new BadRequestException('没有操作者')
  return actor
}

function userQueryPipe(userId: string): string {
  if (!userId) throw new BadRequestException('缺少用户')
  return userId
}

function passThrough(error: unknown): never {
  if (error instanceof NotFoundException || error instanceof ConflictException || error instanceof BadRequestException) {
    throw error
  }
  throw error
}
