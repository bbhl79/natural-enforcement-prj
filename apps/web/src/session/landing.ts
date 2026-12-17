import type { CallerScope, Portal } from '@ne/contracts'
import { consumeBusinessReturnTo } from './return-to.js'
import { BUSINESS_HOME } from './workbench-routes.js'

const FIRST_MENU: Record<string, string> = {
  sysadmin: '/admin/orgs',
  secadmin: '/admin/users',
  auditadmin: '/admin/audit',
}

export function adminLanding(scopes: readonly CallerScope[]): string | null {
  const codes = new Set(scopes.flatMap((scope) => scope.roles.map((role) => role.code)))
  for (const code of ['sysadmin', 'secadmin', 'auditadmin']) {
    const path = FIRST_MENU[code]
    if (path && codes.has(code)) return path
  }
  return null
}

function dispatchLocationChange(): void {
  window.dispatchEvent(new PopStateEvent('popstate'))
}

/**
 * 登录全流程结束（口令直登、强制改密、双因素、绑定与恢复码继续）后的落点导航。
 * 业务端：合法的回跳记录用 replaceState 直达原地址（不经过 `/`），记录已消费；否则落 `/workbench`。
 * 管理端：维持既有 pushState 落点，角色菜单再由 AdminHome 解析。
 */
export function completeLoginNavigation(portal: Portal, fallback?: string): void {
  if (portal === 'admin') {
    window.history.pushState(null, '', fallback ?? '/admin')
    dispatchLocationChange()
    return
  }
  const returnTo = consumeBusinessReturnTo()
  if (returnTo) {
    window.history.replaceState(null, '', returnTo)
  } else {
    window.history.pushState(null, '', fallback ?? BUSINESS_HOME)
  }
  dispatchLocationChange()
}

/** PortalApp 把已持会话停在登录路径的用户送回落点时的目标；业务端同时消费回跳记录。 */
export function signedInLandingFor(portal: Portal, fallback: string): string {
  return portal === 'business' ? (consumeBusinessReturnTo() ?? fallback) : fallback
}
