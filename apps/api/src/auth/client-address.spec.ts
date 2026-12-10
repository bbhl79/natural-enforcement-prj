import { describe, expect, it } from 'vitest'
import { clientAddress } from './client-address.js'

describe('客户端地址', () => {
  it('直接对端不是可信代理时忽略转发头，用直接对端', () => {
    expect(clientAddress({
      trustedProxies: '203.0.113.8',
      peer: '198.51.100.20',
      forwardedFor: '203.0.113.50, 203.0.113.8',
    })).toBe('198.51.100.20')
  })

  it('直接对端是可信代理时，自右向左取最后一跳非可信地址', () => {
    expect(clientAddress({
      trustedProxies: '203.0.113.8, 203.0.113.9',
      peer: '203.0.113.8',
      forwardedFor: '198.51.100.7, 203.0.113.9, 203.0.113.8',
    })).toBe('198.51.100.7')
  })

  it('名单为空或未设置时不信任任何人，忽略转发头', () => {
    expect(clientAddress({
      trustedProxies: '',
      peer: '198.51.100.20',
      forwardedFor: '203.0.113.50',
    })).toBe('198.51.100.20')
    expect(clientAddress({
      trustedProxies: undefined,
      peer: '198.51.100.20',
      forwardedFor: '203.0.113.50',
    })).toBe('198.51.100.20')
  })

  it('转发头缺失，或走完仍全是可信代理时，用直接对端', () => {
    expect(clientAddress({
      trustedProxies: '203.0.113.8',
      peer: '203.0.113.8',
      forwardedFor: undefined,
    })).toBe('203.0.113.8')
    expect(clientAddress({
      trustedProxies: '203.0.113.8, 203.0.113.9',
      peer: '203.0.113.8',
      forwardedFor: '203.0.113.9, 203.0.113.8',
    })).toBe('203.0.113.8')
  })

  it('IPv4 映射的 IPv6 先还原成 IPv4 再和名单比较', () => {
    expect(clientAddress({
      trustedProxies: '203.0.113.8',
      peer: '::ffff:203.0.113.8',
      forwardedFor: '::ffff:198.51.100.7, 203.0.113.8',
    })).toBe('198.51.100.7')
    expect(clientAddress({
      trustedProxies: '127.0.0.1,::1',
      peer: '::ffff:127.0.0.1',
      forwardedFor: '198.51.100.61',
    })).toBe('198.51.100.61')
    expect(clientAddress({
      trustedProxies: '127.0.0.1,::1',
      peer: '::FFFF:127.0.0.1',
      forwardedFor: '198.51.100.61',
    })).toBe('198.51.100.61')
  })
})
