// 多标签成果版本冲突与权限冲突优先集成测试（#215 / WB-DELIV-10、WB-ACTION-11）：
// - 编辑中另一标签保存新版本：顶部非阻断提示，可继续编辑或查看新版（不自动合并/覆盖）；
// - 保存基准落后：三选一冲突对话框（另存新版本附注冲突另存/放弃二次确认/取消返回编辑）；
// - 50 版上限约束冲突另存；恢复/删除目标变化提示并刷新不崩溃；
// - 转派/线索结案优先于版本冲突：拒绝写入并提示固定文案，切只读/无权，不允许冲突另存。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import {
  DELIVERABLE_VERSION_LIMIT,
  DELIVERABLE_VERSION_LIMIT_MESSAGE,
} from '@ne/contracts'
import {
  cleanupMultiTabTest,
  dispatchStorageEvent,
  flushAsync,
  installWorkspaceVersions,
  mutateRecordsStorage,
  mutateWorkspaceStorage,
  openPanel,
  otherTabCloseClue,
  otherTabDeleteVersion,
  otherTabReassignClue,
  otherTabSaveVersion,
  renderMultitabDemo,
  requestsTo,
  versionIdOf,
  waitForWorkspace,
} from './workbench-multitab-helpers.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { readDeliverableDraft } from '../src/workbench/deliverable-drafts.js'
import {
  PERMISSION_PRIORITY_MESSAGE,
  formatExternalVersionUpdateNotice,
} from '../src/workbench/deliverable-conflict.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(() => {
  cleanupMultiTabTest()
})

const C = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.c.material,
  recordNo: 'XS-2026-0003',
  title: '白云区太和镇疑似非法开采砂石线索',
}
const HANDLER1 = WORKBENCH_ACTOR_IDS.handler1
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2

function workspacePath(workspaceId: string): string {
  return `/workbench/workspaces/${workspaceId}/bots/clue-verification`
}

function versionsPostRequests(requests: ReturnType<typeof requestsTo>) {
  return requests.filter(
    (item) =>
      item.method === 'POST' &&
      item.url.pathname === `/api/workbench/deliverables/${C.deliverableId}/versions`,
  )
}

async function openEditingWithDraft(panel: HTMLElement, markdown: string): Promise<void> {
  await within(panel).findByTestId('deliverable-preview')
  fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
  const textarea = within(panel).getByLabelText('Markdown 正文')
  fireEvent.change(textarea, { target: { value: markdown } })
  await waitFor(() =>
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)?.content).toEqual({
      kind: 'markdown',
      markdown,
    }),
  )
}

