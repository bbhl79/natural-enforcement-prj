// 打开免问窗口（规格 §17、§21）。只认管理会话，不另查权限点，不签发访问令牌。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

export const ADMIN_STEP_UP_ROUTES = {
  stepUp: '/api/admin/step-up',
} as const

export const StepUpRequestSchema = z
  .object({
    totp: z.string().regex(/^\d{6}$/),
  })
  .strict()
export type StepUpRequest = z.infer<typeof StepUpRequestSchema>

/** 到期时刻。失败响应不带这个字段。 */
export const StepUpOpenedSchema = z
  .object({
    stepUpExpiresAt: z.string().datetime(),
  })
  .strict()
export type StepUpOpened = z.infer<typeof StepUpOpenedSchema>

export const ADMIN_STEP_UP_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'post',
    path: ADMIN_STEP_UP_ROUTES.stepUp,
    bearer: true,
    requestBody: StepUpRequestSchema,
    responses: {
      200: StepUpOpenedSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
      429: HttpErrorSchema,
    },
  },
]
