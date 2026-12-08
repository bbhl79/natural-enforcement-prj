import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { signInAdmin, signInField, type AuthFetch } from './sign-in.js'

const FIELD_LOGIN = 'NE_SEED_FIELD_LOGIN'
const FIELD_PASSWORD = 'NE_SEED_FIELD_PASSWORD'

const ADMINS = [
  ['sysadmin', 'NE_SEED_SYSADMIN'],
  ['secadmin', 'NE_SEED_SECADMIN'],
  ['auditadmin', 'NE_SEED_AUDITADMIN'],
] as const

const SEED_KEYS = [
  FIELD_LOGIN,
  FIELD_PASSWORD,
  ...ADMINS.flatMap(([, prefix]) => [`${prefix}_LOGIN`, `${prefix}_PASSWORD`, `${prefix}_TOTP`]),
]

afterEach(() => {
  for (const key of SEED_KEYS) delete process.env[key]
})

function fieldOptions(fetch: AuthFetch) {
  return {
    baseUrl: 'http://api.test',
    database: 'db-a',
    fetch,
    clock: { now: () => 0 },
    sessionDir: '/tmp/ne-auth-testkit-field',
  }
}

/** 形状与真实访问令牌一致：HS256 头，`exp` 以秒计。签名不参与复用判断。 */
function accessToken(label: string, expiresAtMs: number): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: label, exp: Math.floor(expiresAtMs / 1000) })}.sig`
}

describe('登录帮手读取种子变量', () => {
  it('一线帮手缺少登录名时明确失败，且不回退到 field', async () => {
    delete process.env[FIELD_LOGIN]
    process.env[FIELD_PASSWORD] = 'pw-from-env'
    const calls: string[] = []
    await expect(
      signInField(
        fieldOptions(async (input) => {
          calls.push(String(input))
          return new Response('{}', { status: 500 })
        }),
      ),
    ).rejects.toThrow(/NE_SEED_FIELD_LOGIN/)
    expect(calls).toEqual([])
  })

  it('一线帮手缺少口令时明确失败，且不使用默认口令', async () => {
    process.env[FIELD_LOGIN] = `person-${Date.now().toString(36)}`
    delete process.env[FIELD_PASSWORD]
    const calls: string[] = []
    await expect(
      signInField(
        fieldOptions(async (input) => {
          calls.push(String(input))
          return new Response('{}', { status: 500 })
        }),
      ),
    ).rejects.toThrow(/NE_SEED_FIELD_PASSWORD/)
    expect(calls).toEqual([])
  })

  it('一线帮手只提交环境变量里的登录名和口令', async () => {
    const login = `person-${Date.now().toString(36)}`
    const password = `pw-${Math.random().toString(36).slice(2)}`
    process.env[FIELD_LOGIN] = login
    process.env[FIELD_PASSWORD] = password
    const calls: Array<{ url: string; body: unknown }> = []
    const session = await signInField(
      fieldOptions(async (input, init) => {
        calls.push({ url: String(input), body: JSON.parse(init?.body ?? '{}') })
        return new Response(JSON.stringify({ accessToken: 'access-1' }), {
          status: 200,
          headers: { 'set-cookie': 'ne_refresh=refresh-1; Path=/auth; HttpOnly; SameSite=Lax' },
        })
      }),
    )
    expect(calls).toEqual([
      {
        url: 'http://api.test/auth/login',
        body: { loginName: login, password, portal: 'business' },
      },
    ])
    expect(login).not.toBe('field')
    expect(session.accessToken).toBe('access-1')
    expect(session.refreshToken).toBe('refresh-1')
    expect(session.portal).toBe('business')
  })

  it('三员帮手缺少登录名、口令或动态口令变量时明确失败', async () => {
    for (const [persona, prefix] of ADMINS) {
      for (const suffix of ['LOGIN', 'PASSWORD', 'TOTP'] as const) {
        for (const key of SEED_KEYS) delete process.env[key]
        process.env[`${prefix}_LOGIN`] = `person-${Date.now().toString(36)}`
        process.env[`${prefix}_PASSWORD`] = `pw-${Math.random().toString(36).slice(2)}`
        process.env[`${prefix}_TOTP`] = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
        delete process.env[`${prefix}_${suffix}`]
        const calls: string[] = []
        await expect(
          signInAdmin(persona, {
            ...fieldOptions(async (input) => {
              calls.push(String(input))
              return new Response('{}', { status: 500 })
            }),
            clock: { now: () => 1_111_111_111_000 },
          }),
        ).rejects.toThrow(new RegExp(`NE_SEED_${persona.toUpperCase()}_${suffix}`))
        expect(calls).toEqual([])
      }
    }
  })

  it('三员帮手用该员的种子密钥提交口令后再交动态口令', async () => {
    for (const [persona, prefix] of ADMINS) {
      for (const key of SEED_KEYS) delete process.env[key]
      const login = `person-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
      const password = `pw-${Math.random().toString(36).slice(2)}`
      process.env[`${prefix}_LOGIN`] = login
      process.env[`${prefix}_PASSWORD`] = password
      process.env[`${prefix}_TOTP`] = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
      const calls: Array<{ url: string; body: unknown }> = []
      const session = await signInAdmin(persona, {
        ...fieldOptions(async (input, init) => {
          const body = JSON.parse(init?.body ?? '{}') as { stepToken?: string }
          calls.push({ url: String(input), body })
          if (body.stepToken === undefined) {
            return new Response(JSON.stringify({ stepToken: 'step-1', step: 'secondFactor' }), {
              status: 200,
            })
          }
          return new Response(JSON.stringify({ accessToken: 'access-admin' }), {
            status: 200,
            headers: { 'set-cookie': 'ne_refresh=refresh-admin; Path=/auth; HttpOnly' },
          })
        }),
        clock: { now: () => 1_111_111_111_000 },
      })
      expect(calls.map((call) => call.url)).toEqual([
        'http://api.test/auth/login',
        'http://api.test/auth/login/second-factor',
      ])
      expect(calls[0]?.body).toEqual({ loginName: login, password, portal: 'admin' })
      expect(calls[1]?.body).toEqual({ stepToken: 'step-1', totp: '050471' })
      expect(session.accessToken).toBe('access-admin')
      expect(session.refreshToken).toBe('refresh-admin')
      expect(session.portal).toBe('admin')
    }
  })
})

