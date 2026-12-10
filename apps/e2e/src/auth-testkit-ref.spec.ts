import { describe, expect, it } from 'vitest'
import { totp } from '@ne/auth-testkit'

describe('@ne/auth-testkit', () => {
  it('e2e 能引用动态口令计算', () => {
    expect(typeof totp).toBe('function')
  })
})
