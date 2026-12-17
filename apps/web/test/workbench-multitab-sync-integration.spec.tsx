// 多标签同步监听与缓存精准失效集成测试（#215 / WB-STORE-08、WB-ACTION-11）：
// 真实 BusinessApp + demo fetch + RTK Query，手动派发 storage 事件验证监听逻辑；
// 覆盖仅前缀监听、revision 比对、按工作区/records 精准失效、个人偏好/草稿刷新与提示、
// 他页结案切只读、他页转派后重新读取 404 切无权空态（主管仍全见）、首版无跨标签登出监听边界。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import {
  cleanupMultiTabTest,
  dispatchStorageEvent,
  flushAsync,
  mutateRecordsStorage,
  mutateWorkspaceStorage,
  openPanel,
  otherTabCloseClue,
  otherTabReassignClue,
  renderMultitabDemo,
  requestsTo,
  waitForWorkspace,
} from './workbench-multitab-helpers.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { userDraftsStorageKey, userPrefsStorageKey } from '../src/workbench/storage.js'
import { readDeliverableDraft, writeDeliverableDraft } from '../src/workbench/deliverable-drafts.js'
import { writeDeliverablePanelState } from '../src/workbench/user-prefs.js'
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
const D = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.d,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.d.material,
  recordNo: 'XS-2026-0004',
  title: '黄埔区新龙镇违法占用林地建设堆场线索',
}
const HANDLER1 = WORKBENCH_ACTOR_IDS.handler1
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2
const SUPERVISOR = WORKBENCH_ACTOR_IDS.supervisor

function workspacePath(workspaceId: string): string {
  return `/workbench/workspaces/${workspaceId}/bots/clue-verification`
}

function getCount(requests: ReturnType<typeof requestsTo>, pathname: string): number {
  return requests.filter((item) => item.url.pathname === pathname && item.method === 'GET')
    .length
}

