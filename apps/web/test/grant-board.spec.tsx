// 授权屏幕（#174，规格 §22）。只替换 grant-board。
// 挡路关系列出来，界面不自己删。窗口未开时停在 /admin/grants。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

const USER = {
  id: '11111111-1111-4111-8111-111111111111',
  loginName: '13900001111',
  displayName: '一线用户',
  enabled: true,
  presetAdminRole: null,
}

const AFFILIATION = {
  id: '22222222-2222-4222-8222-222222222222',
  userId: USER.id,
  organizationId: '33333333-3333-4333-8333-333333333333',
  dataScope: 'org',
  roles: [{ code: 'field-view', preset: false }],
}

const ROOT_ORG = {
  id: AFFILIATION.organizationId,
  displayName: '广州市规划和自然资源局',
  parentId: null,
  enabled: true,
  isRoot: true,
  disabledReason: null,
}

const CHILD_ORG = {
  id: '44444444-4444-4444-8444-444444444444',
  displayName: '越秀分局',
  parentId: ROOT_ORG.id,
  enabled: true,
  isRoot: false,
  disabledReason: null,
}

function renderAt(fetchImpl: typeof fetch): void {
  rememberAccessToken('access-sec')
  window.history.replaceState(null, '', '/admin/grants')
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

function boardFetch(options: {
  users?: unknown
  affiliations?: unknown
  onWrite?: (path: string, method: string, body: unknown) => Response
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
        permissions: ['admin:enter', 'grant:manage', 'user:read'],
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
                permissions: ['admin:enter', 'grant:manage'],
                clearance: 'routine',
                categories: [],
              },
            ],
            orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
          },
        ],
      })
    }
    if (path === '/api/admin/users' && request.method === 'GET') return json({ users: options.users ?? [USER] })
    if (path === '/api/admin/orgs' && request.method === 'GET') {
      return json({ organizations: [ROOT_ORG, CHILD_ORG] })
    }
    if (path === '/api/admin/affiliations' && request.method === 'GET') {
      return json({ affiliations: options.affiliations ?? [AFFILIATION] })
    }
    if (path.startsWith('/api/admin/affiliations')) {
      const body = request.headers.get('content-type') ? (JSON.parse(await request.clone().text()) as unknown) : null
      return options.onWrite?.(path, request.method, body) ?? json({})
    }
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
}

describe('授权屏幕', () => {
  it('列出归属，动作都在；挡路关系出现后原行还在', async () => {
    renderAt(
      boardFetch({
        onWrite: (path) => {
          if (path.endsWith('/grants')) {
            return json(
              {
                message: '还有挡路关系',
                statusCode: 409,
                code: 'ADMIN_ROLE_GRANT_BLOCKED',
                grants: [{ kind: 'affiliation', loginName: USER.loginName, organizationName: '下级组织' }],
              },
              409,
            )
          }
          return json({})
        },
      }),
    )
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    expect(await screen.findByTestId(`affiliation-row-${AFFILIATION.id}`)).toBeInTheDocument()
    expect(screen.getByTestId('affiliation-create')).toBeInTheDocument()
    expect(screen.getByTestId('affiliation-remove')).toBeInTheDocument()
    expect(screen.getByTestId('scope-narrow')).toBeInTheDocument()
    expect(screen.getByTestId('scope-widen')).toBeInTheDocument()
    expect(screen.getByTestId('role-grant')).toBeInTheDocument()
    expect(screen.getByTestId('role-revoke')).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('role-grant'))
    expect(await screen.findByTestId('grant-blockers')).toBeInTheDocument()
    expect(screen.getByTestId('grant-blocker-remove')).toBeInTheDocument()
    expect(screen.getByTestId(`affiliation-row-${AFFILIATION.id}`)).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('专班挡路关系要点解除才走专班接口，拒绝授予时不自己删', async () => {
    const calls: string[] = []
    const membershipId = '55555555-5555-4555-8555-555555555555'
    const taskforceId = '66666666-6666-4666-8666-666666666666'
    const base = boardFetch({
      onWrite: (path, method) => {
        calls.push(`${method} ${path}`)
        if (path.endsWith('/grants')) {
          return json(
            {
              message: '还有挡路关系',
              statusCode: 409,
              code: 'ADMIN_ROLE_GRANT_BLOCKED',
              grants: [{ kind: 'taskforce', loginName: USER.loginName }],
            },
            409,
          )
        }
        return json({})
      },
    })
    const listed = {
      taskforces: [
        {
          id: taskforceId,
          displayName: '专项',
          status: 'active',
          organizations: [],
          members: [
            {
              id: membershipId,
              userId: USER.id,
              loginName: USER.loginName,
              displayName: USER.displayName,
              roles: [],
            },
          ],
        },
      ],
    }
    renderAt(async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/api/admin/taskforces' && request.method === 'GET') return json(listed)
      if (path.startsWith('/api/admin/taskforces/')) {
        calls.push(`${request.method} ${path}`)
        return json({ id: membershipId, removed: true })
      }
      return base(input, init)
    })
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    expect(await screen.findByTestId(`affiliation-row-${AFFILIATION.id}`)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('role-grant'))
    expect(await screen.findByTestId('grant-blockers')).toBeInTheDocument()
    expect(calls.some((call) => call.startsWith('DELETE'))).toBe(false)
    expect(screen.getByTestId(`affiliation-row-${AFFILIATION.id}`)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('grant-blocker-remove'))
    await waitFor(() => {
      expect(calls).toContain(`DELETE /api/admin/taskforces/${taskforceId}/members/${membershipId}`)
    })
    expect(screen.getByTestId(`affiliation-row-${AFFILIATION.id}`)).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('窗口未开时停在 /admin/grants', async () => {
    renderAt(
      boardFetch({
        onWrite: () => json({ message: '免问窗口未开', statusCode: 403, code: 'STEP_UP_REQUIRED' }, 403),
      }),
    )
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    expect(await screen.findByTestId(`affiliation-row-${AFFILIATION.id}`)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('scope-widen'))
    expect(await screen.findByTestId('grant-step-up-required')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/grants')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('列表响应不是归属列表时，授权屏仍然在', async () => {
    renderAt(boardFetch({ users: {}, affiliations: {} }))
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    expect(screen.getByTestId('grant-user')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('组织按名称选择，归属行显示组织名而不是标识', async () => {
    renderAt(boardFetch({}))
    const picker = await screen.findByTestId('affiliation-organization')
    await waitFor(() => {
      expect(within(picker).getByRole('option', { name: /越秀分局/ })).toBeInTheDocument()
    })
    expect(within(picker).getByRole('option', { name: /广州市规划和自然资源局/ })).toBeInTheDocument()
    expect(within(picker).queryByRole('option', { name: new RegExp(CHILD_ORG.id) })).toBeNull()

    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    const row = await screen.findByTestId(`affiliation-row-${AFFILIATION.id}`)
    expect(row).toHaveTextContent('广州市规划和自然资源局')
    expect(row).not.toHaveTextContent(AFFILIATION.id)
    expect(row).not.toHaveTextContent(AFFILIATION.organizationId)
  }, SLOW_QEMU_TIMEOUT_MS)
})
