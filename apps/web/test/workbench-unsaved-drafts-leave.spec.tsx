// 未保存成果草稿同工作区保留与跨工作区/返回工作台离开确认集成测试（#209 / WB-DELIV-06、WB-ACTION-12）：
// - 同工作区切换 Bot / 关闭右栏静默保留草稿并显示「未保存」；
// - 切换工作区 / 返回工作台存在草稿时三选一确认：保留草稿并离开 / 放弃草稿并离开 / 取消；
//   Esc/取消等同取消不导航不删草稿、焦点回触发按钮；确认后按选择保留或清除当前工作区草稿；
// - 只读场景不加载遗留草稿、不弹离开确认；放弃草稿不触碰已保存成果/版本/工作区 ID 与其他草稿。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import {
  readDeliverableDraft,
  writeDeliverableDraft,
} from '../src/workbench/deliverable-drafts.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_VERSION_IDS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const C = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.c.material,
  versionId: WORKBENCH_VERSION_IDS.c.materialV1,
  title: '白云区太和镇疑似非法开采砂石线索',
  recordNo: 'XS-2026-0003',
}
const E = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.e,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.e.material,
  versionId: WORKBENCH_VERSION_IDS.e.materialV1,
  record: WORKBENCH_SEED_RECORDS.cases.find((item) => item.id === WORKBENCH_CASE_IDS.e)!,
}
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2
const SUPERVISOR = WORKBENCH_ACTOR_IDS.supervisor
const DIALOG_NAME = '离开确认'
const ACTION_KEEP = '保留草稿并离开'
const ACTION_DISCARD = '放弃草稿并离开'
const ACTION_CANCEL = '取消'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function renderDemo(options: { path: string; actorId?: string }) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('unsaved-drafts-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'leave-officer',
        displayName: '离开测试用户',
        portal: 'business',
        mfaBound: false,
        stepUpExpiresAt: null,
        permissions: ['business:enter'],
      })
    }
    if (pathname === '/health') return json({ status: 'ok', uptime: 1 })
    if (pathname === '/auth/logout' || pathname === '/auth/logout-all') {
      return new Response(null, { status: 204 })
    }
    return json({})
  }
  const baseDemo = createWorkbenchDemoFetch({ realFetch })
  const fetchImpl: typeof fetch = (input, init) => baseDemo(input, init)
  return render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
}

function workspacePath(workspaceId: string, botId = 'clue-verification'): string {
  return `/workbench/workspaces/${workspaceId}/bots/${botId}`
}

async function waitForWorkspaceTitle(recordNo: string, title: string) {
  const heading = await screen.findByRole(
    'heading',
    { level: 1, name: new RegExp(title) },
    { timeout: 5000 },
  )
  await waitFor(() => expect(document.title).toContain(`${recordNo} ${title}`))
  return heading
}

async function openPanelAndCreateMaterialDraft(value = '# 我的未保存草稿'): Promise<void> {
  const toggle = await screen.findByTestId('workbench-deliverables-toggle')
  fireEvent.click(toggle)
  const panel = await screen.findByTestId('workbench-deliverables')
  await within(panel).findByTestId('deliverable-preview')
  fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
  const textarea = within(panel).getByLabelText('Markdown 正文')
  fireEvent.change(textarea, { target: { value } })
  await waitFor(() => {
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
  })
}

function savedWorkspaceSnapshot(workspaceId: string) {
  const read = readWorkspaceData(workspaceId, { storage: window.localStorage })
  expect(read.status).toBe('ok')
  const data = read.data!
  return {
    workspaceId: data.workspace.id,
    caseId: data.workspace.caseId,
    deliverableIds: data.deliverables.map((item) => item.id),
    versions: data.versions.map((item) => ({
      id: item.id,
      deliverableId: item.deliverableId,
      versionNumber: item.versionNumber,
      content: item.content,
    })),
  }
}

