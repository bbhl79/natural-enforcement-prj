import { useEffect } from 'react'
import { useCallerScopesQuery } from '../api.js'
import { AdminSessionBar } from './AdminSessionBar.js'
import { adminLanding } from './landing.js'
import { loginPath } from './paths.js'
import { accessToken, forgetAccessToken } from './memory.js'

const MENU_PATHS = new Set(['/admin/orgs', '/admin/users', '/admin/audit'])

export function AdminHome({ onSignedOut }: { onSignedOut?: () => void }) {
  const scopes = useCallerScopesQuery()
  const landing = scopes.data ? adminLanding(scopes.data.scopes) : undefined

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
  if (!MENU_PATHS.has(path)) return <AdminSessionBar />
  return (
    <>
      <AdminSessionBar />
      <div data-testid="admin-menu-unavailable" />
    </>
  )
}
