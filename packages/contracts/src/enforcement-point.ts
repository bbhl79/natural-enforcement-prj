// 执法点位：传输契约（POST 体 / 附近查询 query / 响应 DTO）
// zod-first（Spec-工程基座 §1）：schema 是唯一真相，类型经 z.infer 推断，
// 路由常量前后端共享；响应 schema 全覆盖（含 create 类 {id} 响应，§9）。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { ConflictErrorSchema, HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'
import { CATEGORIES, CLEARANCES } from './permissions.js'

export const ENFORCEMENT_POINT_ROUTES = {
  base: '/enforcement-points',
  nearby: '/enforcement-points/nearby',
  byId: '/enforcement-points/:id',
  mark: '/enforcement-points/:id/mark',
} as const

const latSchema = z.number().min(-90).max(90)
const lngSchema = z.number().min(-180).max(180)

// PostgreSQL text 不接受 NUL 字节（SQLSTATE 22021）：契约在入口即拒绝，
// 使「OpenAPI 声明的合法请求」与运行时行为一致（Schemathesis ST101 实测发现，
// 否则契约校验放行的名称会在 INSERT 阶段炸成未声明的 500）。
// 首尾空白同样入口即拒（#117 修复 DEF-0001 / 同根因收口 DEF-0002）：纯空白名无业务语义，
// 首尾空白填充名视觉同名但字节不同、绕过 name 唯一约束的字节级查重——与证据展示名
// validateOriginalName 的纯空白拒绝同一口径（系统内人读名称字段输入卫生一致）。
// 控制字符/双向控制符同样入口即拒（#134 修复 DEF-0003）：与 evidence.ts
// validateOriginalName 的 forbidden 集合一致（C0/C1、行/段分隔符、双向控制符），
// 避免污染台账可读性、日志检索与跨系统对账；NUL 已由该集合覆盖。
// 用 regex（而非 refine/trim-transform）以便约束进入派生的 JSON Schema / OpenAPI pattern
// （trim 类 transform 不可派生，契约声明与运行时行为会漂移）。
const nameSchema = z
  .string()
  .min(1)
  .max(200)
  // eslint-disable-next-line no-control-regex -- 显式排除 C0/C1 控制符：NUL 无法存入 PostgreSQL text，其余控制字符破坏人读名称；规则此处为有意为之
  .regex(/^(?!\s)[^\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]*(?<!\s)$/, {
    message: '名称不能包含控制字符或双向控制符，且首尾不得为空白字符',
  })

// 阶段 2 只有组织归属。专班要到阶段 3 才进入契约，这里写 taskforce 直接被拒绝。
export const PointScopeKindSchema = z.enum(['orgAffiliation'])
export type PointScopeKind = z.infer<typeof PointScopeKindSchema>

// 常规标记的范畴必须为空。受限和受控可以没有范畴，也可以有多个。
export const SecurityMarkSchema = z
  .object({
    clearance: z.enum(CLEARANCES),
    categories: z.array(z.enum(CATEGORIES)),
  })
  .strict()
  .refine((mark) => mark.clearance !== 'routine' || mark.categories.length === 0, {
    message: '常规标记的范畴必须为空',
    path: ['categories'],
  })
export type SecurityMark = z.infer<typeof SecurityMarkSchema>

export const CreateEnforcementPointSchema = z
  .object({
    name: nameSchema,
    lat: latSchema,
    lng: lngSchema,
    scopeKind: PointScopeKindSchema,
    scopeId: z.string().min(1),
    orgId: z.string().min(1),
    mark: SecurityMarkSchema.optional(),
  })
  .strict()
export type CreateEnforcementPointDto = z.infer<typeof CreateEnforcementPointSchema>

// create 类端点的响应契约（Spec §9：响应 schema 全覆盖，含 {id} 响应）
export const CreateEnforcementPointResultSchema = z
  .object({
    id: z.number().int(),
  })
  .strict()
export type CreateEnforcementPointResult = z.infer<typeof CreateEnforcementPointResultSchema>

// HTTP query 参数一律以字符串到达：coerce 到 number（原型 #11 实测事实）。
// 空串/纯空白不是数字字面量（Number('')===0 会静默落到原点）：由 API 侧
// ZodValidationPipe 在 coerce 前按本契约声明的数值字段拒绝（#135 修复 DEF-0004）。
export const NearbyQuerySchema = z
  .object({
    lat: z.coerce.number().min(-90).max(90),
    lng: z.coerce.number().min(-180).max(180),
    radiusM: z.coerce.number().int().min(1).max(100_000),
  })
  .strict()
export type NearbyQueryDto = z.infer<typeof NearbyQuerySchema>

/** 改标记不是通用修改。正文只带所用作用域和目标标记。 */
export const AssignMarkSchema = z
  .object({
    scopeKind: PointScopeKindSchema,
    scopeId: z.string().min(1),
    mark: SecurityMarkSchema,
  })
  .strict()
export type AssignMarkDto = z.infer<typeof AssignMarkSchema>

export const AssignMarkResultSchema = z
  .object({
    id: z.union([z.number().int(), z.string().min(1)]),
    mark: SecurityMarkSchema,
  })
  .strict()
export type AssignMarkResult = z.infer<typeof AssignMarkResultSchema>

export const EnforcementPointDtoSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  lat: z.number(),
  lng: z.number(),
  distanceM: z.number().nullable(),
  createdAt: z.string(),
  orgId: z.string().min(1),
  mark: SecurityMarkSchema,
  createdBy: z.string().min(1).nullable(),
})
export type EnforcementPointDto = z.infer<typeof EnforcementPointDtoSchema>

export const NearbyResultSchema = z.object({
  center: z.object({ lat: z.number(), lng: z.number() }),
  radiusM: z.number(),
  points: z.array(EnforcementPointDtoSchema),
})
export type NearbyResult = z.infer<typeof NearbyResultSchema>

// 健康检查：浏览器旅程消费的响应同样纳入契约全覆盖（Spec §9）
export const HEALTH_ROUTES = {
  base: '/health',
} as const

export const HealthResultSchema = z.object({
  status: z.string(),
  uptime: z.number(),
})
export type HealthResult = z.infer<typeof HealthResultSchema>

// 通用 HTTP 错误载荷与端点类型见 ./http-errors.js / ./api-contract.js（生成契约共用）。
// 本文件只保留执法点位自身的 schema 与端点清单，由 ./api-registry.js 汇总。

// 公开 API 端点契约总表（执法点位部分；zod 唯一事实源）
export const ENFORCEMENT_POINT_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'post',
    path: ENFORCEMENT_POINT_ROUTES.base,
    bearer: true,
    requestBody: CreateEnforcementPointSchema,
    responses: {
      201: CreateEnforcementPointResultSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      409: ConflictErrorSchema,
    },
  },
  {
    method: 'get',
    path: ENFORCEMENT_POINT_ROUTES.nearby,
    bearer: true,
    query: NearbyQuerySchema,
    responses: {
      200: NearbyResultSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'get',
    path: ENFORCEMENT_POINT_ROUTES.byId,
    bearer: true,
    pathParams: z.object({ id: z.string() }).strict(),
    responses: {
      200: EnforcementPointDtoSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ENFORCEMENT_POINT_ROUTES.mark,
    bearer: true,
    pathParams: z.object({ id: z.string() }).strict(),
    requestBody: AssignMarkSchema,
    responses: {
      200: AssignMarkResultSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
    },
  },
  {
    method: 'get',
    path: HEALTH_ROUTES.base,
    responses: {
      200: HealthResultSchema,
    },
  },
] as const
