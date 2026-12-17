// 工作台浏览器验收（#217）：刷新恢复草稿/偏好/滚动、演示数据清除与重置、成果 .md/.csv 下载。
import { expect, test, type Page } from '@playwright/test'
import { RUN_ID, WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'
import {
  BUSINESS_RETURN_TO_KEY,
  DEMO_ACTOR_KEY,
  RECORDS_KEY,
  SEED,
  chooseDeliverable,
  chooseSelectOption,
  downloadFrom,
  expectListReady,
  expectNoHorizontalOverflow,
  localDownloadTimestamp,
  loginFirstTime,
  openDeliverablesPanel,
  readLocalStorage,
  scrollStorageKey,
  sessionStorageValue,
  storageKeys,
  switchDemoActor,
  userDraftsStorageKey,
  userPrefsStorageKey,
  userUnreadStorageKey,
  workspacePath,
  workspaceStorageKey,
  writeLocalStorage,
  writeSessionStorage,
} from './workbench-support.js'

interface StoredEnvelope<T> {
  schemaVersion: number
  revision: number
  updatedAt: string
  data: T
}

function parseStored<T>(raw: string | null): T | null {
  return raw === null ? null : (JSON.parse(raw) as T)
}

async function scrollPositionFromSession(page: Page, userId: string): Promise<number | null> {
  const raw = await sessionStorageValue(page, scrollStorageKey(userId))
  if (raw === null) return null
  const envelope = JSON.parse(raw) as StoredEnvelope<{
    positions?: Record<string, { scrollTop?: number }>
  }>
  return envelope.data.positions?.[`${SEED.workspaceIds.d}:clue-verification`]?.scrollTop ?? null
}

test('刷新恢复：对话草稿、Bot/右栏偏好与滚动位置', async ({ page }) => {
  test.setTimeout(300_000)
  const person = await provisionFieldUser(page, 17)
  await loginFirstTime(page, person)
  await switchDemoActor(page, 'handler1')

  const workspaceId = SEED.workspaceIds.d
  await page.goto(`${WEB_BASE}${workspacePath(workspaceId)}`)
  await expect(page).toHaveURL(`${WEB_BASE}${workspacePath(workspaceId, 'clue-verification')}`)
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)
  const messages = page.locator('.ne-workbench__messages')
  await expect(messages.locator('.ne-workbench__message')).toHaveCount(20)

  // 滚动位置写入 sessionStorage（按用户 + 工作区 + Bot）。
  await page.evaluate(`(() => {
    const el = document.querySelector('.ne-workbench__messages');
    el.scrollTop = 180;
    el.dispatchEvent(new Event('scroll'));
  })()`)
  await expect.poll(() => scrollPositionFromSession(page, SEED.actorIds.handler1)).toBe(180)

  // 对话草稿按用户 + 工作区 + Bot 暂存。
  const draftText = `刷新恢复对话草稿-${RUN_ID}`
  const conversation = page.getByTestId('workbench-conversation')
  await conversation.getByTestId('workbench-conversation-input').fill(draftText)
  await expect
    .poll(async () => {
      const envelope = parseStored<
        StoredEnvelope<{ conversationDrafts?: Record<string, { content?: string }> }>
      >(await readLocalStorage(page, userDraftsStorageKey(SEED.actorIds.handler1)))
      return envelope?.data.conversationDrafts?.[`${workspaceId}:clue-verification`]?.content ?? null
    })
    .toBe(draftText)
  await expect(page.getByTestId('workbench-rail-bot-status-clue-verification')).toHaveAttribute(
    'data-badge',
    'draft',
  )

  // 切换到另一个 Bot 并打开右栏选中第二份成果：偏好按用户 + 工作区记录。
  await page.getByTestId('workbench-rail-bot-document-drafting').click()
  await expect(page).toHaveURL(
    `${WEB_BASE}${workspacePath(workspaceId, 'document-drafting')}`,
  )
  await expect(
    page.getByTestId('workbench-conversation').getByRole('heading', {
      level: 2,
      name: '文书起草辅助',
    }),
  ).toBeVisible()
  const panel = await openDeliverablesPanel(page)
  await chooseDeliverable(panel, SEED.deliverableIds.d.points)
  await expect(panel.getByTestId('deliverable-title')).toHaveText('核查要点表')
  await expect
    .poll(async () => {
      const envelope = parseStored<
        StoredEnvelope<{
          lastBotByWorkspace?: Record<string, string>
          deliverablePanelByWorkspace?: Record<string, { isOpen?: boolean; selectedDeliverableId?: string }>
        }>
      >(await readLocalStorage(page, userPrefsStorageKey(SEED.actorIds.handler1)))
      const prefs = envelope?.data
      return {
        bot: prefs?.lastBotByWorkspace?.[workspaceId] ?? null,
        panel: prefs?.deliverablePanelByWorkspace?.[workspaceId] ?? null,
      }
    })
    .toEqual({
      bot: 'document-drafting',
      panel: { isOpen: true, selectedDeliverableId: SEED.deliverableIds.d.points },
    })

  // 以裸工作区地址重新加载：按记忆恢复最后 Bot 与右栏开合/选中成果。
  await page.goto(`${WEB_BASE}${workspacePath(workspaceId)}`)
  await expect(page).toHaveURL(
    `${WEB_BASE}${workspacePath(workspaceId, 'document-drafting')}`,
  )
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(
    page.getByTestId('workbench-conversation').getByRole('heading', {
      level: 2,
      name: '文书起草辅助',
    }),
  ).toBeVisible()
  const reloadedPanel = page.getByTestId('workbench-deliverables')
  await expect(reloadedPanel).toBeVisible()
  await expect(reloadedPanel.getByTestId('deliverable-switcher-trigger')).toContainText(
    '核查要点表',
  )

  // 切回原 Bot：草稿与离开时滚动位置恢复。
  await page.getByTestId('workbench-rail-bot-clue-verification').click()
  await expect(page).toHaveURL(
    `${WEB_BASE}${workspacePath(workspaceId, 'clue-verification')}`,
  )
  const restoredConversation = page.getByTestId('workbench-conversation')
  await expect(restoredConversation.getByTestId('workbench-conversation-input')).toHaveValue(
    draftText,
  )
  await expect
    .poll(async () => {
      const roundTrip = await page.evaluate<number>(`(() => {
        const el = document.querySelector('.ne-workbench__messages');
        return el ? Math.round(el.scrollTop) : -1;
      })()`)
      return roundTrip
    })
    .toBe(180)
  await expectNoHorizontalOverflow(page, '刷新恢复后的工作区')
})

