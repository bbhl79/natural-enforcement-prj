// 用户屏幕（#172，规格 §22）。只替换 /admin/users 的占位。
// 浏览器测试只用 data-testid。登录名不从显示名带出，口令提交后不再留在输入里。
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

const ROW = {
  id: '11111111-1111-4111-8111-111111111111',
  loginName: '13900001111',
  displayName: '一线用户',
  enabled: true,
  presetAdminRole: null,
}

function renderAt(path: string, fetchImpl: typeof fetch): void {
  window.history.replaceState(null, '', path)
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

function adminFetch(options: {
  permissions: readonly string[]
  users?: unknown
  onWrite?: (path: string, body: unknown) => Response
}): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/auth/me') {
      return json({
        loginName: 'from-session',
        displayName: 'actor',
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
                code: 'sysadmin',
                permissions: options.permissions,
                clearance: 'routine',
                categories: [],
              },
            ],
            orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
          },
        ],
      })
    }
    if (path === '/api/admin/users' && request.method === 'GET') {
      return json({ users: options.users ?? [ROW] })
    }
    if (path.startsWith('/api/admin/users') && request.method === 'POST') {
      const body = JSON.parse(await request.clone().text()) as unknown
      return options.onWrite?.(path, body) ?? json({})
    }
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
}

