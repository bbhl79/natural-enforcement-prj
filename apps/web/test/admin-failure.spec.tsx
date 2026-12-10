// 管理端的失败提示与操作后刷新（#152 界面反馈）：会话条、组织屏、用户屏。
// 每条用例都先让接口拒绝或成功，再断言屏幕上看得见的结果。浏览器测试只用 data-testid。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { accessToken, forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { confirmAction } from './confirm.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const SYSADMIN = ['admin:enter', 'org:manage', 'user:manage']

const ROOT = {
  id: 'org-root',
  displayName: '广州市规划和自然资源局',
  parentId: null,
  enabled: true,
  isRoot: true,
  disabledReason: null,
}

const CHILD = {
  id: 'org-child',
  displayName: '一级',
  parentId: 'org-root',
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
  stepUpExpiresAt?: string | null
  routes: Routes
}): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/auth/me') {
      return json({
        loginName: 'from-session',
        displayName: '管理员',
        portal: 'admin',
        mfaBound: true,
        stepUpExpiresAt: options.stepUpExpiresAt ?? null,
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
                code: options.code ?? 'sysadmin',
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

function orgNode(id: string): HTMLElement {
  const found = screen.getAllByTestId('org-node').find((item) => item.getAttribute('data-org-id') === id)
  if (!found) throw new Error(`没有节点 ${id}`)
  return found
}

describe('管理会话条打开免问窗口', () => {
  it('动态口令不对时给提示，提交中按钮不可再点，且不重放请求', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let attempts = 0
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: SYSADMIN,
        routes: async (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path === '/api/admin/step-up') {
            attempts += 1
            await gate
            return json({ message: '登录失败' }, 401)
          }
          return json({})
        },
      }),
    )
    fireEvent.click(await screen.findByTestId('step-up'))
    fireEvent.change(screen.getByTestId('step-up-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('step-up-submit'))

    await waitFor(() => expect(screen.getByTestId('step-up-submit')).toBeDisabled())
    release()

    expect(await screen.findByTestId('step-up-error')).toHaveTextContent('动态口令不正确，请重新输入。')
    expect(attempts).toBe(1)
    await waitFor(() => expect(screen.getByTestId('step-up-submit')).not.toBeDisabled())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('窗口已经开着时再输错，说的是无需重复打开', async () => {
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: SYSADMIN,
        stepUpExpiresAt: new Date(Date.now() + 4 * 60 * 1000).toISOString(),
        routes: (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path === '/api/admin/step-up') return json({ message: '登录失败' }, 401)
          return json({})
        },
      }),
    )
    fireEvent.click(await screen.findByTestId('step-up'))
    fireEvent.change(screen.getByTestId('step-up-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('step-up-submit'))

    expect(await screen.findByTestId('step-up-error')).toHaveTextContent('无需重复打开')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('组织屏的失败', () => {
  it('停用被拒时显示接口给的理由，列表保持原样', async () => {
    renderAt(
      '/admin/orgs',
      adminFetch({
        permissions: SYSADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/orgs' && request.method === 'GET') return json({ organizations: [ROOT, CHILD] })
          if (path === '/api/admin/orgs/org-child/disable') {
            return json({ message: '还有下级组织在用，不能停用', statusCode: 409 }, 409)
          }
          return json({})
        },
      }),
    )
    await screen.findByTestId('org-tree')
    await waitFor(() => expect(orgNode('org-child')).toBeTruthy())
    await confirmAction('org-disable', orgNode('org-child').querySelector('[data-testid="org-disable"]') as HTMLElement)

    expect(await screen.findByTestId('org-error')).toHaveTextContent('还有下级组织在用，不能停用')
    expect(orgNode('org-child').querySelector('[data-testid="org-enabled"]')).toHaveTextContent('启用')
    expect(window.location.pathname).toBe('/admin/orgs')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('建立下级被拒时给提示，已填名称不清空', async () => {
    renderAt(
      '/admin/orgs',
      adminFetch({
        permissions: SYSADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/orgs' && request.method === 'GET') return json({ organizations: [ROOT] })
          if (path === '/api/admin/orgs' && request.method === 'POST') {
            return json({ message: '同级已有同名组织', statusCode: 409 }, 409)
          }
          return json({})
        },
      }),
    )
    await screen.findByTestId('org-tree')
    await waitFor(() => expect(orgNode('org-root')).toBeTruthy())
    fireEvent.click(orgNode('org-root').querySelector('[data-testid="org-create"]') as HTMLElement)
    fireEvent.change(screen.getByTestId('org-create-name'), { target: { value: '执法监督处' } })
    fireEvent.click(screen.getByTestId('org-create'))

    expect(await screen.findByTestId('org-error')).toHaveTextContent('同级已有同名组织')
    expect(screen.getByTestId('org-create-name')).toHaveValue('执法监督处')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('用户屏的刷新与失败', () => {
  it('停用成功后重新拉列表，屏幕上的状态跟着变', async () => {
    let listed = 0
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: SYSADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') {
            listed += 1
            return json({ users: [{ ...USER, enabled: listed === 1 }] })
          }
          if (path.endsWith('/disable')) return json({ id: USER.id, enabled: false })
          return json({})
        },
      }),
    )
    const row = await screen.findByTestId(`user-row-${USER.id}`)
    expect(row).toHaveAttribute('data-enabled', 'true')
    expect(screen.getByTestId('user-disable')).toBeDisabled()
    fireEvent.click(screen.getByTestId(`user-select-${USER.id}`))
    await confirmAction('user-disable')

    await waitFor(() => expect(screen.getByTestId(`user-row-${USER.id}`)).toHaveAttribute('data-enabled', 'false'))
    expect(listed).toBe(2)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('改名被拒时给提示，列表与已填内容都保留', async () => {
    let writes = 0
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: SYSADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path.endsWith('/rename')) {
            writes += 1
            return json({ message: '显示名与他人重复', statusCode: 409 }, 409)
          }
          return json({})
        },
      }),
    )
    await screen.findByTestId(`user-row-${USER.id}`)
    fireEvent.click(screen.getByTestId(`user-select-${USER.id}`))
    fireEvent.change(screen.getByTestId('user-rename-display-name'), { target: { value: '新显示名' } })
    fireEvent.click(screen.getByTestId('user-rename'))

    expect(await screen.findByTestId('user-error')).toHaveTextContent('显示名与他人重复')
    expect(screen.getByTestId('user-rename-display-name')).toHaveValue('新显示名')
    expect(screen.getByTestId(`user-row-${USER.id}`)).toHaveAttribute('data-display-name', '一线用户')
    expect(writes).toBe(1)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('免问窗口未开时停在本屏并说明原因', async () => {
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: SYSADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path.endsWith('/disable')) {
            return json({ message: '免问窗口未开', statusCode: 403, code: 'STEP_UP_REQUIRED' }, 403)
          }
          return json({})
        },
      }),
    )
    await screen.findByTestId(`user-row-${USER.id}`)
    fireEvent.click(screen.getByTestId(`user-select-${USER.id}`))
    await confirmAction('user-disable')

    expect(await screen.findByTestId('user-step-up-required')).toHaveTextContent('免问窗口')
    expect(window.location.pathname).toBe('/admin/users')
    expect(screen.queryByTestId('user-error')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('管理会话条的登出', () => {
  it('登出被拒时保留当前会话并给提示，不回登录页', async () => {
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: SYSADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path === '/auth/logout') return json({ message: '服务暂时不可用' }, 503)
          return json({})
        },
      }),
    )
    fireEvent.click(await screen.findByTestId('logout'))

    expect(await screen.findByTestId('logout-error')).toHaveTextContent('退出失败')
    expect(screen.getByTestId('logout-error')).toHaveTextContent('当前会话仍然有效')
    expect(accessToken()).toBe('access-admin')
    expect(window.location.pathname).toBe('/admin/users')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('登出网络异常时保留当前会话并给提示', async () => {
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: SYSADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path === '/auth/logout') throw new TypeError('network down')
          return json({})
        },
      }),
    )
    fireEvent.click(await screen.findByTestId('logout'))

    expect(await screen.findByTestId('logout-error')).toHaveTextContent('网络异常，请稍后重试。')
    expect(accessToken()).toBe('access-admin')
    expect(window.location.pathname).toBe('/admin/users')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('退出全部先确认：点取消不发请求，确认后才结束会话并回登录页', async () => {
    const calls: string[] = []
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: SYSADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path === '/auth/logout-all') {
            calls.push(path)
            return json({})
          }
          return json({})
        },
      }),
    )
    fireEvent.click(await screen.findByTestId('logout-all'))
    const popup = await screen.findByRole('tooltip')
    expect(popup).toHaveTextContent('全部会话')
    expect(calls).toEqual([])

    fireEvent.click(within(popup).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument(), { timeout: 3000 })
    expect(calls).toEqual([])
    expect(accessToken()).toBe('access-admin')

    await confirmAction('logout-all')
    await waitFor(() => expect(window.location.pathname).toBe('/admin/login'))
    expect(accessToken()).toBeNull()
    expect(calls).toEqual(['/auth/logout-all'])
  }, SLOW_QEMU_TIMEOUT_MS)

  it('自己的登出不加确认，点下去就结束这一条会话', async () => {
    const calls: string[] = []
    renderAt(
      '/admin/users',
      adminFetch({
        permissions: SYSADMIN,
        routes: (request, path) => {
          if (path === '/api/admin/users' && request.method === 'GET') return json({ users: [USER] })
          if (path === '/auth/logout') {
            calls.push(path)
            return json({})
          }
          return json({})
        },
      }),
    )
    fireEvent.click(await screen.findByTestId('logout'))

    await waitFor(() => expect(window.location.pathname).toBe('/admin/login'))
    expect(accessToken()).toBeNull()
    expect(calls).toEqual(['/auth/logout'])
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
