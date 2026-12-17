// 转派与督办界面集成测试（#210 / WB-LIST-06/08、WB-ACTION-02/05/06/11、WB-WS-09）：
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
import { writeRecordsStore } from '../src/workbench/records-store.js'
import {
  readConversationDraft,
  writeConversationDraft,
} from '../src/workbench/conversation-drafts.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedRecords,
} from '../src/workbench/seeds.js'
import type { WorkbenchRecordsData } from '../src/workbench/records-store.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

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
  path?: string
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

function renderDemo(options: RenderOptions = {}) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  else window.sessionStorage.removeItem(DEMO_ACTOR_KEY)
  if (options.records) {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeRecordsStore(options.records, { storage: window.localStorage })
  }
  rememberAccessToken('reassign-supervision-token')
  window.history.replaceState(null, '', options.path ?? '/workbench')
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'reassign-officer',
        displayName: '转派督办测试用户',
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

function findByRow(recordNo: string) {
  return screen.findByTestId(`workbench-row-${recordNo}`, undefined, { timeout: 5000 })
}

function cellOf(row: HTMLElement, label: string): HTMLElement {
  const element = row.querySelector<HTMLElement>(`[data-label="${label}"]`)
  if (!element) throw new Error(`missing cell ${label}`)
  return element
}

describe('列表行内转派/督办入口（仅主管按状态与权限出现）', () => {
  it('主管列表：未分派仅分派；已分派/核查中/办理中出现转派与督办；已结案无状态变更按钮', async () => {
    renderDemo({ path: '/workbench?view=all' })
    await findByRow('XS-2026-0001')

    const rowA = screen.getByTestId('workbench-row-XS-2026-0001')
    expect(within(rowA).getByRole('button', { name: /分派.*XS-2026-0001/ })).toBeInTheDocument()
    expect(within(rowA).queryByRole('button', { name: /转派/ })).toBeNull()
    expect(within(rowA).queryByRole('button', { name: /督办/ })).toBeNull()

    for (const recordNo of ['XS-2026-0002', 'XS-2026-0003', 'XS-2026-0004']) {
      const row = screen.getByTestId(`workbench-row-${recordNo}`)
      expect(within(row).getByRole('button', { name: new RegExp(`转派.*${recordNo}`) })).toBeInTheDocument()
      expect(within(row).getByRole('button', { name: new RegExp(`督办.*${recordNo}`) })).toBeInTheDocument()
      expect(within(row).queryByRole('button', { name: /分派/ })).toBeNull()
    }
    const rowCase = screen.getByTestId('workbench-row-AJ-2026-0001')
    expect(within(rowCase).getByRole('button', { name: /转派.*AJ-2026-0001/ })).toBeInTheDocument()
    expect(within(rowCase).getByRole('button', { name: /督办.*AJ-2026-0001/ })).toBeInTheDocument()

    for (const closedNo of ['XS-2026-0006', 'XS-2026-0007']) {
      const row = screen.getByTestId(`workbench-row-${closedNo}`)
      expect(within(row).queryByRole('button', { name: /分派|转派|督办|结案/ })).toBeNull()
      expect(within(row).getByRole('button', { name: new RegExp(`查看.*${closedNo}`) })).toBeInTheDocument()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('办案人员行内无状态变更按钮且不请求承办人目录', async () => {
    const { requests } = renderDemo({ actorId: WORKBENCH_ACTOR_IDS.handler1 })
    await findByRow('XS-2026-0002')
    expect(screen.getByTestId('workbench-row-XS-2026-0004')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /分派|转派|督办|结案/ })).toBeNull()
    expect(requestsTo(requests, '/api/workbench/assignable-users')).toHaveLength(0)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('主管本人承办的记录不显示督办入口，仍可转派', async () => {
    const records = buildWorkbenchSeedRecords()
    records.clues = records.clues.map((clue) =>
      clue.id === WORKBENCH_CLUE_IDS.d
        ? { ...clue, assigneeId: WORKBENCH_ACTOR_IDS.supervisor, revision: clue.revision + 1 }
        : clue,
    )
    renderDemo({ path: '/workbench', records })
    await findByRow('XS-2026-0004')
    const rowD = screen.getByTestId('workbench-row-XS-2026-0004')
    expect(within(rowD).getByRole('button', { name: /转派.*XS-2026-0004/ })).toBeInTheDocument()
    expect(within(rowD).queryByRole('button', { name: /督办/ })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('列表转派弹窗（分派/转派共用承办人选择）', () => {
  it('主管转派已分派线索：候选含办案人员与主管自己、当前承办人置灰标注、提示交接说明、成功提示并刷新行', async () => {
    const { requests } = renderDemo()
    await findByRow('XS-2026-0002')
    expect(requestsTo(requests, '/api/workbench/assignable-users')).toHaveLength(0)

    const trigger = screen.getByRole('button', { name: /转派.*XS-2026-0002/ })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '转派线索' })
    await within(dialog).findByRole('radio', { name: /周敏/ })

    expect(requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`, 'GET').length).toBeGreaterThan(0)
    expect(requestsTo(requests, '/api/workbench/assignable-users')).toHaveLength(1)

    const hint = within(dialog).getByText(/转派后原承办人立即失去访问权/)
    expect(hint.textContent).toContain(
      '转派后原承办人立即失去访问权，已保存对话与成果随工作区交接，未保存草稿不交接',
    )
    const current = within(dialog).getByRole('radio', { name: /周敏.*当前承办人/ })
    expect(current).toBeDisabled()
    expect(current.closest('label')?.textContent).toContain('当前承办人')
    expect(within(dialog).getByRole('radio', { name: /林海涛/ })).toBeEnabled()
    expect(within(dialog).getByRole('radio', { name: /吴磊/ })).toBeEnabled()

    // 未选择提交：可见校验，不发请求
    fireEvent.click(within(dialog).getByRole('button', { name: '确认转派' }))
    await waitFor(() => expect(within(dialog).getByText(/请选择承办人/)).toBeVisible())
    expect(
      requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`, 'POST'),
    ).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('radio', { name: /吴磊/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认转派' }))

    expect(await screen.findByText('已转派给 吴磊')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(
      requests,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`,
      'POST',
    )
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      expectedRevision: 2,
    })
    await waitFor(() =>
      expect(cellOf(screen.getByTestId('workbench-row-XS-2026-0002'), '承办人').textContent).toBe(
        '吴磊',
      ),
    )
    await waitFor(() => expect(trigger).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('主管从案件行转派：读取案件明细并走案件转派端点，成功提示与行更新', async () => {
    const { requests } = renderDemo()
    await findByRow('AJ-2026-0001')
    const trigger = screen.getByRole('button', { name: /转派.*AJ-2026-0001/ })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '转派案件' })
    await within(dialog).findByRole('radio', { name: /吴磊.*当前承办人/ })
    expect(requestsTo(requests, `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}`, 'GET').length).toBeGreaterThan(0)
    const current = within(dialog).getByRole('radio', { name: /吴磊.*当前承办人/ })
    expect(current).toBeDisabled()
    expect(within(dialog).getByRole('radio', { name: /周敏/ })).toBeEnabled()
    expect(within(dialog).getByRole('radio', { name: /林海涛/ })).toBeEnabled()

    fireEvent.click(within(dialog).getByRole('radio', { name: /周敏/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认转派' }))
    expect(await screen.findByText('已转派给 周敏')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(
      requests,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/reassign`,
      'POST',
    )
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      expectedRevision: 2,
    })
    await waitFor(() =>
      expect(cellOf(screen.getByTestId('workbench-row-AJ-2026-0001'), '承办人').textContent).toBe(
        '周敏',
      ),
    )
    await waitFor(() => expect(trigger).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('转派弹窗提交 loading 防重；失败保持弹窗显示原因；Esc 关闭不提交并回焦点', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let failNext = false
    const { requests } = renderDemo({
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign` &&
          methodOf(input, init) === 'POST'
        ) {
          if (failNext) {
            failNext = false
            return json({ statusCode: 400, message: '指定的承办人不可分派' }, 400)
          }
          await gate
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0002')
    const trigger = screen.getByRole('button', { name: /转派.*XS-2026-0002/ })
    trigger.focus()

    // Esc 关闭不提交并回焦点
    fireEvent.click(trigger)
    const firstDialog = await screen.findByRole('dialog', { name: '转派线索' })
    await within(firstDialog).findByRole('radio', { name: /吴磊/ })
    fireEvent.keyDown(firstDialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(
      requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`, 'POST'),
    ).toHaveLength(0)
    await waitFor(() => expect(trigger).toHaveFocus())

    // loading 防重
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '转派线索' })
    await within(dialog).findByRole('radio', { name: /吴磊/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /吴磊/ }))
    const confirm = within(dialog).getByRole('button', { name: '确认转派' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(
        requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`, 'POST'),
      ).toHaveLength(1),
    )
    expect(confirm.className).toContain('ant-btn-loading')
    release()
    expect(await screen.findByText('已转派给 吴磊')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // 失败保持弹窗显示原因
    failNext = true
    fireEvent.click(trigger)
    const dialog2 = await screen.findByRole('dialog', { name: '转派线索' })
    await within(dialog2).findByRole('radio', { name: /周敏/ })
    fireEvent.click(within(dialog2).getByRole('radio', { name: /周敏/ }))
    fireEvent.click(within(dialog2).getByRole('button', { name: '确认转派' }))
    expect(await within(dialog2).findByText('指定的承办人不可分派')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '转派线索' })).toBeInTheDocument()
    expect(within(dialog2).getByRole('button', { name: '确认转派' })).not.toHaveClass('ant-btn-loading')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('409 状态冲突提示「记录状态已变更，请刷新后重试」、关闭弹窗并刷新列表', async () => {
    let conflictNext = false
    const { requests } = renderDemo({
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          conflictNext &&
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign` &&
          methodOf(input, init) === 'POST'
        ) {
          conflictNext = false
          return json(
            {
              statusCode: 409,
              error: 'Conflict',
              code: 'STATE_CONFLICT',
              message: '状态已变更',
              revision: 3,
              status: 'verifying',
            },
            409,
          )
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0002')
    const recordsBefore = requestsTo(requests, '/api/workbench/records').length
    fireEvent.click(screen.getByRole('button', { name: /转派.*XS-2026-0002/ }))
    const dialog = await screen.findByRole('dialog', { name: '转派线索' })
    await within(dialog).findByRole('radio', { name: /吴磊/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /吴磊/ }))
    conflictNext = true
    fireEvent.click(within(dialog).getByRole('button', { name: '确认转派' }))
    expect(await screen.findByText('记录状态已变更，请刷新后重试')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, '/api/workbench/records').length).toBeGreaterThan(recordsBefore),
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})

const SEED_D_REQUIREMENTS = [
  '请补充核查该地块历年来地类变更与审批手续，形成核查要点表。',
  '请同步核对现场照片与卫片图斑编号，必要时补充询问笔录。',
] as const
const SEED_E_REQUIREMENT = '转案后请继续完善立案呈批表草稿，注意区分转案与正式立案。'

describe('列表督办弹窗（历史只读 + 追加要求）', () => {
  it('督办弹窗上半部只读展示历史（时间/主管/要求）；必填与 1–500 校验可见并关联；Esc 关闭不提交并回焦点', async () => {
    const { requests } = renderDemo()
    await findByRow('XS-2026-0004')
    const trigger = screen.getByRole('button', { name: /督办.*XS-2026-0004/ })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '督办线索' })
    const ids = Array.from(dialog.querySelectorAll<HTMLElement>('[id]')).map((el) => el.id)
    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)
    for (const requirement of SEED_D_REQUIREMENTS) {
      expect(await within(dialog).findByText(requirement)).toBeInTheDocument()
    }
    expect(within(dialog).getAllByText('主管：林海涛')).toHaveLength(2)
    expect(within(dialog).getAllByText(/^2026-/).length).toBeGreaterThanOrEqual(2)

    const input = within(dialog).getByLabelText('督办要求')
    fireEvent.click(within(dialog).getByRole('button', { name: '确认督办' }))
    const requiredError = await within(dialog).findByText('请输入督办要求')
    await waitFor(() => expect(requiredError).toBeVisible())
    const describedBy = input.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    expect(
      describedBy
        ?.split(/\s+/)
        .map((id) => document.getElementById(id))
        .some((node) => node?.textContent?.includes('请输入督办要求')),
    ).toBe(true)
    expect(
      requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`, 'POST'),
    ).toHaveLength(0)

    fireEvent.change(input, { target: { value: 'x'.repeat(501) } })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认督办' }))
    expect(await within(dialog).findByText('督办要求不能超过 500 字')).toBeVisible()
    expect(
      requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`, 'POST'),
    ).toHaveLength(0)

    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(
      requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`, 'POST'),
    ).toHaveLength(0)
    await waitFor(() => expect(trigger).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('主管追加线索督办：loading 防重、去空白后提交、成功提示「已记录督办要求」并更新列表督办列', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { requests } = renderDemo({
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions` &&
          methodOf(input, init) === 'POST'
        ) {
          await gate
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0002')
    const rowBefore = screen.getByTestId('workbench-row-XS-2026-0002')
    expect(cellOf(rowBefore, '督办').textContent).toBe('—')
    const trigger = screen.getByRole('button', { name: /督办.*XS-2026-0002/ })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '督办线索' })
    expect(await within(dialog).findByText('暂无督办记录')).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('督办要求'), {
      target: { value: '  请补充核查处置情况  ' },
    })
    const confirm = within(dialog).getByRole('button', { name: '确认督办' })
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(
        requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`, 'POST'),
      ).toHaveLength(1),
    )
    expect(confirm.className).toContain('ant-btn-loading')
    release()
    expect(await screen.findByText('已记录督办要求')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(
      requests,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
      'POST',
    )
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      requirement: '请补充核查处置情况',
      expectedRevision: 2,
    })
    await waitFor(() =>
      expect(cellOf(screen.getByTestId('workbench-row-XS-2026-0002'), '督办').textContent).not.toBe(
        '—',
      ),
    )
    await waitFor(() => expect(trigger).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('主管追加案件督办：弹窗标题为督办案件、展示案件历史、走案件端点并更新列表督办列', async () => {
    const { requests } = renderDemo()
    await findByRow('AJ-2026-0001')
    const row = screen.getByTestId('workbench-row-AJ-2026-0001')
    const before = cellOf(row, '督办').textContent
    const trigger = screen.getByRole('button', { name: /督办.*AJ-2026-0001/ })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '督办案件' })
    expect(await within(dialog).findByText(SEED_E_REQUIREMENT)).toBeInTheDocument()
    expect(within(dialog).getByText('主管：林海涛')).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('督办要求'), {
      target: { value: '请完善呈批表草稿与依据' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认督办' }))
    expect(await screen.findByText('已记录督办要求')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(
      requests,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
      'POST',
    )
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      requirement: '请完善呈批表草稿与依据',
      expectedRevision: 2,
    })
    await waitFor(() =>
      expect(cellOf(screen.getByTestId('workbench-row-AJ-2026-0001'), '督办').textContent).not.toBe(
        before,
      ),
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('督办失败保持弹窗显示原因；409 状态冲突提示「记录状态已变更，请刷新后重试」、关闭并刷新列表', async () => {
    let failNext = false
    let conflictNext = false
    const { requests } = renderDemo({
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions` &&
          methodOf(input, init) === 'POST'
        ) {
          if (failNext) {
            failNext = false
            return json({ statusCode: 400, message: '督办要求内容不合规' }, 400)
          }
          if (conflictNext) {
            conflictNext = false
            return json(
              {
                statusCode: 409,
                error: 'Conflict',
                code: 'STATE_CONFLICT',
                message: '状态已变更',
                revision: 3,
                status: 'verifying',
              },
              409,
            )
          }
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0002')
    fireEvent.click(screen.getByRole('button', { name: /督办.*XS-2026-0002/ }))
    const dialog = await screen.findByRole('dialog', { name: '督办线索' })
    await within(dialog).findByText('暂无督办记录')
    fireEvent.change(within(dialog).getByLabelText('督办要求'), { target: { value: '请核查' } })
    failNext = true
    fireEvent.click(within(dialog).getByRole('button', { name: '确认督办' }))
    expect(await within(dialog).findByText('督办要求内容不合规')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '督办线索' })).toBeInTheDocument()

    const recordsBefore = requestsTo(requests, '/api/workbench/records').length
    conflictNext = true
    fireEvent.click(within(dialog).getByRole('button', { name: '确认督办' }))
    expect(await screen.findByText('记录状态已变更，请刷新后重试')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, '/api/workbench/records').length).toBeGreaterThan(recordsBefore),
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('线索详情页：督办历史可读与转派/督办入口', () => {
  it('主管在已分派线索详情可读督办历史、追加督办并转派；督办/转派成功后刷新详情与提示', async () => {
    const { requests } = renderDemo({ path: `/workbench/clues/${WORKBENCH_CLUE_IDS.b}` })
    const title = '海珠区南洲街道居民反映夜间施工噪声扰民线索'
    await screen.findByRole('heading', { level: 1, name: title }, { timeout: 5000 })
    const historySection = await screen.findByRole('region', { name: '督办记录' })
    expect(
      await within(historySection).findByText('暂无督办记录', undefined, { timeout: 5000 }),
    ).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '转派' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '督办' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '受理' })).toHaveAttribute(
      'aria-disabled',
      'true',
    )

    // 追加督办
    const superviseTrigger = screen.getByRole('button', { name: '督办' })
    superviseTrigger.focus()
    fireEvent.click(superviseTrigger)
    const superviseDialog = await screen.findByRole('dialog', { name: '督办线索' })
    expect(await within(superviseDialog).findByText('暂无督办记录')).toBeInTheDocument()
    fireEvent.change(within(superviseDialog).getByLabelText('督办要求'), {
      target: { value: '请补充核查处置情况' },
    })
    fireEvent.click(within(superviseDialog).getByRole('button', { name: '确认督办' }))
    expect(await screen.findByText('已记录督办要求')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(within(screen.getByRole('region', { name: '督办记录' })).getByText('请补充核查处置情况')).toBeInTheDocument(),
    )
    expect(
      requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`, 'POST'),
    ).toHaveLength(1)
    await waitFor(() => expect(screen.getByRole('button', { name: '督办' })).toHaveFocus())

    // 转派（详情 revision 已随督办递增为 3）
    const reassignTrigger = screen.getByRole('button', { name: '转派' })
    reassignTrigger.focus()
    fireEvent.click(reassignTrigger)
    const reassignDialog = await screen.findByRole('dialog', { name: '转派线索' })
    await within(reassignDialog).findByRole('radio', { name: /周敏.*当前承办人/ })
    expect(within(reassignDialog).getByRole('radio', { name: /周敏.*当前承办人/ })).toBeDisabled()
    fireEvent.click(within(reassignDialog).getByRole('radio', { name: /吴磊/ }))
    fireEvent.click(within(reassignDialog).getByRole('button', { name: '确认转派' }))
    expect(await screen.findByText('已转派给 吴磊')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const reassignPosts = requestsTo(
      requests,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`,
      'POST',
    )
    expect(reassignPosts).toHaveLength(1)
    expect(reassignPosts[0]?.body).toEqual({
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      expectedRevision: 3,
    })
    await waitFor(() => expect(screen.getByText('吴磊')).toBeInTheDocument())
    // 非承办主管仍可见督办与转派入口
    expect(screen.getByRole('button', { name: '督办' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '转派' })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('主管查看核查中线索详情可读历史督办记录与转派/督办入口；主管本人承办不显示督办', async () => {
    renderDemo({ path: `/workbench/clues/${WORKBENCH_CLUE_IDS.d}` })
    const title = '黄埔区新龙镇违法占用林地建设堆场线索'
    await screen.findByRole('heading', { level: 1, name: title }, { timeout: 5000 })
    const historySection = await screen.findByRole('region', { name: '督办记录' })
    for (const requirement of SEED_D_REQUIREMENTS) {
      expect(await within(historySection).findByText(requirement)).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: '转派' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '督办' })).toBeInTheDocument()

    cleanup()
    forgetAccessToken()
    const records = buildWorkbenchSeedRecords()
    records.clues = records.clues.map((clue) =>
      clue.id === WORKBENCH_CLUE_IDS.b
        ? { ...clue, assigneeId: WORKBENCH_ACTOR_IDS.supervisor, revision: clue.revision + 1 }
        : clue,
    )
    renderDemo({
      path: `/workbench/clues/${WORKBENCH_CLUE_IDS.b}`,
      records,
    })
    await screen.findByRole('heading', { level: 1, name: '海珠区南洲街道居民反映夜间施工噪声扰民线索' }, { timeout: 5000 })
    expect(screen.getByRole('button', { name: '转派' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '督办' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('办案人员本人承办的线索详情可只读查看督办历史，但不显示督办/转派入口且不请求承办人目录', async () => {
    const { requests } = renderDemo({
      path: `/workbench/clues/${WORKBENCH_CLUE_IDS.d}`,
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await screen.findByRole('heading', { level: 1, name: '黄埔区新龙镇违法占用林地建设堆场线索' }, { timeout: 5000 })
    const historySection = await screen.findByRole('region', { name: '督办记录' })
    for (const requirement of SEED_D_REQUIREMENTS) {
      expect(await within(historySection).findByText(requirement)).toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: '督办' })).toBeNull()
    expect(screen.queryByRole('button', { name: '转派' })).toBeNull()
    expect(requestsTo(requests, '/api/workbench/assignable-users')).toHaveLength(0)
    expect(
      requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`, 'GET').length,
    ).toBeGreaterThan(0)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('详情页督办 409 状态冲突提示「记录状态已变更，请刷新后重试」、关闭弹窗并刷新详情', async () => {
    let conflictNext = false
    const { requests } = renderDemo({
      path: `/workbench/clues/${WORKBENCH_CLUE_IDS.b}`,
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          conflictNext &&
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions` &&
          methodOf(input, init) === 'POST'
        ) {
          conflictNext = false
          return json(
            {
              statusCode: 409,
              error: 'Conflict',
              code: 'STATE_CONFLICT',
              message: '状态已变更',
              revision: 3,
              status: 'verifying',
            },
            409,
          )
        }
        return base(input, init)
      },
    })
    await screen.findByRole('heading', { level: 1, name: '海珠区南洲街道居民反映夜间施工噪声扰民线索' }, { timeout: 5000 })
    const detailPath = `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`
    const detailReadsBefore = requestsTo(requests, detailPath, 'GET').length
    const trigger = screen.getByRole('button', { name: '督办' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '督办线索' })
    await within(dialog).findByText('暂无督办记录')
    fireEvent.change(within(dialog).getByLabelText('督办要求'), { target: { value: '请核查' } })
    conflictNext = true
    fireEvent.click(within(dialog).getByRole('button', { name: '确认督办' }))
    expect(await screen.findByText('记录状态已变更，请刷新后重试')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, detailPath, 'GET').length).toBeGreaterThan(detailReadsBefore),
    )
    await waitFor(() => expect(screen.getByRole('button', { name: '督办' })).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('办案工作页：更多菜单督办入口、督办历史与转派交接', () => {
  function workspacePath(workspaceId: string, botId = 'clue-verification'): string {
    return `/workbench/workspaces/${workspaceId}/bots/${botId}`
  }

  it('非承办主管工作区页头主操作无督办；督办收在「更多」菜单，工作区可读历史并提交督办刷新', async () => {
    const { requests } = renderDemo({
      path: workspacePath(WORKBENCH_WORKSPACE_IDS.d),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await screen.findByRole('heading', { level: 1, name: '黄埔区新龙镇违法占用林地建设堆场线索' }, { timeout: 5000 })
    const historySection = await screen.findByRole('region', { name: '督办记录' })
    for (const requirement of SEED_D_REQUIREMENTS) {
      expect(await within(historySection).findByText(requirement)).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '成果' })).toBeInTheDocument()
    const moreButton = screen.getByRole('button', { name: '更多' })
    // 督办不作为页头主操作
    expect(screen.queryByRole('button', { name: '督办' })).toBeNull()
    expect(screen.queryByRole('button', { name: '转派' })).toBeNull()

    moreButton.focus()
    fireEvent.click(moreButton)
    const superviseItem = await screen.findByRole('menuitem', { name: '督办' })
    expect(screen.getByRole('menuitem', { name: '转派' })).toBeInTheDocument()
    fireEvent.click(superviseItem)
    const dialog = await screen.findByRole('dialog', { name: '督办线索' })
    for (const requirement of SEED_D_REQUIREMENTS) {
      expect(await within(dialog).findByText(requirement)).toBeInTheDocument()
    }
    fireEvent.change(within(dialog).getByLabelText('督办要求'), {
      target: { value: '请补充现场核查记录' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认督办' }))
    expect(await screen.findByText('已记录督办要求')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(
      requests,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`,
      'POST',
    )
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      requirement: '请补充现场核查记录',
      expectedRevision: 3,
    })
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: '督办记录' })).getByText('请补充现场核查记录'),
      ).toBeInTheDocument(),
    )
    await waitFor(() => expect(moreButton).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('办案人员工作区无「更多」督办入口，但可只读查看督办历史；主管本人承办不显示督办菜单项', async () => {
    renderDemo({
      path: workspacePath(WORKBENCH_WORKSPACE_IDS.d),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await screen.findByRole('heading', { level: 1, name: '黄埔区新龙镇违法占用林地建设堆场线索' }, { timeout: 5000 })
    const historySection = await screen.findByRole('region', { name: '督办记录' })
    for (const requirement of SEED_D_REQUIREMENTS) {
      expect(await within(historySection).findByText(requirement)).toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: '更多' })).toBeNull()
    expect(screen.queryByRole('button', { name: '督办' })).toBeNull()
    expect(screen.queryByRole('button', { name: '转派' })).toBeNull()

    cleanup()
    forgetAccessToken()
    const records = buildWorkbenchSeedRecords()
    records.clues = records.clues.map((clue) =>
      clue.id === WORKBENCH_CLUE_IDS.d
        ? { ...clue, assigneeId: WORKBENCH_ACTOR_IDS.supervisor, revision: clue.revision + 1 }
        : clue,
    )
    renderDemo({
      path: workspacePath(WORKBENCH_WORKSPACE_IDS.d),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
      records,
    })
    await screen.findByRole('heading', { level: 1, name: '黄埔区新龙镇违法占用林地建设堆场线索' }, { timeout: 5000 })
    const moreButton = screen.getByRole('button', { name: '更多' })
    moreButton.focus()
    fireEvent.click(moreButton)
    expect(await screen.findByRole('menuitem', { name: '转派' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: '督办' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('案件工作区「更多」可督办：展示案件督办历史，追加走案件端点并刷新工作区历史', async () => {
    const { requests } = renderDemo({
      path: workspacePath(WORKBENCH_WORKSPACE_IDS.e),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await screen.findByRole('heading', { level: 1, name: '番禺区石碁镇非法采砂案' }, { timeout: 5000 })
    const historySection = await screen.findByRole('region', { name: '督办记录' })
    expect(await within(historySection).findByText(SEED_E_REQUIREMENT)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '督办' }))
    const dialog = await screen.findByRole('dialog', { name: '督办案件' })
    expect(await within(dialog).findByText(SEED_E_REQUIREMENT)).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('督办要求'), {
      target: { value: '请核对案件承办人变更记录' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认督办' }))
    expect(await screen.findByText('已记录督办要求')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(
      requests,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
      'POST',
    )
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      requirement: '请核对案件承办人变更记录',
      expectedRevision: 2,
    })
    await waitFor(() =>
      expect(
        within(screen.getByRole('region', { name: '督办记录' })).getByText('请核对案件承办人变更记录'),
      ).toBeInTheDocument(),
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('工作区督办 409 状态冲突提示「记录状态已变更，请刷新后重试」、关闭弹窗并刷新工作区与列表', async () => {
    let conflictNext = false
    const { requests } = renderDemo({
      path: workspacePath(WORKBENCH_WORKSPACE_IDS.d),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          conflictNext &&
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions` &&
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
              status: 'verifying',
            },
            409,
          )
        }
        return base(input, init)
      },
    })
    await screen.findByRole('heading', { level: 1, name: '黄埔区新龙镇违法占用林地建设堆场线索' }, { timeout: 5000 })
    const workspacePathname = `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`
    const workspaceReadsBefore = requestsTo(requests, workspacePathname, 'GET').length
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '督办' }))
    const dialog = await screen.findByRole('dialog', { name: '督办线索' })
    await within(dialog).findByText(SEED_D_REQUIREMENTS[0])
    fireEvent.change(within(dialog).getByLabelText('督办要求'), { target: { value: '请核查' } })
    conflictNext = true
    fireEvent.click(within(dialog).getByRole('button', { name: '确认督办' }))
    expect(await screen.findByText('记录状态已变更，请刷新后重试')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, workspacePathname, 'GET').length).toBeGreaterThan(
        workspaceReadsBefore,
      ),
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('主管从工作区「更多」转派线索走转派端点，原承办人与新承办人权限即时同步', async () => {
    const { requests } = renderDemo({
      path: workspacePath(WORKBENCH_WORKSPACE_IDS.d),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await screen.findByRole('heading', { level: 1, name: '黄埔区新龙镇违法占用林地建设堆场线索' }, { timeout: 5000 })
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '转派' }))
    const dialog = await screen.findByRole('dialog', { name: '转派线索' })
    await within(dialog).findByRole('radio', { name: /周敏.*当前承办人/ })
    expect(within(dialog).getByRole('radio', { name: /周敏.*当前承办人/ })).toBeDisabled()
    fireEvent.click(within(dialog).getByRole('radio', { name: /吴磊/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认转派' }))
    expect(await screen.findByText('已转派给 吴磊')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/reassign`, 'POST')
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      expectedRevision: 3,
    })
    // 主管仍可见该工作区（不因他人转派变无权限空态）
    expect(
      screen.getByRole('heading', { level: 1, name: '黄埔区新龙镇违法占用林地建设堆场线索' }),
    ).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('转派后交接与失权：新承办人立即获得历史对话、成果与督办记录，原承办人 404 且草稿不交接', async () => {
    renderDemo({ path: '/workbench?view=all' })
    await findByRow('XS-2026-0004')
    writeConversationDraft(
      WORKBENCH_ACTOR_IDS.handler1,
      {
        workspaceId: WORKBENCH_WORKSPACE_IDS.d,
        botId: 'clue-verification',
        content: '原承办人未发送草稿',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      window.localStorage,
    )
    expect(
      readConversationDraft(
        WORKBENCH_ACTOR_IDS.handler1,
        WORKBENCH_WORKSPACE_IDS.d,
        'clue-verification',
        window.localStorage,
      ),
    ).toMatchObject({ content: '原承办人未发送草稿' })

    fireEvent.click(screen.getByRole('button', { name: /转派.*XS-2026-0004/ }))
    const dialog = await screen.findByRole('dialog', { name: '转派线索' })
    await within(dialog).findByRole('radio', { name: /周敏.*当前承办人/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /吴磊/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认转派' }))
    expect(await screen.findByText('已转派给 吴磊')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // 新承办人（吴磊）：立即获得可编辑工作区，历史对话与督办记录可见，未继承原草稿
    cleanup()
    forgetAccessToken()
    renderDemo({
      path: workspacePath(WORKBENCH_WORKSPACE_IDS.d),
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    await screen.findByRole('heading', { level: 1, name: '黄埔区新龙镇违法占用林地建设堆场线索' }, { timeout: 5000 })
    const input = (await screen.findByRole('textbox', { name: '输入消息' })) as HTMLTextAreaElement
    expect(input.value).toBe('')
    await waitFor(() => expect(document.querySelectorAll('.ne-workbench__message').length).toBeGreaterThan(0))
    const historySection = await screen.findByRole('region', { name: '督办记录' })
    for (const requirement of SEED_D_REQUIREMENTS) {
      expect(await within(historySection).findByText(requirement)).toBeInTheDocument()
    }
    expect(
      readConversationDraft(
        WORKBENCH_ACTOR_IDS.handler2,
        WORKBENCH_WORKSPACE_IDS.d,
        'clue-verification',
        window.localStorage,
      ),
    ).toBeNull()
    expect(
      readConversationDraft(
        WORKBENCH_ACTOR_IDS.handler1,
        WORKBENCH_WORKSPACE_IDS.d,
        'clue-verification',
        window.localStorage,
      ),
    ).toMatchObject({ content: '原承办人未发送草稿' })

    // 原承办人（周敏）：立即失去访问权，访问工作区显示「无权访问或记录不存在」
    cleanup()
    forgetAccessToken()
    renderDemo({
      path: workspacePath(WORKBENCH_WORKSPACE_IDS.d),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    const noAccess = await screen.findByRole(
      'heading',
      { level: 1, name: '无权访问或记录不存在' },
      { timeout: 5000 },
    )
    await waitFor(() => expect(noAccess).toHaveFocus())
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(document.body.textContent ?? '').not.toContain('原承办人未发送草稿')

    // 主管仍可见该工作区（只读）
    cleanup()
    forgetAccessToken()
    renderDemo({
      path: workspacePath(WORKBENCH_WORKSPACE_IDS.d),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await screen.findByRole('heading', { level: 1, name: '黄埔区新龙镇违法占用林地建设堆场线索' }, { timeout: 5000 })
    expect(screen.getByText('仅当前承办人可对话，当前为只读模式')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})

// 确保记录编号常量与种子一致（转派/督办断言基准来自导出常量）
expect(WORKBENCH_RECORD_NUMBERS.clues.d).toBe('XS-2026-0004')
