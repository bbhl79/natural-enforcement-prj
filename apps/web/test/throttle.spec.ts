// 429 的等待时长（#152，规格 §4）：同一地址 15 分钟内鉴别失败累计 60 次，对该地址退避 15 分钟。
// 响应带退避或解锁时间就按它算，不带就按退避上限给保守提示。
import { describe, expect, it } from 'vitest'
import { ADDRESS_BACKOFF_MS, throttleText, throttleWait } from '../src/session/throttle.js'

describe('429 的等待时长', () => {
  it('响应不带退避时间时按规格 §4 的退避上限提示', () => {
    expect(ADDRESS_BACKOFF_MS).toBe(15 * 60 * 1000)
    expect(throttleWait(null, null)).toEqual({ ms: ADDRESS_BACKOFF_MS, exact: false })
    expect(throttleWait({ message: '请求过于频繁' }, null)).toEqual({
      ms: ADDRESS_BACKOFF_MS,
      exact: false,
    })
  })

  it('响应带退避或解锁时间时按它算', () => {
    expect(throttleWait({ retryAfterSeconds: 90 }, null)).toEqual({ ms: 90_000, exact: true })
    expect(throttleWait({ retryAfterMs: 1500 }, null)).toEqual({ ms: 1500, exact: true })
    expect(throttleWait(null, '45')).toEqual({ ms: 45_000, exact: true })

    const unlockAt = new Date(Date.now() + 30_000).toISOString()
    const until = throttleWait({ unlockAt }, null)
    expect(until.exact).toBe(true)
    expect(until.ms).toBeGreaterThan(25_000)
    expect(until.ms).toBeLessThanOrEqual(30_000)
  })

  it('时间不合法或已经过去时退回退避上限', () => {
    expect(throttleWait({ retryAfterSeconds: 0 }, null).exact).toBe(false)
    expect(throttleWait({ retryAfterSeconds: 'soon' }, null).exact).toBe(false)
    expect(throttleWait({ unlockAt: 'not-a-time' }, null).exact).toBe(false)
    expect(throttleWait({ unlockAt: new Date(Date.now() - 60_000).toISOString() }, null).exact).toBe(false)
    expect(throttleWait(null, 'later').exact).toBe(false)
  })

  it('提示写明是操作过于频繁、还要等多久', () => {
    expect(throttleText(90_000, true)).toBe('操作过于频繁，请稍后再试。还需等待 01:30。')
    expect(throttleText(ADDRESS_BACKOFF_MS, false)).toContain('操作过于频繁，请稍后再试。')
    expect(throttleText(ADDRESS_BACKOFF_MS, false)).toContain('15:00')
    expect(throttleText(ADDRESS_BACKOFF_MS, false)).toContain('退避上限')
  })
})
