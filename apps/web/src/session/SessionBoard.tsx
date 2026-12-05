import { useEffect, useState } from 'react'
import { Button } from 'antd'
import { ADMIN_SESSION_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl, useCurrentUserQuery } from '../api.js'
import { accessToken } from './memory.js'

interface LiveSession {
  portal: 'admin' | 'business'
  createdAt: string
  lastActivityAt: string
  absoluteExpiresAt: string
}

interface Person {
  loginName: string
  displayName: string
  lockedUntil: string | null
  sessions: LiveSession[]
}

function isPersonList(value: unknown): value is Person[] {
  return Array.isArray(value)
}

function actionPath(action: 'unlock' | 'revoke' | 'unbind', loginName: string): string {
  const route =
    action === 'unlock'
      ? ADMIN_SESSION_ROUTES.unlock
      : action === 'revoke'
        ? ADMIN_SESSION_ROUTES.revoke
        : ADMIN_SESSION_ROUTES.unbind
  return route.replace(':userId', encodeURIComponent(loginName))
}

export function SessionBoard({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const current = useCurrentUserQuery()
  const [people, setPeople] = useState<Person[]>([])

  useEffect(() => {
    let cancelled = false
    const token = accessToken()
    void fetchImpl(new URL(ADMIN_SESSION_ROUTES.list, resolveApiBaseUrl()), {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
      .then(async (response) => {
        const body = (await response.json().catch(() => null)) as { people?: unknown } | null
        if (!cancelled && body && isPersonList(body.people)) setPeople(body.people)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [fetchImpl])

  const act = async (loginName: string, action: 'unlock' | 'revoke' | 'unbind'): Promise<void> => {
    const token = accessToken()
    const response = await fetchImpl(new URL(actionPath(action, loginName), resolveApiBaseUrl()), {
      method: 'POST',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
    if (response.status !== 403) return
    const body = (await response.json().catch(() => null)) as { code?: string } | null
    if (body?.code === 'STEP_UP_REQUIRED') return
  }

  const mine = current.data?.loginName
  return (
    <div data-testid="session-board">
      {people.map((person) => (
        <div key={person.loginName} data-testid={`session-person-${person.loginName}`}>
          <span>{person.loginName}</span>
          <span>{person.displayName}</span>
          <span>{person.lockedUntil ?? ''}</span>
          {person.sessions.map((session) => (
            <span key={`${person.loginName}-${session.portal}-${session.createdAt}`}>
              {session.portal} {session.createdAt} {session.lastActivityAt} {session.absoluteExpiresAt}
            </span>
          ))}
          {person.loginName === mine ? null : (
            <>
              <Button
                data-testid="session-unlock"
                htmlType="button"
                onClick={() => void act(person.loginName, 'unlock')}
              >
                提前解锁
              </Button>
              <Button
                data-testid="session-revoke"
                htmlType="button"
                onClick={() => void act(person.loginName, 'revoke')}
              >
                强制结束
              </Button>
              <Button data-testid="mfa-unbind" htmlType="button" onClick={() => void act(person.loginName, 'unbind')}>
                解除绑定
              </Button>
            </>
          )}
        </div>
      ))}
    </div>
  )
}
