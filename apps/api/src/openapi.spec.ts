// OpenAPI 契约派生与完整性检查单元测试（零 DB 基础设施，#66）
// 正反样例覆盖：有请求体（POST /enforcement-points）、无请求体（GET /health、GET /enforcement-points/nearby）、
// create 类响应（201 {id}）以及自动检查对契约遗漏/漂移的检出能力。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Controller, Module, Post, StandardSchemaSerializerInterceptor, type INestApplication } from '@nestjs/common'
import { NestFactory, Reflector } from '@nestjs/core'
import type { OpenAPIObject, OperationObject } from '@nestjs/swagger'
import {
  CreateEnforcementPointResultSchema,
  ENFORCEMENT_POINT_ROUTES,
  EVIDENCE_CONTENT_TYPE,
  EVIDENCE_ROUTES,
  EvidenceUploadHeadersSchema,
  HEALTH_ROUTES,
  ORIGINAL_NAME_HEADER,
  POINT_ID_HEADER,
  WORKBENCH_API_ROUTES,
} from '@ne/contracts'
import { createApp } from './bootstrap.js'
import { ApiContractResponse } from './common/api-contract.decorator.js'
import { buildOpenApiDocument, expectedOpenApiSchema, openApiPath, verifyOpenApiCompleteness } from './openapi.js'

const ctx: { app?: INestApplication; doc?: OpenAPIObject } = {}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  ctx.doc = buildOpenApiDocument(ctx.app)
})

afterAll(async () => {
  await ctx.app?.close()
})

function cloneDoc(): OpenAPIObject {
  return structuredClone(ctx.doc!)
}

function jsonSchemaOf(holder: unknown): Record<string, unknown> | undefined {
  return (holder as { content?: Record<string, { schema?: Record<string, unknown> }> } | undefined)
    ?.content?.['application/json']?.schema
}

