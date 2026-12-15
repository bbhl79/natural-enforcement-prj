// 业务端登录后深链回跳记录（#198）：未登录访问或会话中途失效落在 `/workbench*` 时，
// 在替换成 `/login` 之前把 pathname + search 记在 sessionStorage；登录全流程结束后消费。
import { isWorkbenchPath } from './workbench-routes.js'

export const BUSINESS_RETURN_TO_KEY = 'ne:auth:return-to:business'

/** 只在当前位置属于 `/workbench*` 时记录；查询串一并保留。 */
export function rememberBusinessReturnTo(
  location: Pick<Location, 'pathname' | 'search'> = window.location,
): void {
  if (!isWorkbenchPath(location.pathname)) return
  try {
    window.sessionStorage.setItem(BUSINESS_RETURN_TO_KEY, `${location.pathname}${location.search}`)
  } catch {
    // 隐私模式或存储被禁：回跳记录写不进去，登录后仍落到默认业务落点。
  }
}

/** 严格校验：只接受同源、以单个 `/` 开头的 `/workbench` 或 `/workbench/...` 路径。 */
export function validBusinessReturnTo(raw: string | null): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return null
  // 反斜杠、空白和控制字符都不属于本站路径；防止浏览器把 `/\host` 当成外站地址。
  if (raw.includes('\\')) return null
  for (const char of raw) {
    const code = char.charCodeAt(0)
    if (code <= 0x1f || code === 0x7f || /\s/.test(char)) return null
  }
  let url: URL
  try {
    url = new URL(raw, window.location.origin)
  } catch {
    return null
  }
  if (url.origin !== window.location.origin) return null
  if (url.pathname !== '/workbench' && !url.pathname.startsWith('/workbench/')) return null
  return `${url.pathname}${url.search}`
}

/** 读取并清除记录；非法内容同样清除并视为无记录。 */
export function consumeBusinessReturnTo(): string | null {
  try {
    const raw = window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)
    window.sessionStorage.removeItem(BUSINESS_RETURN_TO_KEY)
    return validBusinessReturnTo(raw)
  } catch {
    return null
  }
}

export function clearBusinessReturnTo(): void {
  try {
    window.sessionStorage.removeItem(BUSINESS_RETURN_TO_KEY)
  } catch {
    // 存储不可用时忽略。
  }
}
