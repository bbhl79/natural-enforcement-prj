// 业务登录屏（#165，规格 §22）：只提交 portal=business 与口令。
// 直接建会话进入 /；响应若是 stepToken，停在 login-step-blocked，不建立会话，也不按 step 跳转。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { LoginScreen } from '../src/session/LoginScreen.js'

const LOGIN_NAME = 'typed-on-the-login-screen'
const PASSWORD = 'typed-on-the-login-screen'

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
})

function renderLogin(fetchImpl: typeof fetch): void {
  window.history.replaceState(null, '', '/login')
  const store = createAppStore()
  render(
    <WebProviders store={store}>
      <LoginScreen fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

describe('业务登录屏', () => {
  it('口令直接建会话时进入 /，且只提交 portal=business', async () => {
    const seen: Array<{ url: string; body: unknown }> = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      seen.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null })
      return new Response(JSON.stringify({ accessToken: 'access-from-login' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    renderLogin(fetchImpl)
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: LOGIN_NAME } })
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: PASSWORD } })
    fireEvent.click(screen.getByTestId('login-submit'))

    await waitFor(() => expect(window.location.pathname).toBe('/'))
    expect(screen.queryByTestId('login-step-blocked')).not.toBeInTheDocument()
    expect(seen).toEqual([
      {
        url: '/auth/login',
        body: { loginName: LOGIN_NAME, password: PASSWORD, portal: 'business' },
      },
    ])
  })

  it('响应是 stepToken 时停在 login-step-blocked，不建会话，也不按 step 跳转', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ stepToken: 'step-1', step: 'changePassword' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })

    renderLogin(fetchImpl)
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: LOGIN_NAME } })
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: PASSWORD } })
    fireEvent.click(screen.getByTestId('login-submit'))

    expect(await screen.findByTestId('login-step-blocked')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(window.location.pathname).not.toBe('/login/password')
  })
})
