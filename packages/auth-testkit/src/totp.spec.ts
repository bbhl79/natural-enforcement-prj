import { describe, expect, it } from 'vitest'
import { totp } from './totp.js'

// RFC 6238 Appendix B，SHA1。附录给出 8 位；位数取 6 时即为该值 mod 10^6。
// 密钥是附录的 20 字节 ASCII，不是种子密钥。
const SECRET = new TextEncoder().encode('12345678901234567890')

describe('动态口令', () => {
  it('按 SHA1、6 位、30 秒通过 RFC 6238 Appendix B', () => {
    const vectors: Array<[epochSeconds: number, code: string]> = [
      [59, '287082'],
      [1_111_111_109, '081804'],
      [1_111_111_111, '050471'],
      [1_234_567_890, '005924'],
      [2_000_000_000, '279037'],
      [20_000_000_000, '353130'],
    ]
    for (const [epochSeconds, code] of vectors) {
      expect(totp(SECRET, epochSeconds * 1000)).toBe(code)
    }
  })
})
