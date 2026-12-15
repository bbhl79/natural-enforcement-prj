import { Fragment, useId, type ReactNode } from 'react'
import { SafetyOutlined } from '@ant-design/icons'
import type { Portal } from '@ne/contracts'
import { PageHeader } from './PageHeader.js'
import { SYSTEM_NAME } from './system-name.js'

export interface ShellMenuItem {
  key: string
  path: string
  label: string
  testId?: string
  group?: string
  icon?: ReactNode
}

export interface ShellUser {
  name?: string
  loginName?: string
  meta?: string
  testId?: string
}

export interface AppShellProps {
  portal: Portal
  menus?: readonly ShellMenuItem[]
  activePath?: string
  onNavigate?: (path: string) => void
  user?: ShellUser
  status?: ReactNode
  headerExtra?: ReactNode
  pageTitle?: string
  pageDescription?: string
  pageExtra?: ReactNode
  navTestId?: string
  /** 满宽满高内容模式（办案工作页）：突破 1280px 容器与默认 padding */
  fullBleed?: boolean
  children: ReactNode
}

function defaultNavigate(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

function initialOf(name: string | undefined): string {
  if (!name) return '用'
  return Array.from(name)[0] ?? '用'
}

// 登录后的统一外壳：顶栏（品牌、状态、会话动作、用户）+ 可选功能导航 + 内容区。
// 管理端用左侧分组导航；业务端不传 menus，保持任务型单列工作台。
export function AppShell({
  portal,
  menus = [],
  activePath,
  onNavigate,
  user,
  status,
  headerExtra,
  pageTitle,
  pageDescription,
  pageExtra,
  navTestId,
  fullBleed = false,
  children,
}: AppShellProps) {
  const navigate = onNavigate ?? defaultNavigate
  const userName = user?.name ?? '当前用户'
  const generatedId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const mainId = `ne-main-${generatedId}`

  return (
    <div
      className={fullBleed ? 'ne-shell ne-shell--workbench' : 'ne-shell'}
      data-testid={portal === 'admin' ? 'admin-shell' : 'business-shell'}
    >
      <a className="ne-skip-link" href={`#${mainId}`}>
        跳到主要内容
      </a>
      <header className="ne-shell__header">
        <div className="ne-shell__brand">
          <span className="ne-shell__mark" aria-hidden="true">
            <SafetyOutlined />
          </span>
          <span className="ne-shell__title">{SYSTEM_NAME}</span>
          <span className="ne-shell__tag">{portal === 'admin' ? '管理端' : '业务端'}</span>
        </div>
        <div className="ne-shell__header-right">
          {status}
          {headerExtra}
          {user ? (
            <div className="ne-shell__user" data-testid={user.testId}>
              <span className="ne-shell__avatar" aria-hidden="true">
                {initialOf(userName)}
              </span>
              <div>
                <div className="ne-shell__user-name">{userName}</div>
                {user.loginName || user.meta ? (
                  <div className="ne-shell__user-meta">
                    {user.loginName}
                    {user.loginName && user.meta ? ' · ' : ''}
                    {user.meta}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </header>

      <div className="ne-shell__body">
        {menus.length > 0 ? (
          <aside className="ne-shell__sider">
            <nav className="ne-shell__nav" data-testid={navTestId} aria-label="主导航">
              {menus.map((item, index) => {
                const showGroup =
                  item.group !== undefined && item.group !== menus[index - 1]?.group
                const active = activePath === item.path
                return (
                  <Fragment key={item.key}>
                    {showGroup ? <div className="ne-shell__nav-group">{item.group}</div> : null}
                    <button
                      type="button"
                      className={`ne-shell__nav-item${active ? ' ne-shell__nav-item--active' : ''}`}
                      data-testid={item.testId}
                      aria-current={active ? 'page' : undefined}
                      onClick={() => navigate(item.path)}
                    >
                      {item.icon ? (
                        <span className="ne-shell__nav-icon" aria-hidden="true">
                          {item.icon}
                        </span>
                      ) : null}
                      <span className="ne-shell__nav-label">{item.label}</span>
                    </button>
                  </Fragment>
                )
              })}
            </nav>
          </aside>
        ) : null}

        <main id={mainId} tabIndex={-1} className="ne-shell__content">
          <div
            className={
              fullBleed ? 'ne-shell__page ne-shell__page--fill' : 'ne-shell__page'
            }
          >
            {pageTitle ? (
              <PageHeader title={pageTitle} description={pageDescription} extra={pageExtra} />
            ) : null}
            {children}
          </div>
        </main>
      </div>
    </div>
  )
}