// 移动端 390 真实视口检查（#152 界面反馈）。
// 窄屏不是桌面版的裁切：菜单必须可达，列表每列必须带标签出现，页面不得横向溢出。
// 管理端只登录种子安全管理员做只读浏览；业务端用本次 run 经公开接口建立的一线用户走完首次登录，
// 不动四名种子用户的状态。
import { expect, test, type Page } from '@playwright/test'
import { totp } from '@ne/auth-testkit'
import { WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'

const SYSTEM_NAME = '广州市规划和自然资源局监督监管与执法协同系统'
const NEXT_PASSWORD = 'Field-Pass2!'

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`缺少 ${name}`)
  return value
}

const usedTotpSteps = new Set<number>()

async function freshTotp(secret: Uint8Array): Promise<string> {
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

/**
 * 交一次动态口令。一步只能用一次，上一个测试文件刚用过同一步时服务端会拒，
 * 这里换下一步重交，不把「被别的文件用掉」当成界面缺陷。
 */
async function submitTotp(page: Page, secret: Uint8Array, input: string, submit: string, path: string): Promise<void> {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const answered = page.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith(path),
    )
    await page.getByTestId(input).fill(await freshTotp(secret))
    await page.getByTestId(submit).click()
    if ((await answered).ok()) return
  }
  throw new Error(`${path} 连续四次被拒绝`)
}

/** 等到当前与下一步动态口令都没被本文件用过，再让建用户帮手去登录。 */
async function waitForUnusedStep(): Promise<void> {
  const step = Math.floor(Date.now() / 30_000)
  if (!usedTotpSteps.has(step) && !usedTotpSteps.has(step + 1)) return
  await new Promise((resolve) => setTimeout(resolve, 30_000 - (Date.now() % 30_000) + 500))
}

async function expectNoOverflow(page: Page, where: string): Promise<void> {
  // e2e 的 tsconfig 不带 DOM 库，浏览器里的表达式按字符串交给页面执行。
  const overflow = await page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth')
  expect(overflow, `${where} 横向溢出 ${overflow}px`).toBeLessThanOrEqual(0)
}

/** 列表行里标签没有渲染出来的单元格数：管理端列表与业务端点位表都算。 */
const UNLABELED_CELLS =
  "[...document.querySelectorAll('.ne-table__row > [data-label], .ant-table-tbody td > [data-label]')].filter((cell) => getComputedStyle(cell, '::before').content === 'none').length"

test('管理端 390：菜单可达、列表带标签、页面不横向溢出', async ({ page }) => {
  test.setTimeout(240_000)
  const loginName = required('NE_SEED_SECADMIN_LOGIN')
  const password = required('NE_SEED_SECADMIN_PASSWORD')
  const secret = new TextEncoder().encode(required('NE_SEED_SECADMIN_TOTP'))

  await page.goto(`${WEB_BASE}/admin/login`)
  await expect(page.getByTestId('login-form')).toBeVisible()
  await expect(page.getByText(SYSTEM_NAME).first()).toBeVisible()
  await expectNoOverflow(page, '管理端登录页')

  await page.getByTestId('login-name').fill(loginName)
  await page.getByTestId('login-password').fill(password)
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('login-mfa-form')).toBeVisible()
  await expectNoOverflow(page, '管理端二次验证页')
  await submitTotp(page, secret, 'login-totp', 'login-mfa-submit', '/auth/login/second-factor')
  await expect(page.getByTestId('admin-session-bar')).toBeVisible()
  await expect(page.getByTestId('admin-menu')).toBeVisible()

  if ((await page.getByTestId('step-up-form').count()) === 0) {
    await page.getByTestId('step-up').click()
  }
  await expect(page.getByTestId('step-up-form')).toBeVisible()
  await submitTotp(page, secret, 'step-up-totp', 'step-up-submit', '/admin/step-up')
  await expect(page.getByTestId('step-up-remaining')).toHaveAttribute('data-open', 'true')

  const menus = await page
    .locator('[data-testid^="menu-"]')
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('data-testid') ?? '').filter(Boolean),
    )
  expect(menus.length).toBeGreaterThan(1)
  for (const menu of menus) {
    const item = page.getByTestId(menu)
    await expect(item, `${menu} 在移动端不可见`).toBeVisible()
    await item.click()
    await page.waitForTimeout(700)
    await expectNoOverflow(page, menu)
    const unlabeled = await page.evaluate<number>(UNLABELED_CELLS)
    expect(unlabeled, `${menu} 有 ${unlabeled} 个列表单元格没有标签`).toBe(0)
  }
})

test('业务端 390：首次登录各屏与工作台不横向溢出，地图不超出视口', async ({ page }) => {
  test.setTimeout(240_000)
  await waitForUnusedStep()
  // 归属建在根组织上并给全部数据范围，工作台才会带上种子点位，列表的窄屏形态才有的可查。
  const person = await provisionFieldUser(page.request, 3, {
    onRoot: true,
    permissions: ['business:enter', 'point:create', 'point:read', 'evidence:create', 'evidence:read'],
  })

  await page.goto(`${WEB_BASE}/login`)
  await expect(page.getByTestId('login-form')).toBeVisible()
  await expect(page.getByText(SYSTEM_NAME).first()).toBeVisible()
  await expectNoOverflow(page, '业务端登录页')

  await page.getByTestId('login-name').fill(person.loginName)
  await page.getByTestId('login-password').fill(person.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/login\/password$/)
  await expectNoOverflow(page, '首次改密页')

  await page.getByTestId('login-new-password').fill(NEXT_PASSWORD)
  await page.getByTestId('login-password-submit').click()
  await expect(page).toHaveURL(/\/login\/bind$/)
  await expectNoOverflow(page, '绑定动态口令页')

  const secret = (await page.getByTestId('login-totp-secret').innerText()).trim()
  await page.getByTestId('login-bind-totp').fill(totp(decodeBase32(secret), Date.now()))
  await page.getByTestId('login-bind-submit').click()
  await expect(page).toHaveURL(/\/login\/recovery-codes$/)
  await expect(page.getByTestId('recovery-code-value').first()).toBeVisible()
  await expectNoOverflow(page, '恢复码页')

  await page.getByTestId('recovery-codes-continue').click()
  await expect(page.getByTestId('business-shell')).toBeVisible()
  await page.waitForTimeout(1500)
  await expectNoOverflow(page, '业务端工作台')

  const map = await page.locator('.leaflet-container').first().boundingBox()
  expect(map?.width ?? 0, '地图宽度超出视口').toBeLessThanOrEqual(390)

  await expect(page.locator('.ant-table-tbody > tr'), '工作台没有带上种子点位').not.toHaveCount(0)
  const unlabeled = await page.evaluate<number>(UNLABELED_CELLS)
  expect(unlabeled, `业务端工作台有 ${unlabeled} 个列表单元格没有标签`).toBe(0)

  const scopeOptions = await page.getByTestId('point-scope').locator('option').allInnerTexts()
  expect(scopeOptions.join(' '), '作用域选择器没有显示组织名').toContain('广州市规划和自然资源局')

  await page.getByRole('tab', { name: '证据文件' }).click()
  await expect(page.getByTestId('evidence-create-form')).toBeVisible()
  await page.waitForTimeout(800)
  await expectNoOverflow(page, '业务端证据页')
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
