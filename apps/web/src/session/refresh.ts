import { AUTH_ROUTES, RefreshResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'

export type RefreshOutcome =
  | { ok: true; accessToken: string }
  | { ok: false; status: number }

/**
 * 跨标签的刷新声明：谁要刷新、什么时候开始的。
 * 广播名带端，所以业务端与管理端各走各的。
 */
export interface RefreshClaim {
  id: string
  at: number
}

/** 广播里只有两种消息：刷新结果，和「我要刷新」的声明。 */
export type RefreshMessage = RefreshOutcome | ({ kind: 'claim' } & RefreshClaim)

export function isRefreshClaim(message: RefreshMessage): message is { kind: 'claim' } & RefreshClaim {
  return 'kind' in message
}

export interface RefreshChannel {
  post(message: RefreshMessage): void
  listen(listener: (message: RefreshMessage) => void): () => void
}

export interface LockPort {
  request(name: string, callback: () => Promise<RefreshOutcome>): Promise<RefreshOutcome>
}

/**
 * 跨标签共享的「正在刷新」记录。浏览器里落在 localStorage 上：
 * 广播没有历史，晚一个标签页打开的浏览器看不到前面那次刷新还在飞，
 * 记录让那一次刷新仍然算数。测试里换假实现。
 */
export interface ClaimStore {
  read(): RefreshClaim | null
  /** 记下「我也要刷新」；已经有更早的声明就留着更早的。 */
  claim(claim: RefreshClaim): void
  /** 抢到主位或者接管：把记录换成自己的。 */
  replace(claim: RefreshClaim): void
  /** 刷新结束：只清掉自己那一条。 */
  clear(id: string): void
}

export function refreshChannelName(portal: Portal): string {
  return `ne-refresh-${portal}`
}

export function refreshLockName(portal: Portal): string {
  return refreshChannelName(portal)
}

export interface RefreshCoordinator {
  refresh(): Promise<RefreshOutcome>
}

export interface RefreshCoordinatorOptions {
  portal: Portal
  fetchImpl: typeof fetch
  locks: LockPort | null
  channel: RefreshChannel
  claims?: ClaimStore | null
  signal?: AbortSignal
  now?: () => number
  newId?: () => string
  /** 没有 Web Locks 时竞选主位留出的收集窗口。 */
  electionWindowMs?: number
  /** 等别人给结果的最长时间；等不到就自己刷，不无限挂起。 */
  claimTimeoutMs?: number
  /** 共享记录里一条声明算「还在飞」的时长。 */
  claimTtlMs?: number
  sleep?: (ms: number) => Promise<void>
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function callFetch(fetchImpl: typeof fetch, input: RequestInfo | URL, init: RequestInit): Promise<Response> {
  // window.fetch 从全局上摘下来再调用会 Illegal invocation。调用点绑回它自己的 this。
  const owner = typeof globalThis !== 'undefined' && fetchImpl === globalThis.fetch ? globalThis : undefined
  return fetchImpl.call(owner, input, init)
}

async function postRefresh(options: RefreshCoordinatorOptions): Promise<RefreshOutcome> {
  const response = await callFetch(options.fetchImpl, new URL(AUTH_ROUTES.refresh, resolveApiBaseUrl()), {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ portal: options.portal }),
    signal: options.signal,
  })
  if (!response.ok) return { ok: false, status: response.status }
  const body = RefreshResultSchema.parse(await response.json())
  return { ok: true, accessToken: body.accessToken }
}

