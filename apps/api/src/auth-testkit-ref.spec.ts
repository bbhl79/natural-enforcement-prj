import { describe, expect, it } from 'vitest'
import { totp } from '@ne/auth-testkit'

describe('@ne/auth-testkit', () => {
  it('api 能引用动态口令计算', () => {
    expect(typeof totp).toBe('function')
  })
})
