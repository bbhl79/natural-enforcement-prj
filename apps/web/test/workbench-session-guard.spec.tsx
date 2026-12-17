// 工作台 demo fetch 会话确认与 401 回登录兜底（#201 / 规格 §3、WB-STORE-06）：
// - 只接管 /api/workbench/*；accessToken() 为空直接 401，不返回演示数据；
// - 令牌非空按令牌串在页内存缓存真实 GET /auth/me 确认结果，首次确认/刷新单飞；
// - 仅真实 /auth/me 401 且静默刷新失败才写回跳记录并 backToLogin('business', SESSION_EXPIRED_NOTICE)；
// - 轮换只认新令牌串；forgetAccessToken/backToLogin 清理确认缓存并停止演示后台推进。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { HttpErrorSchema } from '@ne/contracts'
import { neApi, setApiFetch } from '../src/api.js'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { accessToken, forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import {
  backToLogin,
  clearLoginNotice,
  loginNotice,
  SESSION_EXPIRED_NOTICE,
} from '../src/session/login-notice.js'
import { BUSINESS_RETURN_TO_KEY } from '../src/session/return-to.js'
import { registerWorkbenchBackgroundStopHook } from '../src/workbench/headless-runtime.js'
import { WORKBENCH_SEED_ACTORS } from '../src/workbench/seeds.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length(): number {
    return this.map.size
  }
  clear(): void {
    this.map.clear()
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value))
  }
}

class SilentChannel {
  postMessage(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}

const TOKEN = 'session-guard-token'
const NOW = '2026-12-01T00:00:00.000Z'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface Seen {
  path: string
  method: string
  authorization: string | null
}

interface Harness {
  fetch: typeof fetch
  realFetch: ReturnType<typeof vi.fn>
  local: MemoryStorage
  session: MemoryStorage
  seen: Seen[]
}

type RealHandler = (request: Request) => Response | Promise<Response>

function defaultHandler(request: Request): Response {
  const path = new URL(request.url).pathname
  if (path === '/auth/me') {
    return json({ loginName: 'guard-user', displayName: '守卫用户', portal: 'business' })
  }
  return json({ passthrough: true })
}

function setup(
  handler: RealHandler = defaultHandler,
  options: { token?: string | null; local?: MemoryStorage; session?: MemoryStorage } = {},
): Harness {
  if (options.token === null) forgetAccessToken()
  else rememberAccessToken(options.token ?? TOKEN)
  const seen: Seen[] = []
  const realFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    const url = new URL(request.url)
    seen.push({
      path: url.pathname,
      method: request.method,
      authorization: request.headers.get('authorization'),
    })
    return handler(request)
  })
  const local = options.local ?? new MemoryStorage()
  const session = options.session ?? new MemoryStorage()
  const fetchImpl = createWorkbenchDemoFetch({
    realFetch: realFetch as unknown as typeof fetch,
    localStorage: local,
    sessionStorage: session,
    now: () => NOW,
  })
  return { fetch: fetchImpl, realFetch, local, session, seen }
}

async function workbenchRequest(
  fetchImpl: typeof fetch,
  path: string,
  init: RequestInit = {},
): Promise<{ res: Response; body: unknown }> {
  const res = await fetchImpl(`http://localhost${path}`, {
    method: 'GET',
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(init.headers ?? {}),
    },
  })
  const body: unknown = await res.json()
  return { res, body }
}

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', SilentChannel)
})

afterEach(() => {
  cleanup()
  forgetAccessToken()
  clearLoginNotice()
  setApiFetch(undefined)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
})

