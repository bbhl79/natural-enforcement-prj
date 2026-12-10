import { useEffect, useState, type ReactNode } from 'react'
import {
  ApartmentOutlined,
  ClusterOutlined,
  DeploymentUnitOutlined,
  DesktopOutlined,
  FileSearchOutlined,
  SafetyCertificateOutlined,
  TeamOutlined,
} from '@ant-design/icons'
import { useCallerScopesQuery, useCurrentUserQuery } from '../api.js'
import { AppShell, type ShellMenuItem } from '../ui/AppShell.js'
import { AuditScreen } from './AuditScreen.js'
import { adminMenuAt, visibleAdminMenus } from './admin-menu.js'
import { AdminSessionBar } from './AdminSessionBar.js'
import { AdminUserScreen } from './AdminUserScreen.js'
import { GrantBoard } from './GrantBoard.js'
import { OrgTree } from './OrgTree.js'
import { RoleListScreen } from './RoleListScreen.js'
import { SessionBoard } from './SessionBoard.js'
import { TaskforceScreen } from './TaskforceScreen.js'
import { adminLanding } from './landing.js'
import { loginPath } from './paths.js'
import { accessToken, forgetAccessToken } from './memory.js'

const MENU_ICONS: Record<string, ReactNode> = {
  '/admin/orgs': <ApartmentOutlined />,
  '/admin/users': <TeamOutlined />,
  '/admin/roles': <SafetyCertificateOutlined />,
  '/admin/grants': <DeploymentUnitOutlined />,
  '/admin/taskforces': <ClusterOutlined />,
  '/admin/sessions': <DesktopOutlined />,
  '/admin/audit': <FileSearchOutlined />,
}

function go(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function AdminHome({ onSignedOut, fetchImpl }: { onSignedOut?: () => void; fetchImpl?: typeof fetch }) {
  const scopes = useCallerScopesQuery()
  const current = useCurrentUserQuery()
  const landing = scopes.data ? adminLanding(scopes.data.scopes) : undefined
  const menus = visibleAdminMenus(current.data?.permissions ?? [])
  const [path, setPath] = useState(() => window.location.pathname)

  useEffect(() => {
    const sync = (): void => setPath(window.location.pathname)
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])

  useEffect(() => {
    if (landing === undefined) return
    const here = window.location.pathname
    if (landing === null) {
      forgetAccessToken()
      onSignedOut?.()
      window.history.replaceState(null, '', loginPath('admin'))
      window.dispatchEvent(new PopStateEvent('popstate'))
      return
    }
    if (here === '/admin' || here === loginPath('admin')) {
      window.history.replaceState(null, '', landing)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }
  }, [landing, path])

  if (!scopes.data || accessToken() === null) return <span hidden data-testid="admin-home-pending" />
  const menu = current.data ? adminMenuAt(path) : undefined
  const allowed = menu !== undefined && menus.some((item) => item.path === menu.path)
  const placeholder =
    menu &&
    allowed &&
    menu.screenTestId !== 'org-tree' &&
    menu.screenTestId !== 'user-list' &&
    menu.screenTestId !== 'role-list' &&
    menu.screenTestId !== 'grant-board' &&
    menu.screenTestId !== 'taskforce-list' &&
    menu.screenTestId !== 'audit-board' &&
    menu.screenTestId !== 'session-board'
  const shellMenus: ShellMenuItem[] = menus.map((item) => ({
    key: item.path,
    path: item.path,
    label: item.label,
    testId: item.testId,
    group: item.group,
    icon: MENU_ICONS[item.path],
  }))

  return (
    <AppShell
      portal="admin"
      menus={shellMenus}
      activePath={menu?.path}
      onNavigate={go}
      navTestId="admin-menu"
      user={
        current.data
          ? { name: current.data.displayName || current.data.loginName, meta: '管理端' }
          : undefined
      }
      headerExtra={<AdminSessionBar fetchImpl={fetchImpl} />}
      pageTitle={allowed ? menu?.label : menu ? '访问受限' : undefined}
      pageDescription={allowed ? menu?.description : menu ? '当前账号没有该菜单的权限点。' : undefined}
    >
      {menu && !allowed ? (
        <div data-testid="admin-menu-unavailable" className="ne-card ne-empty">
          当前账号没有该菜单的权限点，请从左侧可见菜单进入。
        </div>
      ) : null}
      {menu && allowed && menu.screenTestId === 'org-tree' ? <OrgTree fetchImpl={fetchImpl} /> : null}
      {menu && allowed && menu.screenTestId === 'user-list' ? (
        <AdminUserScreen
          canManage={(current.data?.permissions ?? []).includes('user:manage')}
          fetchImpl={fetchImpl}
        />
      ) : null}
      {menu && allowed && menu.screenTestId === 'role-list' ? <RoleListScreen /> : null}
      {menu && allowed && menu.screenTestId === 'grant-board' ? <GrantBoard fetchImpl={fetchImpl} /> : null}
      {menu && allowed && menu.screenTestId === 'taskforce-list' ? <TaskforceScreen fetchImpl={fetchImpl} /> : null}
      {menu && allowed && menu.screenTestId === 'audit-board' ? <AuditScreen fetchImpl={fetchImpl} /> : null}
      {menu && allowed && menu.screenTestId === 'session-board' ? <SessionBoard fetchImpl={fetchImpl} /> : null}
      {placeholder ? <div data-testid={menu.screenTestId} /> : null}
    </AppShell>
  )
}