import { useEffect, useRef, useState } from 'react'
import { Button } from 'antd'
import { AUTH_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl, setApiFetch, useCurrentUserQuery, useHealthQuery } from '../api.js'
import { AppShell } from '../ui/AppShell.js'
import { useAppDispatch } from '../store.js'
import { WorkbenchActorSwitcher } from '../workbench/WorkbenchActorSwitcher.js'
import {
  WorkbenchDemoDataControls,
  WorkbenchDemoStorageAlert,
} from '../workbench/WorkbenchDemoDataControls.js'
import { clearWorkbenchSessionForLogout, onDemoActorSwitched } from '../workbench/actor-session.js'
import { resolveDemoActor } from '../workbench/actor.js'
import { ConfirmAction } from '../ui/ConfirmAction.js'
import { DesignGallery } from '../ui/DesignGallery.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { AdminHome } from './AdminHome.js'
import { authedFetch } from './authed-fetch.js'
import { failureOfError, leaveFailureText, readFailure } from './failure.js'
import { accessToken, forgetAccessToken } from './memory.js'
import { accountRecoveryPath, loginPath } from './paths.js'
import { PortalApp } from './PortalApp.js'
import { clearBusinessReturnTo } from './return-to.js'
import { WorkbenchRouteView } from './WorkbenchRoutes.js'
import { BUSINESS_HOME, isNonBusinessPath, matchWorkbenchRoute } from './workbench-routes.js'

export interface BusinessAppProps {
  fetchImpl?: typeof fetch
  /** 显式演示装配标记：只有注入 demo fetch 的入口才传 true */
  demo?: boolean
}

export function BusinessApp({ fetchImpl, demo = false }: BusinessAppProps) {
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
      signedInLanding={BUSINESS_HOME}
      home={<BusinessShell fetchImpl={fetchImpl} demo={demo} />}
    />
  )
}

function BusinessShell({ fetchImpl, demo }: { fetchImpl?: typeof fetch; demo: boolean }) {
  const dispatch = useAppDispatch()
  const [actorId, setActorId] = useState(() => resolveDemoActor().id)
  const current = useCurrentUserQuery()
  const health = useHealthQuery(undefined, { pollingInterval: 10_000 })
  const [pathname, setPathname] = useState(() => window.location.pathname)
  useEffect(() => {
    const sync = (): void => setPathname(window.location.pathname)
    window.addEventListener('popstate', sync)
    return () => window.removeEventListener('popstate', sync)
  }, [])
  // 旧业务首页（/ 与 /?tab=...）不再挂载：已登录访问时原地替换成工作台落点，不新增历史记录。
  useEffect(() => {
    if (pathname !== '/') return
    window.history.replaceState(null, '', BUSINESS_HOME)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, [pathname])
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
      clearBusinessReturnTo()
      clearWorkbenchSessionForLogout()
      window.history.pushState(null, '', loginPath('business'))
      window.dispatchEvent(new PopStateEvent('popstate'))
    } catch (caught) {
      setLeaveError(leaveFailureText(failureOfError(caught)))
    } finally {
      leavingRef.current = false
      setLeaving(false)
    }
  }
  const healthState: 'pending' | 'online' | 'offline' =
    health.data?.status === 'ok' ? 'online' : health.isError ? 'offline' : health.data !== undefined ? 'offline' : 'pending'
  const healthText =
    healthState === 'online' ? '服务正常' : healthState === 'offline' ? '服务不可用' : '服务检查中'
  const healthDotClass =
    healthState === 'online'
      ? 'ne-shell__dot'
      : healthState === 'offline'
        ? 'ne-shell__dot ne-shell__dot--off'
        : 'ne-shell__dot ne-shell__dot--pending'
  const route = matchWorkbenchRoute(pathname)
  const fullBleed = route?.kind === 'workspace' || route?.kind === 'bot'

  return (
    <AppShell
      portal="business"
      fullBleed={fullBleed}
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
        <span
          className="ne-shell__status"
          data-testid="api-status"
          data-online={healthState === 'online' ? 'true' : 'false'}
          data-state={healthState}
        >
          <span className={healthDotClass} />
          {healthText}
        </span>
      }
      headerExtra={
        <>
          {demo ? (
            <>
              <WorkbenchActorSwitcher
                value={actorId}
                onChange={(nextActorId) => {
                  const result = onDemoActorSwitched(dispatch, nextActorId)
                  setActorId(result.nextActorId)
                  // 列表页切换身份时重置为无 query 的 /workbench；详情/办案深链保留原地址。
                  if (window.location.pathname === BUSINESS_HOME) {
                    window.history.replaceState(null, '', BUSINESS_HOME)
                    window.dispatchEvent(new PopStateEvent('popstate'))
                  }
                }}
              />
              <WorkbenchDemoDataControls actorId={actorId} dispatch={dispatch} />
            </>
          ) : null}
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
        </>
      }
    >
      {demo && pathname !== '/' && !isNonBusinessPath(pathname) ? (
        <WorkbenchDemoStorageAlert pathname={pathname} dispatch={dispatch} />
      ) : null}
      {pathname !== '/' && !isNonBusinessPath(pathname) ? (
        <WorkbenchRouteView pathname={pathname} />
      ) : null}
    </AppShell>
  )
}