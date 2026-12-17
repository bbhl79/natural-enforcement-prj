// 业务登录屏（#165，规格 §22）：只提交 portal=business 与口令。
// 直接建会话进入 /workbench。changePassword 去强制改密屏，不建立会话（#168）。
import { afterEach, describe, expect, it } from 'vitest'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { accessToken, forgetAccessToken } from '../src/session/memory.js'
import { DEMO_LIST_CONTEXT_PREFIX } from '../src/workbench/list-context.js'

const LOGIN_NAME = 'typed-on-the-login-screen'
const PASSWORD = 'typed-on-the-login-screen'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  window.history.replaceState(null, '', '/')
  window.localStorage.clear()
  window.sessionStorage.clear()
})

function renderAt(path: string, fetchImpl: typeof fetch = fetch): void {
  window.history.replaceState(null, '', path)
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

describe('业务登录屏', () => {
  it('口令直接建会话时进入 /workbench，且只提交 portal=business', async () => {
    const seen: Array<{ url: string; body: unknown }> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/login') {
        seen.push({ url: path, body: JSON.parse(await request.clone().text()) as unknown })
        return new Response(JSON.stringify({ accessToken: 'access-from-login' }), {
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

    renderAt('/login', fetchImpl)
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: LOGIN_NAME } })
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: PASSWORD } })
    fireEvent.click(screen.getByTestId('login-submit'))

    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(accessToken()).toBe('access-from-login')
    expect(window.localStorage.length).toBe(0)
    // 落到 /workbench 后允许存在非敏感的按用户列表上下文；不得留下令牌或步骤凭证。
    const sessionKeys = Array.from(
      { length: window.sessionStorage.length },
      (_, index) => window.sessionStorage.key(index) ?? '',
    )
    expect(sessionKeys.filter((key) => !key.startsWith(DEMO_LIST_CONTEXT_PREFIX))).toEqual([])
    for (const key of sessionKeys) {
      expect(window.sessionStorage.getItem(key)).not.toContain('access-from-login')
    }
    expect(document.cookie).toBe('')
    expect(window.location.href).not.toContain('access-from-login')
    expect(seen.filter((call) => call.url === '/auth/login')).toEqual([
      {
        url: '/auth/login',
        body: { loginName: LOGIN_NAME, password: PASSWORD, portal: 'business' },
      },
    ])
  }, SLOW_QEMU_TIMEOUT_MS)

  it('changePassword 去强制改密屏，不建会话', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ stepToken: 'step-1', step: 'changePassword' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })

    renderAt('/login', fetchImpl)
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: LOGIN_NAME } })
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: PASSWORD } })
    fireEvent.click(screen.getByTestId('login-submit'))

    expect(await screen.findByTestId('login-password-form')).toBeInTheDocument()
    expect(accessToken()).toBeNull()
    expect(window.location.pathname).toBe('/login/password')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('未登录打开 / 时进入 /login', async () => {
    renderAt('/')
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('已持有业务会话时再打开 /login 去 /workbench', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/login') {
        return new Response(JSON.stringify({ accessToken: 'access-already' }), {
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
    renderAt('/login', fetchImpl)
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: LOGIN_NAME } })
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: PASSWORD } })
    fireEvent.click(screen.getByTestId('login-submit'))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))

    window.history.pushState(null, '', '/login')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(screen.queryByTestId('login-form')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
