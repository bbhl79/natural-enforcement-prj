// 办案工作页断点辅助（#216 / SPEC §7.3、§10.3）：
// JS 断点口径与 index.css 保持一致：低于 1200px 为窄屏（左右栏改抽屉），≤760px 叠加移动端规则。
// 使用 matchMedia('(max-width: 1199px)') 而非 innerWidth，jsdom 默认 stub matches=false 时按桌面处理，
// 既有桌面集成测试无需改动；需要窄屏的测试显式安装视口 matchMedia。
import { useEffect, useState } from 'react'

export const WORKBENCH_NARROW_QUERY = '(max-width: 1199px)'
export const WORKBENCH_MOBILE_QUERY = '(max-width: 760px)'

function initialMatches(query: string): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia(query).matches
  } catch {
    return false
  }
}

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => initialMatches(query))

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    let mediaQuery: MediaQueryList
    try {
      mediaQuery = window.matchMedia(query)
    } catch {
      return
    }
    const update = (): void => setMatches(mediaQuery.matches)
    update()
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', update)
      return () => mediaQuery.removeEventListener('change', update)
    }
    if (typeof mediaQuery.addListener === 'function') {
      mediaQuery.addListener(update)
      return () => mediaQuery.removeListener(update)
    }
    return undefined
  }, [query])

  return matches
}

export interface WorkbenchBreakpoint {
  /** < 1200px：左右栏改带遮罩互斥抽屉 */
  readonly isNarrow: boolean
  /** ≤ 760px：叠加移动端触控/字号规则 */
  readonly isMobile: boolean
}

export function useWorkbenchBreakpoint(): WorkbenchBreakpoint {
  const isNarrow = useMediaQuery(WORKBENCH_NARROW_QUERY)
  const isMobile = useMediaQuery(WORKBENCH_MOBILE_QUERY)
  return { isNarrow, isMobile }
}