describe('demo fetch 会话确认', () => {
  it('accessToken() 为空时工作台请求直接 401，不返回演示数据、不触碰真实 fetch/存储；非工作台请求仍透传', async () => {
    const harness = setup(defaultHandler, { token: null })
    for (const path of ['/api/workbench/actor', '/api/workbench/records']) {
      const res = await harness.fetch(`http://localhost${path}`, {
        headers: { authorization: 'Bearer stale-header-token' },
      })
      expect(res.status).toBe(401)
      const body = HttpErrorSchema.parse(await res.json())
      expect(body.statusCode).toBe(401)
      expect(body.message.length).toBeGreaterThan(0)
    }
    expect(harness.realFetch).not.toHaveBeenCalled()
    expect(harness.local.length).toBe(0)

    // 非工作台请求（/auth/me）不受守卫影响，原样透传
    const passthrough = await harness.fetch('http://localhost/auth/me')
    expect(passthrough.status).toBe(200)
    expect(harness.realFetch).toHaveBeenCalledTimes(1)
    expect(harness.seen.map((item) => item.path)).toEqual(['/auth/me'])
  })

  it('令牌非空先确认真实 GET /auth/me 一次并缓存，后续演示读写不再重复确认', async () => {
    const harness = setup()
    const first = await workbenchRequest(harness.fetch, '/api/workbench/actor')
    expect(first.res.status).toBe(200)
    expect((first.body as { id: string }).id).toBe(WORKBENCH_SEED_ACTORS.supervisor.id)

    const second = await workbenchRequest(harness.fetch, '/api/workbench/records')
    expect(second.res.status).toBe(200)
    const third = await workbenchRequest(harness.fetch, '/api/workbench/actor')
    expect(third.res.status).toBe(200)

    expect(harness.seen).toEqual([
      { path: '/auth/me', method: 'GET', authorization: `Bearer ${TOKEN}` },
    ])
  })

  it('同一令牌并发多个演示请求共用同一次 /auth/me 确认', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const harness = setup(async (request) => {
      if (new URL(request.url).pathname === '/auth/me') {
        await gate
        return defaultHandler(request)
      }
      return defaultHandler(request)
    })

    const pending = Promise.all([
      workbenchRequest(harness.fetch, '/api/workbench/actor'),
      workbenchRequest(harness.fetch, '/api/workbench/records'),
      workbenchRequest(harness.fetch, '/api/workbench/actor'),
    ])
    await Promise.resolve()
    expect(harness.seen.filter((item) => item.path === '/auth/me')).toHaveLength(1)

    release()
    const results = await pending
    for (const result of results) expect(result.res.status).toBe(200)
    expect(harness.seen.filter((item) => item.path === '/auth/me')).toHaveLength(1)
  })

  it('令牌轮换后只认新令牌串，需对新令牌重新确认', async () => {
    const harness = setup()
    const first = await workbenchRequest(harness.fetch, '/api/workbench/actor')
    expect(first.res.status).toBe(200)

    rememberAccessToken('rotated-token')
    const second = await workbenchRequest(harness.fetch, '/api/workbench/actor', {
      headers: { authorization: 'Bearer rotated-token' },
    })
    expect(second.res.status).toBe(200)

    expect(harness.seen).toEqual([
      { path: '/auth/me', method: 'GET', authorization: `Bearer ${TOKEN}` },
      { path: '/auth/me', method: 'GET', authorization: 'Bearer rotated-token' },
    ])
  })
})

