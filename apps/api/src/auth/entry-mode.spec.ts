import { describe, expect, it } from 'vitest'
import { classifyZone } from './entry-mode.js'

describe('入口认定', () => {
  it('可信代理名单为空或未设置时，自带内网标记按互联网处理', () => {
    expect(classifyZone({
      mode: 'proxy',
      trustedProxies: '',
      peer: '203.0.113.5',
      header: 'intranet',
    })).toBe('internet')
    expect(classifyZone({
      mode: 'proxy',
      trustedProxies: undefined,
      peer: '203.0.113.5',
      header: 'intranet',
    })).toBe('internet')
  })

  it('只有直接对端在名单上时才认代理写下的标记，缺失或无法识别按互联网', () => {
    expect(classifyZone({
      mode: 'proxy',
      trustedProxies: '203.0.113.5',
      peer: '203.0.113.5',
      header: 'intranet',
    })).toBe('intranet')
    expect(classifyZone({
      mode: 'proxy',
      trustedProxies: '203.0.113.5',
      peer: '203.0.113.5',
      header: 'mobile',
    })).toBe('mobile')
    expect(classifyZone({
      mode: 'proxy',
      trustedProxies: '203.0.113.5',
      peer: '198.51.100.9',
      header: 'intranet',
    })).toBe('internet')
    expect(classifyZone({
      mode: 'proxy',
      trustedProxies: '203.0.113.5',
      peer: '203.0.113.5',
      header: undefined,
    })).toBe('internet')
    expect(classifyZone({
      mode: 'proxy',
      trustedProxies: '203.0.113.5',
      peer: '203.0.113.5',
      header: 'office',
    })).toBe('internet')
  })

  it('静态入口不看客户端标记', () => {
    expect(classifyZone({
      mode: 'static-intranet',
      trustedProxies: '',
      peer: '203.0.113.5',
      header: 'internet',
    })).toBe('intranet')
    expect(classifyZone({
      mode: 'static-internet',
      trustedProxies: '203.0.113.5',
      peer: '203.0.113.5',
      header: 'intranet',
    })).toBe('internet')
    expect(classifyZone({
      mode: null,
      trustedProxies: '',
      peer: '203.0.113.5',
      header: 'intranet',
    })).toBe('internet')
  })
})
