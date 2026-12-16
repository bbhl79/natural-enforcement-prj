// 移动端 390 真实视口检查（#152 界面反馈；#217 业务端段改到新工作台）。
// 窄屏不是桌面版的裁切：菜单必须可达，列表每列必须带标签出现，页面不得横向溢出。
// 管理端只登录种子安全管理员做只读浏览；业务端用本次 run 经公开接口建立的一线用户走完首次登录，
// 不动四名种子用户的状态。
import { expect, test, type Page } from '@playwright/test'
import { totp } from '@ne/auth-testkit'
import { WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'
import { seedAdminSession } from './seed-admin.js'
import { SEED, cluePath, workspacePath } from './workbench-support.js'

const NEXT_PASSWORD = 'Field-Pass2!'

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })

async function expectNoOverflow(page: Page, where: string): Promise<void> {
  // e2e 的 tsconfig 不带 DOM 库，浏览器里的表达式按字符串交给页面执行。
  const overflow = await page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth')
  expect(overflow, `${where} 横向溢出 ${overflow}px`).toBeLessThanOrEqual(0)
}

/** 列表行里标签没有渲染出来的单元格数：管理端列表与业务端工作台列表都算。 */
const UNLABELED_CELLS =
  "[...document.querySelectorAll('.ne-table__row > [data-label], .ant-table-tbody td > [data-label]')].filter((cell) => getComputedStyle(cell, '::before').content === 'none').length"

test('管理端 390：菜单可达、列表带标签、页面不横向溢出', async ({ page }) => {
  test.setTimeout(240_000)

  await page.goto(`${WEB_BASE}/admin/login`)
  await expect(page.getByTestId('login-form')).toBeVisible()
  await expect(page.getByTestId('system-name-mobile')).toBeVisible()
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

test('业务端 390：首次登录落工作台，列表/详情/办案页无横向溢出，标签与返回/抽屉入口可达', async ({
  page,
}) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 3)

  await page.goto(`${WEB_BASE}/login`)
  await expect(page.getByTestId('login-form')).toBeVisible()
  await expect(page.getByTestId('system-name-mobile')).toBeVisible()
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
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expect(page.getByTestId('workbench-list')).toBeVisible()
  await expect(page.getByTestId('workbench-list-loading')).toHaveCount(0)
  await expect(page.getByTestId(`workbench-row-${SEED.clueNos.a}`)).toBeVisible()
  await expectNoOverflow(page, '业务端工作台')

  const unlabeled = await page.evaluate<number>(UNLABELED_CELLS)
  expect(unlabeled, `业务端工作台有 ${unlabeled} 个列表单元格没有标签`).toBe(0)
  await expect(page.getByTestId('point-scope')).toHaveCount(0)
  await expect(page.getByTestId('tab-evidence')).toHaveCount(0)

  // 线索详情：无横向溢出，返回工作台可见可达并恢复列表。
  await page
    .getByTestId(`workbench-row-${SEED.clueNos.a}`)
    .getByRole('link', { name: SEED.titles.a, exact: true })
    .click()
  await expect(page).toHaveURL(new RegExp(`${cluePath(SEED.clueIds.a)}$`))
  await expect(page.getByTestId('workbench-clue-detail')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.a)
  await expectNoOverflow(page, '线索详情页')
  const detailBack = page.getByTestId('back-to-workbench')
  await expect(detailBack).toBeVisible()
  const detailBackBox = await detailBack.boundingBox()
  expect(detailBackBox).not.toBeNull()
  expect(detailBackBox!.x).toBeGreaterThanOrEqual(0)
  expect(detailBackBox!.x + detailBackBox!.width).toBeLessThanOrEqual(390.5)
  await detailBack.click()
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expect(page.getByTestId('workbench-list')).toBeVisible()

  // 办案页：无横向溢出，返回工作台与「工作区 / Bot」抽屉入口可见可达。
  await page
    .getByTestId(`workbench-row-${SEED.clueNos.d}`)
    .getByRole('link', { name: SEED.titles.d, exact: true })
    .click()
  await expect(page).toHaveURL(
    `${WEB_BASE}${workspacePath(SEED.workspaceIds.d, 'clue-verification')}`,
  )
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)
  await expect(page.getByTestId('workbench-conversation')).toBeVisible()
  await expectNoOverflow(page, '办案页')

  const back = page.getByTestId('back-to-workbench')
  const drawerTrigger = page.getByTestId('workbench-left-drawer-trigger')
  const deliverablesToggle = page.getByTestId('workbench-deliverables-toggle')
  for (const [name, locator] of [
    ['返回工作台', back],
    ['工作区 / Bot 抽屉入口', drawerTrigger],
    ['成果入口', deliverablesToggle],
  ] as const) {
    await expect(locator, `${name}不可见`).toBeVisible()
    const box = await locator.boundingBox()
    expect(box, `${name}没有布局盒`).not.toBeNull()
    expect(box!.x, `${name}左边界`).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width, `${name}右边界`).toBeLessThanOrEqual(390.5)
  }
  await drawerTrigger.click()
  const leftDrawer = page.getByTestId('workbench-left-drawer')
  await expect(leftDrawer).toBeVisible()
  await expectNoOverflow(page, '办案页左抽屉')
  await leftDrawer.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(leftDrawer).toHaveCount(0)

  await back.click()
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expect(page.getByTestId('workbench-list')).toBeVisible()
  await expectNoOverflow(page, '返回后的工作台')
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
