// 工作台多标签版本冲突浏览器旅程（#215 / WB-DELIV-10、WB-STORE-08）：
// 真实业务账号登录后，同一 browser context 两页进入可编辑的种子工作区 D，
// 第二页保存新版本触发第一页真实 storage 事件：顶部非阻断提示、保存冲突三选一
// （取消保留编辑、另存新版本附注冲突另存、放弃二次确认后加载最新）。
import { expect, test, type Page } from '@playwright/test'
import { totp } from '@ne/auth-testkit'
import { WEB_BASE } from '../common.js'
import { provisionFieldUser, type ProvisionedPerson } from './provision.js'

const NEXT_PASSWORD = 'Field-Pass2!'
// 种子工作区 D（线索 D 绑定周敏，可编辑；核查材料初始最新为 v3）。
const WORKSPACE_ID = 'd0000000-0000-4000-8000-000000000002'
const WORKSPACE_URL = `${WEB_BASE}/workbench/workspaces/${WORKSPACE_ID}/bots/clue-verification`
const DELIVERABLE_TITLE = '核查材料'
const WORKSPACE_HEADING = /黄埔区新龙镇违法占用林地建设堆场线索/

test('同一浏览器上下文两页保存成果：真实 storage 提示与版本冲突三选一', async ({ page }) => {
  test.slow()
  const person = await provisionFieldUser(page, 10)
  await loginFirstTime(page, person)
  await switchDemoActor(page, '周敏（办案人员）')

  await page.goto(WORKSPACE_URL)
  await expect(page.getByRole('heading', { level: 1, name: WORKSPACE_HEADING })).toBeVisible()
  const panel = await openDeliverables(page)
  await expect(panel.getByTestId('deliverable-title')).toHaveText(DELIVERABLE_TITLE)
  await expect(panel.getByTestId('deliverable-edit-button')).toBeVisible()

  // 第二页在编辑开始前打开，共享同一 context 的 localStorage 与认证 Cookie；
  // 先在列表页切到办案人员再进入工作区，避免工作区页内切换身份时重取竞态。
  const page2 = await page.context().newPage()
  await page2.goto(`${WEB_BASE}/workbench`)
  await expect(page2.getByTestId('business-shell')).toBeVisible()
  await switchDemoActor(page2, '周敏（办案人员）')
  await page2.goto(WORKSPACE_URL)
  await expect(page2.getByRole('heading', { level: 1, name: WORKSPACE_HEADING })).toBeVisible()
  const panel2 = await openDeliverables(page2)
  await expect(panel2.getByTestId('deliverable-title')).toHaveText(DELIVERABLE_TITLE)
  await expect(panel2.getByTestId('deliverable-edit-button')).toBeVisible()

  const firstContent = '# 第一页本地修改\n\n只保留在第一页内存的内容 A'
  const secondContent = '# 第二页保存的新版\n\n来自第二页的 v4 正文 B'
  const discardContent = '# 第一页再次修改\n\n准备放弃的内容 C'
  const latestContent = '# 第二页再次保存\n\n加载最新的 v6 正文 D'

  // 第一页进入编辑并产生本地草稿。
  await panel.getByTestId('deliverable-edit-button').click()
  await panel.getByLabel('Markdown 正文').fill(firstContent)
  await expect(panel.getByTestId('deliverable-unsaved')).toBeVisible()

  // 第二页保存 v4；第一页通过真实 storage 事件看到顶部非阻断提示。
  await panel2.getByTestId('deliverable-edit-button').click()
  await panel2.getByLabel('Markdown 正文').fill(secondContent)
  await panel2.getByTestId('deliverable-save-button').click()
  await expect(panel2.getByTestId('deliverable-version')).toHaveText('v4')

  const updateNotice = panel.getByTestId('deliverable-external-update-notice')
  await expect(updateNotice).toContainText(
    '该成果已在其他标签页更新至 v4（你当前基于 v3 编辑）',
  )
  await expect(panel.getByLabel('Markdown 正文')).toHaveValue(firstContent)

  // 第一页保存：基准 v3 落后于最新 v4，弹冲突对话框（三选一）。
  await panel.getByTestId('deliverable-save-button').click()
  const dialog = page.getByTestId('deliverable-conflict-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('v4')

  // ① 取消：返回编辑态保留草稿，可导出草稿备份。
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(panel.getByLabel('Markdown 正文')).toHaveValue(firstContent)
  await expect(panel.getByTestId('deliverable-export-draft')).toBeVisible()

  // ② 保留我的修改并另存为新版本：v5 自动附注「基于 v3 编辑，冲突另存」。
  await panel.getByTestId('deliverable-save-button').click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '保留我的修改并另存为新版本' }).click()
  await expect(dialog).toBeHidden()
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v5')
  await expect(panel.getByTestId('deliverable-saved')).toContainText('冲突另存')
  await expect(panel.getByTestId('deliverable-version-row-5')).toContainText(
    '基于 v3 编辑，冲突另存',
  )

  // 第二页跟随最新 v5，再次基于 v5 编辑并保存 v6。
  await expect(panel2.getByTestId('deliverable-version')).toHaveText('v5')
  await panel.getByLabel('Markdown 正文').fill(discardContent)
  await expect(panel.getByTestId('deliverable-unsaved')).toBeVisible()
  await panel2.getByLabel('Markdown 正文').fill(latestContent)
  await panel2.getByTestId('deliverable-save-button').click()
  await expect(panel2.getByTestId('deliverable-version')).toHaveText('v6')

  await expect(updateNotice).toContainText(
    '该成果已在其他标签页更新至 v6（你当前基于 v5 编辑）',
  )

  // ③ 放弃我的修改并加载最新版本：二次确认后丢弃草稿并加载 v6 正文。
  await panel.getByTestId('deliverable-save-button').click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '放弃我的修改并加载最新版本' }).click()
  const confirm = page.getByTestId('deliverable-conflict-discard-confirm')
  await expect(confirm).toBeVisible()
  await confirm.getByRole('button', { name: '确认放弃并加载最新版本' }).click()
  await expect(dialog).toBeHidden()
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v6')
  await expect(panel.getByTestId('deliverable-preview')).toContainText('加载最新的 v6 正文 D')
  await expect(panel.getByTestId('deliverable-saved')).toContainText('已加载最新版本 v6')
  await expect(panel.getByTestId('deliverable-unsaved')).toHaveCount(0)
  await expect(page.getByTestId('business-shell')).toBeVisible()
  await page2.close()
})

