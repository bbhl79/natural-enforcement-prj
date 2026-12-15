// 线索结案工作区集成测试（#211 / WB-ACTION-07/11、WB-WS-04/05、WB-DELIV-06）：
// - 主管在 verifying 工作区「更多」可结案（不占页头主操作）；确认文案为工作区类；
// - 结案后工作区/对话/成果全部只读，隐藏输入/发送/停止/重试/建议提问、编辑/保存/恢复/删除/新建、督办/转派/转案；
// - 结案时承办人保留只读访问；被转派走的原承办人仍 404；
// - 存在未保存成果草稿先走 #209 三选一离开确认（保留/放弃/取消，Esc 取消）；只读不加载遗留草稿；
// - 案件工作区与已转案线索无案件结案入口；术语统一「结案」。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { writeRecordsStore, type WorkbenchRecordsData } from '../src/workbench/records-store.js'
import {
  readDeliverableDraft,
  writeDeliverableDraft,
} from '../src/workbench/deliverable-drafts.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_SEED_ACTORS,
  WORKBENCH_VERSION_IDS,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedRecords,
} from '../src/workbench/seeds.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const CLOSE_SUCCESS_TEXT = '线索已结案'
const STATE_CONFLICT_TEXT = '记录状态已变更，请刷新后重试'
const WORKSPACE_CONFIRM_TEXT = '结案后工作区、对话与成果转为只读，不可再督办、转派或转案'
const NO_WORKSPACE_CONFIRM_TEXT = '结案后详情只读，不可再分派、转派或督办'
const LEAVE_DIALOG_NAME = '离开确认'
const ACTION_KEEP = '保留草稿并离开'
const ACTION_DISCARD = '放弃草稿并离开'

const D = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.d,
  clueId: WORKBENCH_CLUE_IDS.d,
  title: '黄埔区新龙镇违法占用林地建设堆场线索',
  recordNo: 'XS-2026-0004',
  deliverableId: WORKBENCH_DELIVERABLE_IDS.d.material,
  versionId: WORKBENCH_VERSION_IDS.d.materialV3,
}
const F2 = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
  clueId: WORKBENCH_CLUE_IDS.f2,
  title: '荔湾区东漖街道地块闲置核查线索',
  recordNo: 'XS-2026-0007',
  deliverableId: WORKBENCH_DELIVERABLE_IDS.f2.material,
  versionId: WORKBENCH_VERSION_IDS.f2.materialV1,
}
const C = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  clueId: WORKBENCH_CLUE_IDS.c,
  title: '白云区太和镇疑似非法开采砂石线索',
  recordNo: 'XS-2026-0003',
}
const E = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.e,
  clueId: WORKBENCH_CLUE_IDS.e,
  caseTitle: '番禺区石碁镇非法采砂案',
  caseNo: 'AJ-2026-0001',
  clueTitle: '番禺区石碁镇非法采砂案线索',
}

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  document.title = SYSTEM_NAME
  vi.restoreAllMocks()
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RenderOptions {
  path: string
  actorId?: string
  records?: WorkbenchRecordsData
  wrapFetch?: (base: typeof fetch) => typeof fetch
}

function methodOf(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase()
  if (typeof Request !== 'undefined' && input instanceof Request) return input.method.toUpperCase()
  return 'GET'
}

async function bodyOf(input: RequestInfo | URL, init?: RequestInit): Promise<unknown> {
  let raw: unknown = init?.body
  if (raw === undefined && typeof Request !== 'undefined' && input instanceof Request) {
    const method = input.method.toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      try {
        raw = await input.clone().text()
      } catch {
        raw = undefined
      }
    }
  }
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw) as unknown
    } catch {
      return raw
    }
  }
  return raw
}

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  if (options.records) {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeRecordsStore(options.records, { storage: window.localStorage })
  }
  rememberAccessToken('clue-close-workspace-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'close-ws-officer',
        displayName: '工作区结案测试用户',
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
  const fetchImplBase = options.wrapFetch ? options.wrapFetch(baseDemo) : baseDemo
  const requests: Array<{ url: URL; method: string; body: unknown }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    )
    const method = methodOf(input, init)
    const body = await bodyOf(input, init)
    requests.push({ url, method, body })
    return fetchImplBase(input, init)
  }
  const store = createAppStore()
  const view = render(
    <WebProviders store={store}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
  return { ...view, store, requests }
}