describe('用户屏幕', () => {
  it('user:manage 看到列和五个动作；登录名不跟显示名，口令提交成功后输入为空', async () => {
    const writes: Array<{ path: string; body: unknown }> = []
    rememberAccessToken('access-manage')
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: ['admin:enter', 'user:manage'],
        onWrite: (path, body) => {
          writes.push({ path, body })
          if (path === '/api/admin/users') {
            return json(
              {
                id: '22222222-2222-4222-8222-222222222222',
                loginName: 'zhangsan',
                displayName: '张三',
                enabled: true,
              },
              201,
            )
          }
          if (path.endsWith('/reset-password')) {
            return json({ id: ROW.id, mustChangePassword: true })
          }
          return json({})
        },
      }),
    )

    const row = await screen.findByTestId(`user-row-${ROW.id}`)
    expect(screen.getByTestId('user-list')).toBeInTheDocument()
    expect(row).toHaveAttribute('data-login-name', '13900001111')
    expect(row).toHaveAttribute('data-display-name', '一线用户')
    expect(row).toHaveAttribute('data-enabled', 'true')
    expect(row).toHaveAttribute('data-preset-role', '')
    for (const action of ['user-create', 'user-rename', 'user-disable', 'user-enable', 'user-reset-password']) {
      expect(screen.getByTestId(action)).toBeInTheDocument()
    }
    expect(screen.queryByTestId('org-tree')).not.toBeInTheDocument()
    // 没有选中行时没有操作对象：动作按钮禁用，并说明要先选择用户。
    expect(screen.getByText('请先选择用户。')).toBeInTheDocument()
    for (const action of ['user-rename', 'user-disable', 'user-enable', 'user-reset-password']) {
      expect(screen.getByTestId(action)).toBeDisabled()
    }

    fireEvent.change(screen.getByTestId('user-create-display-name'), { target: { value: '张三' } })
    expect(screen.getByTestId('user-create-login-name')).toHaveValue('')
    fireEvent.change(screen.getByTestId('user-create-login-name'), { target: { value: 'zhangsan' } })
    fireEvent.change(screen.getByTestId('user-create-password'), { target: { value: 'Abcd1234!' } })
    fireEvent.click(screen.getByTestId('user-create'))
    await waitFor(() => expect(writes.some((item) => item.path === '/api/admin/users')).toBe(true))
    expect(writes.find((item) => item.path === '/api/admin/users')?.body).toEqual({
      loginName: 'zhangsan',
      displayName: '张三',
      password: 'Abcd1234!',
    })
    expect(screen.getByTestId('user-create-password')).toHaveValue('')
    expect(screen.getByTestId('user-create-login-name')).toHaveValue('zhangsan')

    fireEvent.click(screen.getByTestId(`user-select-${ROW.id}`))
    expect(screen.queryByText('请先选择用户。')).not.toBeInTheDocument()
    expect(screen.getByTestId('user-disable')).not.toBeDisabled()
    fireEvent.change(screen.getByTestId('user-reset-password-value'), { target: { value: 'Abcd1234!' } })
    await confirmAction('user-reset-password')
    await waitFor(() => expect(writes.some((item) => item.path.endsWith('/reset-password'))).toBe(true))
    expect(writes.find((item) => item.path.endsWith('/reset-password'))?.body).toEqual({ password: 'Abcd1234!' })
    expect(screen.getByTestId('user-reset-password-value')).toHaveValue('')
    expect(document.body.textContent).not.toContain('Abcd1234!')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('停用和重置口令先确认：气泡写明对象和后果，点取消不发请求', async () => {
    const writes: Array<{ path: string; body: unknown }> = []
    rememberAccessToken('access-manage')
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: ['admin:enter', 'user:manage'],
        onWrite: (path, body) => {
          writes.push({ path, body })
          if (path.endsWith('/reset-password')) return json({ id: ROW.id, mustChangePassword: true })
          return json({ id: ROW.id, enabled: false })
        },
      }),
    )
    await screen.findByTestId(`user-row-${ROW.id}`)
    fireEvent.click(screen.getByTestId(`user-select-${ROW.id}`))

    fireEvent.click(screen.getByTestId('user-disable'))
    let popup = await screen.findByRole('tooltip')
    expect(popup).toHaveTextContent('一线用户')
    expect(popup).toHaveTextContent('不能登录')
    expect(writes).toEqual([])
    fireEvent.click(within(popup).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument(), { timeout: 3000 })
    expect(writes).toEqual([])

    fireEvent.change(screen.getByTestId('user-reset-password-value'), { target: { value: 'Abcd1234!' } })
    fireEvent.click(screen.getByTestId('user-reset-password'))
    popup = await screen.findByRole('tooltip')
    expect(popup).toHaveTextContent('一线用户')
    expect(popup).toHaveTextContent('下次登录必须先改密')
    expect(writes).toEqual([])
    fireEvent.click(screen.getByTestId('user-reset-password-confirm'))
    await waitFor(() => expect(writes.map((item) => item.path)).toEqual([`/api/admin/users/${ROW.id}/reset-password`]))
  }, SLOW_QEMU_TIMEOUT_MS)

  it('三员角色列显示中文名，没有三员角色时显示「无」', async () => {
    rememberAccessToken('access-read')
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: ['admin:enter', 'user:read'],
        users: [
          { ...ROW, id: '22222222-2222-4222-8222-222222222222', presetAdminRole: 'secadmin' },
          { ...ROW, id: '33333333-3333-4333-8333-333333333333', presetAdminRole: 'auditadmin' },
          ROW,
        ],
      }),
    )
    const secadmin = await screen.findByTestId('user-row-22222222-2222-4222-8222-222222222222')
    const auditadmin = screen.getByTestId('user-row-33333333-3333-4333-8333-333333333333')
    const plain = screen.getByTestId(`user-row-${ROW.id}`)
    expect(secadmin).toHaveTextContent('安全管理员')
    expect(secadmin).not.toHaveTextContent('secadmin')
    expect(auditadmin).toHaveTextContent('审计管理员')
    expect(plain).toHaveTextContent('无')
    // 行上的数据属性仍是契约里的标识，浏览器测试按它定位。
    expect(secadmin).toHaveAttribute('data-preset-role', 'secadmin')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('user:read 只看列表，五个写动作都不出现', async () => {
    rememberAccessToken('access-read')
    renderAt('/admin/users', adminFetch({ permissions: ['admin:enter', 'user:read'] }))
    expect(await screen.findByTestId('user-list')).toBeInTheDocument()
    expect(await screen.findByTestId(`user-row-${ROW.id}`)).toHaveAttribute('data-login-name', '13900001111')
    for (const action of ['user-create', 'user-rename', 'user-disable', 'user-enable', 'user-reset-password']) {
      expect(screen.queryByTestId(action)).not.toBeInTheDocument()
    }
    // 只读：没有进入编辑状态的按钮，也没有操作列。
    expect(screen.queryByTestId(`user-select-${ROW.id}`)).not.toBeInTheDocument()
    expect(screen.queryByText('选择')).not.toBeInTheDocument()
    expect(screen.queryByText('操作')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('其他菜单仍是占位', async () => {
    rememberAccessToken('access-org')
    renderAt('/admin/orgs', adminFetch({ permissions: ['admin:enter', 'org:manage', 'user:manage'] }))
    expect(await screen.findByTestId('org-tree')).toBeInTheDocument()
    expect(screen.queryByTestId('user-list')).not.toBeInTheDocument()
    expect(screen.queryByTestId('user-create')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