test('产品「清除我的草稿与界面偏好」与「重置演示数据」的键级语义', async ({ page }) => {
  test.setTimeout(300_000)
  const person = await provisionFieldUser(page, 18)
  await loginFirstTime(page, person)
  await switchDemoActor(page, 'handler1')

  const workspaceId = SEED.workspaceIds.d
  const handler1 = SEED.actorIds.handler1
  await page.goto(`${WEB_BASE}${workspacePath(workspaceId)}`)
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.locator('.ne-workbench__message')).toHaveCount(20)

  // 造个人状态：对话草稿、滚动位置、Bot 偏好、右栏选择；同时写入应被保留的哨兵键。
  const seedRecordsRaw = await readLocalStorage(page, RECORDS_KEY)
  const seedWorkspaceRaw = await readLocalStorage(page, workspaceStorageKey(workspaceId))
  expect(seedRecordsRaw).not.toBeNull()
  expect(seedWorkspaceRaw).not.toBeNull()

  const conversation = page.getByTestId('workbench-conversation')
  await conversation.getByTestId('workbench-conversation-input').fill(`清除前对话草稿-${RUN_ID}`)
  await page.evaluate(`(() => {
    const el = document.querySelector('.ne-workbench__messages');
    el.scrollTop = 150;
    el.dispatchEvent(new Event('scroll'));
  })()`)
  await expect.poll(() => scrollPositionFromSession(page, handler1)).toBe(150)
  await page.getByTestId('workbench-rail-bot-document-drafting').click()
  await expect(page).toHaveURL(
    `${WEB_BASE}${workspacePath(workspaceId, 'document-drafting')}`,
  )
  const panel = await openDeliverablesPanel(page)
  await chooseDeliverable(panel, SEED.deliverableIds.d.points)
  await expect(panel.getByTestId('deliverable-title')).toHaveText('核查要点表')

  await writeLocalStorage(page, 'ne.loginName', 'sentinel-login')
  await writeLocalStorage(page, 'ne-refresh-claim-sentinel', 'claim-sentinel')
  await writeLocalStorage(page, 'ne:workbench-demo-backup:sentinel', 'backup-sentinel')
  await writeLocalStorage(page, 'ne:workbench-demo:v1:custom', 'custom-demo')
  const otherUserPrefsKey = userPrefsStorageKey(SEED.actorIds.handler2)
  const otherUserPrefs = JSON.stringify({
    schemaVersion: 1,
    revision: 1,
    updatedAt: '2026-12-01T00:00:00.000Z',
    data: { lastBotByWorkspace: {}, deliverablePanelByWorkspace: {} },
  })
  await writeLocalStorage(page, otherUserPrefsKey, otherUserPrefs)
  await writeSessionStorage(page, BUSINESS_RETURN_TO_KEY, '/workbench?q=sentinel')

  // 清除我的草稿与界面偏好：只清当前演示用户的 prefs/drafts/unread 与滚动位置。
  const demoTrigger = page.getByTestId('workbench-demo-data-trigger')
  await demoTrigger.click()
  let demoDialog = page.getByTestId('workbench-demo-data-dialog')
  await expect(demoDialog).toBeVisible()
  await demoDialog.getByRole('button', { name: '清除我的草稿与界面偏好', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '清除我的草稿与界面偏好？' })).toBeVisible()
  await page.getByRole('button', { name: '确认清除', exact: true }).click()
  await expect(page.getByTestId('workbench-demo-data-feedback')).toContainText(
    '已清除我的草稿与界面偏好',
  )
  await expect(demoDialog).toBeHidden()

  expect(await readLocalStorage(page, userPrefsStorageKey(handler1))).toBeNull()
  expect(await readLocalStorage(page, userDraftsStorageKey(handler1))).toBeNull()
  expect(await readLocalStorage(page, userUnreadStorageKey(handler1))).toBeNull()
  expect(await sessionStorageValue(page, scrollStorageKey(handler1))).toBeNull()
  expect(await readLocalStorage(page, RECORDS_KEY)).toBe(seedRecordsRaw)
  expect(await readLocalStorage(page, workspaceStorageKey(workspaceId))).toBe(seedWorkspaceRaw)
  expect(await readLocalStorage(page, otherUserPrefsKey)).toBe(otherUserPrefs)
  expect(await readLocalStorage(page, 'ne.loginName')).toBe('sentinel-login')
  expect(await readLocalStorage(page, 'ne-refresh-claim-sentinel')).toBe('claim-sentinel')
  expect(await readLocalStorage(page, 'ne:workbench-demo-backup:sentinel')).toBe('backup-sentinel')
  expect(await readLocalStorage(page, 'ne:workbench-demo:v1:custom')).toBe('custom-demo')
  expect(await sessionStorageValue(page, DEMO_ACTOR_KEY)).toBe(handler1)
  expect(await sessionStorageValue(page, BUSINESS_RETURN_TO_KEY)).toBe('/workbench?q=sentinel')

  // 清除后重新进入裸工作区：回到默认 Bot、右栏关闭、对话草稿消失，已保存内容仍在。
  await page.goto(`${WEB_BASE}${workspacePath(workspaceId)}`)
  await expect(page).toHaveURL(`${WEB_BASE}${workspacePath(workspaceId, 'clue-verification')}`)
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-deliverables')).toHaveCount(0)
  await expect(
    page.getByTestId('workbench-conversation').getByTestId('workbench-conversation-input'),
  ).toHaveValue('')
  await expect(page.locator('.ne-workbench__message')).toHaveCount(20)

  // 切到主管并在列表模拟接收一条线索，改变演示数据；随后产品「重置演示数据」恢复种子。
  await switchDemoActor(page, 'supervisor')
  await page.goto(`${WEB_BASE}/workbench`)
  await expectListReady(page)
  const extraTitle = `重置前线索-${RUN_ID}`
  await page.getByRole('button', { name: '模拟接收线索', exact: true }).click()
  const receiveDialog = page.getByRole('dialog', { name: '模拟接收线索' })
  await expect(receiveDialog).toBeVisible()
  await receiveDialog.getByLabel('标题').fill(extraTitle)
  await chooseSelectOption(page, receiveDialog.getByLabel('线索来源'), '巡查发现')
  await receiveDialog.getByLabel('简要描述').fill(`重置前描述 ${extraTitle}`)
  await receiveDialog.getByRole('button', { name: '确认接收', exact: true }).click()
  await expect(receiveDialog).toBeHidden()
  await expect(page.getByRole('link', { name: extraTitle, exact: true })).toBeVisible()

  await demoTrigger.click()
  demoDialog = page.getByTestId('workbench-demo-data-dialog')
  await expect(demoDialog).toBeVisible()
  await demoDialog.getByRole('button', { name: '重置演示数据', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '重置演示数据？' })).toBeVisible()
  await page.getByRole('button', { name: '确认重置', exact: true }).click()
  await expect(page.getByTestId('workbench-demo-data-feedback')).toContainText('已重置演示数据')
  await expect(demoDialog).toBeHidden()

  await expect(page.getByRole('link', { name: extraTitle, exact: true })).toHaveCount(0)
  await expectListReady(page)
  await expect(page.locator('[data-testid^="workbench-row-"]')).toHaveCount(5)
  expect(await readLocalStorage(page, RECORDS_KEY)).toBe(seedRecordsRaw)
  expect(await readLocalStorage(page, workspaceStorageKey(workspaceId))).toBe(seedWorkspaceRaw)
  expect(await readLocalStorage(page, 'ne:workbench-demo:v1:custom')).toBeNull()
  expect(await readLocalStorage(page, otherUserPrefsKey)).toBeNull()
  expect(
    (await storageKeys(page, 'local')).filter(
      (key) => key.startsWith('ne:workbench-demo:v1:user:') && key.endsWith(':prefs'),
    ),
  ).toEqual([])
  expect(await readLocalStorage(page, 'ne.loginName')).toBe('sentinel-login')
  expect(await readLocalStorage(page, 'ne-refresh-claim-sentinel')).toBe('claim-sentinel')
  expect(await readLocalStorage(page, 'ne:workbench-demo-backup:sentinel')).toBe('backup-sentinel')
  expect(await sessionStorageValue(page, DEMO_ACTOR_KEY)).toBe(SEED.actorIds.supervisor)
  expect(await sessionStorageValue(page, BUSINESS_RETURN_TO_KEY)).toBe('/workbench?q=sentinel')
})

