import { Body, Controller, Get, Headers, HttpCode, Post, Req, Res } from '@nestjs/common'
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger'
import {
  AUTH_ROUTES,
  CurrentUserSchema,
  HttpErrorSchema,
  LoginRequestSchema,
  LoginResultSchema,
  LogoutRequestSchema,
  LogoutResultSchema,
  SecondFactorRequestSchema,
  ValidationErrorSchema,
  type CurrentUser,
  type LoginRequest,
  type LoginResult,
  type LogoutRequest,
  type LogoutResult,
  type SecondFactorRequest,
} from '@ne/contracts'
import { ApiContractResponse } from '../common/api-contract.decorator.js'
import { ZodValidationPipe } from '../common/zod-validation.pipe.js'
import { clearRefreshCookie, readRefreshCookie, setRefreshCookie, type RefreshCookieResponse } from './refresh-cookie.js'
import { LoginService } from './login.service.js'
import { SessionService } from './session.service.js'

const zodPipe = new ZodValidationPipe()

interface ZoneRequest {
  socket?: { remoteAddress?: string }
  headers: { 'x-network-zone'?: string | string[] }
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
  async login(
    @Body({ schema: LoginRequestSchema, pipes: [zodPipe] }) body: LoginRequest,
    @Req() req: ZoneRequest,
    @Res({ passthrough: true }) res: RefreshCookieResponse,
  ): Promise<LoginResult> {
    const outcome = await this.loginService.login(body, {
      peer: req.socket?.remoteAddress,
      header: headerValue(req.headers['x-network-zone']),
    })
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
  async secondFactor(
    @Body({ schema: SecondFactorRequestSchema, pipes: [zodPipe] }) body: SecondFactorRequest,
    @Res({ passthrough: true }) res: RefreshCookieResponse,
  ): Promise<LoginResult> {
    const outcome = await this.loginService.submitSecondFactor(body)
    if (outcome.refresh) setRefreshCookie(res, outcome.refresh)
    return outcome.body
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
}
