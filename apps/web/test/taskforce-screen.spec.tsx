// 专班屏幕（#178，规格 §22）。列表一进来就在，哪怕响应不是列表。
// 收到 STEP_UP_REQUIRED 时停在 /admin/taskforces。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { confirmAction } from './confirm.js'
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

const ROOT_ORG = {
  id: '33333333-3333-4333-8333-333333333333',
  displayName: '广州市规划和自然资源局',
  parentId: null,
  enabled: true,
  isRoot: true,
  disabledReason: null,
}

const CHILD_ORG = {
  id: '55555555-5555-4555-8555-555555555555',
  displayName: '执法监督处',
  parentId: ROOT_ORG.id,
  enabled: true,
  isRoot: false,
  disabledReason: null,
}

const USER = {
  id: '11111111-1111-4111-8111-111111111111',
  loginName: '13900001111',
  displayName: '一线用户',
  enabled: true,
  presetAdminRole: null,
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
            orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
          },
        ],
      })
    }
    if (path === '/api/admin/taskforces' && request.method === 'GET') {
      return json(options.taskforces ?? { taskforces: [TASKFORCE] })
    }
    if (path === '/api/admin/orgs' && request.method === 'GET') {
      return json({ organizations: [ROOT_ORG, CHILD_ORG] })
    }
    if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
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
    await confirmAction('taskforce-archive')
    expect(await screen.findByTestId('taskforce-step-up-required')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/taskforces')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('归档先确认：气泡写明专班和后果，点取消不发请求', async () => {
    const writes: string[] = []
    renderAt(
      screenFetch({
        onWrite: (path, method) => {
          writes.push(`${method} ${path}`)
          return json({})
        },
      }),
    )
    expect(await screen.findByTestId('taskforce-list')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('taskforce-archive'))

    const popup = await screen.findByRole('tooltip')
    expect(popup).toHaveTextContent('专项')
    expect(popup).toHaveTextContent('全部成员授予立即失效')
    expect(writes).toEqual([])
    fireEvent.click(within(popup).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument(), { timeout: 3000 })
    expect(writes).toEqual([])

    await confirmAction('taskforce-archive')
    await waitFor(() => expect(writes).toEqual([`POST /api/admin/taskforces/${TASKFORCE.id}/archive`]))
  }, SLOW_QEMU_TIMEOUT_MS)

  it('牵头组织与成员按名称选择，不要求填标识', async () => {
    renderAt(screenFetch({}))
    const lead = await screen.findByTestId('taskforce-lead')
    await waitFor(() => {
      expect(within(lead).getByRole('option', { name: /执法监督处/ })).toBeInTheDocument()
    })
    expect(within(lead).queryByRole('option', { name: new RegExp(CHILD_ORG.id) })).toBeNull()

    const member = screen.getByTestId('taskforce-user')
    await waitFor(() => {
      expect(within(member).getByRole('option', { name: /一线用户（13900001111）/ })).toBeInTheDocument()
    })
    expect(within(member).queryByRole('option', { name: new RegExp(USER.id) })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})
