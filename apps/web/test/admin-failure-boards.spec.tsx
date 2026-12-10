// 管理端其余面板的失败提示与操作后刷新（#152 界面反馈）：会话屏、审计屏、专班屏、授权屏、角色屏。
// 浏览器测试只用 data-testid。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { confirmAction } from './confirm.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const ME = 'from-session'
const OTHER = 'other-person'
const SECADMIN = [
  'admin:enter',
  'user:read',
  'org:read',
  'role:manage',
  'grant:manage',
  'taskforce:manage',
  'session:revoke',
  'lock:clear',
  'mfa:unbind',
]
const AUDITADMIN = ['admin:enter', 'audit:read', 'audit:export']

const USER = {
  id: '11111111-1111-4111-8111-111111111111',
  loginName: '13900001111',
  displayName: '一线用户',
  enabled: true,
  presetAdminRole: null,
}

const ROOT_ORG = {
  id: '33333333-3333-4333-8333-333333333333',
  displayName: '广州市规划和自然资源局',
  parentId: null,
  enabled: true,
  isRoot: true,
  disabledReason: null,
}

const AFFILIATION = {
  id: '22222222-2222-4222-8222-222222222222',
  userId: USER.id,
  organizationId: ROOT_ORG.id,
  dataScope: 'org',
  roles: [{ code: 'field-view', preset: false }],
}

const TASKFORCE = {
  id: '44444444-4444-4444-8444-444444444444',
  displayName: '专项',
  status: 'active',
  organizations: [],
  members: [],
}

const ROLES = {
  roles: [
    {
      code: 'field-view',
      displayName: '一线查看',
      enabled: true,
      permissions: ['business:enter', 'point:read'],
      clearance: 'restricted',
      categories: ['clue'],
      preset: false,
    },
  ],
}

const GRANT_ROLES = {
  roles: [
    ...ROLES.roles,
    {
      code: 'sysadmin',
      displayName: '系统管理员',
      enabled: true,
      permissions: ['admin:enter'],
      clearance: 'routine',
      categories: [],
      preset: true,
    },
  ],
}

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

type Routes = (request: Request, path: string) => Response | Promise<Response>

function adminFetch(options: {
  permissions: readonly string[]
  code?: string
  routes: Routes
}): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/auth/me') {
      return json({
        loginName: ME,
        displayName: '安全管理员',
        portal: 'admin',
        mfaBound: true,
        stepUpExpiresAt: null,
        permissions: options.permissions,
      })
    }
    if (path === '/auth/scopes') {
      return json({
        scopes: [
          {
            scopeKind: 'orgAffiliation',
            scopeId: 'aff-actor',
            dataScope: 'all',
            roles: [
              {
                id: 'role-actor',
                code: options.code ?? 'secadmin',
                permissions: options.permissions,
                clearance: 'routine',
                categories: [],
              },
            ],
            orgs: [{ orgId: ROOT_ORG.id, displayName: ROOT_ORG.displayName }],
          },
        ],
      })
    }
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return options.routes(request, path)
  }
}