describe('OpenAPI 契约派生（zod 唯一事实源）', () => {
  it('有请求体端点：POST /enforcement-points 准确派生 requestBody、201 create 响应与 400 错误响应', () => {
    const op = ctx.doc!.paths[ENFORCEMENT_POINT_ROUTES.base]?.post
    expect(op).toBeDefined()

    const reqBody = op!.requestBody as { required?: boolean } | undefined
    expect(reqBody?.required).toBe(true)
    expect(jsonSchemaOf(op!.requestBody)).toEqual({
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: 200, pattern: '^(?!\\s)[^\\u0000-\\u001F\\u007F-\\u009F\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069]*(?<!\\s)$' },
        lat: { type: 'number', minimum: -90, maximum: 90 },
        lng: { type: 'number', minimum: -180, maximum: 180 },
        scopeKind: { type: 'string', enum: ['orgAffiliation', 'taskforce'] },
        scopeId: { type: 'string', minLength: 1 },
        orgId: { type: 'string', minLength: 1 },
        mark: {
          type: 'object',
          properties: {
            clearance: { type: 'string', enum: ['routine', 'restricted', 'controlled'] },
            categories: {
              type: 'array',
              items: { type: 'string', enum: ['informant', 'clue', 'parcel'] },
            },
          },
          required: ['clearance', 'categories'],
          additionalProperties: false,
        },
      },
      required: ['name', 'lat', 'lng', 'scopeKind', 'scopeId', 'orgId'],
      additionalProperties: false,
    })

    expect(jsonSchemaOf(op!.responses?.['201'])).toMatchObject({
      type: 'object',
      properties: {
        id: { type: 'integer' },
      },
      required: ['id'],
      additionalProperties: false,
    })

    expect(jsonSchemaOf(op!.responses?.['400'])).toMatchObject({
      type: 'object',
      required: ['message'],
    })
  })

  it('无请求体端点：GET /enforcement-points/nearby 派生全部 query 参数与响应，且无 requestBody', () => {
    const op = ctx.doc!.paths[ENFORCEMENT_POINT_ROUTES.nearby]?.get
    expect(op).toBeDefined()
    expect(op!.requestBody).toBeUndefined()

    const params = (op!.parameters ?? []) as Array<{
      name: string
      in: string
      required?: boolean
      schema?: Record<string, unknown>
    }>
    const byName = Object.fromEntries(params.map((p) => [p.name, p]))
    expect(Object.keys(byName).sort()).toEqual(['lat', 'lng', 'radiusM'])
    expect(byName['lat']).toMatchObject({
      in: 'query',
      required: true,
      schema: { type: 'number', minimum: -90, maximum: 90 },
    })
    expect(byName['lng']).toMatchObject({
      in: 'query',
      required: true,
      schema: { type: 'number', minimum: -180, maximum: 180 },
    })
    expect(byName['radiusM']).toMatchObject({
      in: 'query',
      required: true,
      schema: { type: 'integer', minimum: 1, maximum: 100_000 },
    })

    expect(jsonSchemaOf(op!.responses?.['200'])).toMatchObject({
      type: 'object',
      required: ['center', 'radiusM', 'points'],
    })
  })

  it('无请求体端点：GET /health 无 requestBody，有 200 HealthResultSchema', () => {
    const op = ctx.doc!.paths[HEALTH_ROUTES.base]?.get
    expect(op).toBeDefined()
    expect(op!.requestBody).toBeUndefined()

    expect(jsonSchemaOf(op!.responses?.['200'])).toEqual({
      type: 'object',
      properties: {
        status: { type: 'string' },
        uptime: { type: 'number' },
      },
      required: ['status', 'uptime'],
      additionalProperties: false,
    })
  })

  it('工作台未来契约无后端控制器时仍按 zod 契约补齐 OpenAPI 文档与 query 参数', () => {
    const records = ctx.doc!.paths[openApiPath(WORKBENCH_API_ROUTES.records)]?.get
    expect(records).toBeDefined()
    expect(records!.requestBody).toBeUndefined()
    const queryNames = ((records!.parameters ?? []) as Array<{ name?: string; in?: string }>)
      .filter((param) => param.in === 'query')
      .map((param) => param.name)
    expect(queryNames).toEqual(
      expect.arrayContaining(['view', 'quick', 'status', 'assignee', 'q', 'page', 'pageSize']),
    )
    const security = (records!.security ?? []) as Array<Record<string, unknown>>
    expect(security.some((item) => Object.keys(item).includes('bearer'))).toBe(true)
    expect(jsonSchemaOf(records!.responses?.['200'])).toMatchObject({ type: 'object' })
    expect(ctx.doc!.paths[openApiPath(WORKBENCH_API_ROUTES.actor)]?.get).toBeDefined()
    expect(ctx.doc!.paths[openApiPath(WORKBENCH_API_ROUTES.bots)]?.get).toBeDefined()
  })
})

