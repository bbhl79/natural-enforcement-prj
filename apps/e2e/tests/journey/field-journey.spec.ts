// 验收 51（#180）。这次 run 的入口是 static-internet。
// 当事人是本次经公开接口建立的一线用户，不是种子一线用户。
// 首次登录改密、绑定、看过恢复码；登出后用其中一枚恢复码建立会话。
// 改密之后，改密前发出的访问令牌被拒绝。
import { expect, test } from '@playwright/test'
import { totp } from '@ne/auth-testkit'
import { API_BASE, WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'

const NEXT_PASSWORD = 'Field-Pass2!'

test('互联网入口的新一线用户绑定恢复码，改密后旧访问令牌失效', async ({ page }) => {
  const person = await provisionFieldUser(page, 2)
  expect(person.loginName.startsWith('139')).toBe(true)
  expect(person.loginName).not.toBe(process.env.NE_SEED_FIELD_LOGIN)

  await page.goto(`${WEB_BASE}/login`)
  await page.getByTestId('login-name').fill(person.loginName)
  await page.getByTestId('login-password').fill(person.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/login\/password$/)
  await page.getByTestId('login-new-password').fill(NEXT_PASSWORD)
  await page.getByTestId('login-password-submit').click()
  await expect(page).toHaveURL(/\/login\/bind$/)
  const secret = await page.getByTestId('login-totp-secret').innerText()
  await page.getByTestId('login-bind-totp').fill(totp(decodeBase32(secret.trim()), Date.now()))
  await page.getByTestId('login-bind-submit').click()
  await expect(page).toHaveURL(/\/login\/recovery-codes$/)
  const codes = page.getByTestId('recovery-code-value')
  await expect(codes.first()).toBeVisible()
  const recovery = (await codes.first().innerText()).trim()
  expect(recovery.length).toBeGreaterThan(0)
  await page.getByTestId('recovery-codes-continue').click()
  await expect(page.getByTestId('business-shell')).toBeVisible()
  await expect(page.getByTestId('recovery-code-value')).toHaveCount(0)
  await page.evaluate((path) => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, '/login/recovery-codes')
  await expect(page.getByTestId('recovery-code-value')).toHaveCount(0)
  await expect(page.getByTestId('business-shell')).toBeVisible()

  await page.getByTestId('logout').click()
  await expect(page.getByTestId('login-form')).toBeVisible()
  await page.getByTestId('login-name').fill(person.loginName)
  await page.getByTestId('login-password').fill(NEXT_PASSWORD)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/login\/mfa$/)
  await page.getByTestId('login-recovery-code').fill(recovery)
  // 抓用恢复码建立会话之后、改密之前发出的那一枚访问令牌。
  const established = page.waitForRequest((request) => (request.headers().authorization ?? '').startsWith('Bearer '))
  await page.getByTestId('login-mfa-submit').click()
  await expect(page.getByTestId('business-shell')).toBeVisible()
  const previous = ((await established).headers().authorization ?? '').slice('Bearer '.length)
  expect(previous.length).toBeGreaterThan(0)
  // 改密之前它可用；改密之后被拒绝才有意义。
  const usable = await page.request.get(`${API_BASE}/auth/me`, {
    headers: { authorization: `Bearer ${previous}` },
  })
  expect(usable.status()).toBe(200)

  await page.evaluate((path) => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }, '/account/password')
  await page.getByTestId('account-current-password').fill(NEXT_PASSWORD)
  await page.getByTestId('account-new-password').fill('Field-Pass3!')
  const changed = page.waitForResponse(
    (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/auth/password',
  )
  await page.getByTestId('account-password-submit').click()
  expect((await changed).ok()).toBe(true)
  const rejected = await page.request.get(`${API_BASE}/auth/me`, {
    headers: { authorization: `Bearer ${previous}` },
  })
  expect(rejected.status()).toBe(401)
})

declare global {
  var window: {
    history: { pushState(data: null, unused: string, url: string): void }
    dispatchEvent(event: { readonly type: string }): boolean
  }
  var PopStateEvent: new (type: 'popstate') => { readonly type: string }
}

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
