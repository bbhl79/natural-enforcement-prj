// 刷新 Cookie：Express 5 已有能力。不设 Domain。Secure 跟随 COOKIE_SECURE，未配置时为真。

export const REFRESH_COOKIE = 'ne_refresh'

export interface RefreshCookieResponse {
  cookie(name: string, value: string, options: RefreshCookieOptions): void
  clearCookie(name: string, options: RefreshCookieOptions): void
}

export interface RefreshCookieOptions {
  path: '/auth'
  httpOnly: true
  sameSite: 'lax'
  secure: boolean
}

export function cookieSecure(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.COOKIE_SECURE === undefined || env.COOKIE_SECURE === '') return true
  return env.COOKIE_SECURE === 'true'
}

export function refreshCookieOptions(): RefreshCookieOptions {
  return {
    path: '/auth',
    httpOnly: true,
    sameSite: 'lax',
    secure: cookieSecure(),
  }
}

export function setRefreshCookie(res: RefreshCookieResponse, value: string): void {
  res.cookie(REFRESH_COOKIE, value, refreshCookieOptions())
}

export function clearRefreshCookie(res: RefreshCookieResponse): void {
  res.clearCookie(REFRESH_COOKIE, refreshCookieOptions())
}

/** 只读 `ne_refresh`。不引入 cookie 解析库。 */
export function readRefreshCookie(header: string | undefined): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const trimmed = part.trim()
    const eq = trimmed.indexOf('=')
    if (eq > 0 && trimmed.slice(0, eq) === REFRESH_COOKIE) return trimmed.slice(eq + 1)
  }
  return undefined
}
