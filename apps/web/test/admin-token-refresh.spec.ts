// 管理端带令牌请求的 401（#152 界面反馈）：会话还在就不重放，会话不在才静默刷新一次并重放，
// 刷新失败清掉本地令牌并回该端登录页；并发的多个 401 共用同一次刷新。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveApiBaseUrl } from '../src/api.js'
import { authedFetch } from '../src/session/authed-fetch.js'
import { clearLoginNotice, loginNotice } from '../src/session/login-notice.js'
import { accessToken, forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'

class SilentChannel {
  postMessage(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}

interface Seen {
  path: string
  authorization: string | null
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', SilentChannel)
})

afterEach(() => {
  vi.unstubAllGlobals()
  forgetAccessToken()
  clearLoginNotice()
  window.history.replaceState(null, '', '/')
})

describe('带访问令牌的请求', () => {
  it('令牌失效时先确认会话，再静默刷新一次并用新令牌重放', async () => {
    rememberAccessToken('old-access')
    window.history.replaceState(null, '', '/admin/orgs')
    const seen: Seen[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      seen.push({ path, authorization: request.headers.get('authorization') })
      if (path === '/auth/me') return json({ message: 'unauthorized' }, 401)
      if (path === '/auth/refresh') return json({ accessToken: 'new-access' })
      if (request.headers.get('authorization') === 'Bearer old-access') return json({ message: 'unauthorized' }, 401)
      return json({ organizations: [] })
    }

    const response = await authedFetch(fetchImpl, new URL('/api/admin/orgs', resolveApiBaseUrl()))

    expect(response.status).toBe(200)
    expect(accessToken()).toBe('new-access')
    expect(seen.map((call) => call.path)).toEqual([
      '/api/admin/orgs',
      '/auth/me',
      '/auth/refresh',
      '/api/admin/orgs',
    ])
    expect(seen[3]?.authorization).toBe('Bearer new-access')
  })

  it('会话还在时的 401 不重放：输错一次口令不能被记成两次鉴别失败', async () => {
    rememberAccessToken('live-access')
    const seen: Seen[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      seen.push({ path, authorization: request.headers.get('authorization') })
      if (path === '/auth/me') return json({ loginName: 'from-session' })
      return json({ message: '登录失败' }, 401)
    }

    const response = await authedFetch(fetchImpl, new URL('/auth/password', resolveApiBaseUrl()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword: 'typed', password: 'typed' }),
    })

    expect(response.status).toBe(401)
    expect(seen.map((call) => call.path)).toEqual(['/auth/password', '/auth/me'])
    expect(accessToken()).toBe('live-access')
  })

  it('并发的多个 401 只刷新一次，各自用新令牌重放', async () => {
    rememberAccessToken('old-access')
    window.history.replaceState(null, '', '/admin/users')
    let refreshes = 0
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/me') return json({ message: 'unauthorized' }, 401)
      if (path === '/auth/refresh') {
        refreshes += 1
        return json({ accessToken: 'new-access' })
      }
      if (request.headers.get('authorization') === 'Bearer old-access') return json({ message: 'unauthorized' }, 401)
      return json({ ok: true })
    }

    const [orgs, users] = await Promise.all([
      authedFetch(fetchImpl, new URL('/api/admin/orgs', resolveApiBaseUrl())),
      authedFetch(fetchImpl, new URL('/api/admin/users', resolveApiBaseUrl())),
    ])

    expect(orgs.status).toBe(200)
    expect(users.status).toBe(200)
    expect(refreshes).toBe(1)
  })

  it('刷新失败时清掉本地令牌，回该端登录页并留下提示', async () => {
    rememberAccessToken('old-access')
    window.history.replaceState(null, '', '/admin/users')
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname
      if (path === '/auth/me') return json({ message: 'unauthorized' }, 401)
      if (path === '/auth/refresh') return json({ message: 'unauthorized' }, 401)
      return json({ message: 'unauthorized' }, 401)
    }

    const response = await authedFetch(fetchImpl, new URL('/api/admin/users', resolveApiBaseUrl()))

    expect(response.status).toBe(401)
    expect(accessToken()).toBeNull()
    expect(window.location.pathname).toBe('/admin/login')
    expect(loginNotice('admin')).toBe('登录状态已失效，请重新登录。')
  })
})
