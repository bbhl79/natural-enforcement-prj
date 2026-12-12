// 种子三员的登录只经 @ne/auth-testkit 的 signInAdmin（规格 Testing Decisions）。
// 登录、相邻时间步的选择和等到下一格都由帮手做，测试不再各自算动态口令。
//
// 服务端按「用户 + 时间步」防重放：同一名三员的同一格口令，整个 run 里只能交一次，
// 不管是哪条会话、哪个文件交的。帮手自己记不住跨文件的账，所以：
//   1. 交口令之前先从落盘的账本里挑一格还没用过的，把时钟钉在这一格上，
//      让 signInAdmin 只能选它；紧接着的免问窗口会用前一格，挑的时候一并留出来。
//   2. 账本和会话文件都按 run 落盘，Playwright 每个文件换一个工作进程也照样共享。
//   3. 会话可能已被页面登出（管理旅程会在页面上退出），先确认还活着再用。
//   4. 同一枚刷新 Cookie 只能交给页面一次：页面接手会话时会自己发一次刷新，
//      服务端随即轮换刷新 Cookie，并把刚用过的那枚当成重放的对象。缓存里记着
//      这枚 Cookie 是不是已经交给过页面（见 admin-session-cache.ts 的
//      refreshHandedOver 标记），要交第二次就先换一条新会话。
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, type Page } from '@playwright/test'
import { signInAdmin, totpForSeed, type AdminPersona, type SeedSession } from '@ne/auth-testkit'
import { adminSessionCache } from '../../src/admin-session-cache.js'
import { API_BASE, RUN_ID, WEB_BASE } from '../common.js'
import { playwrightFetch } from '../field-session.js'

const STEP_MS = 30_000
const REFRESH_COOKIE = 'ne_refresh'
/** 刷新 Cookie 只发给 /auth 下的请求（apps/api/src/auth/refresh-cookie.ts）。 */
const REFRESH_COOKIE_PATH = '/auth'
const ATTEMPTS = 3
/** 访问令牌离到期不足一分钟就当它过期，和帮手自己的余量一致。 */
const REUSE_MARGIN_MS = 60_000

const LOGIN_ENV: Record<AdminPersona, string> = {
  sysadmin: 'NE_SEED_SYSADMIN_LOGIN',
  secadmin: 'NE_SEED_SECADMIN_LOGIN',
  auditadmin: 'NE_SEED_AUDITADMIN_LOGIN',
}

const TOTP_ENV: Record<AdminPersona, string> = {
  sysadmin: 'NE_SEED_SYSADMIN_TOTP',
  secadmin: 'NE_SEED_SECADMIN_TOTP',
  auditadmin: 'NE_SEED_AUDITADMIN_TOTP',
}

export interface SeedAdminOptions {
  /** 需要免问窗口仍开着；窗口已过期时由帮手交一次动态口令。 */
  readonly stepUp?: boolean
  /** 页面要接手这条会话：把刷新 Cookie 种到浏览器入口上，覆盖上下文里已有的那一枚。 */
  readonly browser?: boolean
}

/** 种子三员的会话缓存：testkit 写，帮手读并补「已交给页面」的标记。 */
const sessionCache = adminSessionCache(sessionDir())

/** 拿到这一名三员当前可用的管理会话。 */
export async function seedAdminSession(
  page: Page,
  persona: AdminPersona,
  options: SeedAdminOptions = {},
): Promise<SeedSession> {
  const loginName = loginNameOf(persona)
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    // 页面要接手会话：缓存里那枚刷新 Cookie 若已经交给过页面，服务端多半已经轮换过，
    // 再交一次会被重放保护当成重放，结束那条会话并回 401 —— 先丢掉它，换一条新会话。
    if (options.browser && (await sessionCache.handedOver(loginName))) {
      await sessionCache.forget(loginName)
    }
    const anchor = await reserve(persona, loginName, options)
    const session = await establish(page, persona, options, anchor).catch(() => null)
    if (session && (await alive(page, session.accessToken))) {
      if (options.browser) await handOver(page, session)
      return session
    }
    await sessionCache.forget(loginName)
  }
  throw new Error(`${persona} 的管理会话没能建立`)
}

