import { AUTH_ROUTES, type Portal } from '@ne/contracts'
import { portalOf } from './paths.js'
import { rememberAccessToken } from './memory.js'
import {
  createRefreshCoordinator,
  refreshChannelName,
  refreshLockName,
  type ClaimStore,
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

/**
 * 跨标签共享的「正在刷新」记录，落在 localStorage 上。
 *
 * 广播没有历史：晚一个标签页打开的浏览器看不到前面那次刷新还在飞，
 * 记录让那一次刷新仍然算数，两边不会各打一次服务端。
 * localStorage 不可用（隐私模式、被禁）时退回到没有记录的选主，
 * 同时开始的标签页仍然只打一次。
 */
function browserClaims(portal: Portal): ClaimStore | null {
  if (typeof window === 'undefined') return null
  let storage: Storage
  try {
    storage = window.localStorage
  } catch {
    return null
  }
  const key = `ne-refresh-claim-${portal}`
  const read = (): { id: string; at: number } | null => {
    try {
      const raw = storage.getItem(key)
      if (!raw) return null
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null) return null
      const { id, at } = parsed as { id?: unknown; at?: unknown }
      if (typeof id !== 'string' || typeof at !== 'number') return null
      return { id, at }
    } catch {
      return null
    }
  }
  const write = (claim: { id: string; at: number }): void => {
    try {
      storage.setItem(key, JSON.stringify(claim))
    } catch {
      // 存不下就当没有记录，退回只靠广播选主。
    }
  }
  return {
    read,
    claim(claim) {
      const current = read()
      // 留着更早的那条：先开始的才是主位。
      if (current && current.at <= claim.at) return
      write(claim)
    },
    replace(claim) {
      write(claim)
    },
    clear(id) {
      const current = read()
      if (current && current.id === id) {
        try {
          storage.removeItem(key)
        } catch {
          // 清不掉就留着，下一轮按时刻过期。
        }
      }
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
    claims: browserClaims(portal),
  })
  const outcome = await coordinator.refresh()
  if (outcome.ok) rememberAccessToken(outcome.accessToken)
  return outcome
}

/**
 * 页内单飞：同一页里并发的多次刷新（RTK Query 的多个 401、管理端各屏自己的请求）共用同一次，
 * 只打一次服务端。跨标签的互斥由 Web Locks 与 BroadcastChannel 负责；
 * 没有 Web Locks 的源上由共享记录加广播选主，同样只打一次。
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
