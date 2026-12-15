// 工作台会话守卫（#201 / 规格 §3「Demo fetch 的会话确认与 401 兜底」）：
// - 只接管 /api/workbench/*；非工作台请求原样交给下层 demo fetch / 真实 fetch；
// - accessToken() 为空直接 401，不返回演示数据；
// - 按访问令牌字符串在页内存缓存真实 GET /auth/me 的确认结果，同一令牌串单飞确认；
// - 真实 /auth/me 401 走单飞静默刷新，成功确认新令牌并放行；刷新失败返回 401，
//   由工作台接缝写当前工作台回跳并 backToLogin('business', SESSION_EXPIRED_NOTICE)；
// - 只有真实 401 + 刷新失败回登录；网络错误/其他非 401 不清确认缓存、不触发回登录。
// 接受边界：首版不新增跨标签登出监听。本页令牌确认有效后，他页登出不会立刻影响本页；
// 本页纯本地演示读写持续可用，直到下一次真实已认证请求失败或整页刷新。
import { AUTH_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { refreshAccess as defaultRefreshAccess } from '../session/browser-refresh.js'
import { backToLogin, SESSION_EXPIRED_NOTICE } from '../session/login-notice.js'
import {
  accessToken as readAccessToken,
  onAccessTokenForgotten,
  rememberAccessToken,
} from '../session/memory.js'
import type { RefreshOutcome } from '../session/refresh.js'
import { rememberBusinessReturnTo } from '../session/return-to.js'

export interface WorkbenchSessionGuardOptions {
  /** 已装配的演示 fetch（只处理 /api/workbench/*，其余透传） */
  demoFetch: typeof fetch
  /** 非工作台请求与真实认证边界的底层 fetch */
  realFetch: typeof fetch
  /** 访问令牌来源；缺省读页内存 accessToken() */
  getAccessToken?: () => string | null
  /** 静默刷新实现；缺省使用 browser-refresh refreshAccess */
  refreshAccess?: (fetchImpl: typeof fetch) => Promise<RefreshOutcome>
}

interface RequestTarget {
  url: URL
  input: RequestInfo | URL
  init?: RequestInit
}

const WORKBENCH_PATH_PREFIX = '/api/workbench'
const CONFIRM_UNAVAILABLE_STATUS = 503

function baseOrigin(): string {
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
  ) {
    return window.location.origin
  }
  return 'http://localhost'
}

function parseTarget(input: RequestInfo | URL, init?: RequestInit): RequestTarget | null {
  try {
    let url: URL
    if (typeof input === 'string') url = new URL(input, baseOrigin())
    else if (input instanceof URL) url = new URL(input.href)
    else url = new URL(input.url, baseOrigin())
    return { url, input, init }
  } catch {
    return null
  }
}

function isWorkbenchApiPath(pathname: string): boolean {
  return pathname === WORKBENCH_PATH_PREFIX || pathname.startsWith(`${WORKBENCH_PATH_PREFIX}/`)
}

function requestHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
  if (init?.headers !== undefined) return new Headers(init.headers)
  if (typeof Request !== 'undefined' && input instanceof Request) return new Headers(input.headers)
  return new Headers()
}

function withBearer(
  target: RequestTarget,
  token: string,
): [RequestInfo | URL, RequestInit | undefined] {
  const headers = requestHeaders(target.input, target.init)
  headers.set('authorization', `Bearer ${token}`)
  return [target.input, { ...target.init, headers }]
}

