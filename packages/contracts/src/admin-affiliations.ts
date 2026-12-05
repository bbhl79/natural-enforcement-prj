// 组织归属与角色授权（规格 §12、§16、§17、§21、§22）。
// 同一用户在同一组织上最多一条归属。数据范围记在归属上，该归属上的多个角色共用。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'
import { DATA_SCOPES } from './permissions.js'
import { RoleGrantBlockedSchema } from './admin-roles.js'

export const ADMIN_AFFILIATION_ROUTES = {
  list: '/api/admin/affiliations',
  create: '/api/admin/affiliations',
  remove: '/api/admin/affiliations/:id',
  scope: '/api/admin/affiliations/:id/scope',
  grant: '/api/admin/affiliations/:id/grants',
  grantUser: '/api/admin/affiliations/grants',
  revoke: '/api/admin/affiliations/:id/grants/:roleCode',
} as const

export const AffiliationRoleSchema = z
  .object({
    code: z.string(),
    preset: z.boolean(),
  })
  .strict()
export type AffiliationRole = z.infer<typeof AffiliationRoleSchema>

export const AffiliationSchema = z
  .object({
    id: z.string().uuid(),
    userId: z.string().uuid(),
    organizationId: z.string().uuid(),
    dataScope: z.enum(DATA_SCOPES),
    roles: z.array(AffiliationRoleSchema),
  })
  .strict()
export type Affiliation = z.infer<typeof AffiliationSchema>

export const AffiliationListSchema = z
  .object({
    affiliations: z.array(AffiliationSchema),
  })
  .strict()
export type AffiliationList = z.infer<typeof AffiliationListSchema>

export const CreateAffiliationRequestSchema = z
  .object({
    userId: z.string().uuid(),
    organizationId: z.string().uuid(),
    dataScope: z.enum(DATA_SCOPES),
    roleCodes: z.array(z.string().min(1)).max(32),
  })
  .strict()
export type CreateAffiliationRequest = z.infer<typeof CreateAffiliationRequestSchema>

export const SetAffiliationScopeRequestSchema = z
  .object({
    dataScope: z.enum(DATA_SCOPES),
  })
  .strict()
export type SetAffiliationScopeRequest = z.infer<typeof SetAffiliationScopeRequestSchema>

export const GrantAffiliationRoleRequestSchema = z
  .object({
    roleCode: z.string().min(1),
  })
  .strict()
export type GrantAffiliationRoleRequest = z.infer<typeof GrantAffiliationRoleRequestSchema>

/** 没有归属时用这条授予三员。同一事务建立根归属，数据范围锁死为全部。 */
export const GrantUserRoleRequestSchema = z
  .object({
    userId: z.string().uuid(),
    roleCode: z.string().min(1),
  })
  .strict()
export type GrantUserRoleRequest = z.infer<typeof GrantUserRoleRequestSchema>

/** 路径参数跟角色一样：Nest 从 `@Param` 推出字符串。格式不写进路径参数，否则 OpenAPI 完整性对不上。 */
export const AffiliationIdParamsSchema = z.object({ id: z.string() }).strict()
export const AffiliationGrantParamsSchema = z
  .object({ id: z.string(), roleCode: z.string() })
  .strict()

export const AffiliationRemovedSchema = z
  .object({
    id: z.string().uuid(),
    removed: z.literal(true),
  })
  .strict()
export type AffiliationRemoved = z.infer<typeof AffiliationRemovedSchema>

export const ADMIN_AFFILIATION_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'get',
    path: ADMIN_AFFILIATION_ROUTES.list,
    bearer: true,
    query: z.object({ userId: z.string() }).strict(),
    responses: {
      200: AffiliationListSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_AFFILIATION_ROUTES.create,
    bearer: true,
    requestBody: CreateAffiliationRequestSchema,
    responses: {
      201: AffiliationSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
  {
    method: 'delete',
    path: ADMIN_AFFILIATION_ROUTES.remove,
    bearer: true,
    pathParams: AffiliationIdParamsSchema,
    responses: {
      200: AffiliationRemovedSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_AFFILIATION_ROUTES.scope,
    bearer: true,
    pathParams: AffiliationIdParamsSchema,
    requestBody: SetAffiliationScopeRequestSchema,
    responses: {
      200: AffiliationSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_AFFILIATION_ROUTES.grantUser,
    bearer: true,
    requestBody: GrantUserRoleRequestSchema,
    responses: {
      200: AffiliationSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: RoleGrantBlockedSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_AFFILIATION_ROUTES.grant,
    bearer: true,
    pathParams: AffiliationIdParamsSchema,
    requestBody: GrantAffiliationRoleRequestSchema,
    responses: {
      200: AffiliationSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: RoleGrantBlockedSchema,
    },
  },
  {
    method: 'delete',
    path: ADMIN_AFFILIATION_ROUTES.revoke,
    bearer: true,
    pathParams: AffiliationGrantParamsSchema,
    responses: {
      200: AffiliationSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
]
