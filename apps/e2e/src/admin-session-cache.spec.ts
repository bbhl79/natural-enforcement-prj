// 种子三员会话缓存的读写规矩（#182 遗留）。
//
// 缓存文件由 @ne/auth-testkit 写；帮手往里补两个字段：
// 免问窗口到期，和「这枚刷新 Cookie 已经交给过页面」。
// 后者决定第二次交给页面前要不要换一条新会话：服务端轮换过刷新 Cookie，
// 旧的那枚再交一次会被重放保护当成重放，结束那条会话。
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { adminSessionCache } from './admin-session-cache.js'

describe('种子三员的会话缓存', () => {
  let dir = ''

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ne-admin-session-cache-'))
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('记下刷新 Cookie 已交给页面，之后读得到', async () => {
    const cache = adminSessionCache(dir)
    await writeSession(dir, 'tester-a')
    expect(await cache.handedOver('tester-a')).toBe(false)

    await cache.markRefreshHandedOver('tester-a')

    expect(await cache.handedOver('tester-a')).toBe(true)
    expect((await cache.read('tester-a'))?.refreshHandedOver).toBe(true)
  })

  it('补字段不丢 testkit 写的其它字段', async () => {
    const cache = adminSessionCache(dir)
    await writeSession(dir, 'tester-a')

    await cache.rememberStepUpWindow('tester-a', 1_700_000_000_000)

    const stored = await cache.read('tester-a')
    expect(stored?.accessToken).toBe('access-tester-a')
    expect(stored?.refreshToken).toBe('refresh-tester-a')
    expect(stored?.usedSteps).toEqual([7])
    expect(stored?.stepUpExpiresAt).toBe(1_700_000_000_000)
  })

  it('免问窗口和「已交给页面」两个标记互不覆盖', async () => {
    const cache = adminSessionCache(dir)
    await writeSession(dir, 'tester-a')

    await cache.markRefreshHandedOver('tester-a')
    await cache.rememberStepUpWindow('tester-a', 1_700_000_000_000)

    const stored = await cache.read('tester-a')
    expect(stored?.refreshHandedOver).toBe(true)
    expect(stored?.stepUpExpiresAt).toBe(1_700_000_000_000)
  })

  it('丢掉会话记录后读不到，也不再算已交给页面', async () => {
    const cache = adminSessionCache(dir)
    await writeSession(dir, 'tester-a')
    await cache.markRefreshHandedOver('tester-a')

    await cache.forget('tester-a')

    expect(await cache.read('tester-a')).toBeNull()
    expect(await cache.handedOver('tester-a')).toBe(false)
  })

  it('没有会话文件时不凭空造一条', async () => {
    const cache = adminSessionCache(dir)

    await cache.rememberStepUpWindow('tester-b', 1_700_000_000_000)

    expect(await cache.read('tester-b')).toBeNull()
    expect(await cache.files()).toEqual([])
  })

  it('记不下「已交给页面」时报出来：保护没了不能当没事发生', async () => {
    const cache = adminSessionCache(dir)

    await expect(cache.markRefreshHandedOver('tester-b')).rejects.toThrow(/记不下/)
  })

  it('只认自己那一个登录名的记录', async () => {
    const cache = adminSessionCache(dir)
    await writeSession(dir, 'tester-a')
    await writeSession(dir, 'tester-b')

    await cache.markRefreshHandedOver('tester-a')

    expect(await cache.handedOver('tester-a')).toBe(true)
    expect(await cache.handedOver('tester-b')).toBe(false)
  })
})

/** 照 testkit 的形状写一条会话记录（字段名与 useSession 写的一致）。 */
async function writeSession(dir: string, loginName: string): Promise<void> {
  await writeFile(
    join(dir, `${loginName}.json`),
    JSON.stringify({
      accessToken: `access-${loginName}`,
      refreshToken: `refresh-${loginName}`,
      portal: 'admin',
      loginName,
      database: 'unit',
      stepUpExpiresAt: null,
      usedSteps: [7],
    }),
    { mode: 0o600 },
  )
}
