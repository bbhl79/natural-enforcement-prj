import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
  StreamableFile,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger'
import {
  contentDispositionHeader,
  AssignMarkResultSchema,
  AssignMarkSchema,
  EVIDENCE_ROUTES,
  EvidenceContentResponseHeadersSchema,
  EvidenceFileMediaContract,
  EvidenceRecordDtoSchema,
  EvidenceUploadHeadersSchema,
  HttpErrorSchema,
  MARK_HEADER,
  ORG_ID_HEADER,
  ORIGINAL_NAME_HEADER,
  POINT_ID_HEADER,
  SCOPE_ID_HEADER,
  SCOPE_KIND_HEADER,
  ValidationErrorSchema,
} from '@ne/contracts'
import type { AssignMarkDto, AssignMarkResult, EvidenceRecordDto } from '@ne/contracts'
import {
  ApiContractHeaders,
  ApiContractMediaBody,
  ApiContractMediaResponse,
  ApiContractResponse,
} from '../common/api-contract.decorator.js'
import { PointGuard, type PointRequest } from '../enforcement-point/point.guard.js'
import { EvidenceService } from './evidence.service.js'

const zodPipe = new ZodValidationPipe()

@ApiTags('evidence')
@ApiBearerAuth('bearer')
@UseGuards(PointGuard)
@Controller(EVIDENCE_ROUTES.base)
export class EvidenceController {
  constructor(private readonly svc: EvidenceService) {}

  /**
   * 同源原始字节上传（Content-Type: application/octet-stream）。
   * 文件名只经 x-original-name（encodeURIComponent）传入；响应不含任何内部存储地址。
   */
  @Post()
  @ApiContractHeaders(EvidenceUploadHeadersSchema)
  @ApiContractMediaBody({
    description: '证据原始字节（文件名见 x-original-name 头）',
    ...EvidenceFileMediaContract,
  })
  @ApiContractResponse({
    status: 201,
    description: '证据已接收并入队（status=pending）',
    schema: EvidenceRecordDtoSchema,
  })
  @ApiBadRequestResponse({
    description: '上传头/文件名/关联点位不合契约',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '不能建立证据', standardSchema: HttpErrorSchema })
  @ApiResponse({ status: 413, description: '证据内容超过上限', standardSchema: HttpErrorSchema })
  @ApiResponse({ status: 415, description: '非 application/octet-stream 上传', standardSchema: HttpErrorSchema })
  @ApiResponse({ status: 503, description: '对象存储或队列暂不可用', standardSchema: HttpErrorSchema })
  async upload(
    @Req() req: PointRequest,
    @Headers(ORIGINAL_NAME_HEADER) originalName: string | undefined,
    @Headers(POINT_ID_HEADER) pointId: string | undefined,
    @Headers(SCOPE_KIND_HEADER) scopeKind: string | undefined,
    @Headers(SCOPE_ID_HEADER) scopeId: string | undefined,
    @Headers(ORG_ID_HEADER) orgId: string | undefined,
    @Headers(MARK_HEADER) mark: string | undefined,
    @Headers('content-type') contentType: string | undefined,
    @Body() body: Buffer,
  ): Promise<EvidenceRecordDto> {
    return this.svc.upload(userId(req), {
      originalName,
      pointId,
      scopeKind,
      scopeId,
      orgId,
      mark,
      contentType,
      body,
    })
  }

  @Post(':id/mark')
  @HttpCode(200)
  @ApiContractResponse({
    status: 200,
    description: '证据标记已更换',
    schema: AssignMarkResultSchema,
  })
  @ApiBadRequestResponse({
    description: '改标记正文不合契约',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有这个权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '证据记录不存在', standardSchema: HttpErrorSchema })
  async assignMark(
    @Req() req: PointRequest,
    @Param('id') id: string,
    @Body({ schema: AssignMarkSchema, pipes: [zodPipe] }) dto: AssignMarkDto,
  ): Promise<AssignMarkResult> {
    return this.svc.assignMark(userId(req), id, dto)
  }

  @Get(':id')
  @ApiContractResponse({
    status: 200,
    description: '证据记录（后台处理状态与校验和）',
    schema: EvidenceRecordDtoSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有这个权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '证据记录不存在', standardSchema: HttpErrorSchema })
  async get(@Req() req: PointRequest, @Param('id') id: string): Promise<EvidenceRecordDto> {
    return this.svc.getRecord(userId(req), id)
  }

  /** 同源下载：字节与上传内容一致；浏览器从此路径取文件，拿不到 presigned/内部地址 */
  @Get(':id/content')
  @ApiContractMediaResponse({
    status: 200,
    description: '证据原始字节（application/octet-stream）',
    ...EvidenceFileMediaContract,
    responseHeaders: EvidenceContentResponseHeadersSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '没有这个权限', standardSchema: HttpErrorSchema })
  @ApiNotFoundResponse({ description: '证据记录不存在', standardSchema: HttpErrorSchema })
  @ApiResponse({ status: 503, description: '对象存储暂不可用', standardSchema: HttpErrorSchema })
  async content(@Req() req: PointRequest, @Param('id') id: string): Promise<StreamableFile> {
    const { bytes, contentType, originalName } = await this.svc.getContent(userId(req), id)
    // Content-Disposition 由契约 helper 生成（RFC 5987；名称入口已拒绝 CR/LF）
    return new StreamableFile(Buffer.from(bytes), {
      type: contentType,
      disposition: contentDispositionHeader(originalName),
      length: bytes.byteLength,
    })
  }
}

function userId(req: PointRequest): string {
  if (!req.pointUserId) throw new UnauthorizedException('访问令牌无效')
  return req.pointUserId
}
