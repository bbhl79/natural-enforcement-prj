import { AUTH_ROUTES } from '@ne/contracts'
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

function browserLocks(): LockPort | null {
  const locks = navigator.locks
  if (!locks) return null
  return {
    request(name, callback) {
      return locks.request(name, callback)
    },
  }
}

export const BUSINESS_REFRESH_LOCK = refreshLockName('business')

export async function refreshAccess(fetchImpl: typeof fetch = fetch): Promise<RefreshOutcome> {
  const coordinator = createRefreshCoordinator({
    portal: 'business',
    fetchImpl,
    locks: typeof navigator === 'undefined' ? null : browserLocks(),
    channel: browserChannel(refreshChannelName('business')),
  })
  const outcome = await coordinator.refresh()
  if (outcome.ok) rememberAccessToken(outcome.accessToken)
  return outcome
}

export function refreshRequest(): { url: string; method: 'POST'; body: string } {
  return {
    url: AUTH_ROUTES.refresh,
    method: 'POST',
    body: JSON.stringify({ portal: 'business' }),
  }
}
