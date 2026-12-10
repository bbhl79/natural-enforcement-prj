// 授权屏幕（#174，规格 §22）。只替换 grant-board。
// 挡路关系列出来，界面不自己删。窗口未开时停在 /admin/grants。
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

const SECOND_AFFILIATION = {
  id: '77777777-7777-4777-8777-777777777777',
  userId: USER.id,
  organizationId: CHILD_ORG.id,
  dataScope: 'subtree',
  roles: [
    { code: 'field-edit', preset: false },
    { code: 'field-view', preset: false },
  ],
}

const TASKFORCE_ID = '66666666-6666-4666-8666-666666666666'
const MEMBERSHIP_ID = '55555555-5555-4555-8555-555555555555'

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
  taskforces?: unknown
  taskforceStatus?: number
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
    if (path === '/api/admin/taskforces' && request.method === 'GET') {
      if (options.taskforceStatus !== undefined) {
        return json({ message: '没有这个权限', statusCode: options.taskforceStatus }, options.taskforceStatus)
      }
      return json({ taskforces: options.taskforces ?? [] })
    }
    if (path.startsWith('/api/admin/affiliations')) {
      const body = request.headers.get('content-type') ? (JSON.parse(await request.clone().text()) as unknown) : null
      return options.onWrite?.(path, request.method, body) ?? json({})
    }
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
}

