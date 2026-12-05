import { AUTH_ROUTES, RefreshResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'

export type RefreshOutcome =
  | { ok: true; accessToken: string }
  | { ok: false; status: number }

export interface RefreshChannel {
  post(message: RefreshOutcome): void
  listen(listener: (message: RefreshOutcome) => void): () => void
}

export interface LockPort {
  request(name: string, callback: () => Promise<RefreshOutcome>): Promise<RefreshOutcome>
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
  signal?: AbortSignal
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

export function createRefreshCoordinator(options: RefreshCoordinatorOptions): RefreshCoordinator {
  let flight: Promise<RefreshOutcome> | null = null

  const run = (): Promise<RefreshOutcome> => {
    if (flight) return flight
    let published: RefreshOutcome | null = null
    const stop = options.channel.listen((message) => {
      published = message
    })
    const execute = async (): Promise<RefreshOutcome> => {
      if (published) return published
      const outcome = await postRefresh(options)
      options.channel.post(outcome)
      return outcome
    }
    const started = options.locks
      ? options.locks.request(refreshLockName(options.portal), execute)
      : execute()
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
