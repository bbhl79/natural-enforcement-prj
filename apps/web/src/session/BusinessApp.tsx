import { useEffect, useState } from 'react'
import { Button } from 'antd'
import { AUTH_ROUTES } from '@ne/contracts'
import {
  resolveApiBaseUrl,
  setApiFetch,
  useCallerScopesQuery,
  useCurrentUserQuery,
  useHealthQuery,
} from '../api.js'
import App from '../App.js'
import { AppShell } from '../ui/AppShell.js'
import { DesignGallery } from '../ui/DesignGallery.js'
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
  if (path === '/design' && (import.meta.env.DEV || accessToken() !== null)) {
    return <DesignGallery />
  }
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
  const health = useHealthQuery(undefined, { pollingInterval: 10_000 })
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
  const online = health.data?.status === 'ok'

  return (
    <AppShell
      portal="business"
      user={
        current.data
          ? {
              name: current.data.displayName || current.data.loginName,
              loginName: current.data.loginName,
              meta: '业务端',
              testId: 'current-user',
            }
          : { name: '正在载入', loginName: '', meta: '业务端', testId: 'current-user' }
      }
      status={
        <span className="ne-shell__status">
          <span className={online ? 'ne-shell__dot' : 'ne-shell__dot ne-shell__dot--off'} />
          {online ? 'api 在线' : 'api 不可达'}
        </span>
      }
      headerExtra={
        <div className="ne-session">
          {current.data?.mfaBound ? (
            <Button
              data-testid="recovery-codes"
              htmlType="button"
              size="small"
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
            size="small"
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
            size="small"
            onClick={() => leave(AUTH_ROUTES.logout, JSON.stringify({ portal: 'business' }))}
          >
            登出
          </Button>
          <Button data-testid="logout-all" htmlType="button" size="small" onClick={() => leave(AUTH_ROUTES.logoutAll)}>
            退出全部
          </Button>
        </div>
      }
      pageTitle="执法点位"
      pageDescription="查看附近点位、上传证据文件，并按当前账号的作用域筛选。"
    >
      <App scopes={scopes.data?.scopes ?? []} />
    </AppShell>
  )
}