describe('同工作区静默保留草稿（WB-DELIV-06）', () => {
  it('同一工作区内切换 Bot、关闭右栏不弹确认且草稿保留并显示未保存', async () => {
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    await openPanelAndCreateMaterialDraft('# 同工作区草稿')

    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    const drafting = within(rail).getByTestId('workbench-rail-bot-document-drafting')
    drafting.focus()
    fireEvent.click(drafting)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'document-drafting')),
    )
    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).toBeNull()
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    const panel = screen.getByTestId('workbench-deliverables')
    expect(within(panel).getByTestId('deliverable-unsaved')).toBeInTheDocument()
    expect(within(panel).getByTestId('deliverable-switcher-trigger').textContent).toContain('未保存')

    fireEvent.click(within(panel).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByTestId('workbench-deliverables')).toBeNull())
    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).toBeNull()
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    fireEvent.click(screen.getByTestId('workbench-deliverables-toggle'))
    const reopened = await screen.findByTestId('workbench-deliverables')
    await within(reopened).findByTestId('deliverable-preview')
    expect(within(reopened).getByTestId('deliverable-unsaved')).toBeInTheDocument()
    fireEvent.click(within(reopened).getByRole('button', { name: '编辑' }))
    expect(
      (within(reopened).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value,
    ).toBe('# 同工作区草稿')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('切换工作区与返回工作台的未保存离开确认（WB-DELIV-06、WB-ACTION-12）', () => {
  it('切换工作区：弹三选一、Esc/取消不导航不删草稿且焦点回触发；保留草稿并离开保留草稿；放弃草稿并离开只清当前工作区草稿', async () => {
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    await openPanelAndCreateMaterialDraft('# 跨工作区离开草稿')
    const snapshotBefore = savedWorkspaceSnapshot(C.workspaceId)

    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    const workspaceE = await within(rail).findByTestId(
      `workbench-rail-workspace-${E.workspaceId}`,
    )
    workspaceE.focus()
    const historyBefore = window.history.length
    fireEvent.click(workspaceE)
    let dialog = await screen.findByRole('dialog', { name: DIALOG_NAME })
    expect(within(dialog).getByRole('button', { name: ACTION_KEEP })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: ACTION_DISCARD })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: ACTION_CANCEL })).toBeInTheDocument()
    // 焦点移入弹窗并可 Tab 循环
    const cancelButton = within(dialog).getByRole('button', { name: ACTION_CANCEL })
    const keepButton = within(dialog).getByRole('button', { name: ACTION_KEEP })
    const discardButton = within(dialog).getByRole('button', { name: ACTION_DISCARD })
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
    keepButton.focus()
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true })
    expect(cancelButton).toHaveFocus()
    fireEvent.keyDown(dialog, { key: 'Tab' })
    expect(keepButton).toHaveFocus()
    void discardButton

    // Esc 等同取消：不导航、不删草稿、不推进历史、焦点回触发按钮
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).toBeNull(),
    )
    expect(window.location.pathname).toBe(workspacePath(C.workspaceId))
    expect(window.history.length).toBe(historyBefore)
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    await waitFor(() => expect(workspaceE).toHaveFocus())

    // 再次触发并选择取消按钮：同样不导航不删草稿，焦点回触发按钮
    fireEvent.click(workspaceE)
    dialog = await screen.findByRole('dialog', { name: DIALOG_NAME })
    fireEvent.click(within(dialog).getByRole('button', { name: ACTION_CANCEL }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).toBeNull(),
    )
    expect(window.location.pathname).toBe(workspacePath(C.workspaceId))
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    await waitFor(() => expect(workspaceE).toHaveFocus())

    // 保留草稿并离开：导航到 E，草稿保留
    fireEvent.click(workspaceE)
    dialog = await screen.findByRole('dialog', { name: DIALOG_NAME })
    fireEvent.click(within(dialog).getByRole('button', { name: ACTION_KEEP }))
    await waitForWorkspaceTitle(E.record.caseNo, E.record.title)
    expect(window.location.pathname).toBe(workspacePath(E.workspaceId))
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    await waitFor(() => expect(workspaceE).toHaveFocus())

    // 切回 C：草稿仍在右栏恢复；已保存成果/版本/工作区 ID 不变
    const workspaceC = within(rail).getByTestId(`workbench-rail-workspace-${C.workspaceId}`)
    workspaceC.focus()
    fireEvent.click(workspaceC)
    await waitForWorkspaceTitle(C.recordNo, C.title)
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    expect(savedWorkspaceSnapshot(C.workspaceId)).toEqual(snapshotBefore)

    // 预置另一工作区 E 的草稿，验证放弃当前工作区草稿不影响其他工作区
    writeDeliverableDraft(HANDLER2, {
      workspaceId: E.workspaceId,
      deliverableId: E.deliverableId,
      baseVersionId: E.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: '# E 工作区草稿' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })
    // 放弃草稿并离开：清除当前工作区草稿并导航，其他工作区草稿与已保存数据保持不变
    workspaceE.focus()
    fireEvent.click(workspaceE)
    dialog = await screen.findByRole('dialog', { name: DIALOG_NAME })
    fireEvent.click(within(dialog).getByRole('button', { name: ACTION_DISCARD }))
    await waitForWorkspaceTitle(E.record.caseNo, E.record.title)
    expect(window.location.pathname).toBe(workspacePath(E.workspaceId))
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).toBeNull()
    expect(readDeliverableDraft(HANDLER2, E.workspaceId, E.deliverableId)).not.toBeNull()
    await waitFor(() => expect(workspaceE).toHaveFocus())
    expect(savedWorkspaceSnapshot(C.workspaceId)).toEqual(snapshotBefore)
    expect(savedWorkspaceSnapshot(E.workspaceId).workspaceId).toBe(E.workspaceId)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('返回工作台存在草稿时弹确认：Esc 取消留在原页；保留草稿并离开回列表且草稿保留', async () => {
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    await openPanelAndCreateMaterialDraft('# 返回工作台草稿')

    const backButton = screen.getByTestId('back-to-workbench')
    backButton.focus()
    fireEvent.click(backButton)
    let dialog = await screen.findByRole('dialog', { name: DIALOG_NAME })
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).toBeNull(),
    )
    expect(window.location.pathname).toBe(workspacePath(C.workspaceId))
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    await waitFor(() => expect(backButton).toHaveFocus())

    fireEvent.click(backButton)
    dialog = await screen.findByRole('dialog', { name: DIALOG_NAME })
    fireEvent.click(within(dialog).getByRole('button', { name: ACTION_KEEP }))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('返回工作台选择放弃草稿并离开：清除当前工作区草稿并回列表', async () => {
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    await openPanelAndCreateMaterialDraft('# 返回工作台放弃草稿')
    const backButton = screen.getByTestId('back-to-workbench')
    backButton.focus()
    fireEvent.click(backButton)
    const dialog = await screen.findByRole('dialog', { name: DIALOG_NAME })
    fireEvent.click(within(dialog).getByRole('button', { name: ACTION_DISCARD }))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只读场景存在遗留草稿时不加载、不弹离开确认，也不删除遗留草稿', async () => {
    // 先通过真实初始化写入种子，再以主管身份写入 C 的遗留草稿
    const seedView = renderDemo({ path: workspacePath(C.workspaceId), actorId: SUPERVISOR })
    void seedView
    await waitForWorkspaceTitle(C.recordNo, C.title)
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    writeDeliverableDraft(SUPERVISOR, {
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: C.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: '只读主管遗留草稿' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })
    renderDemo({ path: workspacePath(C.workspaceId), actorId: SUPERVISOR })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    expect(screen.getByTestId('workbench-workspace')).toHaveAttribute(
      'data-access-mode',
      'readonly',
    )
    const toggle = screen.getByTestId('workbench-deliverables-toggle')
    fireEvent.click(toggle)
    const opened = await screen.findByTestId('workbench-deliverables')
    await within(opened).findByTestId('deliverable-preview')
    expect(within(opened).queryByTestId('deliverable-unsaved')).toBeNull()
    expect(within(opened).queryByRole('button', { name: '编辑' })).toBeNull()

    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    const workspaceD = await within(rail).findByTestId(
      `workbench-rail-workspace-${WORKBENCH_WORKSPACE_IDS.d}`,
    )
    workspaceD.focus()
    fireEvent.click(workspaceD)
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1, name: /黄埔区新龙镇/ })).toBeInTheDocument(),
    )
    expect(screen.queryByRole('dialog', { name: DIALOG_NAME })).toBeNull()
    expect(
      readDeliverableDraft(SUPERVISOR, C.workspaceId, C.deliverableId),
    ).toMatchObject({ content: { kind: 'markdown', markdown: '只读主管遗留草稿' } })
  }, SLOW_QEMU_TIMEOUT_MS)
})
