import { useEffect, useState } from 'react'
import { Button } from 'antd'
import { AUTH_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl, setApiFetch, useCallerScopesQuery, useCurrentUserQuery } from '../api.js'
import App from '../App.js'
import { AdminHome } from './AdminHome.js'
import { accessToken, forgetAccessToken } from './memory.js'
import { accountRecoveryPath } from './paths.js'
import { PortalApp } from './PortalApp.js'

export interface BusinessAppProps {
  fetchImpl?: typeof fetch
}

export function BusinessApp({ fetchImpl }: BusinessAppProps) {
  if (fetchImpl) setApiFetch(fetchImpl)
  const [path, setPath] = useState(() => window.location.pathname)
  useEffect(() => {
    const sync = (): void => setPath(window.location.pathname)
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])
  if (path === '/admin' || path.startsWith('/admin/')) {
    return (
      <PortalApp
        portal="admin"
        fetchImpl={fetchImpl}
        signedInLanding="/admin"
        home={<AdminHome fetchImpl={fetchImpl} />}
      />
    )
  }
  return (
    <PortalApp
      portal="business"
      fetchImpl={fetchImpl}
      signedInLanding="/"
      home={<BusinessShell fetchImpl={fetchImpl} />}
    />
  )
}

function BusinessShell({ fetchImpl }: { fetchImpl?: typeof fetch }) {
  const current = useCurrentUserQuery()
  const scopes = useCallerScopesQuery()
  const leave = (path: string, body?: string): void => {
    const token = accessToken()
    forgetAccessToken()
    window.history.pushState(null, '', '/login')
    window.dispatchEvent(new PopStateEvent('popstate'))
    void (fetchImpl ?? fetch)(new URL(path, resolveApiBaseUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body } : {}),
    })
  }
  return (
    <div data-testid="business-shell">
      <span data-testid="current-user">{current.data?.loginName}</span>
      <App scopes={scopes.data?.scopes ?? []} />
      {current.data?.mfaBound ? (
        <Button
          data-testid="recovery-codes"
          htmlType="button"
          onClick={() => {
            window.history.pushState(null, '', accountRecoveryPath('business'))
            window.dispatchEvent(new PopStateEvent('popstate'))
          }}
        >
          恢复码
        </Button>
      ) : null}
      <Button
        data-testid="change-password"
        htmlType="button"
        onClick={() => {
          window.history.pushState(null, '', '/account/password')
          window.dispatchEvent(new PopStateEvent('popstate'))
        }}
      >
        改密
      </Button>
      <Button
        data-testid="logout"
        htmlType="button"
        onClick={() => leave(AUTH_ROUTES.logout, JSON.stringify({ portal: 'business' }))}
      >
        登出
      </Button>
      <Button data-testid="logout-all" htmlType="button" onClick={() => leave(AUTH_ROUTES.logoutAll)}>
        退出全部
      </Button>
    </div>
  )
}
