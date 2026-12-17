// 业务壳（#165，规格 §8、§22）：登出只结束这一条会话并回到 /login；退出全部结束该用户全部会话。
// 改密只展示入口，不提交自愿改密。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { accessToken, forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { confirmAction } from './confirm.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

function renderShell(fetchImpl: typeof fetch): void {
  rememberAccessToken('access-this-session')
  window.history.replaceState(null, '', '/workbench')
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

describe('业务壳', () => {
  it('登出只结束这一条会话并回到 /login', async () => {
    const seen: Array<{ url: string; body: unknown; authorization: string | null }> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/health') {
        return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (path === '/auth/me') {
        return new Response(
          JSON.stringify({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (path === '/auth/scopes') {
        return new Response(JSON.stringify({ scopes: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (path !== '/auth/logout') {
        return new Response(JSON.stringify({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      seen.push({
        url: path,
        body: JSON.parse(await request.clone().text()) as unknown,
        authorization: request.headers.get('authorization'),
      })
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }

    renderShell(fetchImpl)
    window.sessionStorage.setItem('ne:auth:return-to:business', '/workbench/clues/1')
    expect(screen.getByTestId('change-password')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('logout'))

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(screen.getByTestId('login-form')).toBeInTheDocument()
    expect(accessToken()).toBeNull()
    expect(window.sessionStorage.getItem('ne:auth:return-to:business')).toBeNull()
    await waitFor(() => expect(seen).toEqual([
      {
        url: '/auth/logout',
        body: { portal: 'business' },
        authorization: 'Bearer access-this-session',
      },
    ]))
  }, SLOW_QEMU_TIMEOUT_MS)

  it('退出全部先确认，确认后结束该用户全部会话', async () => {
    const seen: string[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/logout-all') seen.push(`${request.method} ${path}`)
      if (path === '/auth/scopes') {
        return new Response(JSON.stringify({ scopes: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (path === '/auth/me') {
        return new Response(
          JSON.stringify({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (path === '/health') {
        return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    renderShell(fetchImpl)
    window.sessionStorage.setItem('ne:auth:return-to:business', '/workbench/clues/1')
    fireEvent.click(screen.getByTestId('logout-all'))
    const popup = await screen.findByRole('tooltip')
    expect(popup).toHaveTextContent('全部会话')
    expect(seen).toEqual([])

    fireEvent.click(within(popup).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument(), { timeout: 3000 })
    expect(seen).toEqual([])
    expect(accessToken()).toBe('access-this-session')

    await confirmAction('logout-all')
    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(accessToken()).toBeNull()
    expect(window.sessionStorage.getItem('ne:auth:return-to:business')).toBeNull()
    await waitFor(() => expect(seen).toEqual(['POST /auth/logout-all']))
  }, SLOW_QEMU_TIMEOUT_MS)

  it('登出被拒时保留当前会话并给提示，不回登录页', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/logout') {
        return new Response(JSON.stringify({ message: '服务暂时不可用' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (path === '/auth/scopes') {
        return new Response(JSON.stringify({ scopes: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (path === '/auth/me') {
        return new Response(
          JSON.stringify({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (path === '/health') {
        return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    renderShell(fetchImpl)
    window.sessionStorage.setItem('ne:auth:return-to:business', '/workbench/clues/1')
    fireEvent.click(screen.getByTestId('logout'))

    expect(await screen.findByTestId('logout-error')).toHaveTextContent('退出失败')
    expect(screen.getByTestId('logout-error')).toHaveTextContent('当前会话仍然有效')
    expect(accessToken()).toBe('access-this-session')
    expect(window.location.pathname).toBe('/workbench')
    expect(window.sessionStorage.getItem('ne:auth:return-to:business')).toBe('/workbench/clues/1')
    expect(screen.queryByTestId('login-form')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('已绑定双因素时展示恢复码，未绑定时不展示', async () => {
    rememberAccessToken('access-unbound')
    window.history.replaceState(null, '', '/workbench')
    const { unmount } = render(
      <WebProviders store={createAppStore()}>
        <BusinessApp
          fetchImpl={async (input, init) => {
            const path = new URL(new Request(input, init).url).pathname
            if (path === '/auth/me') {
              return new Response(
                JSON.stringify({
                  loginName: 'from-session',
                  displayName: '一线',
                  portal: 'business',
                  mfaBound: false,
                  stepUpExpiresAt: null,
                  permissions: ['business:enter'],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              )
            }
            if (path === '/auth/scopes') {
              return new Response(JSON.stringify({ scopes: [] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              })
            }
            if (path === '/health') {
              return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              })
            }
            return new Response(JSON.stringify({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }}
        />
      </WebProviders>,
    )
    expect(await screen.findByTestId('business-shell')).toBeInTheDocument()
    expect(screen.queryByTestId('recovery-codes')).not.toBeInTheDocument()
    unmount()

    rememberAccessToken('access-bound')
    window.history.replaceState(null, '', '/workbench')
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp
          fetchImpl={async (input, init) => {
            const path = new URL(new Request(input, init).url).pathname
            if (path === '/auth/me') {
              return new Response(
                JSON.stringify({
                  loginName: 'from-session',
                  displayName: '一线',
                  portal: 'business',
                  mfaBound: true,
                  stepUpExpiresAt: null,
                  permissions: ['business:enter'],
                }),
                { status: 200, headers: { 'content-type': 'application/json' } },
              )
            }
            if (path === '/auth/scopes') {
              return new Response(JSON.stringify({ scopes: [] }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              })
            }
            if (path === '/health') {
              return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              })
            }
            return new Response(JSON.stringify({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            })
          }}
        />
      </WebProviders>,
    )
    expect(await screen.findByTestId('recovery-codes')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('业务壳服务健康状态三态', () => {
  const authFetch = (health: () => Promise<Response>): typeof fetch => {
    return async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname
      if (path === '/health') return health()
      if (path === '/auth/me') {
        return new Response(
          JSON.stringify({
            loginName: 'from-session',
            displayName: '一线',
            portal: 'business',
            mfaBound: false,
            stepUpExpiresAt: null,
            permissions: ['business:enter'],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (path === '/auth/scopes') {
        return new Response(JSON.stringify({ scopes: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({}), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }
  }

  it('健康检查未返回时显示中性「服务检查中」，成功后显示「服务正常」', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    renderShell(
      authFetch(async () => {
        await gate
        return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }),
    )
    const status = await screen.findByTestId('api-status')
    expect(status).toHaveTextContent('服务检查中')
    expect(status).toHaveAttribute('data-online', 'false')
    expect(status).toHaveAttribute('data-state', 'pending')
    expect(status.textContent).not.toContain('api')
    expect(status.textContent).not.toContain('不可达')
    expect(status.querySelector('.ne-shell__dot--off')).toBeNull()
    expect(status.querySelector('.ne-shell__dot--pending')).not.toBeNull()

    release()
    await waitFor(() => expect(status).toHaveTextContent('服务正常'))
    expect(status).toHaveAttribute('data-online', 'true')
    expect(status).toHaveAttribute('data-state', 'online')
    expect(status.querySelector('.ne-shell__dot--off')).toBeNull()
    expect(status.textContent).not.toContain('api')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('健康检查失败时显示「服务不可用」，不出现「api」技术术语', async () => {
    renderShell(
      authFetch(async () =>
        new Response(JSON.stringify({ message: 'down' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    )
    const status = await screen.findByTestId('api-status')
    await waitFor(() => expect(status).toHaveTextContent('服务不可用'))
    expect(status).toHaveAttribute('data-online', 'false')
    expect(status).toHaveAttribute('data-state', 'offline')
    expect(status.textContent).not.toContain('api')
    expect(status.querySelector('.ne-shell__dot--off')).not.toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})
