// 专班管理路由。建立不要免问窗口。
// 归档和授予角色挂清单里的操作。改触达名单同一条路由有时不新增组织，
// 窗口只在服务里判定：这次变更引进新组织时才要求窗口已开。
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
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
  ADMIN_TASKFORCE_ROUTES,
  AddTaskforceMemberRequestSchema,
  CreateTaskforceRequestSchema,
  GrantTaskforceRoleRequestSchema,
  HttpErrorSchema,
  SetTaskforceOrganizationsRequestSchema,
  TaskforceListSchema,
  TaskforceMemberRemovedSchema,
  TaskforceMemberSchema,
  TaskforceSchema,
  ValidationErrorSchema,
  type AddTaskforceMemberRequest,
  type CreateTaskforceRequest,
  type GrantTaskforceRoleRequest,
  type SetTaskforceOrganizationsRequest,
  type Taskforce,
  type TaskforceList,
  type TaskforceMember,
} from '@ne/contracts'
import { StepUpOperation } from '../auth/step-up-operation.js'
import { StepUpGuard } from '../auth/step-up.guard.js'
import { ApiContractResponse } from '../common/api-contract.decorator.js'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { TaskforceGuard, type TaskforceRequest } from './taskforce.guard.js'
import { TaskforceService, type TaskforceActor } from './taskforce.service.js'

const zodPipe = new ZodValidationPipe()

@ApiTags('admin-taskforces')
@ApiBearerAuth('bearer')
@UseGuards(TaskforceGuard)
@Controller()
export class TaskforceController {
  constructor(private readonly taskforces: TaskforceService) {}

  @Get(ADMIN_TASKFORCE_ROUTES.list)
  @ApiContractResponse({
    status: 200,
    description: '专班列表。进行中和已归档都在这里',
    schema: TaskforceListSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理专班的权限', standardSchema: HttpErrorSchema })
  list(): Promise<TaskforceList> {
    return this.taskforces.list()
  }

  @Post(ADMIN_TASKFORCE_ROUTES.create)
  @HttpCode(201)
  @ApiContractResponse({
    status: 201,
    description: '建立专班。至少一个牵头组织，配合组织可以为空。不要免问窗口',
    schema: TaskforceSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理专班的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '组织不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '名单上的组织重复或尚未启用', standardSchema: HttpErrorSchema })
  create(
    @Req() req: TaskforceRequest,
    @Body({ schema: CreateTaskforceRequestSchema, pipes: [zodPipe] }) body: CreateTaskforceRequest,
  ): Promise<Taskforce> {
    return this.taskforces.create(actorOf(req), body)
  }

  @Post(ADMIN_TASKFORCE_ROUTES.organizations)
  @HttpCode(200)
  @ApiContractResponse({
    status: 200,
    description: '替换进行中专班的触达名单。引进尚不在名单上的组织要免问窗口；只移除或在已有组织间换牵头不要',
    schema: TaskforceSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开或没有权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '专班或组织不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '已归档、名单重复，或加入的组织尚未启用', standardSchema: HttpErrorSchema })
  setOrganizations(
    @Req() req: TaskforceRequest,
    @Param('id') id: string,
    @Body({ schema: SetTaskforceOrganizationsRequestSchema, pipes: [zodPipe] })
    body: SetTaskforceOrganizationsRequest,
  ): Promise<Taskforce> {
    return this.taskforces.setOrganizations(actorOf(req), id, body)
  }

  @Post(ADMIN_TASKFORCE_ROUTES.members)
  @HttpCode(201)
  @ApiContractResponse({
    status: 201,
    description: '把用户编入进行中的专班。不改他的组织归属。持有三员角色的用户不能编入',
    schema: TaskforceMemberSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理专班的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '专班或用户不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '已归档、已在专班里，或该用户持有三员角色', standardSchema: HttpErrorSchema })
  addMember(
    @Req() req: TaskforceRequest,
    @Param('id') id: string,
    @Body({ schema: AddTaskforceMemberRequestSchema, pipes: [zodPipe] }) body: AddTaskforceMemberRequest,
  ): Promise<TaskforceMember> {
    return this.taskforces.addMember(actorOf(req), id, body)
  }

  @Delete(ADMIN_TASKFORCE_ROUTES.member)
  @ApiContractResponse({
    status: 200,
    description: '把成员移出专班。已有点位和证据上的专班关联不清空',
    schema: TaskforceMemberRemovedSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理专班的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '成员不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '已有点位或证据还挂着这条成员关系', standardSchema: HttpErrorSchema })
  removeMember(
    @Req() req: TaskforceRequest,
    @Param('id') id: string,
    @Param('membershipId') membershipId: string,
  ): Promise<{ id: string; removed: true }> {
    return this.taskforces.removeMember(actorOf(req), id, membershipId)
  }

  @Post(ADMIN_TASKFORCE_ROUTES.grant)
  @HttpCode(200)
  @StepUpOperation('role.grant')
  @UseGuards(StepUpGuard)
  @ApiContractResponse({
    status: 200,
    description: '在专班成员上授予自定义角色。要免问窗口。三员角色不能授',
    schema: TaskforceMemberSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开或没有权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '成员或角色不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '专班已归档，或这个角色是三员', standardSchema: HttpErrorSchema })
  grant(
    @Req() req: TaskforceRequest,
    @Param('id') id: string,
    @Param('membershipId') membershipId: string,
    @Body({ schema: GrantTaskforceRoleRequestSchema, pipes: [zodPipe] }) body: GrantTaskforceRoleRequest,
  ): Promise<TaskforceMember> {
    return this.taskforces.grant(actorOf(req), id, membershipId, body)
  }

  @Delete(ADMIN_TASKFORCE_ROUTES.revoke)
  @ApiContractResponse({
    status: 200,
    description: '解除专班成员上的自定义角色。凭当前管理会话，不要免问窗口',
    schema: TaskforceMemberSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有管理专班的权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '成员或授予不存在', standardSchema: HttpErrorSchema })
  revoke(
    @Req() req: TaskforceRequest,
    @Param('id') id: string,
    @Param('membershipId') membershipId: string,
    @Param('roleCode') roleCode: string,
  ): Promise<TaskforceMember> {
    return this.taskforces.revoke(actorOf(req), id, membershipId, roleCode)
  }

  @Post(ADMIN_TASKFORCE_ROUTES.archive)
  @HttpCode(200)
  @StepUpOperation('taskforce.archive')
  @UseGuards(StepUpGuard)
  @ApiContractResponse({
    status: 200,
    description: '归档专班。要免问窗口。归档后不能再打开，这上面的授予立即失效',
    schema: TaskforceSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '免问窗口未开或没有权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '专班不存在', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({ description: '已归档的专班不能再打开', standardSchema: HttpErrorSchema })
  archive(@Req() req: TaskforceRequest, @Param('id') id: string): Promise<Taskforce> {
    return this.taskforces.archive(actorOf(req), id)
  }
}

function actorOf(req: TaskforceRequest): TaskforceActor {
  const actor = req.taskforceActor
  if (!actor) throw new Error('专班守卫没有放下操作者')
  return actor
}