describe('共享种子会话', () => {
  it('同一数据库、同一登录名、同一端并发只登录一次', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ne-auth-'))
    const login = `person-${Date.now().toString(36)}`
    const password = `pw-${Math.random().toString(36).slice(2)}`
    process.env[FIELD_LOGIN] = login
    process.env[FIELD_PASSWORD] = password
    let logins = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const fetchImpl: AuthFetch = async () => {
      logins += 1
      await gate
      return new Response(JSON.stringify({ accessToken: 'access-shared' }), {
        status: 200,
        headers: { 'set-cookie': 'ne_refresh=refresh-shared; Path=/auth; HttpOnly' },
      })
    }
    try {
      const options = { ...fieldOptions(fetchImpl), sessionDir: dir, database: 'db-shared' }
      const first = signInField(options)
      const second = signInField(options)
      await vi.waitFor(() => expect(logins).toBeGreaterThan(0))
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(logins).toBe(1)
      release()
      const [a, b] = await Promise.all([first, second])
      expect(logins).toBe(1)
      expect(a.accessToken).toBe('access-shared')
      expect(b).toEqual(a)
    } finally {
      release()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('已有未结束会话就不再登录', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ne-auth-'))
    process.env[FIELD_LOGIN] = `person-${Date.now().toString(36)}`
    process.env[FIELD_PASSWORD] = `pw-${Math.random().toString(36).slice(2)}`
    let logins = 0
    const fetchImpl: AuthFetch = async () => {
      logins += 1
      return new Response(JSON.stringify({ accessToken: 'access-disk' }), {
        status: 200,
        headers: { 'set-cookie': 'ne_refresh=refresh-disk; Path=/auth; HttpOnly' },
      })
    }
    try {
      const first = await signInField({ ...fieldOptions(fetchImpl), sessionDir: dir, database: 'db-disk' })
      const second = await signInField({
        ...fieldOptions(async () => {
          logins += 1
          throw new Error('不应再登录')
        }),
        sessionDir: dir,
        database: 'db-disk',
      })
      expect(logins).toBe(1)
      expect(second).toEqual(first)
      expect(dir.startsWith(tmpdir())).toBe(true)
      expect((await readdir(dir)).some((name) => name.endsWith('.json'))).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('访问令牌快到期或已过期时重新登录，并换掉缓存里的会话', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ne-auth-'))
    process.env[FIELD_LOGIN] = `person-${Date.now().toString(36)}`
    process.env[FIELD_PASSWORD] = `pw-${Math.random().toString(36).slice(2)}`
    const issuedAt = 1_700_000_000_000
    let now = issuedAt
    let logins = 0
    const fetchImpl: AuthFetch = async () => {
      logins += 1
      return new Response(JSON.stringify({ accessToken: accessToken(`access-${logins}`, now + 5 * 60 * 1000) }), {
        status: 200,
        headers: { 'set-cookie': `ne_refresh=refresh-${logins}; Path=/auth; HttpOnly` },
      })
    }
    try {
      const options = { ...fieldOptions(fetchImpl), sessionDir: dir, database: 'db-expiry', clock: { now: () => now } }
      const first = await signInField(options)
      now = issuedAt + 3 * 60 * 1000
      const reused = await signInField(options)
      expect(logins).toBe(1)
      expect(reused).toEqual(first)
      // 离到期只剩 30 秒：再复用下去，调用方拿到令牌时它已经过期。
      now = issuedAt + 4 * 60 * 1000 + 30_000
      const renewed = await signInField(options)
      expect(logins).toBe(2)
      expect(renewed.accessToken).not.toBe(first.accessToken)
      expect(renewed.refreshToken).toBe('refresh-2')
      // 新令牌还有五分钟，原来的到期时刻之后照常复用。
      now = issuedAt + 5 * 60 * 1000
      const afterExpiry = await signInField(options)
      expect(logins).toBe(2)
      expect(afterExpiry).toEqual(renewed)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('三员会话的访问令牌过期后也重新登录', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ne-auth-'))
    const issuedAt = 1_111_111_111_000
    let now = issuedAt
    process.env.NE_SEED_SYSADMIN_LOGIN = `person-${Date.now().toString(36)}`
    process.env.NE_SEED_SYSADMIN_PASSWORD = `pw-${Math.random().toString(36).slice(2)}`
    process.env.NE_SEED_SYSADMIN_TOTP = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
    const urls: string[] = []
    const fetchImpl: AuthFetch = async (input) => {
      const url = String(input)
      urls.push(url)
      if (url.endsWith('/auth/login')) {
        return new Response(JSON.stringify({ stepToken: 'step-1', step: 'secondFactor' }), { status: 200 })
      }
      if (url.endsWith('/auth/login/second-factor')) {
        return new Response(JSON.stringify({ accessToken: accessToken('access-admin', now + 5 * 60 * 1000) }), {
          status: 200,
          headers: { 'set-cookie': 'ne_refresh=refresh-admin; Path=/auth; HttpOnly' },
        })
      }
      throw new Error(`意外的请求 ${url}`)
    }
    try {
      const options = {
        ...fieldOptions(fetchImpl),
        sessionDir: dir,
        database: 'db-admin-expiry',
        clock: { now: () => now },
      }
      const first = await signInAdmin('sysadmin', options)
      now = issuedAt + 5 * 60 * 1000
      const renewed = await signInAdmin('sysadmin', options)
      expect(urls).toEqual([
        'http://api.test/auth/login',
        'http://api.test/auth/login/second-factor',
        'http://api.test/auth/login',
        'http://api.test/auth/login/second-factor',
      ])
      expect(renewed.accessToken).not.toBe(first.accessToken)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('不同数据库各自登录', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ne-auth-'))
    process.env[FIELD_LOGIN] = `person-${Date.now().toString(36)}`
    process.env[FIELD_PASSWORD] = `pw-${Math.random().toString(36).slice(2)}`
    let logins = 0
    const fetchImpl: AuthFetch = async () => {
      logins += 1
      return new Response(JSON.stringify({ accessToken: `access-${logins}` }), {
        status: 200,
        headers: { 'set-cookie': `ne_refresh=refresh-${logins}; Path=/auth; HttpOnly` },
      })
    }
    try {
      await signInField({ ...fieldOptions(fetchImpl), sessionDir: dir, database: 'db-1' })
      await signInField({ ...fieldOptions(fetchImpl), sessionDir: dir, database: 'db-2' })
      expect(logins).toBe(2)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('管理会话的免问窗口还开着就不再交动态口令', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ne-auth-'))
    const now = 1_111_111_111_000
    const stepUpExpiresAt = now + 5 * 60 * 1000
    process.env.NE_SEED_SYSADMIN_LOGIN = `person-${Date.now().toString(36)}`
    process.env.NE_SEED_SYSADMIN_PASSWORD = `pw-${Math.random().toString(36).slice(2)}`
    process.env.NE_SEED_SYSADMIN_TOTP = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
    const urls: string[] = []
    const fetchImpl: AuthFetch = async (input, init) => {
      const url = String(input)
      urls.push(url)
      const body = JSON.parse(init?.body ?? '{}') as { stepToken?: string }
      if (url.endsWith('/auth/login')) {
        return new Response(JSON.stringify({ stepToken: 'step-1', step: 'secondFactor' }), { status: 200 })
      }
      if (url.endsWith('/auth/login/second-factor')) {
        return new Response(JSON.stringify({ accessToken: 'access-admin' }), {
          status: 200,
          headers: { 'set-cookie': 'ne_refresh=refresh-admin; Path=/auth; HttpOnly' },
        })
      }
      if (url.endsWith('/api/admin/step-up')) {
        expect(init?.headers.authorization).toBe('Bearer access-admin')
        expect(body).toEqual({ totp: expect.any(String) })
        return new Response(JSON.stringify({ stepUpExpiresAt: new Date(stepUpExpiresAt).toISOString() }), {
          status: 200,
        })
      }
      throw new Error(`意外的请求 ${url}`)
    }
    try {
      const options = {
        ...fieldOptions(fetchImpl),
        sessionDir: dir,
        database: 'db-step-up',
        clock: { now: () => now },
        stepUp: true,
      }
      const first = await signInAdmin('sysadmin', options)
      const second = await signInAdmin('sysadmin', options)
      expect(urls).toEqual([
        'http://api.test/auth/login',
        'http://api.test/auth/login/second-factor',
        'http://api.test/api/admin/step-up',
      ])
      expect(first.stepUpExpiresAt).toBe(stepUpExpiresAt)
      expect(second).toEqual(first)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

// RFC 6238 Appendix B 在 Unix 秒 1111111111 的 6 位值，以及相邻时间步。密钥是附录向量的 Base32，不是种子密钥。
const SLOT_NOW = 1_111_111_111_000
const CODE_CURRENT = '050471'
const CODE_PREVIOUS = '081804'
const CODE_NEXT = '266759'
const CODE_AFTER_SHIFT = '306183'
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

describe('相邻时间步', () => {
  async function withAdmin(run: (dir: string) => Promise<void>) {
    const dir = await mkdtemp(join(tmpdir(), 'ne-auth-'))
    process.env.NE_SEED_SYSADMIN_LOGIN = `person-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
    process.env.NE_SEED_SYSADMIN_PASSWORD = `pw-${Math.random().toString(36).slice(2)}`
    process.env.NE_SEED_SYSADMIN_TOTP = RFC_SECRET
    try {
      await run(dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }

  function slotFetch(codes: string[], urls: string[]): AuthFetch {
    return async (input, init) => {
      const url = String(input)
      urls.push(url)
      const body = JSON.parse(init?.body ?? '{}') as { totp?: string }
      if (typeof body.totp === 'string') codes.push(body.totp)
      if (url.endsWith('/auth/login')) {
        return new Response(JSON.stringify({ stepToken: 'step-1', step: 'secondFactor' }), { status: 200 })
      }
      if (url.endsWith('/auth/login/second-factor')) {
        return new Response(JSON.stringify({ accessToken: 'access-admin' }), {
          status: 200,
          headers: { 'set-cookie': 'ne_refresh=refresh-admin; Path=/auth; HttpOnly' },
        })
      }
      if (url.endsWith('/api/admin/step-up')) {
        return new Response(JSON.stringify({ stepUpExpiresAt: new Date(SLOT_NOW).toISOString() }), { status: 200 })
      }
      throw new Error(`意外的请求 ${url}`)
    }
  }

  it('当前时间步已用时改交前一时间步里还没用过的动态口令', async () => {
    await withAdmin(async (dir) => {
      const codes: string[] = []
      const urls: string[] = []
      const fetchImpl = slotFetch(codes, urls)
      const options = {
        ...fieldOptions(fetchImpl),
        sessionDir: dir,
        database: 'db-slot',
        clock: { now: () => SLOT_NOW },
      }
      await signInAdmin('sysadmin', options)
      await signInAdmin('sysadmin', { ...options, stepUp: true })
      expect(codes).toEqual([CODE_CURRENT, CODE_PREVIOUS])
      expect(urls.filter((url) => url.endsWith('/auth/login'))).toHaveLength(1)
    })
  })

  it('当前格和前一格都已用时改交后一时间步', async () => {
    await withAdmin(async (dir) => {
      const codes: string[] = []
      const urls: string[] = []
      const fetchImpl = slotFetch(codes, urls)
      const options = {
        ...fieldOptions(fetchImpl),
        sessionDir: dir,
        database: 'db-slot',
        clock: { now: () => SLOT_NOW },
      }
      await signInAdmin('sysadmin', options)
      await signInAdmin('sysadmin', { ...options, stepUp: true })
      await signInAdmin('sysadmin', { ...options, stepUp: true })
      expect(codes).toEqual([CODE_CURRENT, CODE_PREVIOUS, CODE_NEXT])
    })
  })

  it('三格都已用时 api 路径把注入时钟向前拨 30 秒再计算', async () => {
    await withAdmin(async (dir) => {
      let now = SLOT_NOW
      const advanced: number[] = []
      const codes: string[] = []
      const urls: string[] = []
      const clock = {
        now: () => now,
        advance(ms: number) {
          advanced.push(ms)
          now += ms
        },
      }
      const options = {
        ...fieldOptions(slotFetch(codes, urls)),
        sessionDir: dir,
        database: 'db-slot',
        clock,
        totpSlot: 'api' as const,
      }
      await signInAdmin('sysadmin', options)
      await signInAdmin('sysadmin', { ...options, stepUp: true })
      await signInAdmin('sysadmin', { ...options, stepUp: true })
      await signInAdmin('sysadmin', { ...options, stepUp: true })
      expect(codes).toEqual([CODE_CURRENT, CODE_PREVIOUS, CODE_NEXT, CODE_AFTER_SHIFT])
      expect(advanced).toEqual([30_000])
      expect(urls.some((url) => url.includes('clock'))).toBe(false)
    })
  })

  it('三格都已用时 e2e 路径等到下一时间步再提交', async () => {
    await withAdmin(async (dir) => {
      let now = SLOT_NOW
      const advanced: number[] = []
      const sleeps: number[] = []
      const codes: string[] = []
      const urls: string[] = []
      const clock = {
        now: () => now,
        advance(ms: number) {
          advanced.push(ms)
          now += ms
        },
      }
      const options = {
        ...fieldOptions(slotFetch(codes, urls)),
        sessionDir: dir,
        database: 'db-slot',
        clock,
        totpSlot: 'e2e' as const,
        sleep: async (ms: number) => {
          sleeps.push(ms)
          now += ms
        },
      }
      await signInAdmin('sysadmin', options)
      await signInAdmin('sysadmin', { ...options, stepUp: true })
      await signInAdmin('sysadmin', { ...options, stepUp: true })
      await signInAdmin('sysadmin', { ...options, stepUp: true })
      expect(codes).toEqual([CODE_CURRENT, CODE_PREVIOUS, CODE_NEXT, CODE_AFTER_SHIFT])
      expect(sleeps).toEqual([29_000])
      expect(advanced).toEqual([])
      expect(urls.some((url) => url.includes('clock'))).toBe(false)
    })
  })
})
