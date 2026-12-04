// 业务壳（#165，规格 §8、§22）：登出只结束这一条会话并回到 /login；退出全部结束该用户全部会话。
// 改密只展示入口，不提交自愿改密。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { accessToken, forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  window.history.replaceState(null, '', '/')
})

function renderShell(fetchImpl: typeof fetch): void {
  rememberAccessToken('access-this-session')
  window.history.replaceState(null, '', '/')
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
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const path = new URL(url, 'http://localhost').pathname
      if (path !== '/auth/logout') {
        return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      const headers = new Headers(init?.headers)
      seen.push({
        url: path,
        body: init?.body ? JSON.parse(String(init.body)) : null,
        authorization: headers.get('authorization'),
      })
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }

    renderShell(fetchImpl)
    expect(screen.getByTestId('change-password')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('logout'))

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(screen.getByTestId('login-form')).toBeInTheDocument()
    expect(accessToken()).toBeNull()
    expect(seen).toEqual([
      {
        url: '/auth/logout',
        body: { portal: 'business' },
        authorization: 'Bearer access-this-session',
      },
    ])
  }, SLOW_QEMU_TIMEOUT_MS)

  it('退出全部结束该用户全部会话', async () => {
    const seen: string[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      const path = new URL(url, 'http://localhost').pathname
      if (path === '/auth/logout-all') seen.push(`${init?.method ?? 'GET'} ${path}`)
      return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }

    renderShell(fetchImpl)
    fireEvent.click(screen.getByTestId('logout-all'))

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(accessToken()).toBeNull()
    expect(seen).toEqual(['POST /auth/logout-all'])
  }, SLOW_QEMU_TIMEOUT_MS)
})
