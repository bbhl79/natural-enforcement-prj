// 既有页面共享 token 回归（#217 / WB-A11Y-07、WB-LEGACY-09）：
// 登录页、管理端各一条真实浏览器计算对比度代表元素断言，加上工作台代表元素；
// 先确认使用被修正的共享 token，再按实际合成底色计算 WCAG 对比度。
import { expect, test } from '@playwright/test'
import { WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'
import { seedAdminSession } from './seed-admin.js'
import {
  SEED,
  TOKEN_RGB,
  completeFirstLogin,
  contrastRatio,
  expectContrast,
  loginFirstTime,
  rgbTuple,
  workspacePath,
} from './workbench-support.js'

function rootTokenVars(page: import('@playwright/test').Page): Promise<Record<string, string>> {
  return page
    .evaluate<string>(`(() => {
      const cs = getComputedStyle(document.documentElement);
      const names = [
        '--ne-color-text-secondary',
        '--ne-color-text-muted',
        '--ne-color-border',
        '--ne-color-border-strong',
        '--ne-color-success',
        '--ne-color-warning',
        '--ne-color-danger',
      ];
      const out = {};
      for (const name of names) out[name] = cs.getPropertyValue(name).trim();
      return JSON.stringify(out);
    })()`)
    .then((raw) => JSON.parse(raw) as Record<string, string>)
}

test('登录页代表元素使用修正后的共享 token 且计算对比度达标', async ({ page }) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 24)
  await page.goto(`${WEB_BASE}/login`)
  await expect(page.getByTestId('login-form')).toBeVisible()
  const tokens = await rootTokenVars(page)
  expect(tokens['--ne-color-text-secondary']).toBe('#4C5B57')

  const { snapshot, ratio } = await expectContrast(
    page,
    '.ne-auth__subtitle',
    '登录页副标题（textSecondary / surface）',
    4.5,
  )
  expect(rgbTuple(snapshot.foreground)).toEqual([76, 91, 87])
  expect(rgbTuple(snapshot.effectiveBackground)).toEqual([255, 255, 255])
  expect(ratio).toBeGreaterThanOrEqual(4.5)

  await completeFirstLogin(page, person)
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expect(page.getByTestId('workbench-list')).toBeVisible()
})

test('管理端代表元素使用修正后的共享 token 且计算对比度达标', async ({ page }) => {
  test.setTimeout(300_000)
  await seedAdminSession(page, 'secadmin', { stepUp: true, browser: true })
  await page.goto(`${WEB_BASE}/admin/users`)
  await expect(page.getByTestId('admin-shell')).toBeVisible()
  await expect(page.getByTestId('admin-menu')).toBeVisible()
  const tokens = await rootTokenVars(page)
  expect(tokens['--ne-color-text-secondary']).toBe('#4C5B57')

  const inactive = await expectContrast(
    page,
    '.ne-shell__nav-item:not(.ne-shell__nav-item--active)',
    '管理端导航未选中项（textSecondary / surface）',
    4.5,
  )
  expect(rgbTuple(inactive.snapshot.foreground)).toEqual([76, 91, 87])

  const active = await expectContrast(
    page,
    '.ne-shell__nav-item--active',
    '管理端导航当前项（brandStrong / brandSoft）',
    4.5,
  )
  expect(rgbTuple(active.snapshot.foreground)).toEqual([31, 78, 68])
  expect(active.snapshot.boxShadow).toContain('inset')
  expect(active.snapshot.boxShadow).toContain('rgb(47, 107, 94)')
  expect(
    contrastRatio(TOKEN_RGB.brand, active.snapshot.effectiveBackground),
    '管理端导航当前项非颜色指示（left bar brand）应 >= 3:1',
  ).toBeGreaterThanOrEqual(3)
})

test('工作台代表元素：列表与左栏当前项使用修正 token 且按合成底色达标', async ({ page }) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 25)
  await loginFirstTime(page, person)
  await expect(page.getByTestId('workbench-list')).toBeVisible()
  await expect(page.getByTestId(`workbench-row-${SEED.clueNos.a}`)).toBeVisible()
  const tokens = await rootTokenVars(page)
  expect(tokens).toEqual({
    '--ne-color-text-secondary': '#4C5B57',
    '--ne-color-text-muted': '#586661',
    '--ne-color-border': '#7C8783',
    '--ne-color-border-strong': '#66736F',
    '--ne-color-success': '#286E50',
    '--ne-color-warning': '#875810',
    '--ne-color-danger': '#B53225',
  })

  const description = await expectContrast(
    page,
    '.ne-page-head__desc',
    '工作台列表页头说明（textSecondary / page）',
    4.5,
  )
  expect(rgbTuple(description.snapshot.foreground)).toEqual([76, 91, 87])
  expect(rgbTuple(description.snapshot.effectiveBackground)).toEqual([245, 247, 246])

  const titleLink = await expectContrast(
    page,
    '.ne-workbench__title-link',
    '工作台列表标题链接（brandStrong / surface）',
    4.5,
  )
  expect(rgbTuple(titleLink.snapshot.foreground)).toEqual([31, 78, 68])

  const warningTag = await expectContrast(
    page,
    '.ne-tag--warning',
    '工作台待分派状态标签（warning / warningSoft 合成底色）',
    4.5,
  )
  expect(rgbTuple(warningTag.snapshot.foreground)).toEqual([135, 88, 16])
  expect(rgbTuple(warningTag.snapshot.effectiveBackground)).not.toEqual([255, 255, 255])

  await page.goto(`${WEB_BASE}${workspacePath(SEED.workspaceIds.d, 'clue-verification')}`)
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)

  const railActive = await expectContrast(
    page,
    '[data-testid="workbench-rail-bot-clue-verification"]',
    '工作台左栏当前 Bot（brandStrong / brandSoft）',
    4.5,
  )
  expect(rgbTuple(railActive.snapshot.foreground)).toEqual([31, 78, 68])
  expect(rgbTuple(railActive.snapshot.effectiveBackground)).toEqual([232, 240, 237])
  expect(railActive.snapshot.boxShadow).toContain('inset')
  expect(railActive.snapshot.boxShadow).toContain('rgb(47, 107, 94)')
  expect(
    contrastRatio(TOKEN_RGB.brand, railActive.snapshot.effectiveBackground),
    '工作台当前 Bot 非颜色指示（left bar brand）应 >= 3:1',
  ).toBeGreaterThanOrEqual(3)

  const meta = await expectContrast(
    page,
    '.ne-workbench__ws-meta',
    '工作台工作区元信息（textSecondary / surface）',
    4.5,
  )
  expect(rgbTuple(meta.snapshot.foreground)).toEqual([76, 91, 87])

  expect(contrastRatio(TOKEN_RGB.brand, TOKEN_RGB.surface)).toBeGreaterThanOrEqual(3)
  expect(contrastRatio(TOKEN_RGB.brand, TOKEN_RGB.page)).toBeGreaterThanOrEqual(3)
})
