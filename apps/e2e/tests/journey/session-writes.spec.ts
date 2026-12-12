// 浏览器经 web 这个源访问写操作时通过来源校验（#162：登录、刷新、登出、退出全部、改密）。
// 登录与改密走页面上的鉴别流程；这条用例补上缺的两条：静默刷新与退出全部。
//
// 刷新有两处：
//   1. 页面刷新后只有刷新 Cookie 时自己恢复会话，发一次 POST /auth/refresh（真实请求，成功）。
//   2. 某个带访问令牌的请求收到 401 时，页面发起 POST /auth/refresh 并重放原请求。
//      这一处的 401 由浏览器网络层造出来：页面手里那枚令牌在服务端仍然有效，
//      不用等访问令牌自然过期，就能确定性地走到「401 → 刷新 → 重放」这条路径。
// 退出全部：业务壳的「退出全部」经 web 发出 POST /auth/logout-all，返回 200 且会话真的结束。
//
// 用例自己在页面上走一遍鉴别流程：会话与刷新 Cookie 只属于这个用例，
// 不与别的用例共用（共用同一枚刷新 Cookie 会互相触发服务端的重放保护）。
import { expect, test } from '@playwright/test'
import { totp } from '@ne/auth-testkit'
import { AUTH_ROUTES } from '@ne/contracts'
import { API_BASE, WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'

const NEXT_PASSWORD = 'Field-Pass2!'
const NEW_PASSWORD = 'Field-Pass4!'

test('页面收到 401 时发起 POST /auth/refresh 并重放原请求', async ({ page }) => {
  test.slow()
  const person = await provisionFieldUser(page, 7)
  expect(person.loginName.startsWith('139')).toBe(true)

  // 页面上走完鉴别流程：口令 → 改密 → 绑定双因素 → 恢复码。
  await page.goto(`${WEB_BASE}/login`)
  await page.getByTestId('login-name').fill(person.loginName)
  await page.getByTestId('login-password').fill(person.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/login\/password$/)
  await page.getByTestId('login-new-password').fill(NEXT_PASSWORD)
  await page.getByTestId('login-password-submit').click()
  await expect(page).toHaveURL(/\/login\/bind$/)
  const secret = (await page.getByTestId('login-totp-secret').innerText()).trim()
  await page.getByTestId('login-bind-totp').fill(totp(decodeBase32(secret), Date.now()))
  await page.getByTestId('login-bind-submit').click()
  await expect(page).toHaveURL(/\/login\/recovery-codes$/)
  await page.getByTestId('recovery-codes-continue').click()
  await expect(page.getByTestId('business-shell')).toBeVisible()

  // 刷新页面：页面只剩刷新 Cookie，自己恢复会话，发一次 POST /auth/refresh。
  const restored = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === AUTH_ROUTES.refresh,
  )
  await page.reload()
  expect((await restored).status(), '页面恢复会话的刷新没有成功').toBe(200)
  await expect(page.getByTestId('business-shell')).toBeVisible()

  // 造一次 401：改密请求带访问令牌，令牌被拒时页面要静默刷新并重放。
  let meDenied = 0
  let passwordDenied = 0
  await page.route('**/auth/me', async (route) => {
    if (meDenied < 1) {
      meDenied += 1
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: '令牌已失效' }),
      })
      return
    }
    await route.continue()
  })
  await page.route('**/auth/password', async (route) => {
    if (passwordDenied < 1) {
      passwordDenied += 1
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: '令牌已失效' }),
      })
      return
    }
    await route.continue()
  })

  await page.getByTestId('change-password').click()
  await page.getByTestId('account-current-password').fill(NEXT_PASSWORD)
  await page.getByTestId('account-new-password').fill(NEW_PASSWORD)
  const refreshed = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === AUTH_ROUTES.refresh,
  )
  const replayed = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === AUTH_ROUTES.password &&
      response.status() === 200,
  )
  await page.getByTestId('account-password-submit').click()
  expect((await refreshed).status(), '401 之后的静默刷新没有成功').toBe(200)
  expect((await replayed).status(), '刷新之后原请求没有重放成功').toBe(200)
})

test('业务壳的退出全部经 web 发出 POST /auth/logout-all 并结束会话', async ({ page }) => {
  test.slow()
  const person = await provisionFieldUser(page, 6)
  expect(person.loginName.startsWith('139')).toBe(true)

  // 记下页面手里那枚访问令牌：退出全部之后它必须被拒。
  let accessToken = ''
  page.on('request', (request) => {
    const authorization = request.headers().authorization ?? ''
    if (authorization.startsWith('Bearer ')) accessToken = authorization.slice('Bearer '.length)
  })

  await page.goto(`${WEB_BASE}/login`)
  await page.getByTestId('login-name').fill(person.loginName)
  await page.getByTestId('login-password').fill(person.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/login\/password$/)
  await page.getByTestId('login-new-password').fill(NEXT_PASSWORD)
  await page.getByTestId('login-password-submit').click()
  await expect(page).toHaveURL(/\/login\/bind$/)
  const secret = (await page.getByTestId('login-totp-secret').innerText()).trim()
  await page.getByTestId('login-bind-totp').fill(totp(decodeBase32(secret), Date.now()))
  await page.getByTestId('login-bind-submit').click()
  await expect(page).toHaveURL(/\/login\/recovery-codes$/)
  await page.getByTestId('recovery-codes-continue').click()
  await expect(page.getByTestId('business-shell')).toBeVisible()
  expect(accessToken.length, '页面没有发出带访问令牌的请求').toBeGreaterThan(0)

  const logoutAll = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === AUTH_ROUTES.logoutAll,
  )
  await page.getByTestId('logout-all').click()
  await page.getByTestId('logout-all-confirm').click()
  expect((await logoutAll).status(), '退出全部没有成功').toBe(200)
  await expect(page.getByTestId('login-form')).toBeVisible()

  // 会话真的结束了：刚才那枚访问令牌被拒。
  const me = await page.request.get(`${API_BASE}${AUTH_ROUTES.me}`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  expect(me.status(), '退出全部之后那枚访问令牌还能用').toBe(401)
})

function decodeBase32(input: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const normalized = input.replace(/=+$/u, '').toUpperCase()
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const char of normalized) {
    const index = alphabet.indexOf(char)
    if (index < 0) throw new Error('绑定页上的动态口令密钥不是 Base32')
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >>> bits) & 0xff)
    }
  }
  return Uint8Array.from(bytes)
}
