// 专班（规格 §13、§17、§21、§22）。不在组织树上，也不能被选成所属组织。
// 状态只有进行中和已归档。触达名单只覆盖被点名的组织本身。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

export const ADMIN_TASKFORCE_ROUTES = {
  list: '/api/admin/taskforces',
  create: '/api/admin/taskforces',
  organizations: '/api/admin/taskforces/:id/organizations',
  members: '/api/admin/taskforces/:id/members',
  member: '/api/admin/taskforces/:id/members/:membershipId',
  grant: '/api/admin/taskforces/:id/members/:membershipId/grants',
  revoke: '/api/admin/taskforces/:id/members/:membershipId/grants/:roleCode',
  archive: '/api/admin/taskforces/:id/archive',
} as const

export const TaskforceOrganizationSchema = z
  .object({
    organizationId: z.string().uuid(),
    displayName: z.string(),
    lead: z.boolean(),
    enabled: z.boolean(),
  })
  .strict()
export type TaskforceOrganization = z.infer<typeof TaskforceOrganizationSchema>

export const TaskforceRoleSchema = z
  .object({
    code: z.string(),
  })
  .strict()

export const TaskforceMemberSchema = z
  .object({
    id: z.string().uuid(),
    userId: z.string().uuid(),
    loginName: z.string(),
    displayName: z.string(),
    roles: z.array(TaskforceRoleSchema),
  })
  .strict()
export type TaskforceMember = z.infer<typeof TaskforceMemberSchema>

export const TaskforceSchema = z
  .object({
    id: z.string().uuid(),
    displayName: z.string(),
    status: z.enum(['active', 'archived']),
    organizations: z.array(TaskforceOrganizationSchema),
    members: z.array(TaskforceMemberSchema),
  })
  .strict()
export type Taskforce = z.infer<typeof TaskforceSchema>

export const TaskforceListSchema = z
  .object({
    taskforces: z.array(TaskforceSchema),
  })
  .strict()
export type TaskforceList = z.infer<typeof TaskforceListSchema>

export const CreateTaskforceRequestSchema = z
  .object({
    displayName: z.string().min(1).max(200),
    leadOrganizationId: z.string().uuid(),
    cooperatingOrganizationIds: z.array(z.string().uuid()).max(64),
  })
  .strict()
export type CreateTaskforceRequest = z.infer<typeof CreateTaskforceRequestSchema>

export const SetTaskforceOrganizationsRequestSchema = CreateTaskforceRequestSchema.omit({
  displayName: true,
}).strict()
export type SetTaskforceOrganizationsRequest = z.infer<typeof SetTaskforceOrganizationsRequestSchema>

export const AddTaskforceMemberRequestSchema = z
  .object({
    userId: z.string().uuid(),
  })
  .strict()
export type AddTaskforceMemberRequest = z.infer<typeof AddTaskforceMemberRequestSchema>

export const GrantTaskforceRoleRequestSchema = z
  .object({
    roleCode: z.string().min(1),
  })
  .strict()
export type GrantTaskforceRoleRequest = z.infer<typeof GrantTaskforceRoleRequestSchema>

/** 路径参数跟归属一样：Nest 从 `@Param` 推出字符串。格式不写进路径参数。 */
export const TaskforceIdParamsSchema = z.object({ id: z.string() }).strict()
export const TaskforceMemberParamsSchema = z
  .object({ id: z.string(), membershipId: z.string() })
  .strict()
export const TaskforceGrantParamsSchema = z
  .object({ id: z.string(), membershipId: z.string(), roleCode: z.string() })
  .strict()

export const TaskforceMemberRemovedSchema = z
  .object({
    id: z.string().uuid(),
    removed: z.literal(true),
  })
  .strict()

export const ADMIN_TASKFORCE_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'get',
    path: ADMIN_TASKFORCE_ROUTES.list,
    bearer: true,
    responses: {
      200: TaskforceListSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_TASKFORCE_ROUTES.create,
    bearer: true,
    requestBody: CreateTaskforceRequestSchema,
    responses: {
      201: TaskforceSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_TASKFORCE_ROUTES.organizations,
    bearer: true,
    pathParams: TaskforceIdParamsSchema,
    requestBody: SetTaskforceOrganizationsRequestSchema,
    responses: {
      200: TaskforceSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_TASKFORCE_ROUTES.members,
    bearer: true,
    pathParams: TaskforceIdParamsSchema,
    requestBody: AddTaskforceMemberRequestSchema,
    responses: {
      201: TaskforceMemberSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
  {
    method: 'delete',
    path: ADMIN_TASKFORCE_ROUTES.member,
    bearer: true,
    pathParams: TaskforceMemberParamsSchema,
    responses: {
      200: TaskforceMemberRemovedSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_TASKFORCE_ROUTES.grant,
    bearer: true,
    pathParams: TaskforceMemberParamsSchema,
    requestBody: GrantTaskforceRoleRequestSchema,
    responses: {
      200: TaskforceMemberSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
  {
    method: 'delete',
    path: ADMIN_TASKFORCE_ROUTES.revoke,
    bearer: true,
    pathParams: TaskforceGrantParamsSchema,
    responses: {
      200: TaskforceMemberSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_TASKFORCE_ROUTES.archive,
    bearer: true,
    pathParams: TaskforceIdParamsSchema,
    responses: {
      200: TaskforceSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: HttpErrorSchema,
    },
  },
]
