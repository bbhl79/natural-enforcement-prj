// 会话与锁定（规格 §17、§18、§21）。查询凭当前管理会话；三项变更都要免问窗口。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { HttpErrorSchema } from './http-errors.js'

export const ADMIN_SESSION_ROUTES = {
  list: '/api/admin/sessions',
  unlock: '/api/admin/sessions/:userId/unlock',
  revoke: '/api/admin/sessions/:userId/revoke',
  unbind: '/api/admin/sessions/:userId/unbind',
} as const

export const AdminSessionUserParamsSchema = z
  .object({
    userId: z.string(),
  })
  .strict()

export const AdminLiveSessionSchema = z
  .object({
    portal: z.enum(['admin', 'business']),
    createdAt: z.string().datetime(),
    lastActivityAt: z.string().datetime(),
    absoluteExpiresAt: z.string().datetime(),
  })
  .strict()

export const AdminSessionRowSchema = z
  .object({
    loginName: z.string(),
    displayName: z.string(),
    lockedUntil: z.string().datetime().nullable(),
    sessions: z.array(AdminLiveSessionSchema),
  })
  .strict()

export const AdminSessionListSchema = z
  .object({
    people: z.array(AdminSessionRowSchema),
  })
  .strict()
export type AdminSessionList = z.infer<typeof AdminSessionListSchema>

export const AdminSessionChangedSchema = z.object({}).strict()
export type AdminSessionChanged = z.infer<typeof AdminSessionChangedSchema>

export const ADMIN_SESSION_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'get',
    path: ADMIN_SESSION_ROUTES.list,
    bearer: true,
    responses: {
      200: AdminSessionListSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_SESSION_ROUTES.unlock,
    bearer: true,
    pathParams: AdminSessionUserParamsSchema,
    responses: {
      200: AdminSessionChangedSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_SESSION_ROUTES.revoke,
    bearer: true,
    pathParams: AdminSessionUserParamsSchema,
    responses: {
      200: AdminSessionChangedSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_SESSION_ROUTES.unbind,
    bearer: true,
    pathParams: AdminSessionUserParamsSchema,
    responses: {
      200: AdminSessionChangedSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
]