describe('真实 /auth/me 401 的刷新与回登录兜底', () => {
  it('401 时单飞刷新：并发请求共用一次 /auth/refresh，成功确认新令牌并放行，不回登录', async () => {
    window.history.replaceState(null, '', '/workbench')
    let refreshCount = 0
    const harness = setup((request) => {
      const path = new URL(request.url).pathname
      if (path === '/auth/me') return json({ message: 'unauthorized' }, 401)
      if (path === '/auth/refresh') {
        refreshCount += 1
        return json({ accessToken: 'refreshed-token' })
      }
      return defaultHandler(request)
    })

    const results = await Promise.all([
      workbenchRequest(harness.fetch, '/api/workbench/actor'),
      workbenchRequest(harness.fetch, '/api/workbench/records'),
      workbenchRequest(harness.fetch, '/api/workbench/actor'),
    ])
    for (const result of results) expect(result.res.status).toBe(200)

    expect(refreshCount).toBe(1)
    expect(accessToken()).toBe('refreshed-token')
    expect(
      harness.seen.map((item) => `${item.method} ${item.path}`),
    ).toEqual(['GET /auth/me', 'POST /auth/refresh'])
    expect(window.location.pathname).toBe('/workbench')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
    expect(loginNotice('business')).toBeNull()

    // 新令牌已确认：后续工作台请求不再重复 /auth/me 或刷新
    const next = await workbenchRequest(harness.fetch, '/api/workbench/actor', {
      headers: { authorization: 'Bearer refreshed-token' },
    })
    expect(next.res.status).toBe(200)
    expect(harness.seen.map((item) => item.path)).toEqual(['/auth/me', '/auth/refresh'])
    expect(refreshCount).toBe(1)
  })

  it('401 后静默刷新网络异常按刷新失败处理：返回 401 并回登录', async () => {
    const path = '/workbench/workspaces/ws-1'
    window.history.replaceState(null, '', path)
    const harness = setup((request) => {
      const url = new URL(request.url)
      if (url.pathname === '/auth/me') return json({ message: 'unauthorized' }, 401)
      if (url.pathname === '/auth/refresh') throw new TypeError('network down')
      return defaultHandler(request)
    })

    const result = await workbenchRequest(harness.fetch, '/api/workbench/actor')
    expect(result.res.status).toBe(401)
    expect(accessToken()).toBeNull()
    expect(window.location.pathname).toBe('/login')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe(path)
    expect(loginNotice('business')).toBe(SESSION_EXPIRED_NOTICE)
  })

  it('401 且刷新失败：并发请求共用一次刷新，返回 401，记录当前工作台回跳并 backToLogin(business, SESSION_EXPIRED_NOTICE)，停止演示后台', async () => {
    const returnPath = '/workbench/clues/clue-1?view=all&page=2'
    window.history.replaceState(null, '', returnPath)
    const stopHook = vi.fn()
    const unregister = registerWorkbenchBackgroundStopHook(stopHook)
    try {
      let refreshCount = 0
      const harness = setup((request) => {
        const path = new URL(request.url).pathname
        if (path === '/auth/me') return json({ message: 'unauthorized' }, 401)
        if (path === '/auth/refresh') {
          refreshCount += 1
          return json({ message: 'unauthorized' }, 401)
        }
        return defaultHandler(request)
      })

      const results = await Promise.all([
        workbenchRequest(harness.fetch, '/api/workbench/actor'),
        workbenchRequest(harness.fetch, '/api/workbench/records'),
        workbenchRequest(harness.fetch, '/api/workbench/actor'),
      ])
      for (const result of results) expect(result.res.status).toBe(401)

      expect(refreshCount).toBe(1)
      expect(harness.seen.filter((item) => item.path === '/auth/me')).toHaveLength(1)
      expect(accessToken()).toBeNull()
      expect(window.location.pathname).toBe('/login')
      expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe(returnPath)
      expect(loginNotice('business')).toBe(SESSION_EXPIRED_NOTICE)
      expect(stopHook).toHaveBeenCalledTimes(1)
      expect(harness.local.length).toBe(0)
    } finally {
      unregister()
    }
  })

  it('网络错误不按登录失效处理，不刷新、不回登录、不清已确认结果；未确认令牌的本次请求不放行', async () => {
    window.history.replaceState(null, '', '/workbench/workspaces/w1')
    const stopHook = vi.fn()
    const unregister = registerWorkbenchBackgroundStopHook(stopHook)
    try {
      let mode: 'throw' | 'ok' = 'throw'
      const harness = setup((request) => {
        if (new URL(request.url).pathname === '/auth/me') {
          if (mode === 'throw') throw new TypeError('network down')
          return defaultHandler(request)
        }
        return defaultHandler(request)
      })

      const failed = await workbenchRequest(harness.fetch, '/api/workbench/actor')
      expect(failed.res.status).toBe(503)
      expect(HttpErrorSchema.parse(failed.body).statusCode).toBe(503)
      expect(harness.seen.map((item) => item.path)).toEqual(['/auth/me'])
      expect(accessToken()).toBe(TOKEN)
      expect(window.location.pathname).toBe('/workbench/workspaces/w1')
      expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
      expect(loginNotice('business')).toBeNull()
      expect(stopHook).not.toHaveBeenCalled()
      expect(harness.local.length).toBe(0)

      mode = 'ok'
      const retried = await workbenchRequest(harness.fetch, '/api/workbench/actor')
      expect(retried.res.status).toBe(200)
      expect(harness.seen.map((item) => item.path)).toEqual(['/auth/me', '/auth/me'])
    } finally {
      unregister()
    }
  })

  it('其他非 401（500/404/403）不刷新、不回登录；404 不触发登录失效流程', async () => {
    for (const status of [500, 404, 403]) {
      forgetAccessToken()
      window.history.replaceState(null, '', '/workbench')
      const harness = setup((request) => {
        const path = new URL(request.url).pathname
        if (path === '/auth/me') return json({ message: 'failed' }, status)
        return defaultHandler(request)
      })
      const result = await workbenchRequest(harness.fetch, '/api/workbench/actor')
      expect(result.res.status).toBe(503)
      expect(harness.seen.map((item) => item.path)).toEqual(['/auth/me'])
      expect(accessToken()).toBe(TOKEN)
      expect(window.location.pathname).toBe('/workbench')
      expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
      expect(loginNotice('business')).toBeNull()
    }
  })

  it('非 401 失败不清掉其他已成功确认的令牌结果', async () => {
    rememberAccessToken('token-a')
    const harness = setup((request) => {
      const path = new URL(request.url).pathname
      const authorization = request.headers.get('authorization')
      if (path === '/auth/me') {
        if (authorization === 'Bearer token-b') throw new TypeError('network down')
        return defaultHandler(request)
      }
      return defaultHandler(request)
    }, { token: 'token-a' })

    const confirmedA = await workbenchRequest(harness.fetch, '/api/workbench/actor')
    expect(confirmedA.res.status).toBe(200)

    rememberAccessToken('token-b')
    const failedB = await workbenchRequest(harness.fetch, '/api/workbench/actor', {
      headers: { authorization: 'Bearer token-b' },
    })
    expect(failedB.res.status).toBe(503)

    rememberAccessToken('token-a')
    const backToA = await workbenchRequest(harness.fetch, '/api/workbench/actor', {
      headers: { authorization: 'Bearer token-a' },
    })
    expect(backToA.res.status).toBe(200)
    expect(
      harness.seen.map((item) => `${item.path} ${item.authorization ?? ''}`),
    ).toEqual([
      '/auth/me Bearer token-a',
      '/auth/me Bearer token-b',
    ])
  })
})

