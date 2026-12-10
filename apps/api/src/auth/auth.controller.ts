import { BadRequestException, Body, Controller, Get, Headers, HttpCode, Post, Req, Res } from '@nestjs/common'
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger'
import {
  ADMIN_STEP_UP_ROUTES,
  AUTH_ROUTES,
  CallerScopesSchema,
  CurrentUserSchema,
  HttpErrorSchema,
  StepUpOpenedSchema,
  StepUpRequestSchema,
  ChangePasswordRequestSchema,
  LoginRequestSchema,
  LoginResultSchema,
  LogoutAllResultSchema,
  PasswordChangedSchema,
  LogoutRequestSchema,
  LogoutResultSchema,
  RecoveryCodesIssuedSchema,
  RefreshRequestSchema,
  RefreshResultSchema,
  RegenerateRecoveryCodesRequestSchema,
  SecondFactorRequestSchema,
  ValidationErrorSchema,
  VoluntaryPasswordRequestSchema,
  type CallerScopes,
  type ChangePasswordRequest,
  type CurrentUser,
  type LoginRequest,
  type LoginResult,
  type LogoutAllResult,
  type LogoutRequest,
  type LogoutResult,
  type PasswordChanged,
  type RecoveryCodesIssued,
  type RefreshRequest,
  type RefreshResult,
  type RegenerateRecoveryCodesRequest,
  type SecondFactorRequest,
  type StepUpOpened,
  type StepUpRequest,
  type VoluntaryPasswordRequest,
} from '@ne/contracts'
import { ApiContractResponse } from '../common/api-contract.decorator.js'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie, type RefreshCookieResponse } from './refresh-cookie.js'
import { LoginService, PasswordRejected } from './login.service.js'
import { SessionService } from './session.service.js'

const zodPipe = new ZodValidationPipe()

interface ZoneRequest {
  socket?: { remoteAddress?: string }
  headers: { 'x-network-zone'?: string | string[]; 'x-forwarded-for'?: string | string[] }
}

function clientZone(req: ZoneRequest): { peer?: string; header?: string; forwardedFor?: string } {
  return {
    peer: req.socket?.remoteAddress,
    header: headerValue(req.headers['x-network-zone']),
    forwardedFor: headerValue(req.headers['x-forwarded-for']),
  }
}

function headerValue(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value
  const trimmed = first?.trim()
  return trimmed ? trimmed : undefined
}

@ApiTags('auth')
@Controller()
export class AuthController {
  constructor(
    private readonly loginService: LoginService,
    private readonly sessions: SessionService,
  ) {}

