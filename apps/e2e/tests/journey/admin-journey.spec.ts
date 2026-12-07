// 验收 50（#180）。只按 data-testid 走完管理旅程，不断言整句文案。
// 组织和用户由系统管理员在页面上建立，不打开免问窗口。
// 安全管理员打开窗口、授自定义角色，再尝试授预置角色。挡路关系留在屏幕上。
// 审计管理员打开窗口后导出，请求带 Authorization，正文是 JSONL。
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { totp } from '@ne/auth-testkit'
import { API_BASE, RUN_ID, WEB_BASE } from '../common.js'
import { journeyLogin } from '../../src/journey-login.js'

const SEED_LOGINS = [
  process.env.NE_SEED_FIELD_LOGIN,
  process.env.NE_SEED_SYSADMIN_LOGIN,
  process.env.NE_SEED_SECADMIN_LOGIN,
  process.env.NE_SEED_AUDITADMIN_LOGIN,
].filter((value): value is string => Boolean(value))

const FIELD_PASSWORD = 'Field-Pass1!'

test('系统管理员建组织与用户，安全管理员授角色被挡住，审计管理员导出 JSONL', async ({ page }) => {
  const sysadminLogin = required('NE_SEED_SYSADMIN_LOGIN')
  const sysadminPassword = required('NE_SEED_SYSADMIN_PASSWORD')
  const sysadminSecret = new TextEncoder().encode(required('NE_SEED_SYSADMIN_TOTP'))
  const organizationName = `${RUN_ID}-${randomUUID().slice(0, 8)}`
  const loginName = journeyLogin(RUN_ID, 1)
  expect(loginName.startsWith('139')).toBe(true)
  expect(SEED_LOGINS).not.toContain(loginName)

  await signInAdmin(page, sysadminLogin, sysadminPassword, sysadminSecret)
  await expect(page.getByTestId('org-tree')).toBeVisible()
  const root = page.locator('[data-testid="org-node"]').filter({
    has: page.getByTestId('org-display-name').getByText('广州市规划和自然资源局', { exact: true }),
  })
  await root.getByTestId('org-create').click()
  await root.getByTestId('org-create-name').fill(organizationName)
  await root.locator('[data-testid="org-create-form"] [data-testid="org-create"]').click()
  await expect(page.getByTestId('org-display-name').getByText(organizationName, { exact: true })).toBeVisible()

  await page.getByTestId('menu-users').click()
  await expect(page.getByTestId('user-create-login-name')).toBeVisible()
  await page.getByTestId('user-create-login-name').fill(loginName)
  await page.getByTestId('user-create-display-name').fill(`${RUN_ID}u1`)
  await page.getByTestId('user-create-password').fill(FIELD_PASSWORD)
  const createdUser = page.waitForResponse(
    (response) => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/admin/users',
  )
  await page.locator('[data-testid="user-create-form"] [data-testid="user-create"]').click()
  expect((await createdUser).status()).toBe(201)
  const created = page.locator(`[data-testid^="user-row-"][data-login-name="${loginName}"]`)
  await expect(created).toBeVisible()
  await created.locator('[data-testid^="user-select-"]').click()

  await openStepUp(page, sysadminSecret)
  await page.getByTestId('user-reset-password-value').fill('Field-Pass2!')
  const reset = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/reset-password'),
  )
  await page.getByTestId('user-reset-password').click()
  expect((await reset).status()).toBe(200)
  await page.getByTestId('logout').click()
  await expect(page.getByTestId('login-form')).toBeVisible()

  const secadminLogin = required('NE_SEED_SECADMIN_LOGIN')
  const secadminPassword = required('NE_SEED_SECADMIN_PASSWORD')
  const secadminSecret = new TextEncoder().encode(required('NE_SEED_SECADMIN_TOTP'))
  await signInAdmin(page, secadminLogin, secadminPassword, secadminSecret)
  const beforeReload = await readDeadline(page, secadminSecret)
  const sessionToken = await bearerFrom(page)
  const remaining = page.getByTestId('step-up-remaining')
  await expect(remaining).toHaveAttribute('data-open', 'true')
  const firstRemaining = Number(await remaining.getAttribute('data-remaining-ms'))
  expect(firstRemaining).toBeGreaterThan(0)
  await page.waitForTimeout(1100)
  const secondRemaining = Number(await remaining.getAttribute('data-remaining-ms'))
  expect(secondRemaining).toBeLessThan(firstRemaining)
  const me = await page.request.get(`${API_BASE}/auth/me`, {
    headers: { authorization: `Bearer ${sessionToken}` },
  })
  const meBody = (await me.json()) as { stepUpExpiresAt?: string | null }
  expect(meBody.stepUpExpiresAt).toBe(beforeReload)

  const roleCode = `j1${RUN_ID.replace(/[^a-z0-9]/g, '').slice(0, 20)}`
  await page.getByTestId('menu-roles').click()
  await page.getByTestId('role-create').click()
  await page.getByTestId('role-code').fill(roleCode)
  await page.getByTestId('role-display-name').fill(`${RUN_ID}r1`)
  await page.getByTestId('role-permission-business:enter').check()
  await page.getByTestId('role-save').click()
  await expect(page.getByTestId(`role-row-${roleCode}`)).toBeVisible()

  await page.getByTestId('menu-grants').click()
  await page.getByTestId('grant-user').selectOption({ label: loginName })
  const organizations = await page.request.get(`${API_BASE}/api/admin/orgs`, {
    headers: { authorization: `Bearer ${sessionToken}` },
  })
  const orgBody = (await organizations.json()) as {
    organizations?: { id?: string; displayName?: string; isRoot?: boolean }[]
  }
  const organizationId = orgBody.organizations?.find((item) => item.displayName === organizationName)?.id
  const rootId = orgBody.organizations?.find((item) => item.isRoot)?.id
  expect(organizationId).toBeTruthy()
  expect(rootId).toBeTruthy()
  await page.getByTestId('affiliation-organization').selectOption(rootId ?? '')
  await page.getByTestId('affiliation-scope').selectOption('self')
  await page.getByTestId('affiliation-role').fill('')
  const createdAffiliation = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/api/admin/affiliations'),
  )
  await page.getByTestId('affiliation-create').click()
  expect((await createdAffiliation).status()).toBe(201)
  await page.getByTestId('grant-user').selectOption({ label: loginName })
  const affiliation = page.locator('[data-testid^="affiliation-row-"]')
  await expect(affiliation).toBeVisible()
  const affiliationId = ((await affiliation.getAttribute('data-testid')) ?? '').replace('affiliation-row-', '')

  await openStepUp(page, secadminSecret)
  await page.getByTestId('affiliation-role').fill(roleCode)
  const granted = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/grants'),
  )
  await page.getByTestId('role-grant').click()
  expect((await granted).status()).toBe(200)
  await page.getByTestId('grant-user').selectOption({ label: loginName })
  await expect(page.getByTestId(`affiliation-roles-${affiliationId}`)).toContainText(roleCode)

  await page.getByTestId('affiliation-role').fill('sysadmin')
  const blocked = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/grants'),
  )
  await page.getByTestId('role-grant').click()
  expect((await blocked).status()).toBe(409)
  await expect(page.getByTestId('grant-blockers')).toBeVisible()
  await expect(page.getByTestId(`affiliation-row-${affiliationId}`)).toBeVisible()
  await expect(page.getByTestId(`affiliation-roles-${affiliationId}`)).toContainText(roleCode)
  await page.getByTestId('logout').click()

  const auditLogin = required('NE_SEED_AUDITADMIN_LOGIN')
  const auditPassword = required('NE_SEED_AUDITADMIN_PASSWORD')
  const auditSecret = new TextEncoder().encode(required('NE_SEED_AUDITADMIN_TOTP'))
  await signInAdmin(page, auditLogin, auditPassword, auditSecret)
  await openStepUp(page, auditSecret)
  const from = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const to = new Date(Date.now() + 60 * 1000).toISOString()
  await page.getByTestId('audit-from').fill(from)
  await page.getByTestId('audit-to').fill(to)
  const exported = page.waitForRequest(
    (request) => request.method() === 'POST' && request.url().includes('/api/admin/audit/export'),
  )
  await page.getByTestId('audit-export').click()
  const request = await exported
  expect(request.headers().authorization ?? '').toMatch(/^Bearer \S+$/)
  const response = await request.response()
  expect(response?.status()).toBe(200)
  const body = await response?.text()
  expect(body ?? '').toContain('\n')
  const first = (body ?? '').split('\n').find((line) => line.length > 0)
  expect(first).toBeTruthy()
  const record = JSON.parse(first ?? '{}') as { eventType?: string }
  expect(typeof record.eventType).toBe('string')
  expect(record.eventType?.length).toBeGreaterThan(0)
})