function renderAt(path: string, fetchImpl: typeof fetch): void {
  window.history.replaceState(null, '', path)
  rememberAccessToken('access-admin')
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

function person(sessions: unknown[]): unknown {
  return {
    loginName: OTHER,
    displayName: '一线',
    lockedUntil: null,
    sessions,
  }
}

const LIVE_SESSION = {
  portal: 'admin',
  createdAt: '2026-12-05T10:00:00.000Z',
  lastActivityAt: '2026-12-05T11:00:00.000Z',
  absoluteExpiresAt: '2026-12-05T22:00:00.000Z',
}

/** 契约里的一条审计记录（§20）：十个字段齐全，缺的用 null。 */
function auditRecord(eventType: string): unknown {
  return {
    occurredAt: '2026-01-01T00:00:00.000Z',
    eventType,
    success: true,
    actorLogin: null,
    actorDisplay: null,
    targetLogin: null,
    targetDisplay: null,
    sourceNote: null,
    beforeSnapshot: null,
    afterSnapshot: null,
  }
}

describe('会话屏的刷新与失败', () => {
  it('强制结束后重新拉列表，屏幕上的在线会话跟着变', async () => {
    let listed = 0
    renderAt(
      '/admin/sessions',
      adminFetch({
        permissions: SECADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/sessions' && request.method === 'GET') {
            listed += 1
            return json({ people: [person(listed === 1 ? [LIVE_SESSION] : [])] })
          }
          if (path.startsWith('/api/admin/sessions/')) return json({ revoked: 1 })
          return json({})
        },
      }),
    )
    const row = await screen.findByTestId(`session-person-${OTHER}`)
    expect(row).toHaveTextContent('管理端')
    await confirmAction('session-revoke', within(row).getByTestId('session-revoke'))

    await waitFor(() => expect(screen.getByTestId(`session-person-${OTHER}`)).toHaveTextContent('无在线会话'))
    expect(listed).toBe(2)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('被拒时给提示并保留原列表', async () => {
    let listed = 0
    renderAt(
      '/admin/sessions',
      adminFetch({
        permissions: SECADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/sessions' && request.method === 'GET') {
            listed += 1
            return json({ people: [person([LIVE_SESSION])] })
          }
          if (path.startsWith('/api/admin/sessions/')) {
            return json({ message: '目标会话已经结束', statusCode: 404 }, 404)
          }
          return json({})
        },
      }),
    )
    const row = await screen.findByTestId(`session-person-${OTHER}`)
    await confirmAction('session-revoke', within(row).getByTestId('session-revoke'))

    expect(await screen.findByTestId('session-error')).toHaveTextContent('目标会话已经结束')
    expect(screen.getByTestId(`session-person-${OTHER}`)).toHaveTextContent('管理端')
    expect(listed).toBe(1)
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('审计屏的失败', () => {
  it('查询被拒时给提示，上一轮的结果仍在', async () => {
    let queries = 0
    renderAt(
      '/admin/audit',
      adminFetch({
        permissions: AUDITADMIN,
        code: 'auditadmin',
        routes: (request, path) => {
          if (path === '/api/admin/audit' && request.method === 'GET') {
            queries += 1
            if (queries === 1) return json({ records: [auditRecord('t170.saved')] })
            return json({ message: '时间范围不合法', statusCode: 400 }, 400)
          }
          return json({})
        },
      }),
    )
    await screen.findByTestId('audit-board')
    fireEvent.change(screen.getByTestId('audit-from'), { target: { value: '2026-01-01T00:00' } })
    fireEvent.change(screen.getByTestId('audit-to'), { target: { value: '2026-01-02T00:00' } })
    fireEvent.click(screen.getByTestId('audit-query'))
    expect(await screen.findByTestId('audit-row')).toHaveAttribute('data-event-type', 't170.saved')

    fireEvent.click(screen.getByTestId('audit-query'))
    expect(await screen.findByTestId('audit-error')).toHaveTextContent('时间范围不合法')
    expect(screen.getByTestId('audit-row')).toHaveAttribute('data-event-type', 't170.saved')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('导出遇到免问窗口未开时停在本屏并说明原因', async () => {
    renderAt(
      '/admin/audit',
      adminFetch({
        permissions: AUDITADMIN,
        code: 'auditadmin',
        routes: (request, path) => {
          if (path === '/api/admin/audit/export') {
            return json({ message: '免问窗口未开', statusCode: 403, code: 'STEP_UP_REQUIRED' }, 403)
          }
          return json({ records: [] })
        },
      }),
    )
    await screen.findByTestId('audit-board')
    fireEvent.change(screen.getByTestId('audit-from'), { target: { value: '2026-01-01T00:00' } })
    fireEvent.change(screen.getByTestId('audit-to'), { target: { value: '2026-01-02T00:00' } })
    fireEvent.click(screen.getByTestId('audit-export'))

    expect(await screen.findByTestId('audit-step-up-required')).toHaveTextContent('免问窗口')
    expect(window.location.pathname).toBe('/admin/audit')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('专班屏的失败', () => {
  it('建立被拒时给提示，已填名称不清空', async () => {
    renderAt(
      '/admin/taskforces',
      adminFetch({
        permissions: SECADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/taskforces' && request.method === 'GET') return json({ taskforces: [TASKFORCE] })
          if (path === '/api/admin/orgs' && request.method === 'GET') return json({ organizations: [ROOT_ORG] })
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path === '/api/admin/taskforces' && request.method === 'POST') {
            return json({ message: '同名专班已存在', statusCode: 409 }, 409)
          }
          return json({})
        },
      }),
    )
    await screen.findByTestId('taskforce-list')
    fireEvent.change(screen.getByTestId('taskforce-name'), { target: { value: '专项行动专班' } })
    fireEvent.click(screen.getByTestId('taskforce-create'))

    expect(await screen.findByTestId('taskforce-error')).toHaveTextContent('同名专班已存在')
    expect(screen.getByTestId('taskforce-name')).toHaveValue('专项行动专班')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('授权屏的失败', () => {
  it('根归属上的角色授予挡住时，点解除只解除那条角色授予，归属不删', async () => {
    const calls: string[] = []
    renderAt(
      '/admin/grants',
      adminFetch({
        permissions: SECADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path === '/api/admin/orgs' && request.method === 'GET') return json({ organizations: [ROOT_ORG] })
          if (path === '/api/admin/affiliations' && request.method === 'GET') {
            return json({ affiliations: [AFFILIATION] })
          }
          if (path === '/api/admin/taskforces' && request.method === 'GET') return json({ taskforces: [] })
          if (path === '/api/admin/roles' && request.method === 'GET') return json(GRANT_ROLES)
          calls.push(`${request.method} ${path}`)
          if (request.method === 'POST' && path.endsWith('/grants')) {
            return json(
              {
                message: '还有挡路关系',
                statusCode: 409,
                code: 'ADMIN_ROLE_GRANT_BLOCKED',
                grants: [
                  {
                    kind: 'affiliation',
                    loginName: USER.loginName,
                    organizationName: ROOT_ORG.displayName,
                    affiliationId: AFFILIATION.id,
                    rootAffiliation: true,
                    roleCodes: ['field-view'],
                  },
                ],
              },
              409,
            )
          }
          return json({ id: AFFILIATION.id, removed: true })
        },
      }),
    )
    await screen.findByTestId('grant-board')
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    await screen.findByTestId(`affiliation-row-${AFFILIATION.id}`)
    fireEvent.change(screen.getByTestId('affiliation-role'), { target: { value: 'sysadmin' } })
    fireEvent.click(screen.getByTestId('role-grant'))
    expect(await screen.findByTestId('grant-blockers')).toBeInTheDocument()
    expect(screen.getByTestId('grant-error')).toHaveTextContent('还有挡路关系')
    expect(calls).toEqual([`POST /api/admin/affiliations/${AFFILIATION.id}/grants`])

    fireEvent.click(screen.getByTestId('grant-blocker-remove'))
    const popup = await screen.findByRole('tooltip')
    expect(popup).toHaveTextContent('根归属保留')
    fireEvent.click(within(popup).getByRole('button', { name: '解除' }))

    await waitFor(() =>
      expect(calls).toContain(`DELETE /api/admin/affiliations/${AFFILIATION.id}/grants/field-view`),
    )
    expect(calls).not.toContain(`DELETE /api/admin/affiliations/${AFFILIATION.id}`)
    await waitFor(() => expect(screen.queryByTestId('grant-blockers')).not.toBeInTheDocument())
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('角色屏的失败', () => {
  it('停用被授予挡住时列出挡路授予并给提示', async () => {
    renderAt(
      '/admin/roles',
      adminFetch({
        permissions: SECADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/roles' && request.method === 'GET') return json(ROLES)
          if (path === '/api/admin/roles/field-view/disable') {
            return json(
              {
                message: '还有授予挡着，不能停用',
                statusCode: 409,
                grants: [
                  {
                    kind: 'affiliation',
                    loginName: USER.loginName,
                    organizationName: '下级组织',
                    affiliationId: 'aff-child',
                    rootAffiliation: false,
                    roleCodes: ['field-view'],
                  },
                ],
              },
              409,
            )
          }
          return json({})
        },
      }),
    )
    const row = await screen.findByTestId('role-row-field-view')
    fireEvent.click(within(row).getByTestId('role-disable'))

    expect(await screen.findByTestId('role-error')).toHaveTextContent('还有授予挡着，不能停用')
    expect(screen.getByTestId('role-disable-blockers')).toHaveTextContent('下级组织')
    expect(screen.getByTestId('role-enabled-field-view')).toHaveTextContent('启用')
  }, SLOW_QEMU_TIMEOUT_MS)
})