describe('确认缓存清理、演示后台停止与接受边界', () => {
  it('forgetAccessToken 清除确认缓存并停止演示后台：同一令牌串重新确认', async () => {
    const stopHook = vi.fn()
    const unregister = registerWorkbenchBackgroundStopHook(stopHook)
    try {
      const harness = setup()
      const first = await workbenchRequest(harness.fetch, '/api/workbench/actor')
      expect(first.res.status).toBe(200)
      expect(harness.seen.filter((item) => item.path === '/auth/me')).toHaveLength(1)

      forgetAccessToken()
      expect(stopHook).toHaveBeenCalledTimes(1)

      rememberAccessToken(TOKEN)
      const second = await workbenchRequest(harness.fetch, '/api/workbench/actor')
      expect(second.res.status).toBe(200)
      expect(harness.seen.filter((item) => item.path === '/auth/me')).toHaveLength(2)
    } finally {
      unregister()
    }
  })

  it('backToLogin 清除确认缓存并停止演示后台', async () => {
    const stopHook = vi.fn()
    const unregister = registerWorkbenchBackgroundStopHook(stopHook)
    try {
      window.history.replaceState(null, '', '/workbench')
      const harness = setup()
      const first = await workbenchRequest(harness.fetch, '/api/workbench/actor')
      expect(first.res.status).toBe(200)

      backToLogin('business', SESSION_EXPIRED_NOTICE)
      expect(accessToken()).toBeNull()
      expect(window.location.pathname).toBe('/login')
      expect(stopHook).toHaveBeenCalledTimes(1)

      rememberAccessToken(TOKEN)
      const second = await workbenchRequest(harness.fetch, '/api/workbench/actor')
      expect(second.res.status).toBe(200)
      expect(harness.seen.filter((item) => item.path === '/auth/me')).toHaveLength(2)
    } finally {
      unregister()
    }
  })

  it('不新增跨标签登出监听：本页确认有效后他页登出不会立刻使纯本地演示读写失效（接受边界）', async () => {
    window.history.replaceState(null, '', '/workbench')
    const harness = setup()
    const first = await workbenchRequest(harness.fetch, '/api/workbench/actor')
    expect(first.res.status).toBe(200)
    expect(harness.seen.filter((item) => item.path === '/auth/me')).toHaveLength(1)

    // 模拟其他标签页登出留下的 storage 事件：本页不监听，也不应触发回登录或重新确认。
    window.localStorage.removeItem('ne-refresh-claim-business')
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'ne:workbench-demo:v1:meta',
        oldValue: '1',
        newValue: null,
        storageArea: window.localStorage,
      }),
    )

    const second = await workbenchRequest(harness.fetch, '/api/workbench/records')
    expect(second.res.status).toBe(200)
    expect(harness.seen.filter((item) => item.path === '/auth/me')).toHaveLength(1)
    expect(window.location.pathname).toBe('/workbench')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
    expect(accessToken()).toBe(TOKEN)
  })

  it('非工作台前缀但相似路径（/api/workbench-other）仍原样透传，不做会话确认', async () => {
    const harness = setup(defaultHandler, { token: null })
    const res = await harness.fetch('http://localhost/api/workbench-other?x=1', {
      method: 'POST',
      body: '{"a":1}',
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ passthrough: true })
    expect(harness.seen).toEqual([
      { path: '/api/workbench-other', method: 'POST', authorization: null },
    ])
  })
})

