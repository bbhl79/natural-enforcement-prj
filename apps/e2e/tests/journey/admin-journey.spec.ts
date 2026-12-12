// 验收 50（#180）。只按 data-testid 走完管理旅程，不断言整句文案。
// 组织和用户由系统管理员在页面上建立，不打开免问窗口。
// 安全管理员打开窗口、授自定义角色，再尝试授预置角色。挡路关系留在屏幕上。
// 审计管理员打开窗口后导出，请求带 Authorization，正文是 JSONL。
import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { API_BASE, RUN_ID, WEB_BASE } from '../common.js'
import { journeyLogin } from '../../src/journey-login.js'
import { seedAdminSession, openStepUpFromSessionBar } from './seed-admin.js'

const SEED_LOGINS = [
  process.env.NE_SEED_FIELD_LOGIN,
  process.env.NE_SEED_SYSADMIN_LOGIN,
  process.env.NE_SEED_SECADMIN_LOGIN,
  process.env.NE_SEED_AUDITADMIN_LOGIN,
].filter((value): value is string => Boolean(value))

const FIELD_PASSWORD = 'Field-Pass1!'

test('系统管理员建组织与用户，安全管理员授角色被挡住，审计管理员导出 JSONL', async ({ page }) => {
  const organizationName = `${RUN_ID}-${randomUUID().slice(0, 8)}`
  const loginName = journeyLogin(RUN_ID, 1)
  expect(loginName.startsWith('139')).toBe(true)
  expect(SEED_LOGINS).not.toContain(loginName)

  // 三员登录由 @ne/auth-testkit 的 signInAdmin 完成，页面经刷新 Cookie 接手这条会话。
  await seedAdminSession(page, 'sysadmin', { browser: true })
  await openAdmin(page)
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
  // 首屏列表没到之前表单停在「暂无用户」上方：等种子用户行出现再填表，
  // 否则列表一渲染表单就被推下去，按下和抬起落在不同元素上，提交不会触发。
  await expect(
    page.locator(`[data-testid^="user-row-"][data-login-name="${SEED_LOGINS.join(',')}"]`),
  ).toHaveCount(0)
  await expect(page.locator(`[data-testid^="user-row-"][data-login-name="${SEED_LOGINS[0]}"]`)).toBeVisible()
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

  await seedAdminSession(page, 'sysadmin', { stepUp: true })
  await page.getByTestId('user-reset-password-value').fill('Field-Pass2!')
  const reset = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/reset-password'),
  )
  await page.getByTestId('user-reset-password').click()
  await page.getByTestId('user-reset-password-confirm').click()
  expect((await reset).status()).toBe(200)
  await page.getByTestId('logout').click()
  await expect(page.getByTestId('login-form')).toBeVisible()

  // 验收 50：secadmin 从会话条用 step-up 打开自己的免问窗口（点按钮交口令，不经帮手直 POST）。
  const secadmin = await seedAdminSession(page, 'secadmin', { browser: true })
  await openAdmin(page)
  await openStepUpFromSessionBar(page, 'secadmin')
  const beforeReload = await stepUpDeadline(page.request, secadmin.accessToken)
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
  await page.getByTestId('affiliation-role').selectOption('')
  const createdAffiliation = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/api/admin/affiliations'),
  )
  await page.getByTestId('affiliation-create').click()
  expect((await createdAffiliation).status()).toBe(201)
  await page.getByTestId('grant-user').selectOption({ label: loginName })
  const affiliation = page.locator('[data-testid^="affiliation-row-"]')
  await expect(affiliation).toBeVisible()
  const affiliationId = ((await affiliation.getAttribute('data-testid')) ?? '').replace('affiliation-row-', '')

  await seedAdminSession(page, 'secadmin', { stepUp: true })
  await page.getByTestId('affiliation-role').selectOption(roleCode)
  const granted = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/grants'),
  )
  await page.getByTestId('role-grant').click()
  expect((await granted).status()).toBe(200)
  await page.getByTestId('grant-user').selectOption({ label: loginName })
  await expect(page.getByTestId(`affiliation-roles-${affiliationId}`)).toContainText(roleCode)

  await page.getByTestId('affiliation-role').selectOption('sysadmin')
  const blocked = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().includes('/grants'),
  )
  await page.getByTestId('role-grant').click()
  expect((await blocked).status()).toBe(409)
  await expect(page.getByTestId('grant-blockers')).toBeVisible()
  await expect(page.getByTestId(`affiliation-row-${affiliationId}`)).toBeVisible()
  await expect(page.getByTestId(`affiliation-roles-${affiliationId}`)).toContainText(roleCode)
  await page.getByTestId('logout').click()

  // 验收 50：auditadmin 同样从会话条用 step-up 打开窗口。
  await seedAdminSession(page, 'auditadmin', { browser: true })
  await openAdmin(page)
  await openStepUpFromSessionBar(page, 'auditadmin')
  // 审计屏的时间控件是本机时区的 datetime-local：值写成 `YYYY-MM-DDTHH:mm`，页面提交前换算成 ISO 串。
  const from = localDateTime(new Date(Date.now() - 60 * 60 * 1000))
  const to = localDateTime(new Date(Date.now() + 60 * 1000))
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

test('刷新 /admin/orgs 得到 HTML，管理端外壳仍在、菜单可达', async ({ page }) => {
  // 深路径刷新靠 web 的 SPA 回退：/admin/orgs 不是契约路径，由 preview 返回 index.html。
  await seedAdminSession(page, 'sysadmin', { browser: true })
  await page.goto(`${WEB_BASE}/admin/orgs`)
  await expect(page.getByTestId('admin-shell')).toBeVisible()
  await expect(page.getByTestId('org-tree')).toBeVisible()

  const reloaded = await page.reload()
  expect(reloaded?.status()).toBe(200)
  expect(reloaded?.headers()['content-type'] ?? '').toContain('text/html')

  // 刷新后页面仍然可用：外壳在、菜单可达、菜单项能打开并且取得到数据。
  await expect(page.getByTestId('admin-shell')).toBeVisible()
  await expect(page.getByTestId('admin-menu')).toBeVisible()
  await page.getByTestId('menu-users').click()
  await expect(page.getByTestId('user-list')).toBeVisible()
  await expect(page.locator('[data-testid^="user-row-"]').first()).toBeVisible()
})

function localDateTime(at: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return (
    `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` +
    `T${pad(at.getHours())}:${pad(at.getMinutes())}`
  )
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

/** 页面接手帮手建好的管理会话：刷新 Cookie 在这个浏览器上下文里，落地后自己取访问令牌。 */
async function openAdmin(page: Page): Promise<void> {
  await page.goto(`${WEB_BASE}/admin`)
  await expect(page.getByTestId('admin-session-bar')).toBeVisible()
}

/** 免问窗口的截止时刻。F5 之后不得后移。 */
async function stepUpDeadline(request: Page['request'], accessToken: string): Promise<string> {
  const me = await request.get(`${API_BASE}/auth/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  if (me.status() !== 200) throw new Error(`会话查询失败：HTTP ${me.status()}`)
  const body = (await me.json()) as { stepUpExpiresAt?: string | null }
  if (!body.stepUpExpiresAt) throw new Error('免问窗口没有到期时刻')
  return body.stepUpExpiresAt
}
