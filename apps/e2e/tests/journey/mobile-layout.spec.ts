// 移动端 390 真实视口检查（#152 界面反馈）。
// 窄屏不是桌面版的裁切：菜单必须可达，列表每列必须带标签出现，页面不得横向溢出。
// 管理端只登录种子安全管理员做只读浏览；业务端用本次 run 经公开接口建立的一线用户走完首次登录，
// 不动四名种子用户的状态。
import { expect, test, type Page } from '@playwright/test'
import { totp } from '@ne/auth-testkit'
import { WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'
import { seedAdminSession } from './seed-admin.js'

const SYSTEM_NAME = '广州市规划和自然资源局监督监管与执法协同系统'
const NEXT_PASSWORD = 'Field-Pass2!'

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })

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

  await page.goto(`${WEB_BASE}/admin/login`)
  await expect(page.getByTestId('login-form')).toBeVisible()
  await expect(page.getByText(SYSTEM_NAME).first()).toBeVisible()
  await expectNoOverflow(page, '管理端登录页')

  // 种子安全管理员的登录与免问窗口都由 @ne/auth-testkit 的 signInAdmin 完成。
  await seedAdminSession(page, 'secadmin', { stepUp: true, browser: true })
  await page.goto(`${WEB_BASE}/admin`)
  await expect(page.getByTestId('admin-session-bar')).toBeVisible()
  await expect(page.getByTestId('admin-menu')).toBeVisible()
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

test('管理端 390：登录表单走到二次验证页，页面不横向溢出', async ({ page }) => {
  test.setTimeout(240_000)

  await page.goto(`${WEB_BASE}/admin/login`)
  await expect(page.getByTestId('login-form')).toBeVisible()

  await page.getByTestId('login-name').fill(required('NE_SEED_SECADMIN_LOGIN'))
  await page.getByTestId('login-password').fill(required('NE_SEED_SECADMIN_PASSWORD'))
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/admin\/login\/mfa$/)
  await expect(page.getByTestId('login-mfa-form')).toBeVisible()

  // 只填不交：服务端按「用户 + 时间步」防重放，这一格口令交出去会被本 run 里别的用例再用一次。
  await page.getByTestId('login-totp').fill(totp(decodeBase32(required('NE_SEED_SECADMIN_TOTP')), Date.now()))
  await expectNoOverflow(page, '管理端二次验证页')
})

test('业务端 390：首次登录各屏与工作台不横向溢出，地图不超出视口', async ({ page }) => {
  test.setTimeout(240_000)
  // 归属建在根组织上并给全部数据范围，工作台才会带上种子点位，列表的窄屏形态才有的可查。
  const person = await provisionFieldUser(page, 3, {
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

/** 种子值只从环境变量读，不在测试里写死登录名、口令或动态口令密钥。 */
function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`缺少 ${name}（种子值由 devenv 注入）`)
  return value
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