function requestsTo(
  requests: Array<{ url: URL; method: string; body: unknown }>,
  pathname: string,
  method?: string,
) {
  return requests.filter(
    (item) =>
      item.url.pathname === pathname &&
      (method === undefined || item.method === method.toUpperCase()),
  )
}

function workspacePath(workspaceId: string, botId = 'clue-verification'): string {
  return `/workbench/workspaces/${workspaceId}/bots/${botId}`
}

function cluePath(clueId: string): string {
  return `/workbench/clues/${clueId}`
}

async function waitForWorkspaceTitle(title: string): Promise<HTMLElement> {
  const heading = await screen.findByRole(
    'heading',
    { level: 1, name: new RegExp(title) },
    { timeout: 5000 },
  )
  return heading
}

function pickRadio(dialog: HTMLElement, name: string): void {
  fireEvent.click(within(dialog).getByRole('radio', { name }))
}

function modifiedDForSupervisor(): WorkbenchRecordsData {
  const records = buildWorkbenchSeedRecords()
  records.clues = records.clues.map((clue) =>
    clue.id === D.clueId
      ? {
          ...clue,
          assigneeId: WORKBENCH_ACTOR_IDS.supervisor,
          revision: clue.revision + 1,
        }
      : clue,
  )
  return records
}

async function openMaterialDraft(value: string): Promise<void> {
  const toggle = await screen.findByTestId('workbench-deliverables-toggle')
  fireEvent.click(toggle)
  const panel = await screen.findByTestId('workbench-deliverables')
  await within(panel).findByTestId('deliverable-preview')
  fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
  const textarea = within(panel).getByLabelText('Markdown 正文')
  fireEvent.change(textarea, { target: { value } })
  await waitFor(() => {
    expect(
      readDeliverableDraft(WORKBENCH_ACTOR_IDS.supervisor, D.workspaceId, D.deliverableId),
    ).not.toBeNull()
  })
}

async function openCloseFromMore(dialogRoot: HTMLElement = document.body): Promise<HTMLElement> {
  const moreButton = await within(dialogRoot).findByRole('button', { name: '更多' })
  fireEvent.click(moreButton)
  const item = await screen.findByRole('menuitem', { name: '结案' })
  fireEvent.click(item)
  return screen.findByRole('dialog', { name: '线索结案' })
}

