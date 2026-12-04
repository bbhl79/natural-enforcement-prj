import { useEffect, useState } from 'react'
import { LoginScreen } from './LoginScreen.js'
import { accessToken } from './memory.js'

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

  if (accessToken() === null || path === '/login') {
    return <LoginScreen fetchImpl={fetchImpl} />
  }
  return <div data-testid="business-shell" />
}
