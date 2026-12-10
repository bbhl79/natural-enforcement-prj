import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { totp } from './totp.js'

export interface Clock {
  now(): number
  advance?(ms: number): void
}

export interface AuthFetchInit {
  method: string
  headers: Record<string, string>
  body: string
}

export interface AuthResponse {
  ok: boolean
  status: number
  headers: {
    get(name: string): string | null
    getSetCookie?(): string[]
  }
  json(): Promise<unknown>
}

export type AuthFetch = (input: string, init?: AuthFetchInit) => Promise<AuthResponse>

export interface SignInOptions {
  baseUrl: string
  database: string
  fetch: AuthFetch
  clock: Clock
  sessionDir: string
}

export interface AdminSignInOptions extends SignInOptions {
  /** 需要免问窗口仍开着。窗口未过期时不再提交动态口令。 */
  stepUp?: boolean
  /**
   * 当前、前一、后一时间步都已用过时怎么继续。
   * api 把注入时钟向前拨 30 秒；e2e 等到下一时间步，不拨时钟，也不问服务端。
   */
  totpSlot?: 'api' | 'e2e'
  /** e2e 等到下一时间步。缺省为 setTimeout。 */
  sleep?: (ms: number) => Promise<void>
}

export type AdminPersona = 'sysadmin' | 'secadmin' | 'auditadmin'

const ADMIN_ENV: Record<AdminPersona, { login: string; password: string; totp: string }> = {
  sysadmin: {
    login: 'NE_SEED_SYSADMIN_LOGIN',
    password: 'NE_SEED_SYSADMIN_PASSWORD',
    totp: 'NE_SEED_SYSADMIN_TOTP',
  },
  secadmin: {
    login: 'NE_SEED_SECADMIN_LOGIN',
    password: 'NE_SEED_SECADMIN_PASSWORD',
    totp: 'NE_SEED_SECADMIN_TOTP',
  },
  auditadmin: {
    login: 'NE_SEED_AUDITADMIN_LOGIN',
    password: 'NE_SEED_AUDITADMIN_PASSWORD',
    totp: 'NE_SEED_AUDITADMIN_TOTP',
  },
}

export interface SeedSession {
  accessToken: string
  /** `ne_refresh` Cookie 的值 */
  refreshToken: string
  portal: 'business' | 'admin'
  loginName: string
  /** 免问窗口到期的毫秒时刻；窗口关着为 null */
  stepUpExpiresAt: number | null
}

interface StoredSession {
  accessToken: string
  refreshToken: string
  portal: 'business' | 'admin'
  loginName: string
  database: string
  stepUpExpiresAt: number | null
  /** 这个账号已经提交过的动态口令时间步。登录和免问窗口共用。 */
  usedSteps: number[]
}

const STEP_MS = 30_000

/** 访问令牌离到期不足一分钟就算过期：再复用下去，调用方拿到手时它已经过期。 */
const REUSE_MARGIN_MS = 60_000

/**
 * 缓存里的访问令牌还能不能用。只看 `exp`，不验签：复用前不向服务端发请求。
 * 读不出 `exp` 的令牌（不是 JWT，或测试里的假令牌）按未过期处理。
 */
function reusable(token: string, now: number): boolean {
  const expiresAt = readExpiry(token)
  return expiresAt === null || expiresAt - now > REUSE_MARGIN_MS
}

function readExpiry(token: string): number | null {
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    if (parsed === null || typeof parsed !== 'object') return null
    const exp = (parsed as { exp?: unknown }).exp
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null
  } catch {
    return null
  }
}

export async function signInField(options: SignInOptions): Promise<SeedSession> {
  const loginName = readSeed('NE_SEED_FIELD_LOGIN')
  const password = readSeed('NE_SEED_FIELD_PASSWORD')
  return useSession(options, loginName, 'business', async (current) => {
    if (current && reusable(current.accessToken, options.clock.now())) return current
    const response = await options.fetch(endpoint(options.baseUrl, '/auth/login'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal: 'business' }),
    })
    const body = await readJson(response)
    if (typeof body.accessToken !== 'string' || body.accessToken.length === 0) {
      throw new Error('一线登录未建立会话')
    }
    return {
      accessToken: body.accessToken,
      refreshToken: readRefresh(response),
      portal: 'business',
      loginName,
      database: options.database,
      stepUpExpiresAt: null,
      usedSteps: [],
    }
  })
}