describe('主管在 verifying 工作区结案与只读闭环', () => {
  it('页头主操作无结案；「更多」结案确认文案按工作区类；提交后工作区/对话/成果只读且承办人保留只读访问', async () => {
    const { requests } = renderDemo({
      path: workspacePath(D.workspaceId),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await waitForWorkspaceTitle(D.title)
    expect(screen.getByRole('button', { name: '成果' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '结案' })).toBeNull()
    expect(screen.queryByRole('button', { name: '转派' })).toBeNull()
    expect(screen.queryByRole('button', { name: '督办' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    expect(await screen.findByRole('menuitem', { name: '转派' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: '督办' })).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('menuitem', { name: '结案' }))
    const dialog = await screen.findByRole('dialog', { name: '线索结案' })
    await waitFor(() => expect(within(dialog).getByText(WORKSPACE_CONFIRM_TEXT)).toBeVisible())
    expect(within(dialog).queryByText(NO_WORKSPACE_CONFIRM_TEXT)).toBeNull()
    expect(within(dialog).getByText(new RegExp(D.recordNo))).toBeInTheDocument()

    pickRadio(dialog, '重复线索')
    pickRadio(dialog, '并入其他线索或案件')
    fireEvent.change(await within(dialog).findByLabelText('目标编号或说明'), {
      target: { value: '  并入 XS-2026-0003 线索  ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(requests, `/api/workbench/clues/${D.clueId}/close`, 'POST')
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      reason: { kind: 'duplicate', note: null },
      disposition: { kind: 'merged', detail: '并入 XS-2026-0003 线索' },
      expectedRevision: 3,
    })

    const root = screen.getByTestId('workbench-workspace')
    await waitFor(() => expect(root).toHaveAttribute('data-access-mode', 'readonly'))
    expect(await screen.findByText('已结案，对话内容只读')).toBeInTheDocument()
    expect(within(root).getByText('结案')).toBeInTheDocument()
    for (const name of ['更多', '结案', '转派', '督办', '确认转案', '受理', '分派', '重开']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.queryByRole('menuitem', { name: '结案' })).toBeNull()
    expect(screen.queryByRole('textbox', { name: '输入消息' })).toBeNull()
    for (const name of ['发送', '停止', '重试']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.queryByRole('region', { name: '建议提问' })).toBeNull()

    fireEvent.click(screen.getByTestId('workbench-deliverables-toggle'))
    const panel = await screen.findByTestId('workbench-deliverables')
    await within(panel).findByTestId('deliverable-preview')
    for (const name of ['编辑', '保存版本', '重命名', '删除成果', '新建成果']) {
      expect(within(panel).queryByRole('button', { name })).toBeNull()
    }
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()
    const bodyText = document.body.textContent ?? ''
    expect(bodyText).not.toContain('已关闭')
    expect(bodyText).not.toContain('办结')
    expect(bodyText).not.toContain('重开')

    // 结案时承办人（周敏）保留只读访问
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({
      path: workspacePath(D.workspaceId),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await waitForWorkspaceTitle(D.title)
    await waitFor(() =>
      expect(screen.getByTestId('workbench-workspace')).toHaveAttribute(
        'data-access-mode',
        'readonly',
      ),
    )
    expect(await screen.findByText('已结案，对话内容只读')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '输入消息' })).toBeNull()
    expect(screen.queryByRole('button', { name: '更多' })).toBeNull()
    expect(screen.queryByRole('button', { name: '结案' })).toBeNull()
    expect(screen.queryByText('结案后详情只读，不可再分派、转派或督办')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('存在未保存成果草稿时先走三选一离开确认：Esc/取消不丢草稿；放弃清除草稿后继续；保留草稿结案后只读不加载', async () => {
    renderDemo({
      path: workspacePath(D.workspaceId),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
      records: modifiedDForSupervisor(),
    })
    await waitForWorkspaceTitle(D.title)
    expect(screen.getByTestId('workbench-workspace')).toHaveAttribute('data-access-mode', 'editable')
    await openMaterialDraft('# 结案前未保存草稿')
    const draftKey = [WORKBENCH_ACTOR_IDS.supervisor, D.workspaceId, D.deliverableId] as const
    expect(readDeliverableDraft(...draftKey)).not.toBeNull()

    // 点击结案先弹离开确认，而不是结案表单
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '结案' }))
    let leaveDialog = await screen.findByRole('dialog', { name: LEAVE_DIALOG_NAME })
    expect(screen.queryByRole('dialog', { name: '线索结案' })).toBeNull()
    expect(within(leaveDialog).getByRole('button', { name: ACTION_KEEP })).toBeInTheDocument()
    expect(within(leaveDialog).getByRole('button', { name: ACTION_DISCARD })).toBeInTheDocument()
    expect(within(leaveDialog).getByRole('button', { name: '取消' })).toBeInTheDocument()

    // Esc 等同取消：不打开结案表单、不删草稿、仍可编辑
    fireEvent.keyDown(leaveDialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: LEAVE_DIALOG_NAME })).toBeNull(),
    )
    expect(screen.queryByRole('dialog', { name: '线索结案' })).toBeNull()
    expect(window.location.pathname).toBe(workspacePath(D.workspaceId))
    expect(readDeliverableDraft(...draftKey)).not.toBeNull()
    expect(screen.getByTestId('workbench-workspace')).toHaveAttribute('data-access-mode', 'editable')

    // 「放弃草稿并离开」：清草稿后进入结案表单；取消结案表单仍停留可编辑工作区
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '结案' }))
    leaveDialog = await screen.findByRole('dialog', { name: LEAVE_DIALOG_NAME })
    fireEvent.click(within(leaveDialog).getByRole('button', { name: ACTION_DISCARD }))
    let closeDialog = await screen.findByRole('dialog', { name: '线索结案' })
    await waitFor(() => expect(readDeliverableDraft(...draftKey)).toBeNull())
    fireEvent.click(within(closeDialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.getByTestId('workbench-workspace')).toHaveAttribute('data-access-mode', 'editable')

    // 再次产生草稿：保留草稿并离开 → 结案表单 → 提交成功；草稿保留在本地但只读不加载
    const panelAfterCancel = screen.getByTestId('workbench-deliverables')
    const editButton = within(panelAfterCancel).queryByRole('button', { name: '编辑' })
    if (editButton) fireEvent.click(editButton)
    const textareaAfterCancel = await within(panelAfterCancel).findByLabelText('Markdown 正文')
    fireEvent.change(textareaAfterCancel, { target: { value: '# 保留的结案前草稿' } })
    await waitFor(() => expect(readDeliverableDraft(...draftKey)).not.toBeNull())

    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '结案' }))
    leaveDialog = await screen.findByRole('dialog', { name: LEAVE_DIALOG_NAME })
    fireEvent.click(within(leaveDialog).getByRole('button', { name: ACTION_KEEP }))
    closeDialog = await screen.findByRole('dialog', { name: '线索结案' })
    expect(readDeliverableDraft(...draftKey)).not.toBeNull()
    pickRadio(closeDialog, '无效或不属实')
    pickRadio(closeDialog, '存档备查')
    fireEvent.click(within(closeDialog).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByTestId('workbench-workspace')).toHaveAttribute(
        'data-access-mode',
        'readonly',
      ),
    )
    expect(await screen.findByText('已结案，对话内容只读')).toBeInTheDocument()
    expect(readDeliverableDraft(...draftKey)).not.toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Markdown 正文' })).toBeNull()
    const panelReadonly = screen.getByTestId('workbench-deliverables')
    await within(panelReadonly).findByTestId('deliverable-preview')
    expect(within(panelReadonly).queryByTestId('deliverable-unsaved')).toBeNull()
    expect(within(panelReadonly).queryByRole('button', { name: '编辑' })).toBeNull()
    expect(within(panelReadonly).queryByRole('button', { name: '保存版本' })).toBeNull()
    expect(within(panelReadonly).queryByRole('button', { name: '新建成果' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('有工作区的已结案线索（种子 F2）承办人只读访问：遗留草稿不加载编辑且不删除', async () => {
    // 先经真实初始化写入种子工作区
    renderDemo({ path: workspacePath(F2.workspaceId), actorId: WORKBENCH_ACTOR_IDS.supervisor })
    await waitForWorkspaceTitle(F2.title)
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    writeDeliverableDraft(WORKBENCH_ACTOR_IDS.handler1, {
      workspaceId: F2.workspaceId,
      deliverableId: F2.deliverableId,
      baseVersionId: F2.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: '已结案遗留草稿不应加载' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })

    renderDemo({ path: workspacePath(F2.workspaceId), actorId: WORKBENCH_ACTOR_IDS.handler1 })
    await waitForWorkspaceTitle(F2.title)
    const root = screen.getByTestId('workbench-workspace')
    await waitFor(() => expect(root).toHaveAttribute('data-access-mode', 'readonly'))
    expect(await screen.findByText('已结案，对话内容只读')).toBeInTheDocument()
    expect(within(root).getByText('结案')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '输入消息' })).toBeNull()
    expect(screen.queryByRole('button', { name: '更多' })).toBeNull()
    expect(screen.queryByRole('button', { name: '结案' })).toBeNull()
    expect(screen.queryByRole('region', { name: '建议提问' })).toBeNull()
    expect(screen.queryByText('这条线索需要重点核查哪些要点？')).toBeNull()

    fireEvent.click(screen.getByTestId('workbench-deliverables-toggle'))
    const panel = await screen.findByTestId('workbench-deliverables')
    await within(panel).findByTestId('deliverable-preview')
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()
    expect(within(panel).queryByRole('button', { name: '编辑' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '保存版本' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '重命名' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '新建成果' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '删除成果' })).toBeNull()
    expect(
      (panel.textContent ?? '').includes('已结案遗留草稿不应加载'),
    ).toBe(false)
    expect(
      readDeliverableDraft(WORKBENCH_ACTOR_IDS.handler1, F2.workspaceId, F2.deliverableId),
    ).toMatchObject({ content: { kind: 'markdown', markdown: '已结案遗留草稿不应加载' } })
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('案件与转派边界', () => {
  it('案件工作区「更多」无结案项、页头无结案；已转案线索详情无结案入口', async () => {
    renderDemo({
      path: workspacePath(E.workspaceId),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await waitForWorkspaceTitle(E.caseTitle)
    expect(screen.queryByRole('button', { name: '结案' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    expect(await screen.findByRole('menuitem', { name: '转派' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: '督办' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: '结案' })).toBeNull()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: cluePath(E.clueId), actorId: WORKBENCH_ACTOR_IDS.supervisor })
    await screen.findByRole('heading', { level: 1, name: E.clueTitle }, { timeout: 5000 })
    await waitFor(() => expect(screen.getByText('已转案')).toBeInTheDocument())
    expect(screen.queryByRole('button', { name: /结案|重开|确认转案/ })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('转派后结案：被转派走的原承办人访问线索与工作区均显示无权空态，新承办人只读', async () => {
    renderDemo({ path: '/workbench?view=all' })
    await screen.findByTestId('workbench-row-XS-2026-0003', undefined, { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: /转派.*XS-2026-0003/ }))
    const reassignDialog = await screen.findByRole('dialog', { name: '转派线索' })
    await within(reassignDialog).findByRole('radio', { name: /周敏/ })
    fireEvent.click(within(reassignDialog).getByRole('radio', { name: /周敏/ }))
    fireEvent.click(within(reassignDialog).getByRole('button', { name: '确认转派' }))
    expect(await screen.findByText('已转派给 周敏')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    fireEvent.click(await screen.findByRole('button', { name: /结案.*XS-2026-0003/ }))
    const closeDialog = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(closeDialog, '无效或不属实')
    pickRadio(closeDialog, '存档备查')
    fireEvent.click(within(closeDialog).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({
      path: workspacePath(C.workspaceId),
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    const noAccess = await screen.findByRole(
      'heading',
      { level: 1, name: '无权访问或记录不存在' },
      { timeout: 5000 },
    )
    await waitFor(() => expect(noAccess).toHaveFocus())
    expect(document.body.textContent ?? '').not.toContain(C.title)
    expect(screen.queryByRole('textbox')).toBeNull()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: cluePath(C.clueId), actorId: WORKBENCH_ACTOR_IDS.handler2 })
    await screen.findByRole(
      'heading',
      { level: 1, name: '无权访问或记录不存在' },
      { timeout: 5000 },
    )
    expect(document.body.textContent ?? '').not.toContain(C.title)

    // 新承办人（周敏）保留只读访问
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({
      path: workspacePath(C.workspaceId),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await waitForWorkspaceTitle(C.title)
    await waitFor(() =>
      expect(screen.getByTestId('workbench-workspace')).toHaveAttribute(
        'data-access-mode',
        'readonly',
      ),
    )
    expect(await screen.findByText('已结案，对话内容只读')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('工作区结案 409 状态冲突：提示「记录状态已变更，请刷新后重试」、关闭弹窗并刷新工作区', async () => {
    let conflictNext = false
    const { requests } = renderDemo({
      path: workspacePath(D.workspaceId),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          conflictNext &&
          url.pathname === `/api/workbench/clues/${D.clueId}/close` &&
          methodOf(input, init) === 'POST'
        ) {
          conflictNext = false
          return json(
            {
              statusCode: 409,
              error: 'Conflict',
              code: 'STATE_CONFLICT',
              message: '状态已变更',
              revision: 4,
              status: 'closed',
            },
            409,
          )
        }
        return base(input, init)
      },
    })
    await waitForWorkspaceTitle(D.title)
    const workspaceApi = `/api/workbench/workspaces/${D.workspaceId}`
    const readsBefore = requestsTo(requests, workspaceApi, 'GET').length
    const closeDialog = await openCloseFromMore()
    pickRadio(closeDialog, '无效或不属实')
    pickRadio(closeDialog, '无后续去向')
    conflictNext = true
    fireEvent.click(within(closeDialog).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(STATE_CONFLICT_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, workspaceApi, 'GET').length).toBeGreaterThan(readsBefore),
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  // 引用确保种子演职目录与编号常量保持稳定（不写魔法字符串）
  expect(WORKBENCH_SEED_ACTORS.supervisor.id).toBe(WORKBENCH_ACTOR_IDS.supervisor)
})
