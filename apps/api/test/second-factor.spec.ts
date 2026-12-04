// 动态口令、管理资格与端隔离（#158）。
// 种子用户只做登录。拨过的时钟在用例结束前恢复。
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import { createApp } from '../src/bootstrap.js'
import { MutableClock } from '../src/auth/clock.js'
import { totpCode, totpStep } from '../src/auth/totp.js'

const ctx: { app?: INestApplication; baseUrl?: string } = {}

function seedSysadmin(): { loginName: string; password: string; secret: Uint8Array } {
  const loginName = process.env.NE_SEED_SYSADMIN_LOGIN
  const password = process.env.NE_SEED_SYSADMIN_PASSWORD
  const totp = process.env.NE_SEED_SYSADMIN_TOTP
  if (!loginName || !password || !totp) throw new Error('缺少种子系统管理员登录环境变量')
  // 种子把 Base32 原文当 UTF-8 加密落库，校验端解密后按同样的字节算 HMAC。
  return { loginName, password, secret: Buffer.from(totp, 'utf8') }
}

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
})

afterAll(async () => {
  await ctx.app?.close()
})

describe('POST /auth/login/second-factor', () => {
  it('系统管理员交出口令后再交当前动态口令，得到管理会话', async () => {
    const issuedAt = 1_700_000_300_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = seedSysadmin()
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
      })
      expect(login.status).toBe(200)
      const step = (await login.json()) as { accessToken?: string; stepToken?: string; step?: string }
      expect(step.accessToken).toBeUndefined()
      expect(step.step).toBe('secondFactor')
      expect(step.stepToken?.length).toBeGreaterThan(0)
      expect(login.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)

      const code = totpCode(admin.secret, totpStep(issuedAt))
      const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, totp: code }),
      })
      expect(submitted.status).toBe(200)
      const body = (await submitted.json()) as { accessToken?: string; stepToken?: string }
      expect(typeof body.accessToken).toBe('string')
      expect(body.accessToken?.length).toBeGreaterThan(0)
      expect(body.stepToken).toBeUndefined()
      const refresh = submitted.headers.getSetCookie().find((line) => line.startsWith('ne_refresh='))
      expect(refresh).toBeDefined()
      expect(refresh).toContain('Path=/auth')
      expect(refresh).toMatch(/HttpOnly/i)

      const me = await fetch(`${baseUrl}/auth/me`, {
        headers: { authorization: `Bearer ${body.accessToken}` },
      })
      expect(me.status).toBe(200)
      expect(await me.json()).toMatchObject({ loginName: admin.loginName, portal: 'admin' })
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('把注入时钟拨出前后各 1 步之后，拨钟前的动态口令被拒绝', async () => {
    const issuedAt = 1_700_000_400_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = seedSysadmin()
      const login = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
      })
      expect(login.status).toBe(200)
      const step = (await login.json()) as { stepToken?: string }
      const code = totpCode(admin.secret, totpStep(issuedAt))

      clock.set({ epochMs: issuedAt + 60_000 })
      const submitted = await fetch(`${baseUrl}/auth/login/second-factor`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: step.stepToken, totp: code }),
      })
      expect(submitted.status).toBe(401)
      const body = (await submitted.json()) as { accessToken?: string }
      expect(body.accessToken).toBeUndefined()
      expect(submitted.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })

  it('同一枚动态口令在允许窗口内不能再交一次', async () => {
    const issuedAt = 1_700_000_500_000
    const clock = new MutableClock()
    clock.set({ epochMs: issuedAt })
    const app = await createApp({ logger: false, clock })
    try {
      await app.listen(0)
      const baseUrl = await app.getUrl()
      const admin = seedSysadmin()
      const code = totpCode(admin.secret, totpStep(issuedAt))
      const first = await loginStep(baseUrl, admin)
      const accepted = await submitFactor(baseUrl, first.stepToken, code)
      expect(accepted.status).toBe(200)

      const again = await loginStep(baseUrl, admin)
      const replayed = await submitFactor(baseUrl, again.stepToken, code)
      expect(replayed.status).toBe(401)
      expect(((await replayed.json()) as { accessToken?: string }).accessToken).toBeUndefined()
      expect(replayed.headers.getSetCookie().some((line) => line.startsWith('ne_refresh='))).toBe(false)
    } finally {
      clock.set({ epochMs: null })
      await app.close()
    }
  })
})

async function loginStep(
  baseUrl: string,
  admin: { loginName: string; password: string },
): Promise<{ stepToken: string }> {
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName: admin.loginName, password: admin.password, portal: 'admin' }),
  })
  expect(login.status).toBe(200)
  const step = (await login.json()) as { stepToken?: string; accessToken?: string }
  expect(step.accessToken).toBeUndefined()
  expect(typeof step.stepToken).toBe('string')
  return { stepToken: step.stepToken! }
}

function submitFactor(baseUrl: string, stepToken: string, totp: string): Promise<Response> {
  return fetch(`${baseUrl}/auth/login/second-factor`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ stepToken, totp }),
  })
}
