// 自定义角色（规格 §10、§21、§22）。定义全局：一组权限点加一份主体许可。
// 标识创建后不能改。中文名、权限点和主体许可可以改。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'
import { CATEGORIES, CLEARANCES, PERMISSIONS } from './permissions.js'

export const ADMIN_ROLE_ROUTES = {
  base: '/api/admin/roles',
  one: '/api/admin/roles/:code',
  disable: '/api/admin/roles/:code/disable',
  enable: '/api/admin/roles/:code/enable',
} as const

const permissionIds = PERMISSIONS.map((item) => item.id) as [
  (typeof PERMISSIONS)[number]['id'],
  ...(typeof PERMISSIONS)[number]['id'][],
]

export const RoleCodeSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9-]*$/)

export const RoleDefinitionSchema = z
  .object({
    code: RoleCodeSchema,
    displayName: z.string().min(1).max(64),
    enabled: z.boolean(),
    permissions: z.array(z.enum(permissionIds)),
    clearance: z.enum(CLEARANCES),
    categories: z.array(z.enum(CATEGORIES)),
    preset: z.boolean(),
  })
  .strict()
export type RoleDefinition = z.infer<typeof RoleDefinitionSchema>

export const RoleListSchema = z
  .object({
    roles: z.array(RoleDefinitionSchema),
  })
  .strict()
export type RoleList = z.infer<typeof RoleListSchema>

export const CreateRoleRequestSchema = z
  .object({
    code: RoleCodeSchema,
    displayName: z.string().min(1).max(64),
    permissions: z.array(z.enum(permissionIds)).min(1),
    clearance: z.enum(CLEARANCES),
    categories: z.array(z.enum(CATEGORIES)),
  })
  .strict()
export type CreateRoleRequest = z.infer<typeof CreateRoleRequestSchema>

export const UpdateRoleRequestSchema = z
  .object({
    displayName: z.string().min(1).max(64),
    permissions: z.array(z.enum(permissionIds)).min(1),
    clearance: z.enum(CLEARANCES),
    categories: z.array(z.enum(CATEGORIES)),
  })
  .strict()
export type UpdateRoleRequest = z.infer<typeof UpdateRoleRequestSchema>

// 路径参数跟证据一样：Nest 从 `@Param('code') code: string` 推出 `{ type: 'string' }`。
// 标识格式在建立正文里校验，不写进路径参数，否则 OpenAPI 完整性对不上。
export const RoleCodeParamsSchema = z.object({ code: z.string() }).strict()

// 挡路关系（#152 规格 §17）：每条都指向一个可以精确解除的对象——哪一条归属、归属上的哪些角色授予、
// 哪一条专班的哪一条成员关系。界面上点「解除」就按这些标识发请求，不再靠显示名或登录名去猜。
export const AffiliationBlockerSchema = z
  .object({
    kind: z.literal('affiliation'),
    loginName: z.string(),
    organizationName: z.string(),
    /** 挡路的那条组织归属。 */
    affiliationId: z.string(),
    /** 这条归属在根组织上：解除时只解除 roleCodes 里的角色授予，归属本身留着。 */
    rootAffiliation: z.boolean(),
    /** 这条归属上挡住本次操作的角色授予。 */
    roleCodes: z.array(z.string()),
  })
  .strict()

export const TaskforceBlockerSchema = z
  .object({
    kind: z.literal('taskforce'),
    loginName: z.string(),
    taskforceId: z.string(),
    taskforceName: z.string(),
    /** 挡路的那条专班成员关系。 */
    membershipId: z.string(),
  })
  .strict()

export const RoleGrantBlockerSchema = z.discriminatedUnion('kind', [
  AffiliationBlockerSchema,
  TaskforceBlockerSchema,
])
export type RoleGrantBlocker = z.infer<typeof RoleGrantBlockerSchema>

export const RoleGrantBlockedSchema = HttpErrorSchema.extend({
  grants: z.array(RoleGrantBlockerSchema),
}).strict()
export type RoleGrantBlocked = z.infer<typeof RoleGrantBlockedSchema>

export const ADMIN_ROLE_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'get',
    path: ADMIN_ROLE_ROUTES.base,
    bearer: true,
    responses: {
      200: RoleListSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_ROLE_ROUTES.base,
    bearer: true,
    requestBody: CreateRoleRequestSchema,
    responses: {
      201: RoleDefinitionSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
  {
    method: 'patch',
    path: ADMIN_ROLE_ROUTES.one,
    bearer: true,
    pathParams: RoleCodeParamsSchema,
    requestBody: UpdateRoleRequestSchema,
    responses: {
      200: RoleDefinitionSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_ROLE_ROUTES.disable,
    bearer: true,
    pathParams: RoleCodeParamsSchema,
    responses: {
      200: RoleDefinitionSchema,
      400: HttpErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: RoleGrantBlockedSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_ROLE_ROUTES.enable,
    bearer: true,
    pathParams: RoleCodeParamsSchema,
    responses: {
      200: RoleDefinitionSchema,
      400: HttpErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
    },
  },
]
