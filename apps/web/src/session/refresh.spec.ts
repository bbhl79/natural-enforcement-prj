// 跨标签刷新（#165，规格 §8）：同一时刻只有一个刷新在飞。
// 有 Web Locks 时用它互斥；没有时（含 http://web:4173）页内单飞。两种都用带端的 BroadcastChannel 广播，失败也广播。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { refreshChannelName, createRefreshCoordinator, type LockPort, type RefreshChannel, type RefreshOutcome } from './refresh.js'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function syncChannel(): RefreshChannel & { messages: RefreshOutcome[] } {
  const listeners = new Set<(message: RefreshOutcome) => void>()
  const messages: RefreshOutcome[] = []
  return {
    messages,
    post(message) {
      messages.push(message)
      for (const listener of listeners) listener(message)
    },
    listen(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

function sharedLock(): LockPort & { names: string[] } {
  const names: string[] = []
  let tail: Promise<void> = Promise.resolve()
  return {
    names,
    request(name, callback) {
      names.push(name)
      const previous = tail
      let release: () => void = () => {}
      tail = new Promise((resolve) => {
        release = resolve
      })
      return previous.then(callback).finally(() => release())
    },
  }
}

describe('业务端刷新互斥', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('广播名带端', () => {
    expect(refreshChannelName('business')).toBe('ne-refresh-business')
  })

  it('两个标签同时刷新时只有一个打到服务端，另一个拿到同一次结果', async () => {
    const lock = sharedLock()
    const channel = syncChannel()
    const bodies: unknown[] = []
    let refreshCount = 0
    const fetchImpl: typeof fetch = async (_input, init) => {
      refreshCount += 1
      bodies.push(init?.body ? JSON.parse(String(init.body)) : null)
      expect(init?.credentials).toBe('include')
      expect(new Headers(init?.headers).get('authorization')).toBeNull()
      return json({ accessToken: 'renewed-once' })
    }
    const first = createRefreshCoordinator({ portal: 'business', fetchImpl, locks: lock, channel })
    const second = createRefreshCoordinator({ portal: 'business', fetchImpl, locks: lock, channel })

    const [left, right] = await Promise.all([first.refresh(), second.refresh()])

    expect(left).toEqual({ ok: true, accessToken: 'renewed-once' })
    expect(right).toEqual(left)
    expect(refreshCount).toBe(1)
    expect(bodies).toEqual([{ portal: 'business' }])
    expect(lock.names).toEqual(['ne-refresh-business', 'ne-refresh-business'])
    expect(channel.messages).toEqual([{ ok: true, accessToken: 'renewed-once' }])
  })

  it('http://web:4173 上 navigator.locks 存在但回调不执行，改走页内单飞', async () => {
    let refreshCount = 0
    const fetchImpl: typeof fetch = async () => {
      refreshCount += 1
      return json({ accessToken: 'plain-http' })
    }
    const hanging: LockPort = {
      request() {
        return new Promise(() => undefined)
      },
    }
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('location', { protocol: 'http:', hostname: 'web', pathname: '/' })
    vi.stubGlobal('navigator', { locks: hanging })
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        postMessage(): void {}
        addEventListener(): void {}
        removeEventListener(): void {}
      },
    )

    const { refreshAccess } = await import('./browser-refresh.js')
    const outcome = await refreshAccess(fetchImpl)

    expect(outcome).toEqual({ ok: true, accessToken: 'plain-http' })
    expect(refreshCount).toBe(1)
  })

  it('没有 Web Locks 时页内仍然单飞，并且广播结果', async () => {
    const channel = syncChannel()
    let refreshCount = 0
    const fetchImpl: typeof fetch = async () => {
      refreshCount += 1
      return json({ accessToken: 'in-page' })
    }
    const page = createRefreshCoordinator({ portal: 'business', fetchImpl, locks: null, channel })

    const [left, right] = await Promise.all([page.refresh(), page.refresh()])

    expect(left).toEqual({ ok: true, accessToken: 'in-page' })
    expect(right).toEqual(left)
    expect(refreshCount).toBe(1)
    expect(channel.messages).toEqual([{ ok: true, accessToken: 'in-page' }])
  })

  it('摘下来的 window.fetch 仍能发出刷新', async () => {
    const channel = syncChannel()
    const calls: unknown[] = []
    const native = async function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      calls.push(this)
      if (this === undefined) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation")
      void input
      void init
      return json({ accessToken: 'bound' })
    }
    const previous = globalThis.fetch
    globalThis.fetch = native as typeof fetch
    const page = createRefreshCoordinator({ portal: 'admin', fetchImpl: globalThis.fetch, locks: null, channel })
    try {
      const outcome = await page.refresh()
      expect(outcome).toEqual({ ok: true, accessToken: 'bound' })
      expect(calls).toEqual([globalThis])
    } finally {
      globalThis.fetch = previous
    }
  })

  it('刷新失败也广播，等锁的标签使用这一次失败而不再请求', async () => {
    const lock = sharedLock()
    const channel = syncChannel()
    let refreshCount = 0
    const fetchImpl: typeof fetch = async () => {
      refreshCount += 1
      return json({ message: 'no' }, 401)
    }
    const first = createRefreshCoordinator({ portal: 'business', fetchImpl, locks: lock, channel })
    const second = createRefreshCoordinator({ portal: 'business', fetchImpl, locks: lock, channel })

    const [left, right] = await Promise.all([first.refresh(), second.refresh()])

    expect(left).toEqual({ ok: false, status: 401 })
    expect(right).toEqual(left)
    expect(refreshCount).toBe(1)
    expect(channel.messages).toEqual([{ ok: false, status: 401 }])
  })

  it('持锁标签关掉后，等锁的标签重新刷新，不无限挂起', async () => {
    const channel = syncChannel()
    const tabs = new AbortController()
    let held = false
    let releaseLock: () => void = () => {}
    const waiting: Array<() => void> = []
    const lock: LockPort = {
      request(_name, callback) {
        return new Promise((resolve, reject) => {
          const start = (): void => {
            held = true
            releaseLock = () => {
              if (!held) return
              held = false
              waiting.shift()?.()
            }
            callback().then(resolve, reject).finally(releaseLock)
          }
          if (held) waiting.push(start)
          else start()
        })
      },
    }
    let attempts = 0
    const fetchImpl: typeof fetch = (_input, init) => {
      attempts += 1
      if (attempts === 1) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          })
        })
      }
      return Promise.resolve(json({ accessToken: 'after-close' }))
    }
    const holder = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: lock,
      channel,
      signal: tabs.signal,
    })
    const waiter = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: lock,
      channel,
      signal: tabs.signal,
    })

    const holderResult = holder.refresh()
    const waiterResult = waiter.refresh()
    tabs.abort()
    releaseLock()

    const outcome = await Promise.race([
      waiterResult,
      new Promise<RefreshOutcome>((_resolve, reject) => {
        setTimeout(() => reject(new Error('等待刷新挂起')), 1000)
      }),
    ])
    expect(outcome).toEqual({ ok: true, accessToken: 'after-close' })
    expect(channel.messages).toEqual([{ ok: true, accessToken: 'after-close' }])
    await expect(holderResult).rejects.toThrow()
    expect(attempts).toBe(2)
  })
})