export async function signInAdmin(
  persona: AdminPersona,
  options: AdminSignInOptions,
): Promise<SeedSession> {
  const env = ADMIN_ENV[persona]
  const loginName = readSeed(env.login)
  const password = readSeed(env.password)
  const secret = decodeBase32(readSeed(env.totp))
  return useSession(options, loginName, 'admin', async (current) => {
    let stored = current && reusable(current.accessToken, options.clock.now()) ? current : null
    if (!stored) {
      const submitted = await submitTotp(secret, options, [])
      const loginResponse = await options.fetch(endpoint(options.baseUrl, '/auth/login'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName, password, portal: 'admin' }),
      })
      const loginBody = await readJson(loginResponse)
      if (loginBody.step !== 'secondFactor' || typeof loginBody.stepToken !== 'string') {
        throw new Error('三员登录未进入动态口令步骤')
      }
      const factorResponse = await options.fetch(endpoint(options.baseUrl, '/auth/login/second-factor'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stepToken: loginBody.stepToken, totp: submitted.code }),
      })
      const factorBody = await readJson(factorResponse)
      if (typeof factorBody.accessToken !== 'string' || factorBody.accessToken.length === 0) {
        throw new Error('三员登录未建立会话')
      }
      stored = {
        accessToken: factorBody.accessToken,
        refreshToken: readRefresh(factorResponse),
        portal: 'admin',
        loginName,
        database: options.database,
        stepUpExpiresAt: null,
        usedSteps: submitted.usedSteps,
      }
    }
    if (options.stepUp && !stepUpOpen(stored, options.clock.now())) {
      const submitted = await submitTotp(secret, options, stored.usedSteps)
      const response = await options.fetch(endpoint(options.baseUrl, '/api/admin/step-up'), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${stored.accessToken}`,
        },
        body: JSON.stringify({ totp: submitted.code }),
      })
      const body = await readJson(response)
      stored = {
        ...stored,
        stepUpExpiresAt: readStepUpExpiry(body.stepUpExpiresAt),
        usedSteps: submitted.usedSteps,
      }
    }
    return stored
  })
}

function chooseStep(now: number, used: Set<number>): number | null {
  const current = Math.floor(now / STEP_MS)
  if (!used.has(current)) return current
  if (!used.has(current - 1)) return current - 1
  if (!used.has(current + 1)) return current + 1
  return null
}

async function submitTotp(
  secret: Uint8Array,
  options: AdminSignInOptions,
  usedSteps: number[],
): Promise<{ code: string; usedSteps: number[] }> {
  const used = new Set(usedSteps)
  let step = chooseStep(options.clock.now(), used)
  if (step === null) {
    if (options.totpSlot === 'api') {
      if (!options.clock.advance) throw new Error('api 路径需要可拨动的时钟')
      options.clock.advance(STEP_MS)
    } else if (options.totpSlot === 'e2e') {
      const now = options.clock.now()
      const remain = STEP_MS - (now % STEP_MS)
      const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)))
      await sleep(remain)
    } else {
      throw new Error('相邻时间步都已用过，需要 totpSlot 为 api 或 e2e')
    }
    step = chooseStep(options.clock.now(), used)
    if (step === null) throw new Error('相邻时间步都已用过')
  }
  used.add(step)
  return { code: totp(secret, step * STEP_MS), usedSteps: [...used] }
}

function stepUpOpen(stored: StoredSession, now: number): boolean {
  return stored.stepUpExpiresAt !== null && stored.stepUpExpiresAt > now
}

function readStepUpExpiry(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  throw new Error('免问窗口响应缺少 stepUpExpiresAt')
}

async function useSession(
  options: SignInOptions,
  loginName: string,
  portal: 'business' | 'admin',
  establish: (current: StoredSession | null) => Promise<StoredSession>,
): Promise<SeedSession> {
  await mkdir(options.sessionDir, { recursive: true })
  const key = createHash('sha256')
    .update(`${options.database}\0${loginName}\0${portal}`)
    .digest('hex')
  const file = join(options.sessionDir, `${key}.json`)
  const lock = join(options.sessionDir, `${key}.lock`)
  await acquireLock(lock)
  try {
    const current = await readStored(file)
    const stored = await establish(current)
    if (stored !== current) {
      const temporary = `${file}.${process.pid}.tmp`
      await writeFile(temporary, JSON.stringify(stored), { mode: 0o600 })
      await rename(temporary, file)
    }
    return {
      accessToken: stored.accessToken,
      refreshToken: stored.refreshToken,
      portal: stored.portal,
      loginName: stored.loginName,
      stepUpExpiresAt: stored.stepUpExpiresAt,
    }
  } finally {
    await rm(lock, { recursive: true, force: true })
  }
}

async function acquireLock(lock: string): Promise<void> {
  const started = Date.now()
  for (;;) {
    try {
      await mkdir(lock)
      return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (Date.now() - started > 10_000) throw new Error('会话锁等待超时', { cause: error })
      await new Promise((resolve) => setTimeout(resolve, 15))
    }
  }
}

async function readStored(file: string): Promise<StoredSession | null> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  const parsed: unknown = JSON.parse(text)
  if (!isStoredSession(parsed)) throw new Error('会话文件无法读取')
  return { ...parsed, usedSteps: parsed.usedSteps ?? [] }
}

function isStoredSession(value: unknown): value is StoredSession {
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.accessToken === 'string' &&
    typeof record.refreshToken === 'string' &&
    (record.portal === 'business' || record.portal === 'admin') &&
    typeof record.loginName === 'string' &&
    typeof record.database === 'string' &&
    (record.stepUpExpiresAt === null || typeof record.stepUpExpiresAt === 'number') &&
    (record.usedSteps === undefined ||
      (Array.isArray(record.usedSteps) && record.usedSteps.every((step) => typeof step === 'number')))
  )
}

function readSeed(name: string): string {
  const value = process.env[name]
  if (value === undefined || value.length === 0) {
    throw new Error(`缺少环境变量 ${name}`)
  }
  return value
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

function decodeBase32(input: string): Uint8Array {
  const normalized = input.replace(/=+$/u, '').toUpperCase()
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const char of normalized) {
    const index = BASE32.indexOf(char)
    if (index < 0) throw new Error('动态口令密钥不是 Base32')
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >>> bits) & 0xff)
    }
  }
  return Uint8Array.from(bytes)
}

function endpoint(baseUrl: string, path: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  return new URL(path, base).toString()
}

/** 用种子密钥（Base32，如 NE_SEED_*_TOTP 环境变量）算指定毫秒时刻的动态口令。e2e 从会话条 UI 交口令用。 */
export function totpForSeed(secretBase32: string, epochMs: number): string {
  return totp(decodeBase32(secretBase32), epochMs)
}

async function readJson(response: AuthResponse): Promise<Record<string, unknown>> {
  if (!response.ok) {
    throw new Error(`登录失败：HTTP ${response.status}`)
  }
  const body: unknown = await response.json()
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new Error('登录响应不是 JSON 对象')
  }
  return body as Record<string, unknown>
}

function readRefresh(response: AuthResponse): string {
  const fromList = response.headers.getSetCookie?.() ?? []
  const combined = response.headers.get('set-cookie')
  const lines = fromList.length > 0 ? fromList : combined ? [combined] : []
  for (const line of lines) {
    const pair = (line.split(';')[0] ?? '').trim()
    const eq = pair.indexOf('=')
    if (eq > 0 && pair.slice(0, eq) === 'ne_refresh') {
      return pair.slice(eq + 1)
    }
  }
  throw new Error('登录响应缺少 ne_refresh')
}