describe('OpenAPI 文件证据端点（#69：非 JSON 媒体类型 / header / path 参数）', () => {
  it('POST /evidence：requestBody 为 application/octet-stream binary，且 x-original-name/x-point-id 进入 header 参数', () => {
    const op = ctx.doc!.paths[EVIDENCE_ROUTES.base]?.post
    expect(op).toBeDefined()

    const reqBody = op!.requestBody as {
      required?: boolean
      content?: Record<string, { schema?: unknown }>
    }
    expect(reqBody?.required).toBe(true)
    expect(Object.keys(reqBody?.content ?? {})).toEqual([EVIDENCE_CONTENT_TYPE])
    expect(reqBody?.content?.[EVIDENCE_CONTENT_TYPE]?.schema).toEqual({
      type: 'string',
      format: 'binary',
    })

    const headerParams = ((op!.parameters ?? []) as Array<{
      name: string
      in: string
      required?: boolean
      schema?: unknown
    }>).filter((p) => p.in === 'header')
    const byName = Object.fromEntries(headerParams.map((p) => [p.name, p]))
    expect(byName[ORIGINAL_NAME_HEADER]).toMatchObject({
      in: 'header',
      required: true,
      schema: expectedOpenApiSchema(EvidenceUploadHeadersSchema.shape[ORIGINAL_NAME_HEADER]!, 'input'),
    })
    expect(byName[POINT_ID_HEADER]).toMatchObject({ in: 'header', required: false })
    expect(byName['x-scope-kind']).toMatchObject({ in: 'header', required: true })
    expect(byName['x-scope-id']).toMatchObject({ in: 'header', required: true })
    expect(byName['x-org-id']).toMatchObject({ in: 'header', required: true })
    const security = (op!.security ?? []) as Array<Record<string, unknown>>
    expect(security.some((item) => Object.keys(item).includes('bearer'))).toBe(true)
  })

  it('GET /evidence/:id 与 /content：路径参数 + JSON DTO 响应 + 二进制下载响应', () => {
    const detail = ctx.doc!.paths[openApiPath(EVIDENCE_ROUTES.detail)]?.get
    expect(detail).toBeDefined()
    const pathParams = ((detail!.parameters ?? []) as Array<{
      name: string
      in: string
      required?: boolean
      schema?: unknown
    }>).filter((p) => p.in === 'path')
    expect(pathParams).toEqual([
      expect.objectContaining({ name: 'id', in: 'path', required: true, schema: { type: 'string' } }),
    ])
    expect(jsonSchemaOf(detail!.responses?.['200'])).toMatchObject({ type: 'object' })
    expect(jsonSchemaOf(detail!.responses?.['404'])).toMatchObject({
      type: 'object',
      required: ['message'],
    })

    const content = ctx.doc!.paths[openApiPath(EVIDENCE_ROUTES.content)]?.get
    expect(content).toBeDefined()
    const download = content!.responses?.['200'] as {
      headers?: Record<string, { required?: boolean; schema?: unknown }>
      content?: Record<string, { schema?: unknown }>
    }
    expect(download.headers?.['content-disposition']).toMatchObject({
      required: true,
      schema: { type: 'string' },
    })
    expect(Object.keys(download.content ?? {})).toEqual([EVIDENCE_CONTENT_TYPE])
    expect(download.content?.[EVIDENCE_CONTENT_TYPE]?.schema).toEqual({
      type: 'string',
      format: 'binary',
    })
  })
})