describe('BusinessApp 集成与受控认证边界', () => {
  function guardFetch(handler: RealHandler): typeof fetch {
    const realFetch: typeof fetch = async (input, init) => handler(new Request(input, init))
    return createWorkbenchDemoFetch({
      realFetch,
      localStorage: new MemoryStorage(),
      sessionStorage: new MemoryStorage(),
      now: () => NOW,
    })
  }

  it('会话恢复完成前不渲染工作台、不触发会话确认；恢复成功后守卫确认令牌一次并加载工作台', async () => {
    forgetAccessToken()
    window.history.replaceState(null, '', '/workbench')
    const seen: Seen[] = []
    let releaseRefresh!: () => void
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve
    })
    const realFetch: RealHandler = async (request) => {
      const url = new URL(request.url)
      seen.push({
        path: url.pathname,
        method: request.method,
        authorization: request.headers.get('authorization'),
      })
      if (url.pathname === '/auth/refresh') {
        await refreshGate
        return json({ accessToken: 'restored-token' })
      }
      if (url.pathname === '/auth/me') {
        return json({
          loginName: 'restored-user',
          displayName: '恢复用户',
          portal: 'business',
          mfaBound: false,
          stepUpExpiresAt: null,
          permissions: ['business:enter'],
        })
      }
      if (url.pathname === '/health') return json({ status: 'ok', uptime: 1 })
      return json({})
    }
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={guardFetch(realFetch)} demo />
      </WebProviders>,
    )

    expect(screen.getByTestId('session-restoring')).toBeInTheDocument()
    expect(screen.queryByTestId('workbench-list')).not.toBeInTheDocument()
    await Promise.resolve()
    expect(seen.filter((item) => item.path === '/auth/me')).toHaveLength(0)
    expect(seen.some((item) => item.path.startsWith('/api/workbench'))).toBe(false)

    releaseRefresh()
    expect(
      await screen.findByTestId('workbench-row-XS-2026-0001', undefined, {
        timeout: SLOW_QEMU_TIMEOUT_MS,
      }),
    ).toBeInTheDocument()
    expect(window.location.pathname).toBe('/workbench')
    expect(accessToken()).toBe('restored-token')
    expect(seen.filter((item) => item.path === '/auth/refresh')).toHaveLength(1)
    // 当前用户查询一次真实 /auth/me + 守卫确认一次；后续工作台请求复用确认缓存
    expect(seen.filter((item) => item.path === '/auth/me')).toHaveLength(2)
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
    expect(loginNotice('business')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('会话恢复失败时不调用演示会话确认，记录 /workbench 回跳后进入登录页', async () => {
    forgetAccessToken()
    const path = '/workbench/clues/c1?view=all'
    window.history.replaceState(null, '', path)
    const seen: Seen[] = []
    const realFetch: RealHandler = (request) => {
      const url = new URL(request.url)
      seen.push({
        path: url.pathname,
        method: request.method,
        authorization: request.headers.get('authorization'),
      })
      if (url.pathname === '/auth/refresh') return json({ message: 'unauthorized' }, 401)
      return json({})
    }
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={guardFetch(realFetch)} demo />
      </WebProviders>,
    )

    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe(path)
    expect(seen.filter((item) => item.path === '/api/workbench' || item.path.startsWith('/api/workbench/'))).toEqual([])
    expect(seen.filter((item) => item.path === '/auth/me')).toEqual([])
    expect(accessToken()).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('登出清理演示身份后同时清除会话确认缓存：同一令牌串再次使用需重新确认', async () => {
    rememberAccessToken(TOKEN)
    window.history.replaceState(null, '', '/workbench')
    const seen: Seen[] = []
    const realFetch: RealHandler = (request) => {
      const url = new URL(request.url)
      seen.push({
        path: url.pathname,
        method: request.method,
        authorization: request.headers.get('authorization'),
      })
      if (url.pathname === '/auth/me') {
        return json({
          loginName: 'logout-user',
          displayName: '登出用户',
          portal: 'business',
          mfaBound: false,
          stepUpExpiresAt: null,
          permissions: ['business:enter'],
        })
      }
      if (url.pathname === '/health') return json({ status: 'ok', uptime: 1 })
      if (url.pathname === '/auth/logout') return new Response(null, { status: 204 })
      return json({})
    }
    const guarded = guardFetch(realFetch)
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={guarded} demo />
      </WebProviders>,
    )
    expect(
      await screen.findByTestId('workbench-row-XS-2026-0001', undefined, { timeout: 5000 }),
    ).toBeInTheDocument()
    const meCallsBeforeLogout = seen.filter((item) => item.path === '/auth/me').length
    expect(meCallsBeforeLogout).toBeGreaterThan(0)

    fireEvent.click(screen.getByTestId('logout'))
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(accessToken()).toBeNull()

    rememberAccessToken(TOKEN)
    const res = await guarded('http://localhost/api/workbench/actor', {
      headers: { authorization: `Bearer ${TOKEN}` },
    })
    expect(res.status).toBe(200)
    expect(seen.filter((item) => item.path === '/auth/me')).toHaveLength(meCallsBeforeLogout + 1)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('工作台数据请求遇到真实 /auth/me 401 且刷新失败时回登录页，保留当前 /workbench 回跳地址与失效提示', async () => {
    rememberAccessToken(TOKEN)
    const path = '/workbench?view=all&page=2'
    window.history.replaceState(null, '', path)
    const stopHook = vi.fn()
    const unregister = registerWorkbenchBackgroundStopHook(stopHook)
    const seen: Seen[] = []
    try {
      const realFetch: RealHandler = (request) => {
        const url = new URL(request.url)
        seen.push({
          path: url.pathname,
          method: request.method,
          authorization: request.headers.get('authorization'),
        })
        if (url.pathname === '/auth/me') return json({ message: 'unauthorized' }, 401)
        if (url.pathname === '/auth/refresh') return json({ message: 'unauthorized' }, 401)
        if (url.pathname === '/health') return json({ status: 'ok', uptime: 1 })
        return json({})
      }
      render(
        <WebProviders store={createAppStore()}>
          <BusinessApp fetchImpl={guardFetch(realFetch)} demo />
        </WebProviders>,
      )

      expect(await screen.findByTestId('login-form')).toBeInTheDocument()
      expect(window.location.pathname).toBe('/login')
      expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe(path)
      expect(screen.getByText(SESSION_EXPIRED_NOTICE)).toBeInTheDocument()
      expect(loginNotice('business')).toBe(SESSION_EXPIRED_NOTICE)
      expect(accessToken()).toBeNull()
      expect(stopHook).toHaveBeenCalled()
      // dynamicBaseQuery 对工作台返回的 401 仍按既有行为尝试一次刷新（不改共用 baseQuery）；
      // 等这次后台刷新结束，避免模块级刷新单飞状态泄漏到后续用例。
      await waitFor(() =>
        expect(seen.filter((item) => item.path === '/auth/refresh').length).toBeGreaterThanOrEqual(2),
      )
      for (let i = 0; i < 20; i += 1) await Promise.resolve()
    } finally {
      unregister()
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('管理端与共用 base query 不受影响', () => {
  it('管理端请求原样透传：不做工作台会话确认、不改响应、不触发回登录', async () => {
    window.history.replaceState(null, '', '/admin/roles')
    const harness = setup((request) => {
      const path = new URL(request.url).pathname
      if (path === '/api/admin/roles') return json({ message: 'unauthorized' }, 401)
      return defaultHandler(request)
    })
    const res = await harness.fetch('http://localhost/api/admin/roles', {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'x-custom': 'keep' },
      body: '{"keep":1}',
    })
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ message: 'unauthorized' })
    expect(harness.seen).toEqual([
      { path: '/api/admin/roles', method: 'POST', authorization: `Bearer ${TOKEN}` },
    ])
    expect(accessToken()).toBe(TOKEN)
    expect(window.location.pathname).toBe('/admin/roles')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
    expect(loginNotice('business')).toBeNull()
    expect(harness.local.length).toBe(0)
  })

  it('管理端共用 dynamicBaseQuery 的 401 刷新重试行为保持不变', async () => {
    rememberAccessToken('admin-old-token')
    window.history.replaceState(null, '', '/admin/roles')
    const harness = setup((request) => {
      const path = new URL(request.url).pathname
      const authorization = request.headers.get('authorization')
      if (path === '/api/admin/roles') {
        if (authorization === 'Bearer admin-old-token') {
          return json({ message: 'unauthorized' }, 401)
        }
        return json({ roles: [] })
      }
      if (path === '/auth/refresh') return json({ accessToken: 'admin-new-token' })
      return defaultHandler(request)
    }, { token: 'admin-old-token' })

    setApiFetch(harness.fetch)
    const store = createAppStore()
    const result = await store.dispatch(neApi.endpoints.roles.initiate())
    expect(result.data).toEqual({ roles: [] })

    expect(accessToken()).toBe('admin-new-token')
    expect(
      harness.seen.map((item) => `${item.method} ${item.path}`),
    ).toEqual([
      'GET /api/admin/roles',
      'POST /auth/refresh',
      'GET /api/admin/roles',
    ])
    expect(harness.seen.filter((item) => item.path === '/auth/me')).toEqual([])
    expect(window.location.pathname).toBe('/admin/roles')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
  })
})
