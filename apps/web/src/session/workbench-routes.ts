// 工作台路由表（#198）：不引路由库，只用 pathname 静态匹配 4 条业务路由。
// 旧的 `/` 与 `/points` 都不在工作台路由表里。
export const BUSINESS_HOME = '/workbench'

export type WorkbenchRoute =
  | { kind: 'list' }
  | { kind: 'clue'; clueId: string }
  | { kind: 'workspace'; workspaceId: string }
  | { kind: 'bot'; workspaceId: string; botId: string }

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

/** 回跳记录与深链前缀校验用：`/workbench` 本身或以 `/workbench/` 开头。 */
export function isWorkbenchPath(pathname: string): boolean {
  return pathname === BUSINESS_HOME || pathname.startsWith(`${BUSINESS_HOME}/`)
}

/** 4 条可识别的工作台路由：列表、线索详情、办案工作页、工作区内机器人。 */
export function matchWorkbenchRoute(pathname: string): WorkbenchRoute | null {
  if (pathname === BUSINESS_HOME) return { kind: 'list' }
  const segments = pathname.split('/')
  const [, root, section, first, subsection, second] = segments
  if (root !== 'workbench') return null
  if (segments.length === 4 && section === 'clues' && first) {
    return { kind: 'clue', clueId: decodeSegment(first) }
  }
  if (segments.length === 4 && section === 'workspaces' && first) {
    return { kind: 'workspace', workspaceId: decodeSegment(first) }
  }
  if (segments.length === 6 && section === 'workspaces' && first && subsection === 'bots' && second) {
    return {
      kind: 'bot',
      workspaceId: decodeSegment(first),
      botId: decodeSegment(second),
    }
  }
  return null
}

/** 由 PortalApp / BusinessApp 处理的路径，不在业务外壳里当作未知业务路径。 */
export function isNonBusinessPath(pathname: string): boolean {
  return (
    pathname === '/login' ||
    pathname.startsWith('/login/') ||
    pathname.startsWith('/account/') ||
    pathname === '/design' ||
    pathname === '/admin' ||
    pathname.startsWith('/admin/')
  )
}
