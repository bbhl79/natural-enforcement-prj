import { Button } from 'antd'
import { AUTH_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { accessToken, forgetAccessToken } from './memory.js'
import { accountPasswordPath, loginPath } from './paths.js'

export function AdminSessionBar({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const leave = (path: string, body?: string): void => {
    const token = accessToken()
    forgetAccessToken()
    window.history.pushState(null, '', loginPath('admin'))
    window.dispatchEvent(new PopStateEvent('popstate'))
    void fetchImpl(new URL(path, resolveApiBaseUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body } : {}),
    })
  }

  return (
    <div data-testid="admin-session-bar">
      <Button
        data-testid="change-password"
        htmlType="button"
        onClick={() => {
          window.history.pushState(null, '', accountPasswordPath('admin'))
          window.dispatchEvent(new PopStateEvent('popstate'))
        }}
      >
        改密
      </Button>
      <Button
        data-testid="logout"
        htmlType="button"
        onClick={() => leave(AUTH_ROUTES.logout, JSON.stringify({ portal: 'admin' }))}
      >
        登出
      </Button>
      <Button data-testid="logout-all" htmlType="button" onClick={() => leave(AUTH_ROUTES.logoutAll)}>
        退出全部
      </Button>
    </div>
  )
}
