// 工作台列表模拟接收与分派弹窗（#202 / WB-LIST-06/07/08 模拟接收与分派部分、WB-ACTION-02/03/10）：
// 渲染真实 BusinessApp + demo fetch + 真实 RTK Query/History/sessionStorage。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import type { ClueRecord } from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { writeRecordsStore, type WorkbenchRecordsData } from '../src/workbench/records-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_SEED_ACTORS,
  buildWorkbenchSeedRecords,
} from '../src/workbench/seeds.js'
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
  if (options.records) {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeRecordsStore(options.records, { storage: window.localStorage })
  }
  rememberAccessToken('list-actions-token')
  window.history.replaceState(null, '', options.path ?? '/workbench')
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'list-actions-officer',
        displayName: '列表动作测试用户',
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

function findByRow(recordNo: string) {
  return screen.findByTestId(`workbench-row-${recordNo}`, undefined, { timeout: 5000 })
}

function requestsTo(requests: Array<{ url: URL; method: string; body: unknown }>, pathname: string, method?: string) {
  return requests.filter(
    (item) => item.url.pathname === pathname && (method === undefined || item.method === method.toUpperCase()),
  )
}

function selectOption(combobox: HTMLElement, optionLabel: string): void {
  fireEvent.mouseDown(combobox)
  const option = screen
    .getAllByText(optionLabel)
    .find((element) => element.closest('.ant-select-item-option'))
  if (!option) throw new Error(`missing option ${optionLabel}`)
  fireEvent.click(option.closest('.ant-select-item-option') as HTMLElement)
}

function extraUnassignedClues(count: number): WorkbenchRecordsData {
  const records = buildWorkbenchSeedRecords()
  for (let index = 0; index < count; index += 1) {
    const suffix = String(index + 1).padStart(12, '0')
    const day = String(10 + index).padStart(2, '0')
    const clue: ClueRecord = {
      id: `f1000000-0000-4000-8000-${suffix}`,
      clueNo: `XS-2098-${String(index + 1).padStart(4, '0')}`,
      title: `补充未分派线索 ${index + 1}`,
      source: 'patrol',
      sourceDetail: null,
      illegalType: '补充测试',
      description: '补充未分派线索描述',
      region: '补充测试区',
      status: 'unassigned',
      assigneeId: null,
      workspaceId: null,
      caseId: null,
      receivedAt: `2026-01-${day}T01:00:00.000Z`,
      updatedAt: `2026-01-${day}T01:00:00.000Z`,
      revision: 1,
      closeReason: null,
      closeDisposition: null,
      closedAt: null,
      closedBy: null,
    }
    records.clues.push(clue)
  }
  return records
}

