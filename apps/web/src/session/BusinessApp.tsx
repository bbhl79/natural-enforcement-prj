import { useEffect, useState } from 'react'
import { Button } from 'antd'
import { AUTH_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl, setApiFetch, useCallerScopesQuery, useCurrentUserQuery } from '../api.js'
import App from '../App.js'
import { LoginScreen } from './LoginScreen.js'
import { accessToken, forgetAccessToken } from './memory.js'

export interface BusinessAppProps {
  fetchImpl?: typeof fetch
}

function currentPath(): string {
  return window.location.pathname
}

export function BusinessApp({ fetchImpl }: BusinessAppProps) {
  if (fetchImpl) setApiFetch(fetchImpl)
  const [path, setPath] = useState(currentPath)
  const [signedIn, setSignedIn] = useState(accessToken() !== null)

  useEffect(() => {
    const sync = (): void => {
      const next = currentPath()
      const hasSession = accessToken() !== null
      if (!hasSession && next !== '/login') {
        window.history.replaceState(null, '', '/login')
      } else if (hasSession && next === '/login') {
        window.history.replaceState(null, '', '/')
      }
      setPath(currentPath())
      setSignedIn(accessToken() !== null)
    }
    sync()
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [path, signedIn])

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

  if (!signedIn) return <LoginScreen fetchImpl={fetchImpl} />
  return <BusinessShell leave={leave} />
}

function BusinessShell({ leave }: { leave: (path: string, body?: string) => void }) {
  const current = useCurrentUserQuery()
  const scopes = useCallerScopesQuery()
  return (
    <div data-testid="business-shell">
      <span data-testid="current-user">{current.data?.loginName}</span>
      <App scopes={scopes.data?.scopes ?? []} />
      <Button data-testid="change-password" htmlType="button">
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
