import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UnauthorizedException,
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
  AssignMarkResultSchema,
  AssignMarkSchema,
  ConflictErrorSchema,
  CreateEnforcementPointResultSchema,
  CreateEnforcementPointSchema,
  ENFORCEMENT_POINT_ROUTES,
  EnforcementPointDtoSchema,
  HttpErrorSchema,
  NearbyQuerySchema,
  NearbyResultSchema,
  ValidationErrorSchema,
} from '@ne/contracts'
import type {
  AssignMarkDto,
  AssignMarkResult,
  CreateEnforcementPointDto,
  CreateEnforcementPointResult,
  EnforcementPointDto,
  NearbyQueryDto,
  NearbyResult,
} from '@ne/contracts'
import { ApiContractResponse } from '../common/api-contract.decorator.js'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { EnforcementPointService } from './enforcement-point.service.js'
import { PointGuard, type PointRequest } from './point.guard.js'

const zodPipe = new ZodValidationPipe()

// 路由常量与请求/响应 schema 全部来自契约包（zod 唯一事实源）：
// - 请求侧：@Body/@Query({ schema, pipes }) 同时驱动运行时 zod 校验与 OpenAPI 3.0 派生；
// - 响应侧：@ApiContractResponse 同时驱动运行时 StandardSchemaSerializerInterceptor 与 OpenAPI 响应派生。
@ApiTags('enforcement-points')
@ApiBearerAuth('bearer')
@UseGuards(PointGuard)
@Controller(ENFORCEMENT_POINT_ROUTES.base)
export class EnforcementPointController {
  constructor(private readonly svc: EnforcementPointService) {}

  @Post()
  @ApiContractResponse({
    status: 201,
    description: '创建执法点位成功',
    schema: CreateEnforcementPointResultSchema,
  })
  @ApiBadRequestResponse({
    description: '请求体契约校验失败',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '不能建立点位', standardSchema: HttpErrorSchema })
  @ApiConflictResponse({
    description: '执法点位名称已存在',
    standardSchema: ConflictErrorSchema,
  })
  async create(
    @Req() req: PointRequest,
    @Body({ schema: CreateEnforcementPointSchema, pipes: [zodPipe] })
    dto: CreateEnforcementPointDto,
  ): Promise<CreateEnforcementPointResult> {
    return this.svc.create(userId(req), dto)
  }

  // 静态路径 nearby 写在 :id 前面，避免被单条路由吃掉。
  @Get('nearby')
  @ApiContractResponse({
    status: 200,
    description: '附近执法点位列表',
    schema: NearbyResultSchema,
  })
  @ApiBadRequestResponse({
    description: '查询参数契约校验失败',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有这个权限', standardSchema: HttpErrorSchema })
  async nearby(
    @Req() req: PointRequest,
    @Query({ schema: NearbyQuerySchema, pipes: [zodPipe] }) q: NearbyQueryDto,
  ): Promise<NearbyResult> {
    return this.svc.nearby(userId(req), q)
  }

  @Post(':id/mark')
  @HttpCode(200)
  @ApiContractResponse({
    status: 200,
    description: '点位标记已更换',
    schema: AssignMarkResultSchema,
  })
  @ApiBadRequestResponse({
    description: '改标记正文不合契约',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有这个权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '执法点位不存在', standardSchema: HttpErrorSchema })
  async assignMark(
    @Req() req: PointRequest,
    @Param('id') raw: string,
    @Body({ schema: AssignMarkSchema, pipes: [zodPipe] }) dto: AssignMarkDto,
  ): Promise<AssignMarkResult> {
    const id = pointId(raw)
    if (id === null) throw new NotFoundException('执法点位不存在')
    return this.svc.assignMark(userId(req), id, dto)
  }

  @Get(':id')
  @ApiContractResponse({
    status: 200,
    description: '单条执法点位',
    schema: EnforcementPointDtoSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有这个权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '执法点位不存在', standardSchema: HttpErrorSchema })
  async get(@Req() req: PointRequest, @Param('id') raw: string): Promise<EnforcementPointDto> {
    const id = pointId(raw)
    if (id === null) throw new NotFoundException('执法点位不存在')
    return this.svc.get(userId(req), id)
  }
}

function userId(req: PointRequest): string {
  if (!req.pointUserId) throw new UnauthorizedException('访问令牌无效')
  return req.pointUserId
}

function pointId(value: string): number | null {
  if (!/^\d+$/.test(value)) return null
  const id = Number(value)
  if (!Number.isSafeInteger(id) || id < 1 || id > 2_147_483_647) return null
  return id
}
