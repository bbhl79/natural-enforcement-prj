// 审计查询与导出（规格 §20、§21）。查询和导出都要管理会话。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

export const ADMIN_AUDIT_ROUTES = {
  query: '/api/admin/audit',
  export: '/api/admin/audit/export',
} as const

export const AUDIT_PAGE_LIMIT = 100
export const AUDIT_EXPORT_LIMIT = 50_000
export const EXPORT_TOO_LARGE = 'EXPORT_TOO_LARGE'
export const AUDIT_EXPORT_CONTENT_TYPE = 'application/x-ndjson'

export const AuditExportBodySchema = z.string()
export const AuditExportMedia = {
  contentType: AUDIT_EXPORT_CONTENT_TYPE,
  schema: AuditExportBodySchema,
} as const

export const AuditQuerySchema = z
  .object({
    from: z.string().datetime(),
    to: z.string().datetime(),
    operator: z.string().min(1).optional(),
    target: z.string().min(1).optional(),
    eventType: z.string().min(1).optional(),
    success: z.enum(['true', 'false']).optional(),
  })
  .strict()
export type AuditQuery = z.infer<typeof AuditQuerySchema>

export const AuditSnapshotSchema = z.record(z.string(), z.unknown()).nullable()

export const AuditRecordViewSchema = z
  .object({
    occurredAt: z.string().datetime(),
    eventType: z.string(),
    success: z.boolean(),
    actorLogin: z.string().nullable(),
    actorDisplay: z.string().nullable(),
    targetLogin: z.string().nullable(),
    targetDisplay: z.string().nullable(),
    sourceNote: z.string().nullable(),
    beforeSnapshot: AuditSnapshotSchema,
    afterSnapshot: AuditSnapshotSchema,
  })
  .strict()
export type AuditRecordView = z.infer<typeof AuditRecordViewSchema>

export const AuditQueryResultSchema = z
  .object({
    records: z.array(AuditRecordViewSchema).max(AUDIT_PAGE_LIMIT),
  })
  .strict()
export type AuditQueryResult = z.infer<typeof AuditQueryResultSchema>

export const ADMIN_AUDIT_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'get',
    path: ADMIN_AUDIT_ROUTES.query,
    bearer: true,
    query: AuditQuerySchema,
    responses: {
      200: AuditQueryResultSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      503: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: ADMIN_AUDIT_ROUTES.export,
    bearer: true,
    requestBody: AuditQuerySchema,
    responses: {
      200: AuditExportMedia,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      503: HttpErrorSchema,
    },
  },
]