/**
 * 验收 50：从会话条 UI 打开免问窗口——点「打开免问窗口」→ 填动态口令 → 提交，
 * 而不是由帮手直接 POST /api/admin/step-up。口令格与帮手共用账本预留；
 * 窗口到期写回会话缓存，后续 seedAdminSession({ stepUp: true }) 看到窗口已开就不再交口令。
 * 调用前页面须已持有这名三员的会话（seedAdminSession(..., { browser: true }) + 打开管理端）。
 */
export async function openStepUpFromSessionBar(page: Page, persona: AdminPersona): Promise<void> {
  const loginName = loginNameOf(persona)
  const secret = process.env[TOTP_ENV[persona]]
  if (!secret) throw new Error(`缺少环境变量 ${TOTP_ENV[persona]}`)
  const step = await reserveOneStep(persona)
  const code = totpForSeed(secret, step * STEP_MS + 1)

  await page.getByTestId('step-up').click()
  await page.getByTestId('step-up-totp').fill(code)
  const opened = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/admin/step-up',
  )
  await page.getByTestId('step-up-submit').click()
  const response = await opened
  expect(response.status()).toBe(200)
  const body = (await response.json()) as { stepUpExpiresAt?: string }
  expect(typeof body.stepUpExpiresAt).toBe('string')
  await expect(page.getByTestId('step-up-remaining')).toHaveAttribute('data-open', 'true')
  await rememberStepUpWindow(loginName, Date.parse(body.stepUpExpiresAt!))
}

/** 从账本挑一格没被任何文件用过的口令时间步并登记（与 reserve 同一口径，只留一格）。 */
async function reserveOneStep(persona: AdminPersona): Promise<number> {
  const loginName = loginNameOf(persona)
  for (;;) {
    const claimed = await claimedSteps(persona, loginName)
    const current = Math.floor(Date.now() / STEP_MS)
    // 服务端只认当前格和前后各一格；从当前格起挑（与 reserve 一致）。
    for (const step of [current, current + 1]) {
      if (claimed.has(step)) continue
      await remember(persona, [...claimed, step])
      return step
    }
    await sleepUntilNextStep()
  }
}

/** 把 UI 打开的免问窗口到期写回这名三员的会话缓存文件（与 testkit useSession 的键一致）。 */
async function rememberStepUpWindow(loginName: string, expiresAt: number): Promise<void> {
  await sessionCache.rememberStepUpWindow(loginName, expiresAt)
}

function establish(
  page: Page,
  persona: AdminPersona,
  options: SeedAdminOptions,
  anchor: number | null,
): Promise<SeedSession> {
  return signInAdmin(persona, {
    baseUrl: API_BASE,
    database: RUN_ID,
    fetch: (input, init) => playwrightFetch(page.request, input, init),
    // 钉住时钟：登录交 anchor 这一格，随后的免问窗口交前一格。
    clock: { now: () => (anchor === null ? Date.now() : anchor * STEP_MS + 1) },
    sessionDir: sessionDir(),
    stepUp: options.stepUp,
    // e2e 不能拨服务端时钟，三格都用过时等到下一格。
    totpSlot: 'e2e',
  })
}

/**
 * 这一次调用要交几格口令：0 不交，1 交一格，2 先登录再开免问窗口。
 * 不用交口令时返回 null，时钟照旧走真的。
 */
