// 鉴别接口的 429（#152，规格 §4）：同一地址 15 分钟内鉴别失败累计 60 次，对该地址退避 15 分钟。
// 这不是口令或动态口令不对：提示要说清是操作过于频繁、还要等多久，等待期内同一操作不再提交。
import { useCallback, useEffect, useState } from 'react'
import { formatRemaining } from '../lib/format.js'
import { TOO_MANY_REQUESTS_TEXT } from './failure.js'

/** 规格 §4 的退避时长。响应不带退避或解锁时间时按这个上限给保守提示。 */
export const ADDRESS_BACKOFF_MS = 15 * 60 * 1000

export interface ThrottleWait {
  ms: number
  /** 响应自己带了时间；否则是按退避上限给的保守提示。 */
  exact: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function positiveMs(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/**
 * 响应里的退避或解锁时间：正文里的秒数、毫秒数、解锁时刻，或标准的 Retry-After 头（秒）。
 * 都没有、或者时间不合法、已经过去，就退回退避上限。
 */
export function throttleWait(body: unknown, retryAfter: string | null): ThrottleWait {
  if (isRecord(body)) {
    const seconds = positiveMs(body.retryAfterSeconds)
    if (seconds !== null) return { ms: seconds * 1000, exact: true }
    const ms = positiveMs(body.retryAfterMs)
    if (ms !== null) return { ms, exact: true }
    for (const field of ['unlockAt', 'backoffUntil']) {
      const at = typeof body[field] === 'string' ? Date.parse(body[field]) : Number.NaN
      const left = Number.isNaN(at) ? null : positiveMs(at - Date.now())
      if (left !== null) return { ms: left, exact: true }
    }
  }
  const header = retryAfter === null ? Number.NaN : Number(retryAfter)
  const headerMs = positiveMs(header)
  if (headerMs !== null) return { ms: headerMs * 1000, exact: true }
  return { ms: ADDRESS_BACKOFF_MS, exact: false }
}

export function throttleText(remainingMs: number, exact: boolean): string {
  const wait = formatRemaining(remainingMs)
  return exact
    ? `${TOO_MANY_REQUESTS_TEXT}还需等待 ${wait}。`
    : `${TOO_MANY_REQUESTS_TEXT}按同一地址的退避上限，还需等待 ${wait}。`
}

export interface Throttle {
  /** 等待期内的提示；不在等待期时为 null。 */
  notice: string | null
  /** 等待期内为真：同一操作的提交按钮要禁用。 */
  blocked: boolean
  /** 收到 429：读响应算出等待时长并进入等待期。 */
  hold(response: Response): Promise<void>
}

export function useThrottle(): Throttle {
  const [until, setUntil] = useState<{ at: number; exact: boolean } | null>(null)
  const [, setTick] = useState(0)
  const remainingMs = until === null ? 0 : Math.max(0, until.at - Date.now())

  useEffect(() => {
    if (until === null) return
    if (remainingMs <= 0) {
      setUntil(null)
      return
    }
    // 对齐到整秒：倒计时每一格都走到；到点那一格退出等待期。
    const timer = window.setTimeout(() => setTick((value) => value + 1), remainingMs % 1000 || 1000)
    return () => window.clearTimeout(timer)
  }, [until, remainingMs])

  const hold = useCallback(async (response: Response): Promise<void> => {
    const body = await response.json().catch(() => null)
    const wait = throttleWait(body, response.headers.get('retry-after'))
    setUntil({ at: Date.now() + wait.ms, exact: wait.exact })
    setTick((value) => value + 1)
  }, [])

  return {
    notice: until === null ? null : throttleText(remainingMs, until.exact),
    blocked: until !== null,
    hold,
  }
}
