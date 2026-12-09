import { AUTH_ROUTES, type Portal } from '@ne/contracts'
import { portalOf } from './paths.js'
import { rememberAccessToken } from './memory.js'
import {
  createRefreshCoordinator,
  refreshChannelName,
  refreshLockName,
  type LockPort,
  type RefreshChannel,
  type RefreshOutcome,
} from './refresh.js'

function browserChannel(name: string): RefreshChannel {
  const channel = new BroadcastChannel(name)
  return {
    post(message) {
      channel.postMessage(message)
    },
    listen(listener) {
      const onMessage = (event: MessageEvent<RefreshOutcome>): void => listener(event.data)
      channel.addEventListener('message', onMessage)
      return () => channel.removeEventListener('message', onMessage)
    },
  }
}

function plainHttpHost(): boolean {
  if (typeof window === 'undefined') return false
  if (window.isSecureContext === false) return true
  const { protocol, hostname } = window.location
  if (protocol !== 'http:') return false
  return hostname !== 'localhost' && hostname !== '127.0.0.1' && hostname !== '[::1]'
}

function browserLocks(): LockPort | null {
  // http://web:4173 上 navigator.locks 仍在，但 request 的回调不执行，刷新停在
  // session-restoring，请求发不出去。规格要求这个源走页内单飞。
  if (plainHttpHost()) return null
  const locks = navigator.locks
  if (!locks) return null
  return {
    request(name, callback) {
      return locks.request(name, callback)
    },
  }
}

export const BUSINESS_REFRESH_LOCK = refreshLockName('business')

function currentPortal(): Portal {
  if (typeof window === 'undefined') return 'business'
  return portalOf(window.location.pathname)
}

let flight: Promise<RefreshOutcome> | null = null

async function runRefresh(fetchImpl: typeof fetch): Promise<RefreshOutcome> {
  const portal = currentPortal()
  const coordinator = createRefreshCoordinator({
    portal,
    fetchImpl,
    locks: typeof navigator === 'undefined' ? null : browserLocks(),
    channel: browserChannel(refreshChannelName(portal)),
  })
  const outcome = await coordinator.refresh()
  if (outcome.ok) rememberAccessToken(outcome.accessToken)
  return outcome
}

/**
 * 页内单飞：同一页里并发的多次刷新（RTK Query 的多个 401、管理端各屏自己的请求）共用同一次，
 * 只打一次服务端。跨标签的互斥仍由 Web Locks 与 BroadcastChannel 负责。
 */
export function refreshAccess(fetchImpl: typeof fetch = fetch): Promise<RefreshOutcome> {
  if (flight === null) {
    flight = runRefresh(fetchImpl).finally(() => {
      flight = null
    })
  }
  return flight
}

export function refreshRequest(portal: Portal = 'business'): { url: string; method: 'POST'; body: string } {
  return {
    url: AUTH_ROUTES.refresh,
    method: 'POST',
    body: JSON.stringify({ portal }),
  }
}