describe('verifyOpenApiCompleteness（自动检查正反测试）', () => {
  it('正例：当前装配产出的 OpenAPI 通过完整性检查', () => {
    expect(verifyOpenApiCompleteness(ctx.doc!)).toEqual({ ok: true, errors: [] })
  })

  it('反例：遗漏契约端点时检出', () => {
    const doc = cloneDoc()
    delete doc.paths[ENFORCEMENT_POINT_ROUTES.base]
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes(`POST ${ENFORCEMENT_POINT_ROUTES.base}`))).toBe(true)
  })

  it('反例：有请求体端点丢失 requestBody 时检出', () => {
    const doc = cloneDoc()
    delete (doc.paths[ENFORCEMENT_POINT_ROUTES.base]!.post as OperationObject).requestBody
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('requestBody'))).toBe(true)
  })

  it('反例：查询参数遗漏时检出', () => {
    const doc = cloneDoc()
    const op = doc.paths[ENFORCEMENT_POINT_ROUTES.nearby]!.get as OperationObject
    op.parameters = (op.parameters ?? []).filter((p) => !('name' in p) || p.name !== 'radiusM')
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('radiusM'))).toBe(true)
  })

  it('反例：create 端点 201 响应 schema 丢失时检出', () => {
    const doc = cloneDoc()
    const op = doc.paths[ENFORCEMENT_POINT_ROUTES.base]!.post as OperationObject
    delete op.responses!['201']
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('201'))).toBe(true)
  })

  it('反例：无请求体端点意外携带 requestBody 时检出', () => {
    const doc = cloneDoc()
    const op = doc.paths[HEALTH_ROUTES.base]!.get as OperationObject
    op.requestBody = { content: { 'application/json': { schema: { type: 'object' } } } }
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('requestBody'))).toBe(true)
  })

  it('反例：OpenAPI 出现契约清单外未登记端点时检出', () => {
    const doc = cloneDoc()
    doc.paths['/undocumented'] = {
      delete: { responses: { '204': { description: 'ok' } } },
    }
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('DELETE /undocumented'))).toBe(true)
  })

  it('反例：证据上传 requestBody 媒体类型漂移/丢失时检出', () => {
    const doc = cloneDoc()
    const op = doc.paths[EVIDENCE_ROUTES.base]!.post as OperationObject
    op.requestBody = {
      required: true,
      content: { 'application/json': { schema: { type: 'string', format: 'binary' } } },
    }
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes(EVIDENCE_CONTENT_TYPE))).toBe(true)
  })

  it('反例：证据上传缺失 x-original-name header 参数时检出', () => {
    const doc = cloneDoc()
    const op = doc.paths[EVIDENCE_ROUTES.base]!.post as OperationObject
    op.parameters = (op.parameters ?? []).filter(
      (p) => !('name' in p) || p.name !== ORIGINAL_NAME_HEADER,
    )
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes(ORIGINAL_NAME_HEADER))).toBe(true)
  })

  it('反例：证据下载响应被标成 JSON 时检出', () => {
    const doc = cloneDoc()
    const op = doc.paths[openApiPath(EVIDENCE_ROUTES.content)]!.get as OperationObject
    op.responses!['200'] = {
      description: 'drift',
      content: { 'application/json': { schema: { type: 'string' } } },
    }
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('200') && e.includes(EVIDENCE_CONTENT_TYPE))).toBe(
      true,
    )
  })

  it('反例：证据详情路径参数丢失时检出', () => {
    const doc = cloneDoc()
    const op = doc.paths[openApiPath(EVIDENCE_ROUTES.detail)]!.get as OperationObject
    op.parameters = (op.parameters ?? []).filter((p) => !('in' in p) || p.in !== 'path')
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('路径参数 id'))).toBe(true)
  })

  it('反例：证据下载缺失 Content-Disposition 响应头契约时检出', () => {
    const doc = cloneDoc()
    const op = doc.paths[openApiPath(EVIDENCE_ROUTES.content)]!.get as OperationObject
    const response = op.responses!['200'] as { headers?: Record<string, unknown> }
    delete response.headers
    const result = verifyOpenApiCompleteness(doc)
    expect(result.ok).toBe(false)
    expect(result.errors.some((e) => e.includes('响应头 content-disposition'))).toBe(true)
  })
})

describe('create 类响应运行时 schema 校验（StandardSchemaSerializerInterceptor）', () => {
  let mode: 'valid' | 'bad-type' | 'extra-field' = 'valid'

  @Controller('/_test-create')
  class TestCreateController {
    @Post()
    @ApiContractResponse({
      status: 201,
      description: '测试 create 响应',
      schema: CreateEnforcementPointResultSchema,
    })
    create(): unknown {
      if (mode === 'valid') return { id: 42 }
      if (mode === 'bad-type') return { id: 'not-an-int' }
      return { id: 42, extra: 'unexpected' }
    }
  }

  @Module({ controllers: [TestCreateController] })
  class TestCreateModule {}

  let testApp: INestApplication
  let baseUrl: string

  beforeAll(async () => {
    testApp = await NestFactory.create(TestCreateModule, { logger: false })
    testApp.useGlobalInterceptors(new StandardSchemaSerializerInterceptor(testApp.get(Reflector)))
    await testApp.listen(0)
    baseUrl = await testApp.getUrl()
  })

  afterAll(async () => {
    await testApp.close()
  })

  it('正例：合法 {id} 响应经运行时 schema 校验后返回 201', async () => {
    mode = 'valid'
    const res = await fetch(`${baseUrl}/_test-create`, { method: 'POST' })
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({ id: 42 })
  })

  it('反例：违反 CreateEnforcementPointResultSchema 的响应（类型错/多余字段）在运行时被拦截', async () => {
    mode = 'bad-type'
    const badType = await fetch(`${baseUrl}/_test-create`, { method: 'POST' })
    expect(badType.status).toBe(500)

    mode = 'extra-field'
    const extraField = await fetch(`${baseUrl}/_test-create`, { method: 'POST' })
    expect(extraField.status).toBe(500)
  })
})
