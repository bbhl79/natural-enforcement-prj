import { describe, expect, it } from 'vitest'
import { journeyLogin, nextJourneyLogin } from './journey-login.js'

describe('阶段 3 临时登录名', () => {
  it('run id a1 的第 1 个用户是 13900001011', () => {
    expect(journeyLogin('a1', 1)).toBe('13900001011')
  })

  it('连字符不进登录名，字母按两位十进制编码', () => {
    expect(journeyLogin('a-1', 1)).toBe('13900001011')
    expect(journeyLogin('z', 2)).toBe('13900000352')
    expect(journeyLogin('a1', 1)).not.toBe(journeyLogin('a1', 2))
  })

  it('撞号时取 139 段里的下一个，走完一圈仍都占用则没有可用号码', () => {
    expect(nextJourneyLogin('13900001011', (candidate) => candidate === '13900001011')).toBe('13900001012')
    expect(nextJourneyLogin('13999999999', (candidate) => candidate === '13999999999')).toBe('13900000000')
    expect(nextJourneyLogin('13999999999', () => false)).toBe('13999999999')
    const seen = new Set<string>()
    expect(
      nextJourneyLogin('13900001011', (candidate) => {
        if (seen.has(candidate)) return true
        seen.add(candidate)
        return seen.size < 3
      }),
    ).toBe('13900001013')
  })
})
