// 用户管理（规格 §12、§17、§21、§22）。只接受管理会话。
// 停用、重新启用、重置口令还要免问窗口。响应不含口令、动态口令种子和恢复码。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

export const ADMIN_USER_ROUTES = {
  list: '/api/admin/users',
  create: '/api/admin/users',
  rename: '/api/admin/users/:id/rename',
  disable: '/api/admin/users/:id/disable',
  enable: '/api/admin/users/:id/enable',
  resetPassword: '/api/admin/users/:id/reset-password',
} as const

const displayNameSchema = z
  .string()
  .min(1)
  .max(200)
  // eslint-disable-next-line no-control-regex -- 与点位名称同一套入口清洗：控制字符和首尾空白不进显示名
  .regex(/^(?!\s)[^\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069]*(?<!\s)$/, {
    message: '名称不能包含控制字符或双向控制符，且首尾不得为空白字符',
  })

export const RenameAdminUserSchema = z
  .object({
    displayName: displayNameSchema,
  })
  .strict()
export type RenameAdminUser = z.infer<typeof RenameAdminUserSchema>

/** 改显示名成功。登录名仍是建立时的那一个。 */
export const AdminUserRenamedSchema = z
  .object({
    id: z.string().uuid(),
    loginName: z.string(),
    displayName: z.string(),
  })
  .strict()
export type AdminUserRenamed = z.infer<typeof AdminUserRenamedSchema>

export const AdminUserEnabledSchema = z
  .object({
    id: z.string().uuid(),
    enabled: z.literal(true),
  })
  .strict()
export type AdminUserEnabled = z.infer<typeof AdminUserEnabledSchema>

export const PRESET_ADMIN_ROLES = ['sysadmin', 'secadmin', 'auditadmin'] as const

/** 只读一行。没有口令哈希、动态口令种子和恢复码。 */
export const AdminUserRowSchema = z
  .object({
    id: z.string().uuid(),
    loginName: z.string(),
    displayName: z.string(),
    enabled: z.boolean(),
    presetAdminRole: z.enum(PRESET_ADMIN_ROLES).nullable(),
  })
  .strict()
export type AdminUserRow = z.infer<typeof AdminUserRowSchema>

export const AdminUserListSchema = z
  .object({
    users: z.array(AdminUserRowSchema),
  })
  .strict()
export type AdminUserList = z.infer<typeof AdminUserListSchema>

export const ResetAdminPasswordSchema = z
  .object({
    password: z.string().min(1).max(128),
  })
  .strict()
export type ResetAdminPassword = z.infer<typeof ResetAdminPasswordSchema>

/** 重置成功不回显口令。 */
export const AdminPasswordResetSchema = z
  .object({
    id: z.string().uuid(),
    mustChangePassword: z.literal(true),
  })
  .strict()
export type AdminPasswordReset = z.infer<typeof AdminPasswordResetSchema>

/** 登录名由操作者当场填写。格式、保留名和唯一性由服务端按第 17 节再查。 */
export const CreateAdminUserSchema = z
  .object({
    loginName: z.string().min(1).max(128),
    displayName: displayNameSchema,
    password: z.string().min(1).max(128),
  })
  .strict()
export type CreateAdminUser = z.infer<typeof CreateAdminUserSchema>

/** 新建成功不回显口令，也不带角色。 */
export const AdminUserCreatedSchema = z
  .object({
    id: z.string().uuid(),
    loginName: z.string(),
    displayName: z.string(),
    enabled: z.literal(true),
  })
  .strict()
export type AdminUserCreated = z.infer<typeof AdminUserCreatedSchema>

/** 路径参数与证据详情同一写法：Nest 从 `:id` 派生的 OpenAPI 就是字符串。 */
export const AdminUserIdParamsSchema = z
  .object({
    id: z.string(),
  })
  .strict()
export type AdminUserIdParams = z.infer<typeof AdminUserIdParamsSchema>

/** 停用成功不回显口令。用户仍是原来那一个。 */
export const AdminUserDisabledSchema = z
  .object({
    id: z.string().uuid(),
    enabled: z.literal(false),
  })
  .strict()
export type AdminUserDisabled = z.infer<typeof AdminUserDisabledSchema>

export const ADMIN_USER_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'get',
    path: ADMIN_USER_ROUTES.list,
    bearer: true,
    responses: {
      200: AdminUserListSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_USER_ROUTES.create,
    bearer: true,
    requestBody: CreateAdminUserSchema,
    responses: {
      201: AdminUserCreatedSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      409: HttpErrorSchema,
      422: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_USER_ROUTES.rename,
    bearer: true,
    pathParams: AdminUserIdParamsSchema,
    requestBody: RenameAdminUserSchema,
    responses: {
      200: AdminUserRenamedSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_USER_ROUTES.enable,
    bearer: true,
    pathParams: AdminUserIdParamsSchema,
    responses: {
      200: AdminUserEnabledSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_USER_ROUTES.resetPassword,
    bearer: true,
    pathParams: AdminUserIdParamsSchema,
    requestBody: ResetAdminPasswordSchema,
    responses: {
      200: AdminPasswordResetSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      422: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_USER_ROUTES.disable,
    bearer: true,
    pathParams: AdminUserIdParamsSchema,
    responses: {
      200: AdminUserDisabledSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
]