test('成果 .md / .csv 下载文件名与内容（CSV 带 UTF-8 BOM），只读用户可下载', async ({ page }) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 19)
  await loginFirstTime(page, person)
  await switchDemoActor(page, 'handler1')

  const workspaceId = SEED.workspaceIds.d
  await page.goto(`${WEB_BASE}${workspacePath(workspaceId, 'clue-verification')}`)
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)
  const panel = await openDeliverablesPanel(page)
  await expect(panel.getByTestId('deliverable-title')).toHaveText('核查材料')
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v3')

  const mdCurrent = await downloadFrom(page, panel.getByTestId('deliverable-download-current'))
  expect(mdCurrent.suggestedFilename).toBe(
    `核查材料_v3_${localDownloadTimestamp(SEED.dMaterialV3CreatedAt)}.md`,
  )
  expect(mdCurrent.text).toContain('# 核查材料')
  expect(mdCurrent.text).toContain('- 线索编号：XS-2026-0004')
  expect(mdCurrent.text).toContain(`- 线索标题：${SEED.titles.d}`)
  expect(mdCurrent.text).toContain('（待补充）')

  const mdHistory = await downloadFrom(page, panel.getByTestId('deliverable-version-download-2'))
  expect(mdHistory.suggestedFilename).toBe(
    `核查材料_v2_${localDownloadTimestamp(SEED.dMaterialV2CreatedAt)}.md`,
  )
  expect(mdHistory.text).toContain('## 补充核查记录')
  expect(mdHistory.text).toContain('已现场核对图斑范围与堆场位置')

  await chooseDeliverable(panel, SEED.deliverableIds.d.points)
  await expect(panel.getByTestId('deliverable-title')).toHaveText('核查要点表')
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v2')

  const csvCurrent = await downloadFrom(page, panel.getByTestId('deliverable-download-current'))
  expect(csvCurrent.suggestedFilename).toBe(
    `核查要点表_v2_${localDownloadTimestamp(SEED.dPointsV2CreatedAt)}.csv`,
  )
  expect(Array.from(csvCurrent.bytes.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf])
  const csvText = csvCurrent.bytes.subarray(3).toString('utf8')
  const csvLines = csvText.split('\r\n')
  expect(csvLines[0]).toBe('序号,核查事项,核查情况,备注')
  expect(csvLines.length).toBeGreaterThan(2)
  expect(csvLines[1]).toMatch(/^1,/)

  const csvHistory = await downloadFrom(page, panel.getByTestId('deliverable-version-download-1'))
  expect(csvHistory.suggestedFilename).toBe(
    `核查要点表_v1_${localDownloadTimestamp('2026-02-22T03:00:00.000Z')}.csv`,
  )
  expect(Array.from(csvHistory.bytes.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf])

  // 只读主管查看他人工作区：可打开右栏预览并下载，不渲染编辑入口。
  await switchDemoActor(page, 'supervisor')
  const workspace = page.getByTestId('workbench-workspace')
  await expect(workspace).toHaveAttribute('data-access-mode', 'readonly')
  const readOnlyPanel = await openDeliverablesPanel(page)
  await chooseDeliverable(readOnlyPanel, SEED.deliverableIds.d.material)
  await expect(readOnlyPanel.getByTestId('deliverable-title')).toHaveText('核查材料')
  await expect(readOnlyPanel.getByTestId('deliverable-edit-button')).toHaveCount(0)
  const readOnlyDownload = await downloadFrom(
    page,
    readOnlyPanel.getByTestId('deliverable-download-current'),
  )
  expect(readOnlyDownload.suggestedFilename).toBe(
    `核查材料_v3_${localDownloadTimestamp(SEED.dMaterialV3CreatedAt)}.md`,
  )
  expect(readOnlyDownload.text).toContain('# 核查材料')
})
