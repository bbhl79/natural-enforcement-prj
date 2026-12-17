// 工作台浏览器验收（#217）：真实业务账号登录、默认落点、旧路径替换与深链回跳。
// 每条用例使用全新 browser context；业务账号经 provisionFieldUser 走完整首次登录。
import { expect, test } from '@playwright/test'
import { WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'
import {
  BUSINESS_RETURN_TO_KEY,
  SEED,
  cluePath,
  completeFirstLogin,
  loginFirstTime,
  sessionStorageValue,
  switchDemoActor,
} from './workbench-support.js'

test('未登录未知路径先进入登录页且不记回跳；深链登录后回原地址并保留 pathname + query', async ({
  page,
}) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 11)

  await page.goto(`${WEB_BASE}/points`)
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByTestId('login-form')).toBeVisible()
  expect(await sessionStorageValue(page, BUSINESS_RETURN_TO_KEY)).toBeNull()

  const deepPath = `${cluePath(SEED.clueIds.d)}?source=deep-link&view=all`
  await page.goto(`${WEB_BASE}${deepPath}`)
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByTestId('login-form')).toBeVisible()
  expect(await sessionStorageValue(page, BUSINESS_RETURN_TO_KEY)).toBe(deepPath)

  await completeFirstLogin(page, person)
  await expect(page).toHaveURL(`${WEB_BASE}${deepPath}`)
  await expect(page.getByTestId('business-shell')).toBeVisible()
  await expect(page.getByTestId('workbench-clue-detail')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)
  expect(await sessionStorageValue(page, BUSINESS_RETURN_TO_KEY)).toBeNull()
})

test('完整首次登录默认落 /workbench；/ 与旧 ?tab 地址替换为 /workbench；/points 与未知路径显示页面不存在', async ({
  page,
}) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 12)
  await loginFirstTime(page, person)

  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expect(page.getByTestId('workbench-list')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText('线索与案件工作台')

  for (const legacy of ['/', '/?tab=points', '/?tab=evidence']) {
    await page.goto(`${WEB_BASE}${legacy}`)
    await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
    await expect(page.getByTestId('workbench-list')).toBeVisible()
  }

  await page.goto(`${WEB_BASE}/points`)
  await expect(page.getByTestId('business-not-found')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText('页面不存在')
  await page.getByTestId('back-to-workbench').click()
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expect(page.getByTestId('workbench-list')).toBeVisible()

  await page.goto(`${WEB_BASE}/totally-unknown-business-path`)
  await expect(page.getByTestId('business-not-found')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText('页面不存在')
  await page.getByTestId('back-to-workbench').click()
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expect(page.getByTestId('workbench-list')).toBeVisible()
})

test('无权/不存在空态、converted 溯源刷新只读、被转派走原承办人重新读取显示无权/不存在', async ({
  page,
}) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 13)
  await loginFirstTime(page, person)
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)

  // 已转案线索：用当前承办人吴磊打开并刷新，仍停留在 /workbench/clues/:clueId 只读溯源。
  await switchDemoActor(page, 'handler2')
  const convertedPath = cluePath(SEED.clueIds.e)
  await page.goto(`${WEB_BASE}${convertedPath}`)
  await expect(page.getByTestId('workbench-clue-detail')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.eClue)
  const detail = page.getByTestId('workbench-clue-detail')
  await expect(detail.getByRole('button', { name: '查看案件', exact: true })).toBeVisible()
  for (const action of ['分派', '转派', '督办', '受理', '进入工作区', '查看工作区', '退回未分派', '结案']) {
    await expect(detail.getByRole('button', { name: action, exact: true })).toHaveCount(0)
  }
  await page.reload()
  await expect(page).toHaveURL(`${WEB_BASE}${convertedPath}`)
  await expect(page.getByTestId('workbench-clue-detail')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.eClue)
  await expect(detail.getByRole('button', { name: '查看案件', exact: true })).toBeVisible()

  // 办案人员访问未分派线索与不存在记录：统一空态，不泄露标题。
  await switchDemoActor(page, 'handler1')
  await page.goto(`${WEB_BASE}${cluePath(SEED.clueIds.a)}`)
  await expect(page.getByTestId('workbench-title')).toHaveText('无权访问或记录不存在')
  await expect(page.getByText(SEED.titles.a, { exact: false })).toHaveCount(0)
  await expect(page.getByTestId('back-to-workbench')).toBeVisible()
  await page.goto(`${WEB_BASE}${cluePath('bfffffff-ffff-4fff-8fff-ffffffffffff')}`)
  await expect(page.getByTestId('workbench-title')).toHaveText('无权访问或记录不存在')
  await expect(page.getByTestId('back-to-workbench')).toBeVisible()

  // 同 context 两页：原承办人页面停在 D；主管在另一页把 D 转派给吴磊；原承办人刷新后显示无权/不存在。
  const targetPath = cluePath(SEED.clueIds.d)
  await page.goto(`${WEB_BASE}${targetPath}`)
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)

  const page2 = await page.context().newPage()
  await page2.goto(`${WEB_BASE}/workbench`)
  await expect(page2.getByTestId('business-shell')).toBeVisible()
  await switchDemoActor(page2, 'supervisor')
  await page2.goto(`${WEB_BASE}${targetPath}`)
  await expect(page2.getByTestId('workbench-title')).toHaveText(SEED.titles.d)
  await page2.getByTestId('workbench-clue-detail').getByRole('button', { name: '转派', exact: true }).click()
  const reassignDialog = page2.getByRole('dialog', { name: '转派线索' })
  await expect(reassignDialog).toBeVisible()
  await reassignDialog.locator('.ant-radio-wrapper').filter({ hasText: '吴磊' }).click()
  await expect(reassignDialog.locator('.ant-radio-wrapper').filter({ hasText: '吴磊' }).locator('input')).toBeChecked()
  await reassignDialog.getByRole('button', { name: '确认转派', exact: true }).click()
  await expect(reassignDialog).toBeHidden()
  await expect(page2.getByTestId('workbench-clue-feedback')).toContainText('已转派给 吴磊')

  await page.reload()
  await expect(page).toHaveURL(`${WEB_BASE}${targetPath}`)
  await expect(page.getByTestId('workbench-title')).toHaveText('无权访问或记录不存在')
  await expect(page.getByText(SEED.titles.d, { exact: false })).toHaveCount(0)
  await expect(page.getByTestId('back-to-workbench')).toBeVisible()
  await page2.close()
})
