import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from 'antd'
import { SYSTEM_NAME } from '../ui/system-name.js'
import { resolveDemoActor } from '../workbench/actor.js'
import { resolveWorkbenchBackPath } from '../workbench/list-context.js'
import { useWorkbenchStorageSync } from '../workbench/workbench-storage-sync.js'
import { WorkbenchClueDetail } from '../workbench/WorkbenchClueDetail.js'
import { WorkbenchList } from '../workbench/WorkbenchList.js'
import { WorkbenchWorkspace } from '../workbench/WorkbenchWorkspace.js'
import { matchWorkbenchRoute, type WorkbenchRoute } from './workbench-routes.js'

interface RouteView {
  testId: string
  title: string
  description: string
}

function viewOf(route: WorkbenchRoute | null): RouteView {
  if (route === null) {
    return {
      testId: 'business-not-found',
      title: '页面不存在',
      description: '该地址没有对应页面，请从工作台重新进入。',
    }
  }
  switch (route.kind) {
    case 'list':
      return {
        testId: 'workbench-list',
        title: '线索与案件工作台',
        description: '线索、案件与办案工作页将在这里展开。',
      }
    case 'clue':
      return {
        testId: 'workbench-clue-detail',
        title: '线索详情',
        description: `线索编号：${route.clueId}`,
      }
    case 'workspace':
      return {
        testId: 'workbench-workspace',
        title: '办案工作页',
        description: `工作区编号：${route.workspaceId}`,
      }
    case 'bot':
      return {
        testId: 'workbench-bot',
        title: '办案工作页',
        description: `工作区编号：${route.workspaceId} · 机器人编号：${route.botId}`,
      }
  }
}

/**
 * 工作台 4 条路由与未知路径的占位页面（#198）：
 * 同步 document.title（系统全称来自 ui/system-name.ts），路由切换或刷新后把焦点移到页面 h1。
 * 各业务页细节由后续工单补齐。
 */
function WorkbenchListRoute() {
  const focusHeading = useCallback((node: HTMLHeadingElement | null) => {
    if (node) node.focus()
  }, [])
  useEffect(() => {
    document.title = `线索与案件工作台 · ${SYSTEM_NAME}`
  }, [])
  return <WorkbenchList headingRef={focusHeading} />
}

export function WorkbenchRouteView({ pathname }: { pathname: string }) {
  useWorkbenchStorageSync()
  const route = matchWorkbenchRoute(pathname)
  const isList = route?.kind === 'list'
  const isClue = route?.kind === 'clue'
  const isWorkspace = route?.kind === 'workspace' || route?.kind === 'bot'
  const view = isList || isClue || isWorkspace ? null : viewOf(route)
  const title = view?.title
  const headingRef = useRef<HTMLHeadingElement>(null)
  // 左栏折叠是瞬态界面状态：由路由层持有，SPA 内切换页面保持，刷新（重新挂载）恢复展开。
  const [railCollapsed, setRailCollapsed] = useState(false)

  useEffect(() => {
    if (title === undefined) return
    document.title = `${title} · ${SYSTEM_NAME}`
    headingRef.current?.focus()
  }, [pathname, title])

  if (isList) return <WorkbenchListRoute />
  if (route?.kind === 'clue') {
    // key=clueId：切换线索时重建详情页并重新聚焦新页 h1
    return <WorkbenchClueDetail key={route.clueId} clueId={route.clueId} />
  }
  if (route?.kind === 'workspace' || route?.kind === 'bot') {
    // 不按 workspaceId 重置组件：左栏切换工作区时保留左栏 DOM 与所点按钮焦点。
    return (
      <WorkbenchWorkspace
        workspaceId={route.workspaceId}
        botId={route.kind === 'bot' ? route.botId : null}
        railCollapsed={railCollapsed}
        onToggleRailCollapsed={() => setRailCollapsed((current) => !current)}
      />
    )
  }
  if (view === null) return null

  return (
    <section data-testid={view.testId}>
      <div className="ne-page-head">
        <div>
          <h1
            ref={headingRef}
            tabIndex={-1}
            className="ne-page-head__title"
            data-testid="workbench-title"
          >
            {view.title}
          </h1>
          <p className="ne-page-head__desc">{view.description}</p>
        </div>
        <div className="ne-page-head__extra">
          <Button
            data-testid="back-to-workbench"
            htmlType="button"
            onClick={() => {
              // 不使用 history.back()：有记录时 pushState 回已记录列表地址（含 query），否则回 /workbench。
              const target = resolveWorkbenchBackPath(resolveDemoActor().id)
              window.history.pushState(null, '', target)
              window.dispatchEvent(new PopStateEvent('popstate'))
            }}
          >
            返回工作台
          </Button>
        </div>
      </div>
    </section>
  )
}
