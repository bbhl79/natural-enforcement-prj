// 工作台浏览器验收（#217）：列表筛选/分页/URL 同步，以及主管分派、转派、督办、线索结案、确认转案主路径。
import { expect, test, type Page } from '@playwright/test'
import { RUN_ID, WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'
import {
  SEED,
  chooseRadio,
  chooseSelectOption,
  clickRadio,
  expectListReady,
  expectRow,
  loginFirstTime,
  recentViewedStorageKey,
  sessionStorageValue,
  workspacePath,
} from './workbench-support.js'

function queryParam(page: Page, name: string): string | null {
  return new URL(page.url()).searchParams.get(name)
}

async function expectQueryParam(page: Page, name: string, value: string | null): Promise<void> {
  await expect.poll(() => queryParam(page, name)).toBe(value)
}

test('列表筛选、搜索、视图、分页与 URL 同步，返回时恢复页码与最近查看高亮', async ({ page }) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 14)
  await loginFirstTime(page, person)
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expectListReady(page)

  const dataRows = page.locator('[data-testid^="workbench-row-"]')
  await expect(dataRows).toHaveCount(5)
  for (const recordNo of [SEED.caseNos.e, SEED.clueNos.c, SEED.clueNos.d, SEED.clueNos.b, SEED.clueNos.a]) {
    await expectRow(page, recordNo)
  }
  await expect(page.getByTestId('workbench-pagination')).toContainText('共 5 条')

  // 搜索命中/清空与仅描述命中时的筛选空态。
  const search = page.getByRole('searchbox', { name: '搜索关键字' })
  await search.fill('新龙镇')
  await search.press('Enter')
  await expectQueryParam(page, 'q', '新龙镇')
  await expectListReady(page)
  await expectRow(page, SEED.clueNos.d)
  await expect(dataRows).toHaveCount(1)
  await page.getByRole('button', { name: '清空搜索', exact: true }).click()
  await expectQueryParam(page, 'q', null)
  await expectListReady(page)
  await expect(dataRows).toHaveCount(5)

  await search.fill('钢结构厂房')
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  await expectQueryParam(page, 'q', '钢结构厂房')
  const emptyState = page.getByTestId('workbench-list-empty')
  await expect(emptyState).toContainText('未找到符合条件的记录')
  await emptyState.getByRole('button', { name: '清除筛选', exact: true }).click()
  await expectQueryParam(page, 'q', null)
  await expectListReady(page)
  await expect(dataRows).toHaveCount(5)

  // 视图 Tab：在办 / 已结案 / 全部。
  await page.getByRole('tab', { name: '已结案', exact: true }).click()
  await expectQueryParam(page, 'view', 'closed')
  await expectListReady(page)
  await expect(dataRows).toHaveCount(2)
  await expectRow(page, SEED.clueNos.f2)
  await expectRow(page, SEED.clueNos.f1)
  await page.getByRole('tab', { name: '全部', exact: true }).click()
  await expectQueryParam(page, 'view', 'all')
  await expectListReady(page)
  await expect(dataRows).toHaveCount(7)
  await page.getByRole('tab', { name: '在办', exact: true }).click()
  await expectQueryParam(page, 'view', null)
  await expectListReady(page)
  await expect(dataRows).toHaveCount(5)

  // 快捷筛选、状态筛选与承办人筛选。
  const quickGroup = page.getByRole('group', { name: '快捷筛选' })
  await quickGroup.getByRole('button', { name: '待分派', exact: true }).click()
  await expectQueryParam(page, 'quick', 'unassigned')
  await expectListReady(page)
  await expect(dataRows).toHaveCount(1)
  await expectRow(page, SEED.clueNos.a)
  await quickGroup.getByRole('button', { name: '待分派', exact: true }).click()
  await expectQueryParam(page, 'quick', null)
  await expectListReady(page)
  await expect(dataRows).toHaveCount(5)

  await chooseSelectOption(page, page.getByRole('combobox', { name: '状态筛选' }), '核查中')
  await expectQueryParam(page, 'status', 'verifying')
  await expectListReady(page)
  await expect(dataRows).toHaveCount(2)
  await expectRow(page, SEED.clueNos.c)
  await expectRow(page, SEED.clueNos.d)
  await chooseSelectOption(page, page.getByRole('combobox', { name: '承办人筛选' }), '周敏')
  await expectQueryParam(page, 'assignee', SEED.actorIds.handler1)
  await expectListReady(page)
  await expect(dataRows).toHaveCount(1)
  await expectRow(page, SEED.clueNos.d)

  await page.goto(`${WEB_BASE}/workbench`)
  await expectListReady(page)
  await expect(dataRows).toHaveCount(5)

  // 模拟接收 6 条线索，使在办视图达到 11 条，验证真实分页与 URL。
  for (let index = 1; index <= 6; index += 1) {
    const title = `分页验收线索-${RUN_ID}-${index}`
    await page.getByRole('button', { name: '模拟接收线索', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: '模拟接收线索' })
    await expect(dialog).toBeVisible()
    await dialog.getByLabel('标题').fill(title)
    await chooseSelectOption(page, dialog.getByLabel('线索来源'), '巡查发现')
    await dialog.getByLabel('简要描述').fill(`分页验收描述 ${title}`)
    await dialog.getByRole('button', { name: '确认接收', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByTestId('workbench-feedback')).toContainText('已模拟接收线索，待分派')
    await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible()
  }
  await expectListReady(page)
  await expect(dataRows).toHaveCount(11)
  const pagination = page.getByTestId('workbench-pagination')
  await expect(pagination).toContainText('共 11 条')

  await chooseSelectOption(page, pagination.getByRole('combobox'), '10 条/页')
  await expectQueryParam(page, 'pageSize', '10')
  await expectQueryParam(page, 'page', null)
  await expectListReady(page)
  await expect(dataRows).toHaveCount(10)

  await pagination.locator('.ant-pagination-item-2').click()
  await expectQueryParam(page, 'page', '2')
  await expectListReady(page)
  await expect(dataRows).toHaveCount(1)
  const page2Row = dataRows.first()
  const page2TestId = await page2Row.getAttribute('data-testid')
  expect(page2TestId).toMatch(/^workbench-row-/)
  const beforeDetailUrl = new URL(page.url())
  expect(beforeDetailUrl.searchParams.get('page')).toBe('2')
  expect(beforeDetailUrl.searchParams.get('pageSize')).toBe('10')

  // 进入第 2 页唯一记录再返回，恢复筛选页码与最近查看高亮。
  await page2Row.getByRole('link').first().click()
  await expect(page).not.toHaveURL(/\/workbench(\?.*)?$/)
  await expect
    .poll(async () => sessionStorageValue(page, recentViewedStorageKey(SEED.actorIds.supervisor)))
    .not.toBeNull()
  await page.getByTestId('back-to-workbench').click()
  await expect(page).toHaveURL(/\/workbench\?/)
  await expectQueryParam(page, 'page', '2')
  await expectQueryParam(page, 'pageSize', '10')
  await expectListReady(page)
  await expect(page.locator(`[data-testid="${page2TestId}"]`)).toHaveAttribute(
    'aria-current',
    'true',
  )

  // 任一筛选变化重置页码：待分派筛选下保留 pageSize=10、去掉 page。
  await quickGroup.getByRole('button', { name: '待分派', exact: true }).click()
  await expectQueryParam(page, 'quick', 'unassigned')
  await expectQueryParam(page, 'page', null)
  await expectQueryParam(page, 'pageSize', '10')
  await expectListReady(page)
  await expect(dataRows).toHaveCount(7)
})

