import { lazy, Suspense, useEffect, useRef, useState } from 'react'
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
import { ConfirmAction } from '../ui/ConfirmAction.js'
import { DesignGallery } from '../ui/DesignGallery.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { AdminHome } from './AdminHome.js'
import { authedFetch } from './authed-fetch.js'
import { failureOfError, leaveFailureText, readFailure } from './failure.js'
import { accessToken, forgetAccessToken } from './memory.js'
import { accountRecoveryPath, loginPath } from './paths.js'
import { PortalApp } from './PortalApp.js'

// PROTOTYPE(#188) — 一次性布局原型路由，仅存在于 prototype/188-workspace-layout 分支，勿合入 dev。
// 免登录、纯内存态，便于在 devenv web（vite preview）下直接刷新、改视口与分享 ?variant= 链接。
const WorkbenchLayoutPrototype = lazy(() =>
  import('../prototype/workbench/WorkbenchLayoutPrototype.js').then((m) => ({
    default: m.WorkbenchLayoutPrototype,
  })),
)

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
  if (path === '/prototype/workbench' || path.startsWith('/prototype/workbench/')) {
    return (
      <Suspense fallback={<span hidden data-testid="prototype-loading" />}>
        <WorkbenchLayoutPrototype />
      </Suspense>
    )
  }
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
  const [leaving, setLeaving] = useState(false)
  const leavingRef = useRef(false)
  const [leaveError, setLeaveError] = useState<string | null>(null)
  // 请求成功才清本地令牌并回登录页；被拒或网络异常时当前会话留着，并给一句提示。
  const leave = async (path: string, body?: string): Promise<void> => {
    if (leavingRef.current) return
    leavingRef.current = true
    setLeaving(true)
    setLeaveError(null)
    try {
      const response = await authedFetch(fetchImpl ?? fetch, new URL(path, resolveApiBaseUrl()), {
        method: 'POST',
        ...(body ? { headers: { 'content-type': 'application/json' }, body } : {}),
      })
      if (!response.ok) {
        setLeaveError(leaveFailureText(await readFailure(response)))
        return
      }
      forgetAccessToken()
      window.history.pushState(null, '', loginPath('business'))
      window.dispatchEvent(new PopStateEvent('popstate'))
    } catch (caught) {
      setLeaveError(leaveFailureText(failureOfError(caught)))
    } finally {
      leavingRef.current = false
      setLeaving(false)
    }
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
        <span className="ne-shell__status" data-testid="api-status" data-online={online ? 'true' : 'false'}>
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
            disabled={leaving}
            onClick={() => void leave(AUTH_ROUTES.logout, JSON.stringify({ portal: 'business' }))}
          >
            登出
          </Button>
          <ConfirmAction
            testId="logout-all"
            okText="退出全部"
            title="退出全部会话？"
            description="该账号在业务端与管理端的全部会话都会结束，需要重新登录。"
            onConfirm={() => void leave(AUTH_ROUTES.logoutAll)}
          >
            <Button data-testid="logout-all" htmlType="button" size="small" disabled={leaving}>
              退出全部
            </Button>
          </ConfirmAction>
          {leaveError ? <ErrorNotice testId="logout-error">{leaveError}</ErrorNotice> : null}
        </div>
      }
      pageTitle="执法点位"
      pageDescription="查看附近点位、上传证据文件，并按当前账号的作用域筛选。"
    >
      <App scopes={scopes.data?.scopes ?? []} />
    </AppShell>
  )
}