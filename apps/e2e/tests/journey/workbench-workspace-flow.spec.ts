// 工作台浏览器验收（#217）：办案人员受理线索原地展开三栏、切换 Bot 独立 URL、
// 模拟流式完成/停止、右栏预览编辑保存恢复、刷新恢复偏好与会话、返回工作台恢复筛选与最近查看高亮。
import { expect, test, type Page } from '@playwright/test'
import { WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'
import {
  SEED,
  advanceClock,
  chooseSelectOption,
  cluePath,
  expectListReady,
  freezeClock,
  loginFirstTime,
  resumeClock,
  switchDemoActor,
} from './workbench-support.js'

function searchParam(page: Page, name: string): string | null {
  return new URL(page.url()).searchParams.get(name)
}

test('受理后展开三栏、流式完成与停止、成果预览编辑保存恢复、刷新恢复、返回工作台恢复筛选与高亮', async ({
  page,
}) => {
  test.setTimeout(300_000)
  const person = await provisionFieldUser(page, 16)
  await loginFirstTime(page, person)
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)

  // 办案人员周敏通过搜索 + pageSize 筛选进入 B；列表上下文应随受理返回恢复。
  await switchDemoActor(page, 'handler1')
  await expectListReady(page)
  await page.getByRole('searchbox', { name: '搜索关键字' }).fill('海珠')
  await page.getByRole('button', { name: '搜索', exact: true }).click()
  await expect.poll(() => searchParam(page, 'q')).toBe('海珠')
  await expectListReady(page)
  await chooseSelectOption(
    page,
    page.getByTestId('workbench-pagination').getByRole('combobox'),
    '10 条/页',
  )
  await expect.poll(() => searchParam(page, 'pageSize')).toBe('10')
  await expectListReady(page)
  const rowB = page.getByTestId(`workbench-row-${SEED.clueNos.b}`)
  await expect(rowB).toBeVisible()
  await rowB.getByRole('link', { name: SEED.titles.b, exact: true }).click()
  await expect(page).toHaveURL(new RegExp(`${cluePath(SEED.clueIds.b)}$`))
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.b)

  // 受理：原地进入同一线索的办案工作页（三栏容器、左栏、中栏即可用，右栏默认关闭）。
  await page
    .getByTestId('workbench-clue-detail')
    .getByRole('button', { name: '受理', exact: true })
    .click()
  await expect(page).toHaveURL(
    /\/workbench\/workspaces\/[0-9a-f-]{36}\/bots\/clue-verification$/,
  )
  const workspaceId = new URL(page.url()).pathname.split('/')[3]!
  const workspace = page.getByTestId('workbench-workspace')
  await expect(workspace).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.b)
  await expect(page.getByTestId('business-shell')).toHaveClass(/ne-shell--workbench/)
  await expect(page.getByTestId('workbench-rail')).toBeVisible()
  await expect(page.getByRole('region', { name: '对话' })).toBeVisible()
  await expect(page.getByTestId('workbench-conversation')).toBeVisible()
  await expect(page.getByTestId('workbench-deliverables-toggle')).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await expect(page.getByTestId('workbench-left-drawer-trigger')).toHaveCount(0)

  const conversation = page.getByTestId('workbench-conversation')
  await expect(conversation.getByTestId('workbench-conversation-empty')).toBeVisible()

  // 冻结时钟：观察流式状态、切片推进与确定性完成/停止，不靠 waitForTimeout。
  await freezeClock(page)
  await conversation.getByTestId('workbench-conversation-input').fill('这条线索需要重点核查哪些要点？')
  await conversation.getByRole('button', { name: '发送', exact: true }).click()
  await expect(conversation).toHaveAttribute('data-generation-status', 'streaming')
  await expect(conversation.getByTestId('workbench-message-streaming')).toBeVisible()
  await expect(conversation.getByRole('button', { name: '停止', exact: true })).toBeVisible()
  await advanceClock(page, 500)
  await expect(conversation).toHaveAttribute('data-generation-status', 'idle')
  await expect(conversation.getByTestId('workbench-message-streaming')).toHaveCount(0)
  const completedAssistant = conversation.locator('.ne-workbench__message--assistant').last()
  await expect(completedAssistant).toHaveAttribute('data-reply-status', 'completed')
  await expect(completedAssistant).toContainText('建议重点核查以下要点')
  const readyCard = conversation.locator('[data-testid^="workbench-deliverable-card-"]')
  await expect(readyCard).toBeVisible()
  await expect(readyCard).toContainText('核查要点表')

  // 点击「成果已就绪」卡片：打开内嵌右栏并选中「核查要点表」，焦点进入右栏标题。
  await readyCard.click()
  const panel = page.getByTestId('workbench-deliverables')
  await expect(panel).toBeVisible()
  await expect(panel.getByTestId('workbench-deliverables-title')).toBeFocused()
  await expect(panel.getByTestId('deliverable-title')).toHaveText('核查要点表')
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v1')
  await expect(panel.getByTestId('verification-points-preview')).toBeVisible()

  // 三栏并排几何：左栏 272，右栏内嵌 clamp，中央对话区弹性占位。
  const railBox = await page.getByTestId('workbench-rail').boundingBox()
  const centerBox = await page.locator('.ne-workbench__center').boundingBox()
  const panelBox = await panel.boundingBox()
  expect(railBox).not.toBeNull()
  expect(centerBox).not.toBeNull()
  expect(panelBox).not.toBeNull()
  expect(Math.round(railBox!.width)).toBe(272)
  expect(panelBox!.width).toBeGreaterThanOrEqual(383)
  expect(panelBox!.width).toBeLessThanOrEqual(481)
  expect(railBox!.x + railBox!.width).toBeLessThanOrEqual(centerBox!.x + 1)
  expect(centerBox!.x + centerBox!.width).toBeLessThanOrEqual(panelBox!.x + 1)

  // 切到「核查材料」：预览 → 编辑 → 预览不丢草稿 → 保存 v2 → 恢复 v1 生成 v3（恢复自 v1）。
  await panel.getByTestId('deliverable-switcher-trigger').click()
  await expect(panel.getByTestId('deliverable-switcher-list')).toBeVisible()
  await panel.getByRole('option').filter({ hasText: '核查材料' }).click()
  await expect(panel.getByTestId('deliverable-title')).toHaveText('核查材料')
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v1')
  await expect(panel.getByTestId('deliverable-preview')).toContainText('核查要点')

  await panel.getByTestId('deliverable-edit-button').click()
  const editor = panel.getByLabel('Markdown 正文')
  await expect(editor).toBeVisible()
  const editedContent = '# 核查材料\n\n浏览器验收编辑内容\n\n## 核查结论\n未发现新增违法占地。'
  await editor.fill(editedContent)
  await expect(panel.getByTestId('deliverable-unsaved')).toBeVisible()
  await panel.getByLabel(/版本说明/).fill('浏览器验收保存')
  await panel.getByTestId('deliverable-preview-button').click()
  await expect(panel.getByTestId('deliverable-preview')).toContainText('浏览器验收编辑内容')
  await panel.getByTestId('deliverable-edit-button').click()
  await expect(panel.getByLabel('Markdown 正文')).toHaveValue(editedContent)
  await panel.getByTestId('deliverable-save-button').click()
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v2')
  await expect(panel.getByTestId('deliverable-saved')).toContainText('已保存为 v2')
  await expect(panel.getByTestId('deliverable-version-row-2')).toContainText('浏览器验收保存')

  await panel.getByTestId('deliverable-version-restore-1').click()
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v3')
  await expect(panel.getByTestId('deliverable-saved')).toContainText('已恢复为 v3')
  await expect(panel.getByTestId('deliverable-version-row-3')).toContainText('恢复自 v1')
  await expect(panel.getByTestId('deliverable-preview')).toContainText('（待补充）')
  await expect(panel.getByTestId('deliverable-preview')).not.toContainText('浏览器验收编辑内容')

  // 切换 Bot：独立对话 URL；发送后中途停止，保留部分输出并标「已停止生成」。
  await page.getByTestId('workbench-rail-bot-document-drafting').click()
  await expect(page).toHaveURL(
    `${WEB_BASE}/workbench/workspaces/${workspaceId}/bots/document-drafting`,
  )
  const draftingConversation = page.getByTestId('workbench-conversation')
  await expect(
    draftingConversation.getByRole('heading', { level: 2, name: '文书起草辅助' }),
  ).toBeVisible()
  await expect(draftingConversation.getByTestId('workbench-conversation-empty')).toBeVisible()
  await draftingConversation
    .getByTestId('workbench-conversation-input')
    .fill('帮我起草一份核查情况报告')
  await draftingConversation.getByRole('button', { name: '发送', exact: true }).click()
  await expect(draftingConversation).toHaveAttribute('data-generation-status', 'streaming')
  await advanceClock(page, 250)
  await draftingConversation.getByRole('button', { name: '停止', exact: true }).click()
  await expect(draftingConversation).toHaveAttribute('data-generation-status', 'idle')
  const stoppedAssistant = draftingConversation.locator('.ne-workbench__message--assistant').last()
  await expect(stoppedAssistant).toHaveAttribute('data-reply-status', 'stopped')
  await expect(stoppedAssistant).toContainText('核查情况报告草稿可按以下结构起草')
  await expect(stoppedAssistant).toContainText('已停止生成')
  await resumeClock(page)

  // 刷新恢复：同一 Bot 对话 URL、停止态与部分输出、右栏开合/所选成果与恢复后的 v3 正文。
  await page.reload()
  await expect(page).toHaveURL(
    `${WEB_BASE}/workbench/workspaces/${workspaceId}/bots/document-drafting`,
  )
  await expect(page.getByTestId('business-shell')).toBeVisible()
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.b)
  await expect(
    page.getByRole('heading', { level: 2, name: '文书起草辅助' }),
  ).toBeVisible()
  const reloadedConversation = page.getByTestId('workbench-conversation')
  await expect(reloadedConversation).toHaveAttribute('data-generation-status', 'idle')
  const reloadedStopped = reloadedConversation.locator('.ne-workbench__message--assistant').last()
  await expect(reloadedStopped).toHaveAttribute('data-reply-status', 'stopped')
  await expect(reloadedStopped).toContainText('已停止生成')
  const reloadedPanel = page.getByTestId('workbench-deliverables')
  await expect(reloadedPanel).toBeVisible()
  await expect(reloadedPanel.getByTestId('deliverable-switcher-trigger')).toContainText('核查材料')
  await expect(reloadedPanel.getByTestId('deliverable-version')).toHaveText('v3')
  await expect(reloadedPanel.getByTestId('deliverable-preview')).toContainText('（待补充）')

  // 返回工作台：恢复筛选关键字、pageSize 与最近查看高亮。
  await page.getByTestId('back-to-workbench').click()
  await expect.poll(() => new URL(page.url()).pathname).toBe('/workbench')
  await expect.poll(() => searchParam(page, 'q')).toBe('海珠')
  await expect.poll(() => searchParam(page, 'pageSize')).toBe('10')
  await expectListReady(page)
  const restoredRowB = page.getByTestId(`workbench-row-${SEED.clueNos.b}`)
  await expect(restoredRowB).toBeVisible()
  await expect(restoredRowB).toHaveAttribute('aria-current', 'true')
})
