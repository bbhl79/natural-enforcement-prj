import { useEffect } from 'react'
import { Button } from 'antd'
import { useCallerScopesQuery, useCurrentUserQuery } from '../api.js'
import { adminMenuAt, visibleAdminMenus } from './admin-menu.js'
import { AdminSessionBar } from './AdminSessionBar.js'
import { AdminUserScreen } from './AdminUserScreen.js'
import { adminLanding } from './landing.js'
import { loginPath } from './paths.js'
import { accessToken, forgetAccessToken } from './memory.js'

function go(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function AdminHome({ onSignedOut, fetchImpl }: { onSignedOut?: () => void; fetchImpl?: typeof fetch }) {
  const scopes = useCallerScopesQuery()
  const current = useCurrentUserQuery()
  const landing = scopes.data ? adminLanding(scopes.data.scopes) : undefined
  const menus = visibleAdminMenus(current.data?.permissions ?? [])

  useEffect(() => {
    if (landing === undefined) return
    if (landing === null) {
      forgetAccessToken()
      onSignedOut?.()
      window.history.replaceState(null, '', loginPath('admin'))
      window.dispatchEvent(new PopStateEvent('popstate'))
      return
    }
    const path = window.location.pathname
    if (path === '/admin' || path === loginPath('admin')) {
      window.history.replaceState(null, '', landing)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }
  }, [landing])

  if (!scopes.data || accessToken() === null) return null
  const path = window.location.pathname
  const menu = current.data ? adminMenuAt(path) : undefined
  const allowed = menu !== undefined && menus.some((item) => item.path === menu.path)
  return (
    <>
      <nav data-testid="admin-menu">
        {menus.map((item) => (
          <Button key={item.path} data-testid={item.testId} htmlType="button" onClick={() => go(item.path)}>
            {item.path}
          </Button>
        ))}
      </nav>
      <AdminSessionBar fetchImpl={fetchImpl} />
      {menu && !allowed ? <div data-testid="admin-menu-unavailable" /> : null}
      {menu && allowed && menu.screenTestId === 'user-list' ? (
        <AdminUserScreen
          canManage={(current.data?.permissions ?? []).includes('user:manage')}
          fetchImpl={fetchImpl}
        />
      ) : null}
      {menu && allowed && menu.screenTestId !== 'user-list' ? <div data-testid={menu.screenTestId} /> : null}
    </>
  )
}