/** 标识一个标签页的刷新。http://web:4173 上不是安全上下文，用不了 randomUUID。 */
function defaultId(): string {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function createRefreshCoordinator(options: RefreshCoordinatorOptions): RefreshCoordinator {
  let flight: Promise<RefreshOutcome> | null = null

  const now = options.now ?? (() => Date.now())
  const newId = options.newId ?? defaultId
  const electionWindowMs = options.electionWindowMs ?? 60
  const claimTimeoutMs = options.claimTimeoutMs ?? 5000
  const claimTtlMs = options.claimTtlMs ?? 15000
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const claims = options.claims ?? null

  const run = (): Promise<RefreshOutcome> => {
    if (flight) return flight
    let published: RefreshOutcome | null = null
    const seenClaims = new Map<string, number>()
    const wakeups: Array<() => void> = []
    const stop = options.channel.listen((message) => {
      if (isRefreshClaim(message)) seenClaims.set(message.id, message.at)
      else published = message
      const pending = wakeups.splice(0)
      for (const wake of pending) wake()
    })
    const takePublished = (): RefreshOutcome | null => {
      if (!published) return null
      const value = published
      published = null
      return value
    }
    const waitPublished = (ms: number): Promise<RefreshOutcome | null> => {
      if (published) return Promise.resolve(takePublished())
      return new Promise((resolve) => {
        let settled = false
        const timer = setTimeout(() => {
          if (settled) return
          settled = true
          resolve(takePublished())
        }, ms)
        wakeups.push(() => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolve(takePublished())
        })
      })
    }
    const execute = async (): Promise<RefreshOutcome> => {
      const outcome = await postRefresh(options)
      options.channel.post(outcome)
      return outcome
    }

    /**
     * 没有 Web Locks 时的跨标签互斥（http://web:4173 上就是这个分支）。
     *
     * 一次刷新只该打一次服务端：服务端把第二枚同值刷新 Cookie 记作重放，
     * 立刻结束这一条会话（规格 §8、验收 23）。所以同一浏览器里同时要刷新的
     * 标签页要先选一个主位，其余等主位的结果。
     *
     * 选主看两处：广播里收到的声明（同一时刻开始的那批），和共享记录里
     * 更早的声明（晚一个标签页打开的浏览器看不到广播历史，只能看记录）。
     * 早的开始的那个是主位；等不到结果就自己顶上，不无限挂起。
     */
    const elect = async (): Promise<RefreshOutcome> => {
      const claim: RefreshClaim = { id: newId(), at: now() }
      const earlier = claims?.read() ?? null
      claims?.claim(claim)
      options.channel.post({ kind: 'claim', ...claim })
      await sleep(electionWindowMs)
      const windowClaims = new Map(seenClaims)
      seenClaims.clear()
      // 窗口里别的标签已经刷过了，直接用那一次的结果。
      const done = takePublished()
      if (done) {
        claims?.clear(claim.id)
        return done
      }
      const takeOver = async (): Promise<RefreshOutcome> => {
        claims?.replace(claim)
        try {
          return await execute()
        } finally {
          claims?.clear(claim.id)
        }
      }
      // 有人比我们更早开始、还在飞：让一步，等它的结果。
      if (earlier && earlier.id !== claim.id && earlier.at < claim.at && now() - earlier.at < claimTtlMs) {
        const waited = await waitPublished(claimTimeoutMs)
        if (waited) return waited
        // 对方没给结果，多半是标签关掉了：顶上，自己刷。
        return takeOver()
      }
      // 窗口内收到的声明里，最早的那个是主位。
      let leader = claim
      for (const [id, at] of windowClaims) {
        if (at < leader.at || (at === leader.at && id < leader.id)) leader = { id, at }
      }
      if (leader.id !== claim.id) {
        const waited = await waitPublished(claimTimeoutMs)
        if (waited) return waited
        return takeOver()
      }
      return takeOver()
    }

    /**
     * 有 Web Locks 时的互斥：拿到锁的那个刷，刷完把结果广播出去；
     * 后到的标签拿到锁时结果已经在广播里了，直接复用，不再打服务端。
     */
    const withLock = async (): Promise<RefreshOutcome> => {
      const ready = takePublished()
      if (ready) return ready
      return execute()
    }

    const started = options.locks
      ? options.locks.request(refreshLockName(options.portal), withLock)
      : elect()
    flight = started.then(
      (outcome) => {
        stop()
        return outcome
      },
      (error: unknown) => {
        stop()
        flight = null
        // 持锁标签关掉时锁被放弃，没有结果可广播。调用方重新判定，不在这里挂起。
        if (isAbortError(error) && !options.signal?.aborted) return run()
        throw error
      },
    )
    return flight
  }

  return { refresh: run }
}
