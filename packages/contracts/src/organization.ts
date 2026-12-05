// 组织管理（规格 §12、§21）。树只增加节点：建立、改显示名、停用、重新启用。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { ConflictErrorSchema, HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

export const ORGANIZATION_ROUTES = {
  base: '/api/admin/orgs',
  byId: '/api/admin/orgs/:id',
  disable: '/api/admin/orgs/:id/disable',
  enable: '/api/admin/orgs/:id/enable',
} as const

// 与点位名称同一套入口清洗：拒绝控制字符和首尾空白，不改写后入库。
const displayNameSchema = z
  .string()
  .min(1)
  .max(200)
  // eslint-disable-next-line no-control-regex -- 与点位名称同一 forbidden 集合：C0/C1、行段分隔符、双向控制符
  .regex(/^(?!\s)[^\u0000-\u001F\u007F-\u009F  ‪-‮⁦-⁩]*(?<!\s)$/, {
    message: '显示名不能包含控制字符或双向控制符，且首尾不得为空白字符',
  })

export const OrganizationNodeSchema = z
  .object({
    id: z.string().min(1),
    displayName: z.string(),
    parentId: z.string().min(1).nullable(),
    enabled: z.boolean(),
    isRoot: z.boolean(),
    /** 启用时为空。停用时是自身，或只因上级级联。 */
    disabledReason: z.enum(['self', 'cascade']).nullable(),
  })
  .strict()
export type OrganizationNode = z.infer<typeof OrganizationNodeSchema>

export const OrganizationListSchema = z
  .object({
    organizations: z.array(OrganizationNodeSchema),
  })
  .strict()
export type OrganizationList = z.infer<typeof OrganizationListSchema>

export const CreateOrganizationSchema = z
  .object({
    displayName: displayNameSchema,
    parentId: z.string().min(1),
  })
  .strict()
export type CreateOrganizationDto = z.infer<typeof CreateOrganizationSchema>

export const RenameOrganizationSchema = z
  .object({
    displayName: displayNameSchema,
  })
  .strict()
export type RenameOrganizationDto = z.infer<typeof RenameOrganizationSchema>

export const ORGANIZATION_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'get',
    path: ORGANIZATION_ROUTES.base,
    bearer: true,
    responses: {
      200: OrganizationListSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ORGANIZATION_ROUTES.base,
    bearer: true,
    requestBody: CreateOrganizationSchema,
    responses: {
      201: OrganizationNodeSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      409: ConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: ORGANIZATION_ROUTES.byId,
    bearer: true,
    requestBody: RenameOrganizationSchema,
    pathParams: z.object({ id: z.string().min(1) }).strict(),
    responses: {
      200: OrganizationNodeSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
      409: ConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: ORGANIZATION_ROUTES.disable,
    bearer: true,
    pathParams: z.object({ id: z.string().min(1) }).strict(),
    responses: {
      200: OrganizationListSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ORGANIZATION_ROUTES.enable,
    bearer: true,
    pathParams: z.object({ id: z.string().min(1) }).strict(),
    responses: {
      200: OrganizationListSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      404: HttpErrorSchema,
    },
  },
]