test('主管主路径：分派、转派、督办、线索结案与确认转案', async ({ page }) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 15)
  await loginFirstTime(page, person)
  await expectListReady(page)

  const rowA = await expectRow(page, SEED.clueNos.a)
  await rowA
    .getByRole('button', { name: new RegExp(`^分派 ${SEED.clueNos.a}`) })
    .click()
  const assignDialog = page.getByRole('dialog', { name: '分派线索' })
  await expect(assignDialog).toBeVisible()
  await clickRadio(assignDialog, '周敏')
  await assignDialog.getByRole('button', { name: '确认分派', exact: true }).click()
  await expect(assignDialog).toBeHidden()
  await expect(page.getByTestId('workbench-feedback')).toContainText('已分派给 周敏')
  await expect(rowA).toContainText('已分派')
  await expect(rowA).toContainText('周敏')

  await rowA
    .getByRole('button', { name: new RegExp(`^转派 ${SEED.clueNos.a}`) })
    .click()
  const reassignDialog = page.getByRole('dialog', { name: '转派线索' })
  await expect(reassignDialog).toBeVisible()
  await expect(chooseRadio(reassignDialog, '周敏')).toContainText('当前承办人')
  await clickRadio(reassignDialog, '吴磊')
  await reassignDialog.getByRole('button', { name: '确认转派', exact: true }).click()
  await expect(reassignDialog).toBeHidden()
  await expect(page.getByTestId('workbench-feedback')).toContainText('已转派给 吴磊')
  await expect(rowA).toContainText('吴磊')

  const requirement = '请于本周五前补充核查要点表并反馈。'
  const rowD = await expectRow(page, SEED.clueNos.d)
  await rowD
    .getByRole('button', { name: new RegExp(`^督办 ${SEED.clueNos.d}`) })
    .click()
  const superviseDialog = page.getByRole('dialog', { name: '督办线索' })
  await expect(superviseDialog).toBeVisible()
  await expect(superviseDialog).toContainText('请补充核查该地块历年来地类变更与审批手续')
  await superviseDialog.getByLabel('督办要求').fill(requirement)
  await superviseDialog.getByRole('button', { name: '确认督办', exact: true }).click()
  await expect(superviseDialog).toBeHidden()
  await expect(page.getByTestId('workbench-feedback')).toContainText('已记录督办要求')

  const rowB = await expectRow(page, SEED.clueNos.b)
  await rowB
    .getByRole('button', { name: new RegExp(`^结案 ${SEED.clueNos.b}`) })
    .click()
  const closeDialog = page.getByRole('dialog', { name: '线索结案' })
  await expect(closeDialog).toBeVisible()
  await expect(closeDialog.getByTestId('clue-close-confirm-text')).toHaveText(
    '结案后详情只读，不可再分派、转派或督办',
  )
  await clickRadio(closeDialog, '无效或不属实')
  await clickRadio(closeDialog, '存档备查')
  await closeDialog.getByRole('button', { name: '确认结案', exact: true }).click()
  await expect(closeDialog).toBeHidden()
  await expect(page.getByTestId('workbench-feedback')).toContainText('线索已结案')
  await expect(page.getByTestId(`workbench-row-${SEED.clueNos.b}`)).toHaveCount(0)

  await page.getByRole('tab', { name: '已结案', exact: true }).click()
  await expectQueryParam(page, 'view', 'closed')
  await expectListReady(page)
  const closedB = await expectRow(page, SEED.clueNos.b)
  await expect(closedB).toContainText('结案')
  await page.getByRole('tab', { name: '在办', exact: true }).click()
  await expectQueryParam(page, 'view', null)
  await expectListReady(page)
  await expect(page.getByTestId(`workbench-row-${SEED.clueNos.b}`)).toHaveCount(0)

  // 打开 D 工作区，确认督办历史可见，再完成确认转案。
  const activeRowD = await expectRow(page, SEED.clueNos.d)
  await activeRowD
    .getByRole('link', { name: SEED.titles.d, exact: true })
    .click()
  await expect(page).toHaveURL(
    new RegExp(`${workspacePath(SEED.workspaceIds.d).replace(/[/]/g, '\\/')}(/bots/|$)`),
  )
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)
  await expect(page.getByRole('region', { name: '督办记录' })).toContainText(requirement)

  await page.getByTestId('workbench-convert-to-case').click()
  const convertDialog = page.getByRole('dialog', { name: '确认转案' })
  await expect(convertDialog).toBeVisible()
  await expect(convertDialog).toContainText('转案不等于正式立案，不表示立案审批已通过')
  await convertDialog.getByRole('button', { name: '确认转案', exact: true }).click()
  await expect(convertDialog).toBeHidden()
  await expect(page.getByTestId('workbench-workspace-feedback')).toContainText('已转案')
  const caseTitle = '黄埔区新龙镇违法占用林地建设堆场'
  await expect(page.getByTestId('workbench-title')).toHaveText(caseTitle)
  const workspace = page.getByTestId('workbench-workspace')
  await expect(workspace).toContainText(/AJ-\d{4}-0002/)
  await expect(workspace).toContainText('办理中')
  await expect(workspace.getByRole('link', { name: `来源线索 ${SEED.clueNos.d}` })).toBeVisible()
  await expect(page.getByTestId('workbench-convert-to-case')).toHaveCount(0)

  await page.getByTestId('back-to-workbench').click()
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expectListReady(page)
  await expect(page.getByTestId(`workbench-row-${SEED.clueNos.d}`)).toHaveCount(0)
  const caseRow = page
    .locator('[data-testid^="workbench-row-"]')
    .filter({ hasText: caseTitle })
  await expect(caseRow).toBeVisible()
  await expect(caseRow).toHaveAttribute('data-record-type', 'case')
  await expect(caseRow).toHaveAttribute('aria-current', 'true')
  await expect(caseRow).toContainText('案件')
  await expect(caseRow).toContainText('办理中')
})
