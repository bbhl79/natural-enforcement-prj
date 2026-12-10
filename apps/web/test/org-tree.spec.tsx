// 组织屏幕（#171，规格 §22）。只替换 org-tree 占位。浏览器测试只用 data-testid。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { confirmAction } from './confirm.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const SYSADMIN = ['admin:enter', 'org:manage', 'user:manage']
const SECADMIN = ['admin:enter', 'org:read', 'user:read']

const root = {
  id: 'org-root',
  displayName: '广州市规划和自然资源局',
  parentId: null,
  enabled: true,
  isRoot: true,
  disabledReason: null,
}

const child = {
  id: 'org-child',
  displayName: '一级',
  parentId: 'org-root',
  enabled: true,
  isRoot: false,
  disabledReason: null,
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

function renderAt(path: string, fetchImpl: typeof fetch): void {
  window.history.replaceState(null, '', path)
  rememberAccessToken('access-org')
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

function orgFetch(options: {
  permissions: readonly string[]
  organizations: readonly unknown[]
  onOrg?: (path: string, init: RequestInit | undefined) => Response | Promise<Response>
}): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/auth/me') {
      return json({
        loginName: 'from-session',
        displayName: 'sys',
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
            scopeId: 'aff-sys',
            dataScope: 'all',
            roles: [{ id: 'role-sys', code: 'sysadmin', permissions: options.permissions, clearance: 'routine', categories: [] }],
            orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
          },
        ],
      })
    }
    if (path === '/api/admin/orgs' && request.method === 'GET') return json({ organizations: options.organizations })
    if (path.startsWith('/api/admin/orgs')) return (await options.onOrg?.(path, init)) ?? json({ organizations: options.organizations })
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
}

function node(id: string): HTMLElement {
  const found = screen.getAllByTestId('org-node').find((item) => item.getAttribute('data-org-id') === id)
  if (!found) throw new Error(`没有节点 ${id}`)
  return found
}

describe('组织屏', () => {
  it('节点显示显示名、启用或停用、停用原因；根上没有停用，停用节点上没有建立下级', async () => {
    const paused = {
      id: 'org-paused',
      displayName: '已停',
      parentId: 'org-root',
      enabled: false,
      isRoot: false,
      disabledReason: 'self' as const,
    }
    const cascaded = {
      id: 'org-cascaded',
      displayName: '被带下',
      parentId: 'org-paused',
      enabled: false,
      isRoot: false,
      disabledReason: 'cascade' as const,
    }
    renderAt(
      '/admin/orgs',
      orgFetch({ permissions: SYSADMIN, organizations: [root, child, paused, cascaded] }),
    )
    expect(await screen.findByTestId('org-tree')).toBeInTheDocument()
    await screen.findAllByTestId('org-node')
    expect(node('org-root').querySelector('[data-testid="org-display-name"]')).toHaveTextContent('广州市规划和自然资源局')
    expect(node('org-root').querySelector('[data-testid="org-enabled"]')).toHaveTextContent('启用')
    expect(node('org-root').querySelector('[data-testid="org-disable"]')).toBeNull()
    expect(node('org-root').querySelector('[data-testid="org-create"]')).toHaveAccessibleName('建立')
    expect(node('org-child').querySelector('[data-testid="org-disable"]')).toHaveAccessibleName('停用')
    expect(node('org-child').querySelector('[data-testid="org-rename"]')).toHaveAccessibleName('修改')
    expect(node('org-paused').querySelector('[data-testid="org-enabled"]')).toHaveTextContent('停用')
    expect(node('org-paused').querySelector('[data-testid="org-disabled-reason"]')).toHaveTextContent('自身')
    expect(node('org-paused').querySelector('[data-testid="org-create"]')).toBeNull()
    expect(node('org-paused').querySelector('[data-testid="org-enable"]')).toHaveAccessibleName('重新启用')
    expect(node('org-cascaded').querySelector('[data-testid="org-disabled-reason"]')).toHaveTextContent('上级级联')
    expect(node('org-cascaded').querySelector('[data-testid="org-create"]')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只有查看权限时不放动作', async () => {
    renderAt('/admin/orgs', orgFetch({ permissions: SECADMIN, organizations: [root, child] }))
    expect(await screen.findByTestId('org-tree')).toBeInTheDocument()
    await screen.findAllByTestId('org-node')
    expect(screen.queryByTestId('org-create')).not.toBeInTheDocument()
    expect(screen.queryByTestId('org-rename')).not.toBeInTheDocument()
    expect(screen.queryByTestId('org-disable')).not.toBeInTheDocument()
    expect(screen.queryByTestId('org-enable')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('停用收到 STEP_UP_REQUIRED 时停在本屏', async () => {
    const calls: string[] = []
    renderAt(
      '/admin/orgs',
      orgFetch({
        permissions: SYSADMIN,
        organizations: [root, child],
        onOrg: (path) => {
          calls.push(path)
          return json({ statusCode: 403, code: 'STEP_UP_REQUIRED' }, 403)
        },
      }),
    )
    await confirmAction('org-disable', await waitForNodeButton('org-child', 'org-disable'))
    await waitFor(() => expect(screen.getByTestId('org-tree')).toHaveAttribute('data-stayed', 'true'))
    expect(window.location.pathname).toBe('/admin/orgs')
    expect(calls).toEqual(['/api/admin/orgs/org-child/disable'])
    expect(screen.queryByTestId('user-list')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('停用先确认：气泡写明对象和后果，点取消不发请求', async () => {
    const calls: string[] = []
    renderAt(
      '/admin/orgs',
      orgFetch({
        permissions: SYSADMIN,
        organizations: [root, child],
        onOrg: (path) => {
          calls.push(path)
          return json({ organizations: [root, child] })
        },
      }),
    )
    fireEvent.click(await waitForNodeButton('org-child', 'org-disable'))

    const popup = await screen.findByRole('tooltip')
    expect(popup).toHaveTextContent('一级')
    expect(popup).toHaveTextContent('停用后该组织及下级将不可用')
    expect(calls).toEqual([])

    fireEvent.click(within(popup).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument(), { timeout: 3000 })
    expect(calls).toEqual([])

    await confirmAction('org-disable', await waitForNodeButton('org-child', 'org-disable'))
    await waitFor(() => expect(calls).toEqual(['/api/admin/orgs/org-child/disable']))
  }, SLOW_QEMU_TIMEOUT_MS)

  it('其他菜单仍是占位', async () => {
    renderAt(
      '/admin/users',
      orgFetch({ permissions: SYSADMIN, organizations: [root] }),
    )
    expect(await screen.findByTestId('user-list')).toBeInTheDocument()
    expect(screen.queryByTestId('org-node')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})

async function waitForNodeButton(id: string, testId: string): Promise<HTMLElement> {
  await screen.findByTestId('org-tree')
  await waitFor(() => expect(node(id).querySelector(`[data-testid="${testId}"]`)).toBeTruthy())
  const button = node(id).querySelector(`[data-testid="${testId}"]`)
  if (!(button instanceof HTMLElement)) throw new Error(`没有 ${testId}`)
  return button
}