const usedTotpSteps = new Set<number>()

async function freshTotp(secret: Uint8Array): Promise<string> {
  // 服务端接受当前步和相邻一步，同一步不能再用。等到一个还没提交过的步。
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const now = Date.now()
    for (let delta = 0; delta <= 1; delta += 1) {
      const at = now + delta * 30_000
      const step = Math.floor(at / 30_000)
      if (usedTotpSteps.has(step)) continue
      usedTotpSteps.add(step)
      return totp(secret, at)
    }
    await new Promise((resolve) => setTimeout(resolve, 30_000 - (now % 30_000) + 200))
  }
  throw new Error('没有可用的动态口令步')
}

async function signInAdmin(page: Page, loginName: string, password: string, secret: Uint8Array): Promise<void> {
  await page.goto(`${WEB_BASE}/admin/login`)
  await page.getByTestId('login-name').fill(loginName)
  await page.getByTestId('login-password').fill(password)
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('login-mfa-form')).toBeVisible()
  await page.getByTestId('login-totp').fill(await freshTotp(secret))
  await page.getByTestId('login-mfa-submit').click()
  await expect(page.getByTestId('admin-session-bar')).toBeVisible()
}

async function openStepUp(page: Page, secret: Uint8Array): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if ((await page.getByTestId('step-up-form').count()) === 0) {
      await page.getByTestId('step-up').click()
    }
    await page.getByTestId('step-up-totp').fill(await freshTotp(secret))
    const opened = page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().includes('/api/admin/step-up'),
    )
    await page.getByTestId('step-up-submit').click()
    if ((await opened).status() === 200) {
      await expect(page.getByTestId('step-up-remaining')).toHaveAttribute('data-open', 'true')
      return
    }
  }
  throw new Error('免问窗口没有打开')
}

async function readDeadline(page: Page, secret: Uint8Array): Promise<string> {
  const seen = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/api/admin/step-up'),
  )
  await openStepUp(page, secret)
  const opened = await seen
  const body = (await opened.json()) as { stepUpExpiresAt?: string }
  if (!body.stepUpExpiresAt) throw new Error('免问窗口没有到期时刻')
  return body.stepUpExpiresAt
}

async function bearerFrom(page: Page): Promise<string> {
  const seen = page.waitForRequest(
    (request) =>
      request.method() === 'GET' &&
      new URL(request.url()).pathname === '/auth/me' &&
      (request.headers().authorization ?? '').startsWith('Bearer '),
  )
  await page.reload()
  const authorization = (await seen).headers().authorization ?? ''
  const token = authorization.slice('Bearer '.length)
  if (!token) throw new Error('页面没有带访问令牌')
  return token
}

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`缺少 ${name}`)
  return value
}
