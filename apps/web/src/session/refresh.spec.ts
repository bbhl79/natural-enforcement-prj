// 跨标签刷新（#165，规格 §8）：同一时刻只有一个刷新在飞。
// 有 Web Locks 时用它互斥；没有时（含 http://web:4173）用共享记录加广播选主。
// 两种都用带端的 BroadcastChannel 广播，失败也广播。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  refreshChannelName,
  createRefreshCoordinator,
  isRefreshClaim,
  type ClaimStore,
  type LockPort,
  type RefreshChannel,
  type RefreshClaim,
  type RefreshMessage,
  type RefreshOutcome,
} from './refresh.js'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function syncChannel(): RefreshChannel & { messages: RefreshMessage[] } {
  const listeners = new Set<(message: RefreshMessage) => void>()
  const messages: RefreshMessage[] = []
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

/**
 * 广播总线：每个标签页一个通道对象，消息异步送达别的通道。
 * 和真的 BroadcastChannel 一样，晚登记的标签页也能收到已经发出的消息。
 */
function broadcastBus(): { tab: () => RefreshChannel & { messages: RefreshMessage[] } } {
  const tabs: Array<{ listeners: Set<(message: RefreshMessage) => void>; messages: RefreshMessage[] }> = []
  return {
    tab() {
      const self = { listeners: new Set<(message: RefreshMessage) => void>(), messages: [] as RefreshMessage[] }
      tabs.push(self)
      return {
        messages: self.messages,
        post(message) {
          self.messages.push(message)
          setTimeout(() => {
            for (const other of tabs) {
              if (other === self) continue
              for (const listener of [...other.listeners]) listener(message)
            }
          }, 0)
        },
        listen(listener) {
          self.listeners.add(listener)
          return () => {
            self.listeners.delete(listener)
          }
        },
      }
    },
  }
}

/** 共享的「正在刷新」记录，浏览器里落在 localStorage 上，这里用内存实现。 */
function sharedClaimStore(): ClaimStore & { record: RefreshClaim | null } {
  const store = {
    record: null as RefreshClaim | null,
    read(): RefreshClaim | null {
      return store.record
    },
    claim(claim: RefreshClaim): void {
      if (store.record && store.record.at <= claim.at) return
      store.record = claim
    },
    replace(claim: RefreshClaim): void {
      store.record = claim
    },
    clear(id: string): void {
      if (store.record && store.record.id === id) store.record = null
    },
  }
  return store
}

function outcomes(messages: RefreshMessage[]): RefreshOutcome[] {
  return messages.filter((message): message is RefreshOutcome => !isRefreshClaim(message))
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

  beforeEach(() => {
    // 浏览器里这份记录落在 localStorage 上，测试之间别串味。
    if (typeof window !== 'undefined') window.localStorage.clear()
  })

  it('广播名带端', () => {
    expect(refreshChannelName('business')).toBe('ne-refresh-business')
  })

  it('两个标签同时刷新时只有一个打到服务端，另一个标签拿到同一次结果', async () => {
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
    expect(outcomes(channel.messages)).toEqual([{ ok: true, accessToken: 'renewed-once' }])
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
    expect(outcomes(channel.messages)).toEqual([{ ok: true, accessToken: 'in-page' }])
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
    expect(outcomes(channel.messages)).toEqual([{ ok: false, status: 401 }])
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
    expect(outcomes(channel.messages)).toEqual([{ ok: true, accessToken: 'after-close' }])
    await expect(holderResult).rejects.toThrow()
    expect(attempts).toBe(2)
  })
})

