// 登录、当前用户与登出的契约（规格 §2、§5、§6、§21）。
// 直接建立会话给出 accessToken；还要后续步骤时只给 stepToken 与 step。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'
import { CATEGORIES, CLEARANCES, DATA_SCOPES, PERMISSIONS } from './permissions.js'
import { PointScopeKindSchema } from './enforcement-point.js'

export const AUTH_ROUTES = {
  login: '/auth/login',
  loginPassword: '/auth/login/password',
  secondFactor: '/auth/login/second-factor',
  refresh: '/auth/refresh',
  me: '/auth/me',
  scopes: '/auth/scopes',
  logout: '/auth/logout',
  logoutAll: '/auth/logout-all',
  password: '/auth/password',
  recoveryCodesRegenerate: '/auth/recovery-codes/regenerate',
} as const

export const PortalSchema = z.enum(['business', 'admin'])
export type Portal = z.infer<typeof PortalSchema>

export const LoginStepSchema = z.enum(['changePassword', 'secondFactor', 'bindSecondFactor'])
export type LoginStep = z.infer<typeof LoginStepSchema>

export const LoginRequestSchema = z
  .object({
    loginName: z.string().min(1).max(128),
    password: z.string().min(1).max(128),
    portal: PortalSchema,
  })
  .strict()
export type LoginRequest = z.infer<typeof LoginRequestSchema>

export const SessionEstablishedSchema = z
  .object({
    accessToken: z.string().min(1),
  })
  .strict()
export type SessionEstablished = z.infer<typeof SessionEstablishedSchema>

const PendingStepSchema = z
  .object({
    stepToken: z.string().min(1),
    step: z.enum(['changePassword', 'secondFactor']),
  })
  .strict()

/** 尚未绑定但策略要求。临时种子只在这次响应里，校验通过才写入用户。 */
export const BindSecondFactorRequiredSchema = z
  .object({
    stepToken: z.string().min(1),
    step: z.literal('bindSecondFactor'),
    otpauthUri: z.string().min(1),
    secret: z.string().min(1),
  })
  .strict()
export type BindSecondFactorRequired = z.infer<typeof BindSecondFactorRequiredSchema>

export const LoginStepRequiredSchema = z.union([PendingStepSchema, BindSecondFactorRequiredSchema])
export type LoginStepRequired = z.infer<typeof LoginStepRequiredSchema>

/** 绑定刚刚完成：会话之外，当次给出 10 枚恢复码明文。 */
export const BoundSessionSchema = z
  .object({
    accessToken: z.string().min(1),
    recoveryCodes: z.array(z.string().min(1)).length(10),
  })
  .strict()
export type BoundSession = z.infer<typeof BoundSessionSchema>

export const LoginResultSchema = z.union([
  SessionEstablishedSchema,
  BoundSessionSchema,
  LoginStepRequiredSchema,
])
export type LoginResult = z.infer<typeof LoginResultSchema>

/** 强制改密。身份在步骤凭证里，不在访问令牌里。 */
export const ChangePasswordRequestSchema = z
  .object({
    stepToken: z.string().min(1),
    password: z.string().min(1).max(128),
  })
  .strict()
export type ChangePasswordRequest = z.infer<typeof ChangePasswordRequestSchema>

/** 自愿改密走已有会话。当前口令和新口令都在正文里。 */
export const VoluntaryPasswordRequestSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    password: z.string().min(1).max(128),
  })
  .strict()
export type VoluntaryPasswordRequest = z.infer<typeof VoluntaryPasswordRequestSchema>

export const PasswordChangedSchema = z.object({}).strict()
export type PasswordChanged = z.infer<typeof PasswordChangedSchema>

/** 重新生成只认当前动态口令。恢复码不能换出一组新码。 */
export const RegenerateRecoveryCodesRequestSchema = z
  .object({
    totp: z.string().regex(/^\d{6}$/),
  })
  .strict()
export type RegenerateRecoveryCodesRequest = z.infer<typeof RegenerateRecoveryCodesRequestSchema>

export const RecoveryCodesIssuedSchema = z
  .object({
    recoveryCodes: z.array(z.string().min(1)).length(10),
  })
  .strict()
export type RecoveryCodesIssued = z.infer<typeof RecoveryCodesIssuedSchema>

/** 一次提交只带动态口令或一枚恢复码。恢复码不代替登录口令。 */
export const SecondFactorRequestSchema = z.union([
  z
    .object({
      stepToken: z.string().min(1),
      totp: z.string().regex(/^\d{6}$/),
    })
    .strict(),
  z
    .object({
      stepToken: z.string().min(1),
      recoveryCode: z.string().min(1).max(128),
    })
    .strict(),
])
export type SecondFactorRequest = z.infer<typeof SecondFactorRequestSchema>

