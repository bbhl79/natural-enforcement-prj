// GET /openapi.json 只在入口被认定为内网时挂上，不进契约注册表（#158）。
import { describe, expect, it } from 'vitest'
import { API_CONTRACT_ENDPOINTS } from '@ne/contracts'
import { createApp } from '../src/bootstrap.js'

describe('GET /openapi.json 的入口', () => {
  it('内网入口挂着这条路由，互联网和无法认定为内网的代理模式没有', async () => {
    expect(await openApiStatus({ entryMode: 'static-intranet' })).toBe(200)
    expect(await openApiStatus({ entryMode: 'static-internet' })).toBe(404)
    expect(await openApiStatus({ entryMode: null })).toBe(404)
    expect(await openApiStatus({ entryMode: 'proxy' })).toBe(404)
  })

  it('这条路由不在契约注册表里', () => {
    expect(API_CONTRACT_ENDPOINTS.some((endpoint) => endpoint.path === '/openapi.json')).toBe(false)
  })
})

async function openApiStatus(options: { entryMode: string | null }): Promise<number> {
  const app = await createApp({ logger: false, entryMode: options.entryMode })
  try {
    await app.listen(0)
    const res = await fetch(`${await app.getUrl()}/openapi.json`)
    return res.status
  } finally {
    await app.close()
  }
}