describe('编辑中他页更新提示与保存冲突三选一', () => {
  it('顶部非阻断提示可继续编辑或查看新版；保存弹冲突对话框，取消返回编辑，放弃需二次确认后清草稿加载新版', async () => {
    const { requests } = renderMultitabDemo({
      path: workspacePath(C.workspaceId),
      actorId: HANDLER2,
    })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    const localMarkdown = '# 我的本地修改\n\n仅存在于当前标签的草稿'
    await openEditingWithDraft(panel, localMarkdown)

    const saved = otherTabSaveVersion({
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      markdown: '# 其他标签新版\n\n他页保存的 v2 正文',
      note: '他页保存',
    })
    dispatchStorageEvent(saved.key, saved.oldValue, saved.newValue)

    const notice = await within(panel).findByTestId('deliverable-external-update-notice')
    expect(notice.textContent).toContain(formatExternalVersionUpdateNotice(2, 1))
    expect((within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value).toBe(
      localMarkdown,
    )

    // 查看新版：预览最新 v2，不自动覆盖草稿；返回编辑恢复本地内容
    fireEvent.click(within(panel).getByRole('button', { name: '查看新版' }))
    const latestPreview = await within(panel).findByTestId('deliverable-latest-preview')
    expect(latestPreview.textContent).toContain('他页保存的 v2 正文')
    expect(latestPreview.textContent).not.toContain(localMarkdown)
    expect(within(panel).queryByLabelText('Markdown 正文')).toBeNull()
    fireEvent.click(within(panel).getByRole('button', { name: '返回编辑' }))
    await waitFor(() =>
      expect((within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value).toBe(
        localMarkdown,
      ),
    )

    // 继续编辑：关闭提示、保留草稿
    const noticeAgain = await within(panel).findByTestId('deliverable-external-update-notice')
    fireEvent.click(within(noticeAgain).getByRole('button', { name: '继续编辑' }))
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-external-update-notice')).toBeNull(),
    )
    expect((within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value).toBe(
      localMarkdown,
    )

    // 保存时基准落后 → 冲突对话框
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    const dialog = await screen.findByRole('dialog', { name: '版本冲突' })
    expect(dialog.textContent).toContain('v2')
    expect(dialog.textContent).toContain('v1')
    expect(
      within(dialog).getByRole('button', { name: '保留我的修改并另存为新版本' }),
    ).toBeInTheDocument()
    expect(
      within(dialog).getByRole('button', { name: '放弃我的修改并加载最新版本' }),
    ).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeInTheDocument()
    expect(versionsPostRequests(requests).some((item) => item.status === 409)).toBe(true)

    // 取消：返回编辑态，草稿仍在，可先导出草稿备份
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '版本冲突' })).toBeNull())
    expect((within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value).toBe(
      localMarkdown,
    )
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    expect(within(panel).getByRole('button', { name: /导出草稿备份/ })).toBeInTheDocument()

    // 再次保存进入冲突，选择放弃 → 二次确认 → 丢弃草稿并加载新版
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    const dialog2 = await screen.findByRole('dialog', { name: '版本冲突' })
    fireEvent.click(
      within(dialog2).getByRole('button', { name: '放弃我的修改并加载最新版本' }),
    )
    const confirmDialog = await screen.findByTestId('deliverable-conflict-discard-confirm')
    expect(confirmDialog.textContent).toMatch(/确认放弃/)
    expect(within(confirmDialog).getByRole('status').textContent).toMatch(/确认放弃/)
    await waitFor(() =>
      expect(within(confirmDialog).getByRole('button', { name: '返回' })).toHaveFocus(),
    )
    expect(
      within(confirmDialog).getByRole('button', { name: '确认放弃并加载最新版本' }),
    ).not.toHaveFocus()
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    fireEvent.click(
      within(confirmDialog).getByRole('button', { name: '确认放弃并加载最新版本' }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '版本冲突' })).toBeNull())
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v2'),
    )
    const preview = await within(panel).findByTestId('deliverable-preview')
    expect(preview.textContent).toContain('他页保存的 v2 正文')
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).toBeNull()
    // 未额外创建版本
    expect(versionsPostRequests(requests).filter((item) => item.status === 201)).toHaveLength(0)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('冲突另存为新版本：追加至最新版本之后，版本说明自动附注「基于 vM 编辑，冲突另存」', async () => {
    const installed = installWorkspaceVersions(C.workspaceId, C.deliverableId, [
      { versionNumber: 1, markdown: '# 第一版', note: '初稿' },
      { versionNumber: 2, markdown: '# 第二版', note: '补充' },
    ])
    const { requests } = renderMultitabDemo({
      path: workspacePath(C.workspaceId),
      actorId: HANDLER2,
    })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-2')
    const localMarkdown = '# 基于 v2 的本地修改\n\n冲突另存内容'
    await openEditingWithDraft(panel, localMarkdown)
    fireEvent.change(within(panel).getByLabelText(/版本说明/), {
      target: { value: '  我的版本说明  ' },
    })

    const saved = otherTabSaveVersion({
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      markdown: '# 他页保存的 v3',
      note: '他页保存',
    })
    dispatchStorageEvent(saved.key, saved.oldValue, saved.newValue)
    const notice = await within(panel).findByTestId('deliverable-external-update-notice')
    expect(notice.textContent).toContain(formatExternalVersionUpdateNotice(3, 2))

    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    const dialog = await screen.findByRole('dialog', { name: '版本冲突' })
    fireEvent.click(
      within(dialog).getByRole('button', { name: '保留我的修改并另存为新版本' }),
    )
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v4'),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '版本冲突' })).toBeNull())
    await within(panel).findByTestId('deliverable-version-row-4')

    const successful = versionsPostRequests(requests).filter((item) => item.status === 201)
    expect(successful).toHaveLength(1)
    expect(successful[0]!.body).toEqual({
      baseVersionId: saved.version.id,
      content: { kind: 'markdown', markdown: localMarkdown },
      note: '我的版本说明；基于 v2 编辑，冲突另存',
      expectedRevision: installed.deliverableRevision + 1,
    })
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).toBeNull()
    expect(within(panel).getByTestId('deliverable-version-row-4').textContent).toContain(
      '基于 v2 编辑，冲突另存',
    )
    expect(within(panel).getByTestId('deliverable-version-row-4').textContent).toContain(
      '我的版本说明',
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('50 版上限约束冲突另存：达到上限时另存选项禁用并显示原因，不新增版本', async () => {
    const specs = Array.from({ length: DELIVERABLE_VERSION_LIMIT - 1 }, (_, index) => ({
      versionNumber: index + 1,
      markdown: `# 第 ${index + 1} 版正文`,
      note: `第 ${index + 1} 版`,
    }))
    const installed = installWorkspaceVersions(C.workspaceId, C.deliverableId, specs, {
      deliverableRevision: 7,
    })
    const { requests } = renderMultitabDemo({
      path: workspacePath(C.workspaceId),
      actorId: HANDLER2,
    })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-49')
    await openEditingWithDraft(panel, '# 第 50 版冲突另存')

    // 他页抢先保存第 50 版（不派发 storage 事件，模拟本页保存前本地状态已变）
    const saved = otherTabSaveVersion({
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      markdown: '# 他页第 50 版',
    })
    expect(saved.version.versionNumber).toBe(50)
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    const dialog = await screen.findByRole('dialog', { name: '版本冲突' })
    await waitFor(() =>
      expect(
        within(dialog).getByRole('button', { name: '保留我的修改并另存为新版本' }),
      ).toBeDisabled(),
    )
    expect(within(dialog).getByTestId('deliverable-conflict-limit-reason').textContent).toContain(
      DELIVERABLE_VERSION_LIMIT_MESSAGE,
    )
    fireEvent.click(within(dialog).getByRole('button', { name: '保留我的修改并另存为新版本' }))
    await flushAsync()
    expect(versionsPostRequests(requests).filter((item) => item.status === 201)).toHaveLength(0)
    expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v50')
    expect(installed.deliverableRevision).toBe(7)
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('恢复/删除目标被其他标签改动', () => {
  it('删除目标版本已被他页删除：提示并刷新列表；恢复目标消失同样提示刷新不崩溃', async () => {
    installWorkspaceVersions(C.workspaceId, C.deliverableId, [
      { versionNumber: 1, markdown: '# 一', note: 'v1' },
      { versionNumber: 2, markdown: '# 二', note: 'v2' },
      { versionNumber: 3, markdown: '# 三', note: 'v3' },
    ])
    renderMultitabDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-3')

    // 打开删除 v2 弹窗后，他页已删 v2
    fireEvent.click(within(panel).getByRole('button', { name: '删除 v2' }))
    const dialog = await screen.findByRole('dialog', { name: '删除历史版本' })
    otherTabDeleteVersion({
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      versionId: versionIdOf(2),
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '删除历史版本' })).toBeNull())
    const actionError = await within(panel).findByTestId('deliverable-action-error')
    expect(actionError.textContent).toMatch(/目标版本不存在|已被删除/)
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-version-row-2')).toBeNull(),
    )

    // 恢复 v1 时目标已被他页删除
    otherTabDeleteVersion({
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      versionId: versionIdOf(1),
    })
    fireEvent.click(within(panel).getByRole('button', { name: '恢复 v1' }))
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-action-error').textContent).toMatch(
        /目标版本不存在|已被删除/,
      ),
    )
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-version-row-1')).toBeNull(),
    )
    expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v3')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('恢复时版本数被其他标签推到 50 上限：提示导出或删除旧版本并刷新列表', async () => {
    const specs = Array.from({ length: DELIVERABLE_VERSION_LIMIT - 1 }, (_, index) => ({
      versionNumber: index + 1,
      markdown: `# 第 ${index + 1} 版正文`,
      note: `第 ${index + 1} 版`,
    }))
    const installed = installWorkspaceVersions(C.workspaceId, C.deliverableId, specs, {
      deliverableRevision: 4,
    })
    renderMultitabDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-49')

    // 他页写入第 50 版（把 deliverable revision 复位到本页已读值以直接命中上限分支）
    otherTabSaveVersion({
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      markdown: '# 他页第 50 版',
    })
    mutateWorkspaceStorage(C.workspaceId, (data) => ({
      ...data,
      deliverables: data.deliverables.map((item) =>
        item.id === C.deliverableId ? { ...item, revision: installed.deliverableRevision } : item,
      ),
    }))

    fireEvent.click(within(panel).getByRole('button', { name: '恢复 v1' }))
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-action-error').textContent).toContain(
        '请先导出或删除旧版本',
      ),
    )
    await within(panel).findByTestId('deliverable-version-row-50')
    expect(within(panel).getByTestId('deliverable-limit-reason').textContent).toContain(
      DELIVERABLE_VERSION_LIMIT_MESSAGE,
    )
    expect(within(panel).getByRole('button', { name: '恢复 v1' })).toBeDisabled()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('转派与线索结案优先于版本冲突', () => {
  it('冲突另存前他页已结案：拒绝写入提示固定文案并切只读，不允许冲突另存，草稿留本地', async () => {
    const { requests } = renderMultitabDemo({
      path: workspacePath(C.workspaceId),
      actorId: HANDLER2,
    })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await openEditingWithDraft(panel, '# 冲突另存前的本地修改')
    const saved = otherTabSaveVersion({
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      markdown: '# 他页新版 v2',
    })
    expect(saved.version.versionNumber).toBe(2)
    // 不派发 storage 事件：本页仍以为可编辑，保存时先命中版本冲突弹窗
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    const dialog = await screen.findByRole('dialog', { name: '版本冲突' })
    // 冲突弹窗打开期间他页结案（未派发 storage 事件），另存时由服务端写前重读拒绝
    otherTabCloseClue(C.workspaceId)
    fireEvent.click(
      within(dialog).getByRole('button', { name: '保留我的修改并另存为新版本' }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '版本冲突' })).toBeNull())
    expect((await screen.findAllByText(PERMISSION_PRIORITY_MESSAGE)).length).toBeGreaterThan(0)
    const root = screen.getByTestId('workbench-workspace')
    await waitFor(() => expect(root).toHaveAttribute('data-access-mode', 'readonly'))
    expect(await screen.findByText('已结案，对话内容只读')).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: '编辑' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '保存版本' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '保留我的修改并另存为新版本' })).toBeNull()
    expect(versionsPostRequests(requests).filter((item) => item.status === 201)).toHaveLength(0)
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('冲突另存前已被转派走：写前重读 404，提示固定文案并切无权空态，不新增版本、不泄露标题', async () => {
    const { requests } = renderMultitabDemo({
      path: workspacePath(C.workspaceId),
      actorId: HANDLER2,
    })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await openEditingWithDraft(panel, '# 被转派后的本地修改')
    otherTabSaveVersion({
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      markdown: '# 他页新版 v2',
    })
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    const dialog = await screen.findByRole('dialog', { name: '版本冲突' })
    // 写前他页把线索转派给周敏（本页未派发 storage 事件，仍以为可编辑）
    const reassign = mutateRecordsStorage((data) => ({
      ...data,
      clues: data.clues.map((clue) =>
        clue.workspaceId === C.workspaceId
          ? {
              ...clue,
              assigneeId: HANDLER1,
              revision: clue.revision + 1,
              updatedAt: '2026-12-20T00:00:00.000Z',
            }
          : clue,
      ),
    }))
    expect(reassign.newValue).not.toBeNull()
    fireEvent.click(
      within(dialog).getByRole('button', { name: '保留我的修改并另存为新版本' }),
    )
    const noAccess = await screen.findByRole(
      'heading',
      { level: 1, name: '无权访问或记录不存在' },
      { timeout: 5000 },
    )
    expect(noAccess).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '版本冲突' })).toBeNull()
    expect(document.body.textContent ?? '').toContain(PERMISSION_PRIORITY_MESSAGE)
    expect(document.body.textContent ?? '').not.toContain(C.title)
    expect(versionsPostRequests(requests).filter((item) => item.status === 201)).toHaveLength(0)
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('他页结案后本页带草稿切只读且不载入草稿编辑；主管他页转派后仍全见不切无权', async () => {
    renderMultitabDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await openEditingWithDraft(panel, '# 他页结案前草稿')
    const closed = otherTabCloseClue(C.workspaceId)
    dispatchStorageEvent(closed.key, closed.oldValue, closed.newValue)
    const root = screen.getByTestId('workbench-workspace')
    await waitFor(() => expect(root).toHaveAttribute('data-access-mode', 'readonly'))
    expect(await screen.findByText('已结案，对话内容只读')).toBeInTheDocument()
    expect(within(panel).queryByLabelText('Markdown 正文')).toBeNull()
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()
    expect((await within(panel).findByTestId('deliverable-preview')).textContent).not.toContain(
      '他页结案前草稿',
    )
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()

    cleanup()
    renderMultitabDemo({
      path: workspacePath(C.workspaceId),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await waitForWorkspace(C.recordNo, C.title)
    const reassign = otherTabReassignClue(C.workspaceId, HANDLER1)
    dispatchStorageEvent(reassign.key, reassign.oldValue, reassign.newValue)
    await flushAsync()
    await flushAsync()
    expect(
      screen.queryByRole('heading', { level: 1, name: '无权访问或记录不存在' }),
    ).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: new RegExp(C.title) })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
