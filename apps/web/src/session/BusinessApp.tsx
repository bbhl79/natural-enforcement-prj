import { useEffect, useState } from 'react'
import { Button } from 'antd'
import { AUTH_ROUTES } from '@ne/contracts'
import { LoginScreen } from './LoginScreen.js'
import { accessToken, forgetAccessToken } from './memory.js'

export interface BusinessAppProps {
  fetchImpl?: typeof fetch
}

function currentPath(): string {
  return window.location.pathname
}

export function BusinessApp({ fetchImpl }: BusinessAppProps) {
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

  const leave = async (path: string, body?: string): Promise<void> => {
    const token = accessToken()
    await (fetchImpl ?? fetch)(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body } : {}),
    })
    forgetAccessToken()
    window.history.pushState(null, '', '/login')
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  if (!signedIn) return <LoginScreen fetchImpl={fetchImpl} />
  return (
    <div data-testid="business-shell">
      <Button data-testid="change-password" htmlType="button">
        改密
      </Button>
      <Button
        data-testid="logout"
        htmlType="button"
        onClick={() => void leave(AUTH_ROUTES.logout, JSON.stringify({ portal: 'business' }))}
      >
        登出
      </Button>
      <Button data-testid="logout-all" htmlType="button" onClick={() => void leave(AUTH_ROUTES.logoutAll)}>
        退出全部
      </Button>
    </div>
  )
}
