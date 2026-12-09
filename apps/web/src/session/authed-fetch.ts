// 带访问令牌的请求（#152 界面反馈）：401 时先确认是不是令牌失效，是则静默刷新一次并重放。
// 管理端各屏原先直接 fetch，访问令牌 5 分钟到期后整端安静失效。
import { AUTH_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { refreshAccess } from './browser-refresh.js'
import { backToLogin, SESSION_EXPIRED_NOTICE } from './login-notice.js'
import { accessToken } from './memory.js'
import { portalOf } from './paths.js'
import type { RefreshOutcome } from './refresh.js'

function withToken(init: RequestInit, override: boolean): RequestInit {
  const token = accessToken()
  if (token === null) return init
  const headers = new Headers(init.headers)
  if (override || !headers.has('authorization')) headers.set('authorization', `Bearer ${token}`)
  return { ...init, headers }
}

function send(
  fetchImpl: typeof fetch,
  input: string | URL,
  init: RequestInit,
  override = false,
): Promise<Response> {
  return fetchImpl(input, withToken(init, override))
}

/** 同一枚令牌还认不认当前用户。读操作，不计入鉴别失败。 */
async function sessionAlive(fetchImpl: typeof fetch, token: string): Promise<boolean> {
  const response = await fetchImpl(new URL(AUTH_ROUTES.me, resolveApiBaseUrl()), {
    headers: { authorization: `Bearer ${token}` },
  })
  return response.ok
}

/**
 * 发一次带访问令牌的请求。input 只收字符串或 URL：重放时正文不会被读过。
 * 401 的两种含义接口对外不区分：令牌过期，或这次提交的口令、动态口令不对。
 * 先用同一枚令牌问一次当前用户——会话还在就不重放（重放会把一次输错记成两次鉴别失败，
 * 三次就触发锁定），会话不在才刷新；刷新失败清掉本地令牌并回该端登录页。
 * 并发的多个 401 共用同一次刷新：refreshAccess 在页内单飞。
 */
export async function authedFetch(
  fetchImpl: typeof fetch,
  input: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  const token = accessToken()
  const first = await send(fetchImpl, input, init)
  if (first.status !== 401 || token === null) return first
  const alive = await sessionAlive(fetchImpl, token).catch(() => false)
  if (alive) return first
  const renewed: RefreshOutcome = await refreshAccess(fetchImpl).catch(() => ({ ok: false, status: 0 }))
  if (!renewed.ok) {
    backToLogin(portalOf(window.location.pathname), SESSION_EXPIRED_NOTICE)
    return first
  }
  return send(fetchImpl, input, init, true)
}