  @Post(AUTH_ROUTES.login)
  @HttpCode(200)
  @ApiContractResponse({
    status: 200,
    description: '口令通过后建立会话，或给出下一步骤凭证',
    schema: LoginResultSchema,
  })
  @ApiBadRequestResponse({
    description: '请求体契约校验失败',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({
    description: '登录失败',
    standardSchema: HttpErrorSchema,
  })
  @ApiTooManyRequestsResponse({ description: '同一地址的鉴别退避', standardSchema: HttpErrorSchema })
  async login(
    @Body({ schema: LoginRequestSchema, pipes: [zodPipe] }) body: LoginRequest,
    @Req() req: ZoneRequest,
    @Res({ passthrough: true }) res: RefreshCookieResponse,
  ): Promise<LoginResult> {
    const outcome = await this.loginService.login(body, clientZone(req))
    if (outcome.refresh) setRefreshCookie(res, outcome.refresh)
    return outcome.body
  }

  @Post(AUTH_ROUTES.loginPassword)
  @HttpCode(200)
  @ApiContractResponse({
    status: 200,
    description: '改密成功的当次建立会话',
    schema: LoginResultSchema,
  })
  @ApiBadRequestResponse({
    description: '请求体契约校验失败',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({
    description: '改密凭证无效或新口令未通过',
    standardSchema: HttpErrorSchema,
  })
  async changePassword(
    @Body({ schema: ChangePasswordRequestSchema, pipes: [zodPipe] }) body: ChangePasswordRequest,
    @Req() req: ZoneRequest,
    @Res({ passthrough: true }) res: RefreshCookieResponse,
  ): Promise<LoginResult> {
    const outcome = await this.loginService.submitPassword(body, clientZone(req))
    if (outcome.refresh) setRefreshCookie(res, outcome.refresh)
    return outcome.body
  }

  @Post(AUTH_ROUTES.secondFactor)
  @HttpCode(200)
  @ApiContractResponse({
    status: 200,
    description: '动态口令通过后建立会话，或给出下一步骤凭证',
    schema: LoginResultSchema,
  })
  @ApiBadRequestResponse({
    description: '请求体契约校验失败',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({
    description: '动态口令未通过',
    standardSchema: HttpErrorSchema,
  })
  @ApiTooManyRequestsResponse({ description: '同一地址的鉴别退避', standardSchema: HttpErrorSchema })
  async secondFactor(
    @Body({ schema: SecondFactorRequestSchema, pipes: [zodPipe] }) body: SecondFactorRequest,
    @Req() req: ZoneRequest,
    @Res({ passthrough: true }) res: RefreshCookieResponse,
  ): Promise<LoginResult> {
    const outcome = await this.loginService.submitSecondFactor(body, clientZone(req))
    if (outcome.refresh) setRefreshCookie(res, outcome.refresh)
    return outcome.body
  }

  @Post(AUTH_ROUTES.refresh)
  @HttpCode(200)
  @ApiContractResponse({
    status: 200,
    description: '用刷新 Cookie 换一枚新的访问令牌，并旋转刷新令牌',
    schema: RefreshResultSchema,
  })
  @ApiBadRequestResponse({
    description: '请求体契约校验失败',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({
    description: '刷新 Cookie 无效，或声明的端与会话不符',
    standardSchema: HttpErrorSchema,
  })
  async refresh(
    @Headers('cookie') cookie: string | undefined,
    @Body({ schema: RefreshRequestSchema, pipes: [zodPipe] }) body: RefreshRequest,
    @Res({ passthrough: true }) res: RefreshCookieResponse,
  ): Promise<RefreshResult> {
    const outcome = await this.sessions.refresh(readRefreshCookie(cookie), body.portal)
    setRefreshCookie(res, outcome.refresh)
    return { accessToken: outcome.accessToken }
  }

  @Get(AUTH_ROUTES.me)
  @ApiBearerAuth('bearer')
  @ApiContractResponse({
    status: 200,
    description: '当前会话的用户',
    schema: CurrentUserSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  me(@Headers('authorization') authorization?: string): Promise<CurrentUser> {
    return this.sessions.currentUser(authorization)
  }

  @Get(AUTH_ROUTES.scopes)
  @ApiBearerAuth('bearer')
  @ApiContractResponse({
    status: 200,
    description: '当前用户自己的作用域',
    schema: CallerScopesSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  scopes(@Headers('authorization') authorization?: string): Promise<CallerScopes> {
    return this.sessions.scopes(authorization)
  }

  @Post(AUTH_ROUTES.logout)
  @HttpCode(200)
  @ApiBearerAuth('bearer')
  @ApiContractResponse({
    status: 200,
    description: '结束访问令牌里的这一条会话',
    schema: LogoutResultSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '声明的端与会话不符', standardSchema: HttpErrorSchema })
  async logout(
    @Headers('authorization') authorization: string | undefined,
    @Headers('cookie') cookie: string | undefined,
    @Body({ schema: LogoutRequestSchema, pipes: [zodPipe] }) body: LogoutRequest,
    @Res({ passthrough: true }) res: RefreshCookieResponse,
  ): Promise<LogoutResult> {
    const outcome = await this.sessions.logout(authorization, body, readRefreshCookie(cookie))
    if (outcome.clearRefresh) clearRefreshCookie(res)
    return {}
  }

  @Post(AUTH_ROUTES.password)
  @HttpCode(200)
  @ApiBearerAuth('bearer')
  @ApiContractResponse({
    status: 200,
    description: '自愿改密成功后结束该用户的全部会话',
    schema: PasswordChangedSchema,
  })
  @ApiBadRequestResponse({
    description: '新口令不合复杂度或历史规则，或请求体契约校验失败',
    standardSchema: ValidationErrorSchema,
  })
  @ApiUnauthorizedResponse({
    description: '访问令牌无效，或当前口令错误',
    standardSchema: HttpErrorSchema,
  })
  @ApiTooManyRequestsResponse({ description: '同一地址的鉴别退避', standardSchema: HttpErrorSchema })
  changePasswordVoluntary(
    @Headers('authorization') authorization: string | undefined,
    @Body({ schema: VoluntaryPasswordRequestSchema, pipes: [zodPipe] }) body: VoluntaryPasswordRequest,
    @Req() req: ZoneRequest,
  ): Promise<PasswordChanged> {
    return this.loginService.changePassword(authorization, body, clientZone(req)).catch((error: unknown) => {
      if (error instanceof PasswordRejected) throw new BadRequestException('新口令未通过')
      throw error
    })
  }

  @Post(AUTH_ROUTES.recoveryCodesRegenerate)
  @HttpCode(200)
  @ApiBearerAuth('bearer')
  @ApiContractResponse({
    status: 200,
    description: '当前动态口令通过后作废整组旧码，返回新的 10 枚',
    schema: RecoveryCodesIssuedSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效，或动态口令未通过', standardSchema: HttpErrorSchema })
  @ApiTooManyRequestsResponse({ description: '同一地址的鉴别退避', standardSchema: HttpErrorSchema })
  regenerateRecoveryCodes(
    @Headers('authorization') authorization: string | undefined,
    @Body({ schema: RegenerateRecoveryCodesRequestSchema, pipes: [zodPipe] }) body: RegenerateRecoveryCodesRequest,
    @Req() req: ZoneRequest,
  ): Promise<RecoveryCodesIssued> {
    return this.loginService.regenerateRecoveryCodes(authorization, body, clientZone(req))
  }

  @Post(ADMIN_STEP_UP_ROUTES.stepUp)
  @HttpCode(200)
  @ApiBearerAuth('bearer')
  @ApiContractResponse({
    status: 200,
    description: '打开这条管理会话的免问窗口，不签发访问令牌',
    schema: StepUpOpenedSchema,
  })
  @ApiBadRequestResponse({ description: '请求体契约校验失败', standardSchema: ValidationErrorSchema })
  @ApiUnauthorizedResponse({ description: '访问令牌无效，或动态口令未通过', standardSchema: HttpErrorSchema })
  @ApiForbiddenResponse({ description: '不是管理会话', standardSchema: HttpErrorSchema })
  @ApiTooManyRequestsResponse({ description: '同一地址的鉴别退避', standardSchema: HttpErrorSchema })
  stepUp(
    @Headers('authorization') authorization: string | undefined,
    @Body({ schema: StepUpRequestSchema, pipes: [zodPipe] }) body: StepUpRequest,
    @Req() req: ZoneRequest,
  ): Promise<StepUpOpened> {
    return this.loginService.openStepUp(authorization, body, clientZone(req))
  }

  @Post(AUTH_ROUTES.logoutAll)
  @HttpCode(200)
  @ApiBearerAuth('bearer')
  @ApiContractResponse({
    status: 200,
    description: '结束该用户的全部会话，并清掉本条刷新 Cookie',
    schema: LogoutAllResultSchema,
  })
  @ApiUnauthorizedResponse({ description: '访问令牌无效', standardSchema: HttpErrorSchema })
  async logoutAll(
    @Headers('authorization') authorization: string | undefined,
    @Res({ passthrough: true }) res: RefreshCookieResponse,
  ): Promise<LogoutAllResult> {
    await this.sessions.logoutAll(authorization)
    clearRefreshCookie(res)
    return {}
  }
}