describe('storage 事件前缀/revision 监听与精准缓存失效', () => {
  it('仅处理 ne:workbench-demo: 前缀；按变更键精准失效工作区查询，不重置 records/actor 与其他工作区', async () => {
    const { requests } = renderMultitabDemo({
      path: workspacePath(C.workspaceId),
      actorId: HANDLER2,
    })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-preview')

    const workspaceApi = `/api/workbench/workspaces/${C.workspaceId}`
    const deliverableApi = `/api/workbench/deliverables/${C.deliverableId}`
    const versionsApi = `/api/workbench/deliverables/${C.deliverableId}/versions`
    const recordsApi = '/api/workbench/records'
    const actorApi = '/api/workbench/actor'
    const messagesApi = `/api/workbench/workspaces/${C.workspaceId}/bots/clue-verification/messages`
    await waitFor(() => {
      expect(getCount(requests, workspaceApi)).toBeGreaterThan(0)
      expect(getCount(requests, deliverableApi)).toBeGreaterThan(0)
      expect(getCount(requests, versionsApi)).toBeGreaterThan(0)
      expect(getCount(requests, recordsApi)).toBeGreaterThan(0)
      expect(getCount(requests, actorApi)).toBeGreaterThan(0)
    })
    await flushAsync()

    const snapshot = () => ({
      workspace: getCount(requests, workspaceApi),
      deliverable: getCount(requests, deliverableApi),
      versions: getCount(requests, versionsApi),
      records: getCount(requests, recordsApi),
      actor: getCount(requests, actorApi),
      messages: getCount(requests, messagesApi),
    })
    const initial = snapshot()

    // 工作区 C 的 storage 事件（revision 递增）→ 只刷新该工作区相关查询
    const workspaceChange = mutateWorkspaceStorage(C.workspaceId, (data) => data)
    dispatchStorageEvent(workspaceChange.key, workspaceChange.oldValue, workspaceChange.newValue)
    await waitFor(() => {
      expect(getCount(requests, workspaceApi)).toBeGreaterThan(initial.workspace)
      expect(getCount(requests, deliverableApi)).toBeGreaterThan(initial.deliverable)
      expect(getCount(requests, versionsApi)).toBeGreaterThan(initial.versions)
      expect(getCount(requests, messagesApi)).toBeGreaterThan(initial.messages)
    })
    expect(getCount(requests, recordsApi)).toBe(initial.records)
    expect(getCount(requests, actorApi)).toBe(initial.actor)
    await flushAsync()

    const afterWorkspace = snapshot()

    // 其他工作区 D 的键变化不得失效当前工作区 C 的查询
    const otherWorkspaceChange = mutateWorkspaceStorage(D.workspaceId, (data) => data)
    dispatchStorageEvent(
      otherWorkspaceChange.key,
      otherWorkspaceChange.oldValue,
      otherWorkspaceChange.newValue,
    )
    await flushAsync()
    expect(snapshot()).toEqual(afterWorkspace)

    // revision 相同/回退的过期事件忽略
    dispatchStorageEvent(
      workspaceChange.key,
      workspaceChange.newValue,
      workspaceChange.oldValue,
    )
    await flushAsync()
    expect(snapshot()).toEqual(afterWorkspace)

    // records 键变化 → 刷新 records（及依赖权限的工作区），不刷新成果详情/版本，也不刷新 actor
    const recordsChange = mutateRecordsStorage((data) => data)
    dispatchStorageEvent(recordsChange.key, recordsChange.oldValue, recordsChange.newValue)
    await waitFor(() => {
      expect(getCount(requests, recordsApi)).toBeGreaterThan(afterWorkspace.records)
      expect(getCount(requests, workspaceApi)).toBeGreaterThan(afterWorkspace.workspace)
    })
    expect(getCount(requests, deliverableApi)).toBe(afterWorkspace.deliverable)
    expect(getCount(requests, versionsApi)).toBe(afterWorkspace.versions)
    expect(getCount(requests, actorApi)).toBe(afterWorkspace.actor)
    await flushAsync()

    const afterRecords = snapshot()

    // 非 ne:workbench-demo: 前缀（认证/备份/actor）与 null key 完全忽略，不触发请求或复位
    const pathBefore = window.location.pathname
    for (const key of [
      'ne-refresh-claim-business',
      'ne.loginName',
      'ne:workbench-demo-actor',
      'ne:workbench-demo-backup:2026-12-20:ne:workbench-demo:v1:records',
      'ne:auth:return-to:business',
    ]) {
      dispatchStorageEvent(key, '{"schemaVersion":1,"revision":1,"updatedAt":"x","data":{}}', '{"schemaVersion":1,"revision":2,"updatedAt":"x","data":{}}')
    }
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: null,
        oldValue: null,
        newValue: null,
        storageArea: window.localStorage,
      }),
    )
    await flushAsync()
    await flushAsync()
    expect(snapshot()).toEqual(afterRecords)
    expect(window.location.pathname).toBe(pathBefore)
    expect(screen.queryByTestId('login-form')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('首版无跨标签登出监听：他页登出相关 storage 事件不会把本页踢回登录（接受滞后窗口）', async () => {
    renderMultitabDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    window.localStorage.removeItem('ne-refresh-claim-business')
    dispatchStorageEvent('ne-refresh-claim-business', 'present', null)
    dispatchStorageEvent('ne.loginName', 'handler-login', null)
    await flushAsync()
    expect(window.location.pathname).toBe(workspacePath(C.workspaceId))
    expect(screen.queryByTestId('login-form')).toBeNull()
    expect(screen.getByTestId('workbench-workspace')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('个人偏好与草稿被其他标签更新', () => {
  it('其他标签更新当前用户界面偏好后刷新右栏开合；其他用户的偏好事件不影响本页', async () => {
    renderMultitabDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    expect(screen.queryByTestId('workbench-deliverables')).toBeNull()

    // 其他用户偏好变化不影响当前用户
    const otherKey = userPrefsStorageKey(HANDLER1)
    const otherOld = window.localStorage.getItem(otherKey)
    writeDeliverablePanelState(HANDLER1, C.workspaceId, {
      isOpen: true,
      selectedDeliverableId: C.deliverableId,
    })
    dispatchStorageEvent(otherKey, otherOld, window.localStorage.getItem(otherKey))
    await flushAsync()
    expect(screen.queryByTestId('workbench-deliverables')).toBeNull()

    const key = userPrefsStorageKey(HANDLER2)
    const oldValue = window.localStorage.getItem(key)
    writeDeliverablePanelState(HANDLER2, C.workspaceId, {
      isOpen: true,
      selectedDeliverableId: C.deliverableId,
    })
    dispatchStorageEvent(key, oldValue, window.localStorage.getItem(key))
    const panel = await screen.findByTestId('workbench-deliverables')
    await within(panel).findByTestId('deliverable-preview')
    expect(within(panel).getByTestId('deliverable-title').textContent).toContain('核查材料')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('其他标签写入当前成果草稿时刷新未保存标记与预览；本地有未保存修改时提示并保留本地内容，可手动加载他页草稿', async () => {
    renderMultitabDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-preview')

    // 非编辑态：其他标签写入草稿 → 刷新出未保存内容
    const draftsKey = userDraftsStorageKey(HANDLER2)
    const oldValue = window.localStorage.getItem(draftsKey)
    writeDeliverableDraft(HANDLER2, {
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: null,
      baseVersionNumber: 0,
      content: { kind: 'markdown', markdown: '# 其他标签写入的草稿\n\n来自另一页' },
      updatedAt: '2026-12-20T00:00:00.000Z',
    })
    const externalValue = window.localStorage.getItem(draftsKey)
    dispatchStorageEvent(draftsKey, oldValue, externalValue)
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-unsaved')).toBeInTheDocument(),
    )
    expect((await within(panel).findByTestId('deliverable-preview')).textContent).toContain(
      '来自另一页',
    )
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()

    // 进入编辑并写本地草稿后，其他标签再写不同草稿 → 提示且不静默覆盖本地编辑
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    const textarea = within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '# 本地标签正在编辑' } })
    await waitFor(() =>
      expect(
        readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)?.content,
      ).toEqual({ kind: 'markdown', markdown: '# 本地标签正在编辑' }),
    )
    const beforeOther = window.localStorage.getItem(draftsKey)
    writeDeliverableDraft(HANDLER2, {
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: null,
      baseVersionNumber: 0,
      content: { kind: 'markdown', markdown: '# 其他标签再次更新的草稿' },
      updatedAt: '2026-12-20T00:00:01.000Z',
    })
    const afterOther = window.localStorage.getItem(draftsKey)
    dispatchStorageEvent(draftsKey, beforeOther, afterOther)
    const notice = await within(panel).findByTestId('deliverable-external-draft-notice')
    expect(notice.textContent).toMatch(/其他标签/)
    expect((within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value).toBe(
      '# 本地标签正在编辑',
    )
    const loadButton = within(notice).getByRole('button', { name: /加载其他标签页草稿/ })
    fireEvent.click(loadButton)
    await waitFor(() =>
      expect((within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value).toBe(
        '# 其他标签再次更新的草稿',
      ),
    )
    expect(within(panel).queryByTestId('deliverable-external-draft-notice')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('他页结案/转派后的页面状态切换（WB-ACTION-11）', () => {
  it('他页结案后本页按最新状态切只读、移除写入口、不加载草稿编辑；草稿留本地不自动提交', async () => {
    renderMultitabDemo({ path: workspacePath(D.workspaceId), actorId: HANDLER1 })
    await waitForWorkspace(D.recordNo, D.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-preview')
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    fireEvent.change(within(panel).getByLabelText('Markdown 正文'), {
      target: { value: '# 结案前本地草稿\n\n不应继续显示为可编辑' },
    })
    await waitFor(() =>
      expect(readDeliverableDraft(HANDLER1, D.workspaceId, D.deliverableId)).not.toBeNull(),
    )

    const recordsChange = otherTabCloseClue(D.workspaceId)
    dispatchStorageEvent(recordsChange.key, recordsChange.oldValue, recordsChange.newValue)
    const root = screen.getByTestId('workbench-workspace')
    await waitFor(() => expect(root).toHaveAttribute('data-access-mode', 'readonly'))
    expect(await screen.findByText('已结案，对话内容只读')).toBeInTheDocument()
    expect(screen.queryByLabelText('Markdown 正文')).toBeNull()
    expect(within(panel).queryByRole('button', { name: '编辑' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '保存版本' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '新建成果' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '重命名' })).toBeNull()
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()
    const preview = await within(panel).findByTestId('deliverable-preview')
    expect(preview.textContent).not.toContain('结案前本地草稿')
    // 草稿保留在本地，不自动提交或删除
    expect(readDeliverableDraft(HANDLER1, D.workspaceId, D.deliverableId)).not.toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('原承办人页面打开期间被转派：重新读取 404 后切无权空态，不泄露标题；主管仍全见不切换', async () => {
    const { requests } = renderMultitabDemo({
      path: workspacePath(C.workspaceId),
      actorId: HANDLER2,
    })
    await waitForWorkspace(C.recordNo, C.title)
    const workspaceApi = `/api/workbench/workspaces/${C.workspaceId}`
    const beforeReads = requestsTo(requests, workspaceApi, 'GET').length

    const reassign = otherTabReassignClue(C.workspaceId, HANDLER1)
    dispatchStorageEvent(reassign.key, reassign.oldValue, reassign.newValue)
    const noAccess = await screen.findByRole(
      'heading',
      { level: 1, name: '无权访问或记录不存在' },
      { timeout: 5000 },
    )
    await waitFor(() =>
      expect(requestsTo(requests, workspaceApi, 'GET').length).toBeGreaterThan(beforeReads),
    )
    expect(noAccess).toBeInTheDocument()
    expect(document.body.textContent ?? '').not.toContain(C.title)
    expect(screen.queryByRole('textbox')).toBeNull()

    cleanup()
    renderMultitabDemo({
      path: workspacePath(C.workspaceId),
      actorId: SUPERVISOR,
    })
    await waitForWorkspace(C.recordNo, C.title)
    const reassignAgain = otherTabReassignClue(C.workspaceId, HANDLER2)
    dispatchStorageEvent(reassignAgain.key, reassignAgain.oldValue, reassignAgain.newValue)
    await flushAsync()
    await flushAsync()
    expect(
      screen.queryByRole('heading', { level: 1, name: '无权访问或记录不存在' }),
    ).toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: new RegExp(C.title) })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