async function reserve(
  persona: AdminPersona,
  loginName: string,
  options: SeedAdminOptions,
): Promise<number | null> {
  const wanted = await codesNeeded(loginName, options)
  if (wanted === 0) return null
  for (;;) {
    const claimed = await claimedSteps(persona, loginName)
    const current = Math.floor(Date.now() / STEP_MS)
    // 服务端只认当前格和前后各一格；前一格要留给免问窗口，所以从当前格起挑。
    for (const anchor of [current, current + 1]) {
      const steps = wanted === 2 ? [anchor, anchor - 1] : [anchor]
      if (steps.some((step) => claimed.has(step))) continue
      await remember(persona, [...claimed, ...steps])
      return anchor
    }
    await sleepUntilNextStep()
  }
}

async function codesNeeded(loginName: string, options: SeedAdminOptions): Promise<0 | 1 | 2> {
  const now = Date.now()
  const stored = await sessionCache.read(loginName)
  if (!stored || !reusable(stored.accessToken ?? '', now)) return options.stepUp ? 2 : 1
  const windowOpen = (stored.stepUpExpiresAt ?? 0) > now + STEP_MS
  return options.stepUp && !windowOpen ? 1 : 0
}

/** 账本里记下的时间步，加上会话文件里已经交过的。 */
async function claimedSteps(persona: AdminPersona, loginName: string): Promise<Set<number>> {
  const ledger = await readLedger()
  const steps = new Set<number>(ledger[persona] ?? [])
  for (const file of await sessionCache.files()) {
    const stored = await sessionCache.parse(file)
    if (stored?.loginName !== loginName) continue
    for (const step of stored.usedSteps ?? []) steps.add(step)
  }
  return steps
}

async function remember(persona: AdminPersona, steps: readonly number[]): Promise<void> {
  const ledger = await readLedger()
  ledger[persona] = [...new Set([...(ledger[persona] ?? []), ...steps])].sort((a, b) => a - b)
  await writeFile(ledgerPath(), JSON.stringify(ledger), 'utf8')
}

async function readLedger(): Promise<Partial<Record<AdminPersona, number[]>>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(ledgerPath(), 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return {}
    return parsed as Partial<Record<AdminPersona, number[]>>
  } catch {
    return {}
  }
}

async function alive(page: Page, accessToken: string): Promise<boolean> {
  const response = await page.request.get(`${API_BASE}/auth/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  return response.status() === 200
}

/**
 * 页面只认刷新 Cookie：把这一条会话的 Cookie 种到浏览器入口上。
 * 种下就记一笔：这枚 Cookie 页面用一次就被服务端轮换掉，不能再交第二次。
 */
async function handOver(page: Page, session: SeedSession): Promise<void> {
  await page.context().addCookies([
    {
      name: REFRESH_COOKIE,
      value: session.refreshToken,
      domain: new URL(WEB_BASE).hostname,
      path: REFRESH_COOKIE_PATH,
      httpOnly: true,
      sameSite: 'Lax',
      secure: false,
    },
  ])
  await sessionCache.markRefreshHandedOver(session.loginName)
}

function loginNameOf(persona: AdminPersona): string {
  const value = process.env[LOGIN_ENV[persona]]
  if (!value) throw new Error(`缺少环境变量 ${LOGIN_ENV[persona]}`)
  return value
}

/** 缓存里的访问令牌还能不能用：只看 `exp`，和帮手自己的判定一致。 */
function reusable(token: string, now: number): boolean {
  const payload = token.split('.')[1]
  if (!payload) return false
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    const exp = (parsed as { exp?: unknown } | null)?.exp
    return typeof exp === 'number' && exp * 1000 - now > REUSE_MARGIN_MS
  } catch {
    return false
  }
}

function sessionDir(): string {
  return join(tmpdir(), `ne-e2e-admin-${RUN_ID}`)
}

function ledgerPath(): string {
  return join(tmpdir(), `ne-e2e-totp-${RUN_ID}.json`)
}

function sleepUntilNextStep(): Promise<void> {
  const remain = STEP_MS - (Date.now() % STEP_MS) + 200
  return new Promise((resolve) => setTimeout(resolve, remain))
}
