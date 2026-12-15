// 确认转案与只读溯源界面集成测试（#212 / WB-ACTION-09、WB-LIST-10/11、WB-ROUTE-08/09、WB-WS-05）：
// 渲染真实 BusinessApp + demo fetch + 真实 RTK Query/History/localStorage/sessionStorage。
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
import {
  readRecordsStore,
  writeRecordsStore,
  type WorkbenchRecordsData,
} from '../src/workbench/records-store.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import { readDeliverableDraft } from '../src/workbench/deliverable-drafts.js'
import {
  readRecentViewedRecord,
  writeWorkbenchListContext,
} from '../src/workbench/list-context.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedRecords,
} from '../src/workbench/seeds.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const SUPERVISOR = WORKBENCH_ACTOR_IDS.supervisor
const HANDLER1 = WORKBENCH_ACTOR_IDS.handler1
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2
const LEAVE_DIALOG = '离开确认'
const CONVERT_DIALOG = '确认转案'
const CONVERT_LOCKED_TEXT = '转案不等于正式立案，不表示立案审批已通过；将在当前工作区创建案件，默认沿用原承办人'
const STATE_CONFLICT_TEXT = '记录状态已变更，请刷新后重试'

const D = {
  clueId: WORKBENCH_CLUE_IDS.d,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.d,
  title: '黄埔区新龙镇违法占用林地建设堆场线索',
  caseNo: 'AJ-2026-0002',
  caseTitle: '黄埔区新龙镇违法占用林地建设堆场',
  workspaceId: WORKBENCH_WORKSPACE_IDS.d,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.d.material,
}
const E = {
  clueId: WORKBENCH_CLUE_IDS.e,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.e,
  clueTitle: '番禺区石碁镇非法采砂案线索',
  caseId: WORKBENCH_CASE_IDS.e,
  caseNo: WORKBENCH_RECORD_NUMBERS.cases.e,
  caseTitle: '番禺区石碁镇非法采砂案',
  workspaceId: WORKBENCH_WORKSPACE_IDS.e,
}
const F2 = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.f2,
  title: '荔湾区东漖街道地块闲置核查线索',
}
const CONCURRENT_CASE_ID = 'c0000000-0000-4000-8000-000000000212'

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

interface RenderOptions {
  path: string
  actorId?: string
  records?: WorkbenchRecordsData
  wrapFetch?: (base: typeof fetch) => typeof fetch
}

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  else window.sessionStorage.removeItem(DEMO_ACTOR_KEY)
  if (options.records) {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeRecordsStore(options.records, { storage: window.localStorage })
  }
  rememberAccessToken('convert-to-case-ui-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'convert-officer',
        displayName: '转案测试用户',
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
  const view = render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
  return { ...view, requests }
}

type RecordedRequest = { url: URL; method: string; body: unknown }

function requestsTo(requests: RecordedRequest[], pathname: string, method?: string) {
  return requests.filter(
    (item) =>
      item.url.pathname === pathname && (method === undefined || item.method === method.toUpperCase()),
  )
}

function workspacePath(workspaceId: string, botId = 'clue-verification'): string {
  return `/workbench/workspaces/${workspaceId}/bots/${botId}`
}

function cluePath(clueId: string): string {
  return `/workbench/clues/${clueId}`
}

async function waitForClueTitle(clueNo: string, title: string) {
  const heading = await screen.findByRole('heading', { level: 1, name: title }, { timeout: 5000 })
  await waitFor(() => expect(document.title).toBe(`${clueNo} ${title} · ${SYSTEM_NAME}`))
  return heading
}

async function waitForWorkspaceTitle(recordNo: string, title: string) {
  const heading = await screen.findByRole('heading', { level: 1, name: new RegExp(title) }, {
    timeout: 5000,
  })
  await waitFor(() =>
    expect(document.title).toBe(`${recordNo} ${title} · 办案工作页 · ${SYSTEM_NAME}`),
  )
  return heading
}

function supervisorOwnRecordD(): WorkbenchRecordsData {
  const records = buildWorkbenchSeedRecords()
  records.clues = records.clues.map((clue) =>
    clue.id === D.clueId
      ? { ...clue, assigneeId: SUPERVISOR, revision: clue.revision + 1 }
      : clue,
  )
  return records
}

