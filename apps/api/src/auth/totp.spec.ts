import { describe, expect, it } from 'vitest'
import { totpCode, totpStep, verifyTotp } from './totp.js'

// RFC 6238 Appendix B, SHA1. The appendix prints 8 digits; 6 digits is that value mod 10^6.
// The secret is the appendix's 20-byte ASCII seed, not a seed-user secret.
const SECRET = new TextEncoder().encode('12345678901234567890')

const VECTORS: Array<[epochSeconds: number, code: string]> = [
  [59, '287082'],
  [1_111_111_109, '081804'],
  [1_111_111_111, '050471'],
  [1_234_567_890, '005924'],
  [2_000_000_000, '279037'],
  [20_000_000_000, '353130'],
]

describe('动态口令时间窗', () => {
  it('按 SHA1、6 位、30 秒通过 RFC 6238 Appendix B，当前步允许前后各 1 步', () => {
    for (const [epochSeconds, code] of VECTORS) {
      const nowMs = epochSeconds * 1000
      expect(totpCode(SECRET, totpStep(nowMs))).toBe(code)
      expect(verifyTotp(SECRET, code, nowMs)).toEqual({ ok: true, step: totpStep(nowMs) })
      expect(verifyTotp(SECRET, code, nowMs - 30_000)).toEqual({ ok: true, step: totpStep(nowMs) })
      expect(verifyTotp(SECRET, code, nowMs + 30_000)).toEqual({ ok: true, step: totpStep(nowMs) })
      expect(verifyTotp(SECRET, code, nowMs - 60_000).ok).toBe(false)
      expect(verifyTotp(SECRET, code, nowMs + 60_000).ok).toBe(false)
    }
  })
})
