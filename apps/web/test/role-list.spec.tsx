// 角色屏幕（#173，规格 §22）。只替换 role-list。预置角色没有动作。
// 收到 STEP_UP_REQUIRED 时停在本屏。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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

const ROLES = {
  roles: [
    {
      code: 'secadmin',
      displayName: '安全管理员',
      enabled: true,
      permissions: ['role:manage'],
      clearance: 'routine',
      categories: [],
      preset: true,
    },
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

function roleFetch(options: { rolesDelayMs?: number } = {}): typeof fetch {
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
        permissions: ['admin:enter', 'role:manage'],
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
                permissions: ['admin:enter', 'role:manage'],
                clearance: 'routine',
                categories: [],
              },
            ],
            orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
          },
        ],
      })
    }
    if (path === '/api/admin/roles' && request.method === 'GET') {
      // 角色列表迟到时，断言要落在「还没取回」的窗口里。
      if (options.rolesDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.rolesDelayMs))
      }
      return json(ROLES)
    }
    if (path === '/api/admin/roles/field-view/disable') {
      return json({ message: '免问窗口未开', statusCode: 403, code: 'STEP_UP_REQUIRED' }, 403)
    }
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
}

describe('角色屏幕', () => {
  it('列出标识、中文名、启用、权限点和主体许可；预置行没有动作；窗口未开时停在本屏', async () => {
    rememberAccessToken('access-sec')
    window.history.replaceState(null, '', '/admin/roles')
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={roleFetch()} />
      </WebProviders>,
    )
    expect(await screen.findByTestId('role-list')).toBeInTheDocument()
    expect(screen.getByTestId('role-create')).toHaveAccessibleName('建立')
    expect(await screen.findByTestId('role-code-field-view')).toHaveTextContent('field-view')
    expect(screen.getByTestId('role-name-field-view')).toHaveTextContent('一线查看')
    expect(screen.getByTestId('role-enabled-field-view')).toHaveTextContent('启用')
    // 权限点、密级、范畴显示中文名，不把契约里的英文标识摆上界面。
    expect(screen.getByTestId('role-permissions-field-view')).toHaveTextContent('进入一线业务、查看点位')
    expect(screen.getByTestId('role-clearance-field-view')).toHaveTextContent('受限 线索')
    expect(screen.getByTestId('role-permissions-secadmin')).toHaveTextContent('管理角色')
    expect(screen.getByTestId('role-clearance-secadmin')).toHaveTextContent('常规')
    const preset = within(screen.getByTestId('role-row-secadmin'))
    expect(preset.queryByTestId('role-edit')).not.toBeInTheDocument()
    expect(preset.queryByTestId('role-disable')).not.toBeInTheDocument()
    expect(preset.queryByTestId('role-enable')).not.toBeInTheDocument()
    const custom = within(screen.getByTestId('role-row-field-view'))
    expect(custom.getByTestId('role-edit')).toHaveAccessibleName('修改')
    expect(custom.getByTestId('role-disable')).toHaveAccessibleName('停用')
    fireEvent.click(custom.getByTestId('role-disable'))
    expect(await screen.findByTestId('role-step-up-required')).toBeInTheDocument()
    expect(screen.getByTestId('role-list')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/roles')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('角色列表还没取回时不谎称暂无角色', async () => {
    // 角色列表迟到，断言落在「还没取回」的窗口里（CI 上正是这个窗口红过）。
    rememberAccessToken('access-sec')
    window.history.replaceState(null, '', '/admin/roles')
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={roleFetch({ rolesDelayMs: 1000 })} />
      </WebProviders>,
    )
    expect(await screen.findByTestId('role-list')).toBeInTheDocument()
    expect(screen.getByTestId('role-list-loading')).toBeInTheDocument()
    expect(screen.queryByText('暂无角色')).not.toBeInTheDocument()
    expect(await screen.findByTestId('role-code-field-view', {}, { timeout: 10_000 })).toHaveTextContent(
      'field-view',
    )
    expect(screen.queryByTestId('role-list-loading')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('修改表单里的密级下拉和范畴勾选显示中文名，值仍是契约里的标识', async () => {
    rememberAccessToken('access-sec')
    window.history.replaceState(null, '', '/admin/roles')
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={roleFetch()} />
      </WebProviders>,
    )
    fireEvent.click(await screen.findByTestId('role-edit'))

    const clearance = screen.getByTestId('role-clearance')
    expect(clearance).toHaveValue('restricted')
    expect(
      Array.from(within(clearance).getAllByRole('option')).map((option) => option.textContent),
    ).toEqual(['常规', '受限', '受控'])
    expect(screen.getByLabelText('举报人')).toHaveAttribute('data-testid', 'role-category-informant')
    expect(screen.getByLabelText('线索')).toHaveAttribute('data-testid', 'role-category-clue')
    expect(screen.getByLabelText('图斑')).toHaveAttribute('data-testid', 'role-category-parcel')
    expect(screen.getByLabelText('查看点位')).toHaveAttribute('data-testid', 'role-permission-point:read')
  }, SLOW_QEMU_TIMEOUT_MS)
})