/** 挡路关系的解除要过一道确认：先点「解除」，再点气泡里的「解除」。 */
async function confirmBlockerRemoval(): Promise<void> {
  fireEvent.click(screen.getByTestId('grant-blocker-remove'))
  const popup = await screen.findByRole('tooltip')
  fireEvent.click(within(popup).getByRole('button', { name: '解除' }))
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
    const membershipId = MEMBERSHIP_ID
    const taskforceId = TASKFORCE_ID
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
    await confirmBlockerRemoval()
    await waitFor(() => {
      expect(calls).toContain(`DELETE /api/admin/taskforces/${taskforceId}/members/${membershipId}`)
    })
    expect(screen.getByTestId(`affiliation-row-${AFFILIATION.id}`)).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('组织归属挡路关系点解除后真的解除那条归属，拒绝授予时不自己删', async () => {
    const calls: string[] = []
    renderAt(
      boardFetch({
        affiliations: [AFFILIATION, SECOND_AFFILIATION],
        onWrite: (path, method) => {
          calls.push(`${method} ${path}`)
          if (method === 'POST' && path.endsWith('/grants')) {
            return json(
              {
                message: '还有挡路关系',
                statusCode: 409,
                code: 'ADMIN_ROLE_GRANT_BLOCKED',
                grants: [
                  { kind: 'affiliation', loginName: USER.loginName, organizationName: CHILD_ORG.displayName },
                ],
              },
              409,
            )
          }
          return json({ id: SECOND_AFFILIATION.id, removed: true })
        },
      }),
    )
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    expect(await screen.findByTestId(`affiliation-row-${SECOND_AFFILIATION.id}`)).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('role-grant'))
    expect(await screen.findByTestId('grant-blockers')).toBeInTheDocument()
    // 拒绝授予只列出挡路关系：一条归属都没有被删。
    expect(calls).toEqual([`POST /api/admin/affiliations/${AFFILIATION.id}/grants`])
    expect(screen.getByTestId(`affiliation-row-${SECOND_AFFILIATION.id}`)).toBeInTheDocument()

    await confirmBlockerRemoval()
    await waitFor(() => {
      expect(calls).toContain(`DELETE /api/admin/affiliations/${SECOND_AFFILIATION.id}`)
    })
    await waitFor(() => expect(screen.queryByTestId('grant-blockers')).not.toBeInTheDocument())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('多条归属时动作作用于选中的那条，解除角色可以选任意一个', async () => {
    const calls: Array<{ call: string; body: unknown }> = []
    renderAt(
      boardFetch({
        affiliations: [AFFILIATION, SECOND_AFFILIATION],
        onWrite: (path, method, body) => {
          calls.push({ call: `${method} ${path}`, body })
          return json({})
        },
      }),
    )
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    expect(await screen.findByTestId(`affiliation-row-${SECOND_AFFILIATION.id}`)).toBeInTheDocument()

    fireEvent.click(screen.getByTestId(`affiliation-select-${SECOND_AFFILIATION.id}`))
    fireEvent.click(screen.getByTestId('scope-narrow'))
    await waitFor(() => {
      expect(calls).toContainEqual({
        call: `POST /api/admin/affiliations/${SECOND_AFFILIATION.id}/scope`,
        body: { dataScope: 'org' },
      })
    })

    fireEvent.change(screen.getByTestId('role-select'), { target: { value: 'field-view' } })
    fireEvent.click(screen.getByTestId('role-revoke'))
    await waitFor(() => {
      expect(calls).toContainEqual({
        call: `DELETE /api/admin/affiliations/${SECOND_AFFILIATION.id}/grants/field-view`,
        body: null,
      })
    })
    expect(calls.some(({ call }) => call.includes(AFFILIATION.id))).toBe(false)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('列出专班成员，可对其授予和解除角色', async () => {
    const calls: Array<{ call: string; body: unknown }> = []
    const base = boardFetch({
      taskforces: [
        {
          id: TASKFORCE_ID,
          displayName: '专项行动专班',
          status: 'active',
          organizations: [],
          members: [
            {
              id: MEMBERSHIP_ID,
              userId: USER.id,
              loginName: USER.loginName,
              displayName: USER.displayName,
              roles: [{ code: 'tf-view' }],
            },
          ],
        },
      ],
    })
    renderAt(async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path.startsWith('/api/admin/taskforces/')) {
        const body = request.headers.get('content-type')
          ? (JSON.parse(await request.clone().text()) as unknown)
          : null
        calls.push({ call: `${request.method} ${path}`, body })
        return json({})
      }
      return base(input, init)
    })
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    const row = await screen.findByTestId(`taskforce-member-row-${MEMBERSHIP_ID}`)
    expect(row).toHaveTextContent('专项行动专班')
    expect(screen.getByTestId(`taskforce-member-roles-${MEMBERSHIP_ID}`)).toHaveTextContent('tf-view')

    fireEvent.click(screen.getByTestId(`taskforce-member-select-${MEMBERSHIP_ID}`))
    expect(screen.getByTestId('scope-narrow')).toBeDisabled()
    fireEvent.change(screen.getByTestId('affiliation-role'), { target: { value: 'tf-edit' } })
    fireEvent.click(screen.getByTestId('role-grant'))
    await waitFor(() => {
      expect(calls).toContainEqual({
        call: `POST /api/admin/taskforces/${TASKFORCE_ID}/members/${MEMBERSHIP_ID}/grants`,
        body: { roleCode: 'tf-edit' },
      })
    })

    fireEvent.change(screen.getByTestId('role-select'), { target: { value: 'tf-view' } })
    fireEvent.click(screen.getByTestId('role-revoke'))
    await waitFor(() => {
      expect(calls).toContainEqual({
        call: `DELETE /api/admin/taskforces/${TASKFORCE_ID}/members/${MEMBERSHIP_ID}/grants/tf-view`,
        body: null,
      })
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('没有专班管理权限时说明专班成员列不出，授权屏其余部分照常', async () => {
    renderAt(boardFetch({ taskforceStatus: 403 }))
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    expect(await screen.findByTestId(`affiliation-row-${AFFILIATION.id}`)).toBeInTheDocument()
    expect(await screen.findByTestId('grant-taskforce-note')).toHaveTextContent('没有专班管理权限')
    expect(screen.queryByTestId('grant-error')).not.toBeInTheDocument()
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

  it('解除组织归属先确认：气泡写明组织和后果，点取消不发请求', async () => {
    const calls: string[] = []
    renderAt(
      boardFetch({
        onWrite: (path, method) => {
          calls.push(`${method} ${path}`)
          return json({ id: AFFILIATION.id, removed: true })
        },
      }),
    )
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    await screen.findByTestId(`affiliation-row-${AFFILIATION.id}`)
    fireEvent.click(screen.getByTestId('affiliation-remove'))

    const popup = await screen.findByRole('tooltip')
    expect(popup).toHaveTextContent('广州市规划和自然资源局')
    expect(popup).toHaveTextContent('角色授予会一并解除')
    expect(calls).toEqual([])
    fireEvent.click(within(popup).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument(), { timeout: 3000 })
    expect(calls).toEqual([])

    await confirmAction('affiliation-remove')
    await waitFor(() => expect(calls).toEqual([`DELETE /api/admin/affiliations/${AFFILIATION.id}`]))
  }, SLOW_QEMU_TIMEOUT_MS)

  it('归属上的三员角色显示中文名，自定义角色仍显示标识', async () => {
    renderAt(
      boardFetch({
        affiliations: [
          {
            ...AFFILIATION,
            roles: [
              { code: 'sysadmin', preset: true },
              { code: 'field-view', preset: false },
            ],
          },
        ],
      }),
    )
    expect(await screen.findByTestId('grant-board')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('grant-user'), { target: { value: USER.id } })
    const roles = await screen.findByTestId(`affiliation-roles-${AFFILIATION.id}`)
    expect(roles).toHaveTextContent('系统管理员')
    expect(roles).not.toHaveTextContent('sysadmin')
    expect(roles).toHaveTextContent('field-view')

    const picker = screen.getByTestId('role-select')
    expect(within(picker).getByRole('option', { name: '系统管理员' })).toHaveValue('sysadmin')
    expect(within(picker).getByRole('option', { name: 'field-view' })).toHaveValue('field-view')
  }, SLOW_QEMU_TIMEOUT_MS)
})