const permissionIds = PERMISSIONS.map((item) => item.id) as [
  (typeof PERMISSIONS)[number]['id'],
  ...(typeof PERMISSIONS)[number]['id'][],
]

export const CurrentUserSchema = z
  .object({
    loginName: z.string(),
    displayName: z.string(),
    portal: PortalSchema,
    mfaBound: z.boolean(),
    /** 免问窗口的到期时刻。窗口关着，或这条会话不是管理会话时，为 null。 */
    stepUpExpiresAt: z.string().datetime().nullable(),
    /** 这个用户在当前端上仍有效的权限点。另一端的权限点不在这里。 */
    permissions: z.array(z.enum(permissionIds)),
  })
  .strict()
export type CurrentUser = z.infer<typeof CurrentUserSchema>

export const ScopeRoleSchema = z
  .object({
    id: z.string().min(1),
    code: z.string().min(1),
    permissions: z.array(z.enum(permissionIds)),
    clearance: z.enum(CLEARANCES),
    categories: z.array(z.enum(CATEGORIES)),
  })
  .strict()
export type ScopeRole = z.infer<typeof ScopeRoleSchema>

export const ScopeOrgSchema = z
  .object({
    orgId: z.string().min(1),
    displayName: z.string(),
  })
  .strict()
export type ScopeOrg = z.infer<typeof ScopeOrgSchema>

export const CallerScopeSchema = z
  .object({
    scopeKind: PointScopeKindSchema,
    scopeId: z.string().min(1),
    /** 专班不套用四档数据范围，这里为 null。组织归属仍是四档之一。 */
    dataScope: z.enum(DATA_SCOPES).nullable(),
    roles: z.array(ScopeRoleSchema),
    orgs: z.array(ScopeOrgSchema),
  })
  .strict()
export type CallerScope = z.infer<typeof CallerScopeSchema>

export const CallerScopesSchema = z
  .object({
    scopes: z.array(CallerScopeSchema),
  })
  .strict()
export type CallerScopes = z.infer<typeof CallerScopesSchema>

export const LogoutRequestSchema = z
  .object({
    portal: PortalSchema,
  })
  .strict()
export type LogoutRequest = z.infer<typeof LogoutRequestSchema>

/** 刷新只声明期望的端。身份在刷新 Cookie 里，不在访问令牌里。 */
export const RefreshRequestSchema = LogoutRequestSchema
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>

export const RefreshResultSchema = SessionEstablishedSchema
export type RefreshResult = z.infer<typeof RefreshResultSchema>

export const LogoutResultSchema = z.object({}).strict()
export type LogoutResult = z.infer<typeof LogoutResultSchema>

export const LogoutAllResultSchema = LogoutResultSchema
export type LogoutAllResult = z.infer<typeof LogoutAllResultSchema>

export const AUTH_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'post',
    path: AUTH_ROUTES.login,
    requestBody: LoginRequestSchema,
    responses: {
      200: LoginResultSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      429: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: AUTH_ROUTES.loginPassword,
    requestBody: ChangePasswordRequestSchema,
    responses: {
      200: LoginResultSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: AUTH_ROUTES.secondFactor,
    requestBody: SecondFactorRequestSchema,
    responses: {
      200: LoginResultSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      429: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: AUTH_ROUTES.refresh,
    requestBody: RefreshRequestSchema,
    responses: {
      200: RefreshResultSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
    },
  },
  {
    method: 'get',
    path: AUTH_ROUTES.me,
    bearer: true,
    responses: {
      200: CurrentUserSchema,
      401: HttpErrorSchema,
    },
  },
  {
    method: 'get',
    path: AUTH_ROUTES.scopes,
    bearer: true,
    responses: {
      200: CallerScopesSchema,
      401: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: AUTH_ROUTES.logout,
    bearer: true,
    requestBody: LogoutRequestSchema,
    responses: {
      200: LogoutResultSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: AUTH_ROUTES.logoutAll,
    bearer: true,
    responses: {
      200: LogoutAllResultSchema,
      401: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: AUTH_ROUTES.password,
    bearer: true,
    requestBody: VoluntaryPasswordRequestSchema,
    responses: {
      200: PasswordChangedSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      429: HttpErrorSchema,
    },
  },
  {
    method: 'post',
    path: AUTH_ROUTES.recoveryCodesRegenerate,
    bearer: true,
    requestBody: RegenerateRecoveryCodesRequestSchema,
    responses: {
      200: RecoveryCodesIssuedSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      429: HttpErrorSchema,
    },
  },
]