async function createMaterialDraft(): Promise<void> {
  const toggle = await screen.findByTestId('workbench-deliverables-toggle')
  fireEvent.click(toggle)
  const panel = await screen.findByTestId('workbench-deliverables')
  await within(panel).findByTestId('deliverable-preview')
  fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
  const textarea = await within(panel).findByLabelText('Markdown 正文')
  fireEvent.change(textarea, { target: { value: '# 转案前未保存草稿' } })
  await waitFor(() =>
    expect(readDeliverableDraft(SUPERVISOR, D.workspaceId, D.deliverableId)).not.toBeNull(),
  )
}

function savedContentSnapshot(workspaceId: string) {
  const read = readWorkspaceData(workspaceId, { storage: window.localStorage })
  expect(read.status).toBe('ok')
  const data = read.data!
  return {
    workspaceId: data.workspace.id,
    originClueId: data.workspace.originClueId,
    conversations: data.conversations,
    messages: data.messages,
    deliverables: data.deliverables,
    versions: data.versions,
  }
}

describe('确认转案入口与权限', () => {
  it('主管在 verifying 工作区看到页头主操作「确认转案」；办案人员与非 verifying 不显示', async () => {
    const supervisorView = renderDemo({ path: workspacePath(D.workspaceId), actorId: SUPERVISOR })
    await waitForWorkspaceTitle(D.clueNo, D.title)
    expect(screen.getByRole('button', { name: '确认转案' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '成果' })).toBeInTheDocument()
    // 加载本身不触发转案（Bot 成果齐备也不自动转案）
    expect(
      requestsTo(supervisorView.requests, `/api/workbench/clues/${D.clueId}/convert-to-case`, 'POST'),
    ).toHaveLength(0)

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    renderDemo({ path: workspacePath(D.workspaceId), actorId: HANDLER1 })
    await waitForWorkspaceTitle(D.clueNo, D.title)
    expect(screen.queryByRole('button', { name: '确认转案' })).toBeNull()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    renderDemo({ path: workspacePath(E.workspaceId), actorId: SUPERVISOR })
    await waitForWorkspaceTitle(E.caseNo, E.caseTitle)
    expect(screen.queryByRole('button', { name: '确认转案' })).toBeNull()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    renderDemo({ path: workspacePath(F2.workspaceId), actorId: SUPERVISOR })
    await waitForWorkspaceTitle(F2.clueNo, F2.title)
    expect(screen.queryByRole('button', { name: '确认转案' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('案件 closed 仅占位：案件行与案件工作区均无结案入口', async () => {
    const listView = renderDemo({ path: '/workbench?view=all', actorId: SUPERVISOR })
    const caseRow = await screen.findByTestId(`workbench-row-${E.caseNo}`, undefined, {
      timeout: 5000,
    })
    expect(within(caseRow).queryByRole('button', { name: /结案/ })).toBeNull()
    expect(within(caseRow).getByRole('button', { name: new RegExp(`转派.*${E.caseNo}`) })).toBeInTheDocument()
    void listView

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    renderDemo({ path: workspacePath(E.workspaceId), actorId: SUPERVISOR })
    await waitForWorkspaceTitle(E.caseNo, E.caseTitle)
    expect(screen.queryByRole('button', { name: /结案/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    expect(await screen.findByRole('menuitem', { name: '转派' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /结案/ })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('确认转案弹窗、幂等成功与状态回流', () => {
  it('二次确认含法定说明、Esc 不提交回焦点；提交 loading 防重，成功提示已转案并切换案件视图，返回工作台该行变案件', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { requests } = renderDemo({
      path: workspacePath(D.workspaceId),
      actorId: SUPERVISOR,
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          url.pathname === `/api/workbench/clues/${D.clueId}/convert-to-case` &&
          methodOf(input, init) === 'POST'
        ) {
          await gate
        }
        return base(input, init)
      },
    })
    await waitForWorkspaceTitle(D.clueNo, D.title)
    const convertTrigger = screen.getByRole('button', { name: '确认转案' })

    // Esc 关闭不提交并回焦点
    convertTrigger.focus()
    fireEvent.click(convertTrigger)
    const firstDialog = await screen.findByRole('dialog', { name: CONVERT_DIALOG })
    expect(firstDialog.textContent).toContain(CONVERT_LOCKED_TEXT)
    expect(within(firstDialog).getByText(/默认沿用原承办人/)).toBeInTheDocument()
    fireEvent.keyDown(firstDialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(
      requestsTo(requests, `/api/workbench/clues/${D.clueId}/convert-to-case`, 'POST'),
    ).toHaveLength(0)
    await waitFor(() => expect(convertTrigger).toHaveFocus())

    // 确认提交：双点只发一次请求、按钮 loading、请求体为 expectedRevision
    fireEvent.click(convertTrigger)
    const dialog = await screen.findByRole('dialog', { name: CONVERT_DIALOG })
    const confirm = within(dialog).getByRole('button', { name: '确认转案' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(
        requestsTo(requests, `/api/workbench/clues/${D.clueId}/convert-to-case`, 'POST'),
      ).toHaveLength(1),
    )
    expect(confirm.className).toContain('ant-btn-loading')
    const posts = requestsTo(requests, `/api/workbench/clues/${D.clueId}/convert-to-case`, 'POST')
    expect(posts[0]?.body).toEqual({ expectedRevision: 3 })
    release()

    expect(await screen.findByText('已转案')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const caseHeading = await waitForWorkspaceTitle(D.caseNo, D.caseTitle)
    expect(caseHeading).toBeInTheDocument()
    expect(window.location.pathname).toBe(workspacePath(D.workspaceId))
    expect(screen.getByText('办理中')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认转案' })).toBeNull()
    expect(
      screen.getByRole('link', { name: `来源线索 ${D.clueNo}` }),
    ).toHaveAttribute('href', cluePath(D.clueId))
    const workspaceReadsAfter = requestsTo(
      requests,
      `/api/workbench/workspaces/${D.workspaceId}`,
      'GET',
    )
    expect(workspaceReadsAfter.length).toBeGreaterThan(0)

    // 返回工作台：同一 workspaceId 的行原位变为「案件 · 办理中」，旧线索行不占行并高亮最近查看案件行
    fireEvent.click(screen.getByTestId('back-to-workbench'))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    const caseRow = await screen.findByTestId(`workbench-row-${D.caseNo}`, undefined, {
      timeout: 5000,
    })
    expect(within(caseRow).getByText('案件', { selector: '.ne-workbench__category-label' })).toBeInTheDocument()
    expect(within(caseRow).getByText('办理中')).toBeInTheDocument()
    expect(caseRow).toHaveAttribute('aria-current', 'true')
    const rowCell = (label: string) =>
      caseRow.querySelector<HTMLElement>(`[data-label="${label}"]`)?.textContent
    expect(rowCell('承办人')).toBe('周敏')
    expect(rowCell('线索来源/违法类型')).toBe('违法占用林地')
    expect(screen.queryByTestId(`workbench-row-${D.clueNo}`)).toBeNull()

    // 从列表案件行进入同一工作区（同一 workspaceId）
    fireEvent.click(caseRow)
    await waitFor(() => expect(window.location.pathname).toBe(workspacePath(D.workspaceId)))
    await waitForWorkspaceTitle(D.caseNo, D.caseTitle)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('提交失败保持弹窗并显示原因；409 无 caseId 提示记录状态已变更并刷新工作区', async () => {
    let failNext = false
    let conflictNext = false
    const { requests } = renderDemo({
      path: workspacePath(D.workspaceId),
      actorId: SUPERVISOR,
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          url.pathname === `/api/workbench/clues/${D.clueId}/convert-to-case` &&
          methodOf(input, init) === 'POST'
        ) {
          if (failNext) {
            failNext = false
            return json({ statusCode: 400, error: 'Bad Request', message: '转案校验失败' }, 400)
          }
          if (conflictNext) {
            conflictNext = false
            return json(
              {
                statusCode: 409,
                error: 'Conflict',
                code: 'STATE_CONFLICT',
                message: '状态已变更',
                revision: 4,
                status: 'verifying',
              },
              409,
            )
          }
        }
        return base(input, init)
      },
    })
    await waitForWorkspaceTitle(D.clueNo, D.title)
    const workspacePathname = `/api/workbench/workspaces/${D.workspaceId}`
    const workspaceReadsBefore = requestsTo(requests, workspacePathname, 'GET').length

    fireEvent.click(screen.getByRole('button', { name: '确认转案' }))
    const dialog = await screen.findByRole('dialog', { name: CONVERT_DIALOG })
    failNext = true
    fireEvent.click(within(dialog).getByRole('button', { name: '确认转案' }))
    expect(await within(dialog).findByText('转案校验失败')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: CONVERT_DIALOG })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '确认转案' })).not.toHaveClass(
      'ant-btn-loading',
    )

    conflictNext = true
    fireEvent.click(within(dialog).getByRole('button', { name: '确认转案' }))
    expect(await screen.findByText(STATE_CONFLICT_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, workspacePathname, 'GET').length).toBeGreaterThan(
        workspaceReadsBefore,
      ),
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('过期 revision 且记录已转案：409 带 caseId，提示已转案并经案件端点解析 workspaceId 切换案件视图', async () => {
    const { requests } = renderDemo({
      path: workspacePath(D.workspaceId),
      actorId: SUPERVISOR,
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          url.pathname === `/api/workbench/clues/${D.clueId}/convert-to-case` &&
          methodOf(input, init) === 'POST'
        ) {
          // 模拟其他标签页先追加一次变更再完成转案：revision 从 3 跳到 5 且已转案。
          const now = '2026-12-02T00:00:00.000Z'
          const records = readRecordsStore({ storage: window.localStorage, now }).data
          const updatedClue = {
            ...records.clues.find((clue) => clue.id === D.clueId)!,
            status: 'converted' as const,
            caseId: CONCURRENT_CASE_ID,
            revision: 5,
            updatedAt: now,
          }
          const caseRecord = {
            id: CONCURRENT_CASE_ID,
            caseNo: 'AJ-2026-0002',
            title: '并发转案后的案件',
            sourceClueId: D.clueId,
            sourceClueNo: D.clueNo,
            workspaceId: D.workspaceId,
            status: 'in_progress' as const,
            assigneeId: HANDLER1,
            convertedAt: now,
            convertedBy: SUPERVISOR,
            createdAt: now,
            updatedAt: now,
            revision: 1,
          }
          writeRecordsStore(
            {
              ...records,
              clues: records.clues.map((clue) =>
                clue.id === D.clueId ? updatedClue : clue,
              ),
              cases: [...records.cases, caseRecord],
            },
            { storage: window.localStorage, now },
          )
          const workspace = readWorkspaceData(D.workspaceId, {
            storage: window.localStorage,
            now,
          }).data!
          writeWorkspaceData(
            D.workspaceId,
            {
              ...workspace,
              workspace: {
                ...workspace.workspace,
                caseId: CONCURRENT_CASE_ID,
                revision: workspace.workspace.revision + 1,
                updatedAt: now,
              },
            },
            { storage: window.localStorage, now },
          )
        }
        return base(input, init)
      },
    })
    await waitForWorkspaceTitle(D.clueNo, D.title)
    fireEvent.click(screen.getByRole('button', { name: '确认转案' }))
    const dialog = await screen.findByRole('dialog', { name: CONVERT_DIALOG })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认转案' }))

    expect(await screen.findByText('已转案')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(
        requestsTo(requests, `/api/workbench/cases/${CONCURRENT_CASE_ID}`, 'GET').length,
      ).toBeGreaterThan(0),
    )
    const caseHeading = await waitForWorkspaceTitle('AJ-2026-0002', '并发转案后的案件')
    expect(caseHeading).toBeInTheDocument()
    expect(window.location.pathname).toBe(workspacePath(D.workspaceId))
    expect(screen.getByTestId('workbench-workspace')).toHaveAttribute(
      'data-access-mode',
      'readonly',
    )
    expect(screen.getByText('已转案')).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: `来源线索 ${D.clueNo}` }),
    ).toHaveAttribute('href', cluePath(D.clueId))
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('确认转案与未保存成果草稿离开确认', () => {
  it('存在未保存草稿时先走三选一离开确认：Esc 取消不提交；保留草稿后转案；放弃草稿后转案且已保存成果沿用', async () => {
    const records = supervisorOwnRecordD()
    const { requests } = renderDemo({
      path: workspacePath(D.workspaceId),
      actorId: SUPERVISOR,
      records,
    })
    await waitForWorkspaceTitle(D.clueNo, D.title)
    await createMaterialDraft()
    const snapshotBefore = savedContentSnapshot(D.workspaceId)

    const convertTrigger = screen.getByRole('button', { name: '确认转案' })
    convertTrigger.focus()
    fireEvent.click(convertTrigger)
    let leaveDialog = await screen.findByRole('dialog', { name: LEAVE_DIALOG })
    expect(within(leaveDialog).getByRole('button', { name: '保留草稿并离开' })).toBeInTheDocument()
    expect(within(leaveDialog).getByRole('button', { name: '放弃草稿并离开' })).toBeInTheDocument()
    expect(within(leaveDialog).getByRole('button', { name: '取消' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: CONVERT_DIALOG })).toBeNull()
    fireEvent.keyDown(leaveDialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: LEAVE_DIALOG })).toBeNull(),
    )
    expect(screen.queryByRole('dialog', { name: CONVERT_DIALOG })).toBeNull()
    expect(
      requestsTo(requests, `/api/workbench/clues/${D.clueId}/convert-to-case`, 'POST'),
    ).toHaveLength(0)
    expect(readDeliverableDraft(SUPERVISOR, D.workspaceId, D.deliverableId)).not.toBeNull()
    await waitFor(() => expect(convertTrigger).toHaveFocus())

    // 保留草稿并离开：进入转案确认；取消转案后仍保留草稿且不提交
    fireEvent.click(convertTrigger)
    leaveDialog = await screen.findByRole('dialog', { name: LEAVE_DIALOG })
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '保留草稿并离开' }))
    const convertDialog = await screen.findByRole('dialog', { name: CONVERT_DIALOG })
    expect(readDeliverableDraft(SUPERVISOR, D.workspaceId, D.deliverableId)).not.toBeNull()
    fireEvent.keyDown(convertDialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(
      requestsTo(requests, `/api/workbench/clues/${D.clueId}/convert-to-case`, 'POST'),
    ).toHaveLength(0)
    expect(readDeliverableDraft(SUPERVISOR, D.workspaceId, D.deliverableId)).not.toBeNull()

    // 放弃草稿并离开：草稿清除后确认转案，已保存成果/版本/对话原样沿用
    fireEvent.click(convertTrigger)
    leaveDialog = await screen.findByRole('dialog', { name: LEAVE_DIALOG })
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '放弃草稿并离开' }))
    const convertDialog2 = await screen.findByRole('dialog', { name: CONVERT_DIALOG })
    await waitFor(() =>
      expect(readDeliverableDraft(SUPERVISOR, D.workspaceId, D.deliverableId)).toBeNull(),
    )
    fireEvent.click(within(convertDialog2).getByRole('button', { name: '确认转案' }))
    expect(await screen.findByText('已转案')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitForWorkspaceTitle(D.caseNo, D.caseTitle)
    const posts = requestsTo(
      requests,
      `/api/workbench/clues/${D.clueId}/convert-to-case`,
      'POST',
    )
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({ expectedRevision: 4 })
    expect(readDeliverableDraft(SUPERVISOR, D.workspaceId, D.deliverableId)).toBeNull()
    expect(savedContentSnapshot(D.workspaceId)).toEqual(snapshotBefore)
    const workspaceAfter = readWorkspaceData(D.workspaceId, {
      storage: window.localStorage,
    }).data!
    expect(workspaceAfter.workspace.caseId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(workspaceAfter.workspace.id).toBe(D.workspaceId)
    expect(workspaceAfter.workspace.originClueId).toBe(D.clueId)
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('converted 线索溯源与案件办理入口 accessMode', () => {
  it('已转案线索溯源恒只读、刷新不改写地址；查看案件进入工作区后当前承办人可编辑；主管只读', async () => {
    renderDemo({ path: cluePath(E.clueId), actorId: HANDLER2 })
    const heading = await waitForClueTitle(E.clueNo, E.clueTitle)
    await waitFor(() => expect(heading).toHaveFocus())
    expect(window.location.pathname).toBe(cluePath(E.clueId))
    expect(screen.getByText('已转案')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '输入消息' })).toBeNull()
    expect(screen.queryByTestId('workbench-deliverables-toggle')).toBeNull()
    expect(screen.queryByRole('button', { name: '确认转案' })).toBeNull()
    expect(screen.getByRole('button', { name: '查看案件' })).toBeInTheDocument()

    // 刷新（重新装配同一地址、保留本地存储）：仍停留在只读溯源地址，不重定向到工作区
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', cluePath(E.clueId))
    const refreshed = renderDemo({ path: cluePath(E.clueId), actorId: HANDLER2 })
    await waitForClueTitle(E.clueNo, E.clueTitle)
    expect(window.location.pathname).toBe(cluePath(E.clueId))

    // 查看案件：经案件端点解析 workspaceId 进入同一工作区；当前承办人按案件入口 editable
    fireEvent.click(screen.getByRole('button', { name: '查看案件' }))
    await waitFor(() =>
      expect(
        requestsTo(refreshed.requests, `/api/workbench/cases/${E.caseId}`, 'GET').length,
      ).toBeGreaterThan(0),
    )
    await waitFor(() => expect(window.location.pathname).toBe(workspacePath(E.workspaceId)))
    await waitForWorkspaceTitle(E.caseNo, E.caseTitle)
    expect(screen.getByTestId('workbench-workspace')).toHaveAttribute(
      'data-access-mode',
      'editable',
    )
    expect(screen.getByRole('textbox', { name: '输入消息' })).toBeInTheDocument()
    expect(screen.queryByText('仅当前承办人可对话，当前为只读模式')).toBeNull()
    fireEvent.click(screen.getByTestId('workbench-deliverables-toggle'))
    const panel = await screen.findByTestId('workbench-deliverables')
    await within(panel).findByTestId('deliverable-preview')
    expect(within(panel).getByRole('button', { name: '编辑' })).toBeInTheDocument()

    // 主管可见只读溯源；从案件进入同一工作区按 readonly 处理
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', cluePath(E.clueId))
    const supervisorView = renderDemo({ path: cluePath(E.clueId), actorId: SUPERVISOR })
    await waitForClueTitle(E.clueNo, E.clueTitle)
    expect(screen.getByRole('button', { name: '查看案件' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '查看案件' }))
    await waitFor(() =>
      expect(
        requestsTo(supervisorView.requests, `/api/workbench/cases/${E.caseId}`, 'GET').length,
      ).toBeGreaterThan(0),
    )
    await waitForWorkspaceTitle(E.caseNo, E.caseTitle)
    expect(screen.getByTestId('workbench-workspace')).toHaveAttribute(
      'data-access-mode',
      'readonly',
    )
    expect(screen.getByText('仅当前承办人可对话，当前为只读模式')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('已转案溯源返回工作台：不高亮已转案线索；对应案件仍在当前结果页时高亮案件行，否则不高亮', async () => {
    writeWorkbenchListContext(SUPERVISOR, '/workbench?view=all')
    renderDemo({ path: cluePath(E.clueId), actorId: SUPERVISOR })
    await waitForClueTitle(E.clueNo, E.clueTitle)
    await waitFor(() =>
      expect(readRecentViewedRecord(SUPERVISOR)).toMatchObject({
        recordType: 'clue',
        id: E.clueId,
        workspaceId: E.workspaceId,
      }),
    )
    fireEvent.click(screen.getByTestId('back-to-workbench'))
    await waitFor(() =>
      expect(window.location.pathname + window.location.search).toBe('/workbench?view=all'),
    )
    const caseRow = await screen.findByTestId(`workbench-row-${E.caseNo}`, undefined, {
      timeout: 5000,
    })
    expect(caseRow).toHaveAttribute('aria-current', 'true')
    expect(screen.queryByTestId(`workbench-row-${E.clueNo}`)).toBeNull()
    expect(document.querySelectorAll('.ne-workbench__row[aria-current="true"]')).toHaveLength(1)

    // 当前结果页不含对应案件（已结案视图）：不高亮任何行
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    writeWorkbenchListContext(SUPERVISOR, '/workbench?view=closed')
    renderDemo({ path: cluePath(E.clueId), actorId: SUPERVISOR })
    await waitForClueTitle(E.clueNo, E.clueTitle)
    fireEvent.click(screen.getByTestId('back-to-workbench'))
    await waitFor(() =>
      expect(window.location.pathname + window.location.search).toBe('/workbench?view=closed'),
    )
    await screen.findByTestId('workbench-row-XS-2026-0007', undefined, { timeout: 5000 })
    expect(screen.queryByTestId(`workbench-row-${E.caseNo}`)).toBeNull()
    expect(document.querySelectorAll('.ne-workbench__row[aria-current="true"]')).toHaveLength(0)
  }, SLOW_QEMU_TIMEOUT_MS)
})