describe('没有 Web Locks 时的跨标签单飞（验收 23）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  it('两个标签同时刷新，只有一个打到服务端，另一个拿到同一次结果', async () => {
    const bus = broadcastBus()
    const claims = sharedClaimStore()
    let refreshCount = 0
    const fetchImpl: typeof fetch = async () => {
      refreshCount += 1
      return json({ accessToken: 'only-once' })
    }
    const first = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: null,
      channel: bus.tab(),
      claims,
      newId: () => 'first',
      electionWindowMs: 30,
    })
    const second = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: null,
      channel: bus.tab(),
      claims,
      newId: () => 'second',
      electionWindowMs: 30,
    })

    const [left, right] = await Promise.all([first.refresh(), second.refresh()])

    expect(left).toEqual({ ok: true, accessToken: 'only-once' })
    expect(right).toEqual(left)
    expect(refreshCount).toBe(1)
  })

  it('晚一个标签页打开，主位还在飞就等它的结果，不重复打服务端', async () => {
    const bus = broadcastBus()
    const claims = sharedClaimStore()
    let refreshCount = 0
    let release: () => void = () => {}
    const fetchImpl: typeof fetch = async () => {
      refreshCount += 1
      if (refreshCount === 1) {
        await new Promise<void>((resolve) => {
          release = resolve
        })
      }
      return json({ accessToken: 'shared' })
    }
    const holder = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: null,
      channel: bus.tab(),
      claims,
      newId: () => 'holder',
      electionWindowMs: 20,
    })
    const latecomer = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: null,
      channel: bus.tab(),
      claims,
      newId: () => 'latecomer',
      electionWindowMs: 20,
    })

    const holderResult = holder.refresh()
    await new Promise((resolve) => setTimeout(resolve, 40))
    const latecomerResult = latecomer.refresh()
    release()
    const [held, late] = await Promise.all([holderResult, latecomerResult])

    expect(held).toEqual({ ok: true, accessToken: 'shared' })
    expect(late).toEqual(held)
    expect(refreshCount).toBe(1)
  })

  it('主位标签关掉了，等的标签自己顶上，不无限挂起', async () => {
    const bus = broadcastBus()
    const claims = sharedClaimStore()
    let refreshCount = 0
    const fetchImpl: typeof fetch = async () => {
      refreshCount += 1
      if (refreshCount === 1) {
        // 第一个标签的刷新一直没回来：它被关掉了。
        return new Promise<Response>(() => undefined)
      }
      return json({ accessToken: 'took-over' })
    }
    const holder = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: null,
      channel: bus.tab(),
      claims,
      newId: () => 'holder',
      electionWindowMs: 20,
      claimTimeoutMs: 60,
    })
    const waiter = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: null,
      channel: bus.tab(),
      claims,
      newId: () => 'waiter',
      electionWindowMs: 20,
      claimTimeoutMs: 60,
    })

    void holder.refresh()
    await new Promise((resolve) => setTimeout(resolve, 40))
    const outcome = await Promise.race([
      waiter.refresh(),
      new Promise<RefreshOutcome>((_resolve, reject) => {
        setTimeout(() => reject(new Error('等待刷新挂起')), 2000)
      }),
    ])

    expect(outcome).toEqual({ ok: true, accessToken: 'took-over' })
    expect(refreshCount).toBe(2)
  })

  it('刷新失败也广播，没有 Web Locks 时等的标签不再打服务端', async () => {
    const bus = broadcastBus()
    const claims = sharedClaimStore()
    let refreshCount = 0
    const fetchImpl: typeof fetch = async () => {
      refreshCount += 1
      return json({ message: 'no' }, 401)
    }
    const first = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: null,
      channel: bus.tab(),
      claims,
      newId: () => 'first',
      electionWindowMs: 30,
    })
    const second = createRefreshCoordinator({
      portal: 'business',
      fetchImpl,
      locks: null,
      channel: bus.tab(),
      claims,
      newId: () => 'second',
      electionWindowMs: 30,
    })

    const [left, right] = await Promise.all([first.refresh(), second.refresh()])

    expect(left).toEqual({ ok: false, status: 401 })
    expect(right).toEqual(left)
    expect(refreshCount).toBe(1)
  })
})