async function loginFirstTime(page: Page, person: ProvisionedPerson): Promise<void> {
  await page.goto(`${WEB_BASE}/login`)
  await expect(page.getByTestId('login-form')).toBeVisible()
  await page.getByTestId('login-name').fill(person.loginName)
  await page.getByTestId('login-password').fill(person.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/login\/password$/)
  await page.getByTestId('login-new-password').fill(NEXT_PASSWORD)
  await page.getByTestId('login-password-submit').click()
  await expect(page).toHaveURL(/\/login\/bind$/)
  const secret = (await page.getByTestId('login-totp-secret').innerText()).trim()
  await page.getByTestId('login-bind-totp').fill(totp(decodeBase32(secret), Date.now()))
  await page.getByTestId('login-bind-submit').click()
  await expect(page).toHaveURL(/\/login\/recovery-codes$/)
  await page.getByTestId('recovery-codes-continue').click()
  await expect(page.getByTestId('business-shell')).toBeVisible()
}

async function switchDemoActor(page: Page, label: string): Promise<void> {
  const switcher = page.getByTestId('workbench-actor-switcher')
  await expect(switcher).toBeVisible()
  await switcher.getByText(label, { exact: true }).click()
  await expect(switcher.getByRole('radio', { name: label })).toBeChecked()
}

async function openDeliverables(page: Page) {
  const panel = page.getByTestId('workbench-deliverables')
  if (!(await panel.isVisible())) {
    await page.getByTestId('workbench-deliverables-toggle').click()
  }
  await expect(panel).toBeVisible()
  return panel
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