function jsonResponse(body: unknown, status: number): Response {
  const error = status === 401 ? 'Unauthorized' : status === 503 ? 'Service Unavailable' : 'Error'
  return new Response(JSON.stringify({ statusCode: status, error, message: body }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

type ConfirmState =
  | { state: 'confirmed'; token: string }
  | { state: 'expired' }
  | { state: 'unavailable' }

const confirmedTokens = new Set<string>()
const inflightConfirmations = new Map<string, Promise<ConfirmState>>()
let cacheEpoch = 0

export function clearWorkbenchSessionConfirmations(): void {
  cacheEpoch += 1
  confirmedTokens.clear()
  inflightConfirmations.clear()
}

onAccessTokenForgotten(clearWorkbenchSessionConfirmations)

async function callRealFetch(
  realFetch: typeof fetch,
  input: RequestInfo | URL,
  init: RequestInit,
): Promise<Response> {
  return realFetch(input, init)
}

function confirmToken(
  token: string,
  options: WorkbenchSessionGuardOptions,
): Promise<ConfirmState> {
  if (confirmedTokens.has(token)) return Promise.resolve({ state: 'confirmed', token })
  const existing = inflightConfirmations.get(token)
  if (existing) return existing

  const startEpoch = cacheEpoch
  const promise = (async (): Promise<ConfirmState> => {
    let response: Response
    try {
      response = await callRealFetch(
        options.realFetch,
        new URL(AUTH_ROUTES.me, resolveApiBaseUrl()),
        { method: 'GET', headers: { authorization: `Bearer ${token}` } },
      )
    } catch {
      return { state: 'unavailable' }
    }
    if (response.ok) {
      if (startEpoch === cacheEpoch) confirmedTokens.add(token)
      return { state: 'confirmed', token }
    }
    if (response.status !== 401) return { state: 'unavailable' }

    let outcome: RefreshOutcome
    try {
      const refresh = options.refreshAccess ?? defaultRefreshAccess
      outcome = await refresh(options.realFetch)
    } catch {
      outcome = { ok: false, status: 0 }
    }
    if (outcome.ok) {
      rememberAccessToken(outcome.accessToken)
      if (startEpoch === cacheEpoch) confirmedTokens.add(outcome.accessToken)
      return { state: 'confirmed', token: outcome.accessToken }
    }
    // 只有「真实 /auth/me 401 且静默刷新失败」才回登录：写当前工作台回跳并提示。
    if (startEpoch === cacheEpoch) {
      rememberBusinessReturnTo()
      backToLogin('business', SESSION_EXPIRED_NOTICE)
    }
    return { state: 'expired' }
  })()
  const tracked = promise.finally(() => {
    if (inflightConfirmations.get(token) === tracked) inflightConfirmations.delete(token)
  })
  inflightConfirmations.set(token, tracked)
  return tracked
}

/**
 * 包装演示 fetch：仅对 /api/workbench/* 做会话确认，其余请求透传。
 */
export function createWorkbenchSessionGuard(options: WorkbenchSessionGuardOptions): typeof fetch {
  const getAccessToken = options.getAccessToken ?? readAccessToken

  return async function workbenchSessionGuardFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const target = parseTarget(input, init)
    if (target === null || !isWorkbenchApiPath(target.url.pathname)) {
      return options.demoFetch(input, init)
    }

    const initialToken = getAccessToken()
    if (!initialToken) return jsonResponse('未认证或访问令牌为空', 401)

    let currentToken = initialToken
    for (;;) {
      const confirmation = await confirmToken(currentToken, options)
      if (confirmation.state === 'expired') {
        return jsonResponse('登录状态已失效，请重新登录。', 401)
      }
      if (confirmation.state === 'unavailable') {
        return jsonResponse('会话确认暂不可用，请稍后重试。', CONFIRM_UNAVAILABLE_STATUS)
      }
      const latestToken = getAccessToken()
      if (!latestToken) return jsonResponse('未认证或访问令牌为空', 401)
      const effectiveToken = confirmedTokens.has(latestToken)
        ? latestToken
        : confirmedTokens.has(confirmation.token)
          ? confirmation.token
          : null
      if (effectiveToken === null) {
        currentToken = latestToken
        continue
      }
      const [nextInput, nextInit] = withBearer(target, effectiveToken)
      return options.demoFetch(nextInput, nextInit)
    }
  }
}