describe('列表模拟接收线索弹窗（仅主管）', () => {
  it('主管打开弹窗：必填校验可见并与控件关联；提交生成 unassigned 线索、提示并刷新列表，焦点回触发按钮', async () => {
    const { requests } = renderDemo()
    await findByRow('XS-2026-0001')
    const trigger = screen.getByRole('button', { name: '模拟接收线索' })
    trigger.focus()
    fireEvent.click(trigger)

    const dialog = await screen.findByRole('dialog', { name: '模拟接收线索' })
    expect(screen.getByRole('dialog')).toBe(dialog)

    // 表单 DOM id 唯一，label 关联到控件
    const ids = Array.from(dialog.querySelectorAll<HTMLElement>('[id]')).map((el) => el.id)
    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)
    const titleInput = within(dialog).getByLabelText('标题')
    const sourceCombobox = within(dialog).getByLabelText('线索来源')
    const descriptionInput = within(dialog).getByLabelText('简要描述')
    expect(within(dialog).getByLabelText('涉及区域')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('来源说明')).toBeInTheDocument()

    // 空表单提交：显示必填错误并与控件关联
    fireEvent.click(within(dialog).getByRole('button', { name: '确认接收' }))
    const titleError = await within(dialog).findByText(/请输入标题/)
    await waitFor(() => expect(titleError).toBeVisible())
    const describedBy = titleInput.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const errorNode = describedBy
      ?.split(/\s+/)
      .map((id) => document.getElementById(id))
      .find((node) => node?.textContent?.includes('请输入标题'))
    expect(errorNode).toBeTruthy()
    await waitFor(() =>
      expect(within(dialog).getByText(/请选择线索来源/)).toBeVisible(),
    )
    await waitFor(() =>
      expect(within(dialog).getByText(/请输入简要描述/)).toBeVisible(),
    )
    expect(requestsTo(requests, '/api/workbench/clues', 'POST')).toHaveLength(0)

    fireEvent.change(titleInput, { target: { value: ' 新增巡查线索 ' } })
    selectOption(sourceCombobox, '巡查发现')
    fireEvent.change(descriptionInput, { target: { value: ' 巡查发现新增违建 ' } })
    const regionInput = within(dialog).getByLabelText('涉及区域')
    fireEvent.change(regionInput, { target: { value: '白云区' } })
    const sourceDetailInput = within(dialog).getByLabelText('来源说明')
    fireEvent.change(sourceDetailInput, { target: { value: '巡查日志 2026-12' } })

    fireEvent.click(within(dialog).getByRole('button', { name: '确认接收' }))

    expect(await screen.findByText('已模拟接收线索，待分派')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(await findByRow('XS-2026-0008')).toBeInTheDocument()
    const posts = requestsTo(requests, '/api/workbench/clues', 'POST')
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toMatchObject({
      title: '新增巡查线索',
      source: 'patrol',
      description: '巡查发现新增违建',
      region: '白云区',
      sourceDetail: '巡查日志 2026-12',
    })
    expect(posts[0]?.body).not.toHaveProperty('illegalType')
    expect(posts[0]?.body).not.toHaveProperty('expectedRevision')
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(requestsTo(requests, '/api/workbench/assignable-users')).toHaveLength(0)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('Esc 关闭不提交且焦点回触发按钮；取消不发请求', async () => {
    const { requests } = renderDemo()
    await findByRow('XS-2026-0001')
    const trigger = screen.getByRole('button', { name: '模拟接收线索' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '模拟接收线索' })
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(requestsTo(requests, '/api/workbench/clues', 'POST')).toHaveLength(0)
    await waitFor(() => expect(trigger).toHaveFocus())

    fireEvent.click(trigger)
    const dialog2 = await screen.findByRole('dialog', { name: '模拟接收线索' })
    fireEvent.click(within(dialog2).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(requestsTo(requests, '/api/workbench/clues', 'POST')).toHaveLength(0)
    await waitFor(() => expect(trigger).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('提交 loading 防重复提交；失败保持弹窗并显示原因', async () => {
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
        if (url.pathname === '/api/workbench/clues' && methodOf(input, init) === 'POST') {
          if (failNext) {
            failNext = false
            return json({ statusCode: 400, message: '标题已存在，请调整后重试' }, 400)
          }
          await gate
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0001')
    const trigger = screen.getByRole('button', { name: '模拟接收线索' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '模拟接收线索' })
    fireEvent.change(within(dialog).getByLabelText('标题'), { target: { value: '重复标题线索' } })
    selectOption(within(dialog).getByLabelText('线索来源'), '群众举报')
    fireEvent.change(within(dialog).getByLabelText('简要描述'), { target: { value: '描述内容' } })
    const confirmButton = within(dialog).getByRole('button', { name: '确认接收' })
    fireEvent.click(confirmButton)
    fireEvent.click(confirmButton)
    await waitFor(() =>
      expect(requestsTo(requests, '/api/workbench/clues', 'POST')).toHaveLength(1),
    )
    expect(confirmButton.className).toContain('ant-btn-loading')
    release()
    await screen.findByText('已模拟接收线索，待分派')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // 失败保持弹窗并显示原因
    failNext = true
    fireEvent.click(trigger)
    const dialog2 = await screen.findByRole('dialog', { name: '模拟接收线索' })
    fireEvent.change(within(dialog2).getByLabelText('标题'), { target: { value: '失败测试线索' } })
    selectOption(within(dialog2).getByLabelText('线索来源'), '其他')
    fireEvent.change(within(dialog2).getByLabelText('简要描述'), { target: { value: '描述内容' } })
    fireEvent.click(within(dialog2).getByRole('button', { name: '确认接收' }))
    expect(await within(dialog2).findByText('标题已存在，请调整后重试')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '模拟接收线索' })).toBeInTheDocument()
    expect(within(dialog2).getByRole('button', { name: '确认接收' })).not.toHaveClass('ant-btn-loading')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('办案人员看不到模拟接收入口，也不请求承办人目录', async () => {
    const { requests } = renderDemo({ actorId: WORKBENCH_ACTOR_IDS.handler1 })
    await findByRow('XS-2026-0002')
    expect(screen.queryByRole('button', { name: '模拟接收线索' })).toBeNull()
    expect(screen.queryByRole('button', { name: /分派/ })).toBeNull()
    expect(requestsTo(requests, '/api/workbench/assignable-users')).toHaveLength(0)
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('列表未分派行内分派', () => {
  it('主管点击分派：读取明细与承办人目录、选择候选并提交；成功提示已分派给 ××× 并刷新列表', async () => {
    const { requests } = renderDemo({ path: '/workbench?quick=unassigned' })
    await findByRow('XS-2026-0001')
    expect(requestsTo(requests, '/api/workbench/assignable-users')).toHaveLength(0)

    const assignButton = screen.getByRole('button', { name: /分派.*XS-2026-0001/ })
    fireEvent.click(assignButton)
    const dialog = await screen.findByRole('dialog', { name: '分派线索' })
    await within(dialog).findByRole('radio', { name: /周敏/ })
    expect(requestsTo(requests, '/api/workbench/assignable-users')).toHaveLength(1)

    // 候选含办案人员与主管自己
    expect(within(dialog).getByRole('radio', { name: /林海涛/ })).toBeEnabled()
    expect(within(dialog).getByRole('radio', { name: /周敏/ })).toBeEnabled()
    expect(within(dialog).getByRole('radio', { name: /吴磊/ })).toBeEnabled()

    // 未选择直接提交显示校验
    fireEvent.click(within(dialog).getByRole('button', { name: '确认分派' }))
    await waitFor(() => expect(within(dialog).getByText(/请选择承办人/)).toBeVisible())
    expect(
      requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`, 'POST'),
    ).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('radio', { name: /周敏/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认分派' }))
    expect(await screen.findByText('已分派给 周敏')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(
      requests,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`,
      'POST',
    )
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      expectedRevision: 1,
    })
    // 当前筛选 quick=unassigned 下该行移出视图，自动刷新为空态
    expect(await screen.findByText('未找到符合条件的记录')).toBeInTheDocument()
    expect(screen.queryByTestId('workbench-row-XS-2026-0001')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('409 状态冲突提示「记录状态已变更，请刷新后重试」、关闭弹窗并刷新列表', async () => {
    const { requests } = renderDemo({
      path: '/workbench?quick=unassigned',
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign` &&
          methodOf(input, init) === 'POST'
        ) {
          return json(
            {
              statusCode: 409,
              error: 'Conflict',
              code: 'STATE_CONFLICT',
              message: '状态已变更',
              revision: 2,
              status: 'assigned',
            },
            409,
          )
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0001')
    const recordsBefore = requestsTo(requests, '/api/workbench/records').length
    fireEvent.click(screen.getByRole('button', { name: /分派.*XS-2026-0001/ }))
    const dialog = await screen.findByRole('dialog', { name: '分派线索' })
    await within(dialog).findByRole('radio', { name: /周敏/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /周敏/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认分派' }))
    expect(await screen.findByText('记录状态已变更，请刷新后重试')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, '/api/workbench/records').length).toBeGreaterThan(recordsBefore),
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('分派后当前页最后一条移出当前视图时自动回退一页', async () => {
    const records = extraUnassignedClues(10)
    const { requests } = renderDemo({
      path: '/workbench?quick=unassigned&page=2&pageSize=10',
      records,
    })
    // 共 11 条未分派（A + 10 条补充）；按更新时间倒序，第 2 页只剩最旧一条 XS-2098-0001
    await findByRow('XS-2098-0001')
    fireEvent.click(screen.getByRole('button', { name: /分派.*XS-2098-0001/ }))
    const dialog = await screen.findByRole('dialog', { name: '分派线索' })
    await within(dialog).findByRole('radio', { name: /吴磊/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /吴磊/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认分派' }))
    expect(await screen.findByText('已分派给 吴磊')).toBeInTheDocument()
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('page')).toBeNull(),
    )
    expect(new URLSearchParams(window.location.search).get('pageSize')).toBe('10')
    await waitFor(() => expect(document.querySelectorAll('.ne-workbench__row')).toHaveLength(10))
    expect(screen.queryByTestId('workbench-row-XS-2098-0001')).toBeNull()
    expect(requestsTo(requests, '/api/workbench/records').at(-1)?.url.searchParams.get('page')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('分派弹窗候选当前承办人置灰（共用转派能力）', () => {
  it('当前承办人候选禁用并标注「当前承办人」', async () => {
    const { AssignClueModal } = await import('../src/workbench/WorkbenchDialogs.js')
    rememberAccessToken('assign-modal-token')
    const realFetch: typeof fetch = async (input) => {
      const pathname = new URL(new Request(input).url).pathname
      if (pathname === '/auth/me') return json({ message: 'ok' })
      return json({})
    }
    setApiFetch(createWorkbenchDemoFetch({ realFetch }))
    const store = createAppStore()
    render(
      <WebProviders store={store}>
        <AssignClueModal
          open
          clue={{
            id: WORKBENCH_CLUE_IDS.b,
            clueNo: 'XS-2026-0002',
            title: '当前承办人测试线索',
            revision: 2,
            currentAssigneeId: WORKBENCH_ACTOR_IDS.handler1,
          }}
          onCancel={() => {}}
          onSuccess={() => {}}
          onConflict={() => {}}
        />
      </WebProviders>,
    )
    const dialog = await screen.findByRole('dialog', { name: '分派线索' })
    const current = await within(dialog).findByRole('radio', { name: /周敏.*当前承办人/ })
    expect(current).toBeDisabled()
    expect(within(dialog).getByRole('radio', { name: /林海涛/ })).toBeEnabled()
    expect(within(dialog).getByRole('radio', { name: /吴磊/ })).toBeEnabled()
    expect(current.closest('label')?.textContent).toContain('当前承办人')
  }, SLOW_QEMU_TIMEOUT_MS)
})

// 引用 seeds 类型确保测试基线来自种子常量
expect(WORKBENCH_SEED_ACTORS.supervisor.id).toBe(WORKBENCH_ACTOR_IDS.supervisor)

describe('列表行内异步操作 pending/禁用、反馈就近可见与上下文清理（M6）', () => {
  it('行内分派等待明细期间按钮 loading/禁用，重复点击只发一次明细请求；释放后打开弹窗', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let holdDetail = true
    const { requests } = renderDemo({
      path: '/workbench?view=all',
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          holdDetail &&
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}` &&
          methodOf(input, init) === 'GET'
        ) {
          await gate
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0001')
    const assignButton = screen.getByRole('button', { name: /^分派 XS-2026-0001/ })
    fireEvent.click(assignButton)
    fireEvent.click(assignButton)
    await waitFor(() => expect(assignButton).toBeDisabled())
    expect(assignButton.className).toContain('ant-btn-loading')
    fireEvent.click(assignButton)
    expect(requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`, 'GET')).toHaveLength(1)

    await act(async () => {
      holdDetail = false
      release()
      await gate
    })
    const dialog = await screen.findByRole('dialog', { name: '分派线索' }, { timeout: 5000 })
    expect(dialog).toBeInTheDocument()
    expect(requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`, 'GET')).toHaveLength(1)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('线索行督办同样在明细响应前禁用按钮且不重复请求', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { requests } = renderDemo({
      path: '/workbench?view=all',
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}` &&
          methodOf(input, init) === 'GET'
        ) {
          await gate
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0002')
    const superviseButton = screen.getByRole('button', { name: /^督办 XS-2026-0002/ })
    fireEvent.click(superviseButton)
    fireEvent.click(superviseButton)
    await waitFor(() => expect(superviseButton).toBeDisabled())
    expect(superviseButton.className).toContain('ant-btn-loading')
    expect(requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`, 'GET')).toHaveLength(1)
    await act(async () => {
      release()
      await gate
    })
    expect(await screen.findByRole('dialog', { name: '督办线索' })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('行内操作失败反馈显示在列表卡片内且带 sticky 类并保持可见；切换筛选后清除旧反馈', async () => {
    const { requests } = renderDemo({
      path: '/workbench?view=all',
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}` &&
          methodOf(input, init) === 'GET'
        ) {
          return json({ statusCode: 500, error: 'Error', message: 'backend boom' }, 500)
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0001')
    const assignButton = screen.getByRole('button', { name: /^分派 XS-2026-0001/ })
    fireEvent.click(assignButton)
    const feedback = await screen.findByTestId('workbench-feedback', undefined, { timeout: 5000 })
    expect(feedback).toHaveAttribute('role', 'alert')
    expect(feedback.textContent).toContain('服务暂时不可用，请稍后重试。')
    expect(feedback).toBeVisible()
    expect(feedback.className).toContain('ne-workbench__feedback--sticky')
    expect(feedback.closest('.ne-card')).not.toBeNull()
    await waitFor(() => expect(assignButton).not.toBeDisabled())
    expect(requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`, 'GET')).toHaveLength(1)

    fireEvent.click(screen.getByRole('tab', { name: '已结案' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('view')).toBe('closed'))
    await findByRow('XS-2026-0007')
    expect(screen.queryByTestId('workbench-feedback')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})
