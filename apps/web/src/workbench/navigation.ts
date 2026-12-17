// 工作台 History 导航辅助（#203 / SPEC §2、§10）：
// - 进入行、左栏切换工作区/Bot 用 pushState 并派发 popstate；
// - 桌面左栏切换保持所点按钮焦点：记录一次左栏导航目标，由工作区页消费后跳过 h1 聚焦；
// - URL 规范化与默认 Bot 补全用 replaceState（不堆历史、不移动焦点）。
let pendingLeftRailPath: string | null = null

export function currentLocationPath(): string {
  return `${window.location.pathname}${window.location.search}`
}

export function navigatePush(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function navigateWorkspaceLeftRail(path: string): void {
  pendingLeftRailPath = path
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

/** 当前路由变化是否由桌面左栏点击触发；返回 true 时调用方不移焦点。 */
export function consumeLeftRailNavigation(): boolean {
  if (pendingLeftRailPath === null) return false
  const matched = pendingLeftRailPath === currentLocationPath()
  pendingLeftRailPath = null
  return matched
}

export function replaceCanonicalPath(path: string): boolean {
  if (currentLocationPath() === path) return false
  window.history.replaceState(null, '', path)
  return true
}
