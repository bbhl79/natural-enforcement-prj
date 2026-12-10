// 静默刷新之后，同一条会话仍可调用需鉴权接口（#165，验收 22）。
// GET /health 保持匿名。空闲是否被这次刷新延长不在本票断言。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { setApiFetch } from '../src/api.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  window.history.replaceState(null, '', '/')
})

describe('业务会话的请求', () => {
  it('访问令牌失效后静默刷新，随后同一条会话仍能调用需鉴权接口；健康检查不带令牌', async () => {
    rememberAccessToken('expired-access')
    window.history.replaceState(null, '', '/')
    const seen: Array<{ url: string; authorization: string | null; method: string }> = []
    let meAttempts = 0
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const url = request.url
      const headers = request.headers
      const method = request.method
      seen.push({ url, authorization: headers.get('authorization'), method })
      if (url.endsWith('/health')) {
        return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.endsWith('/auth/scopes')) {
        return new Response(JSON.stringify({ scopes: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.endsWith('/auth/me')) {
        meAttempts += 1
        if (headers.get('authorization') === 'Bearer expired-access') {
          return new Response(JSON.stringify({ message: 'unauthorized' }), { status: 401 })
        }
        return new Response(
          JSON.stringify({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }
      if (url.endsWith('/auth/refresh')) {
        return new Response(JSON.stringify({ accessToken: 'renewed-access' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.includes('/points/nearby') || url.includes('/enforcement-points')) {
        return new Response(JSON.stringify({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    }

    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={fetchImpl} />
      </WebProviders>,
    )

    await waitFor(
      () => expect(screen.getByTestId('current-user')).toHaveTextContent('from-session'),
      { timeout: SLOW_QEMU_TIMEOUT_MS },
    )
    const health = seen.find((call) => call.url.endsWith('/health'))
    expect(health?.authorization).toBeNull()
    const refresh = seen.find((call) => call.url.endsWith('/auth/refresh'))
    expect(refresh?.method).toBe('POST')
    expect(refresh?.authorization).toBeNull()
    await waitFor(() => expect(meAttempts).toBe(2))
    const me = seen.filter((call) => call.url.endsWith('/auth/me'))
    expect(me.map((call) => call.authorization)).toEqual([
      'Bearer expired-access',
      'Bearer renewed-access',
    ])
  }, SLOW_QEMU_TIMEOUT_MS)
})
