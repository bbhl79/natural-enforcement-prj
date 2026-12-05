// 专班屏幕（#178，规格 §22）。列表一进来就在，哪怕响应不是列表。
// 收到 STEP_UP_REQUIRED 时停在 /admin/taskforces。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  window.history.replaceState(null, '', '/')
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const TASKFORCE = {
  id: '44444444-4444-4444-8444-444444444444',
  displayName: '专项',
  status: 'active',
  organizations: [],
  members: [],
}

function renderAt(fetchImpl: typeof fetch): void {
  rememberAccessToken('access-sec')
  window.history.replaceState(null, '', '/admin/taskforces')
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

function screenFetch(options: {
  taskforces?: unknown
  onWrite?: (path: string, method: string) => Response
}): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/auth/me') {
      return json({
        loginName: 'from-session',
        displayName: '安全管理员',
        portal: 'admin',
        mfaBound: true,
        stepUpExpiresAt: null,
        permissions: ['admin:enter', 'taskforce:manage'],
      })
    }
    if (path === '/auth/scopes') {
      return json({
        scopes: [
          {
            scopeKind: 'orgAffiliation',
            scopeId: 'aff-sec',
            dataScope: 'all',
            roles: [
              {
                id: 'role-sec',
                code: 'secadmin',
                permissions: ['admin:enter', 'taskforce:manage'],
                clearance: 'routine',
                categories: [],
              },
            ],
            orgs: [{ orgId: 'org-root', displayName: '根组织' }],
          },
        ],
      })
    }
    if (path === '/api/admin/taskforces' && request.method === 'GET') {
      return json(options.taskforces ?? { taskforces: [TASKFORCE] })
    }
    if (path.startsWith('/api/admin/taskforces') && request.method !== 'GET') {
      return options.onWrite?.(path, request.method) ?? json({})
    }
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
}

describe('专班屏幕', () => {
  it('列表响应不是专班列表时，专班屏和三个动作仍然在', async () => {
    renderAt(screenFetch({ taskforces: {} }))
    expect(await screen.findByTestId('taskforce-list')).toBeInTheDocument()
    expect(screen.getByTestId('taskforce-create')).toBeInTheDocument()
    expect(screen.getByTestId('taskforce-members')).toBeInTheDocument()
    expect(screen.getByTestId('taskforce-archive')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('窗口未开时停在 /admin/taskforces', async () => {
    renderAt(
      screenFetch({
        onWrite: () => json({ message: '免问窗口未开', statusCode: 403, code: 'STEP_UP_REQUIRED' }, 403),
      }),
    )
    expect(await screen.findByTestId('taskforce-list')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('taskforce-archive'))
    expect(await screen.findByTestId('taskforce-step-up-required')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/taskforces')
  }, SLOW_QEMU_TIMEOUT_MS)
})
