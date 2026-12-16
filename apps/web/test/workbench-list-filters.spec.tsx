// 工作台列表筛选/搜索/分页与 URL 同步（#200 集成层）：
// 渲染真实 BusinessApp + demo fetch + 真实 RTK Query/History/sessionStorage。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor as rtlWaitFor,
  within,
} from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { neApi, setApiFetch } from '../src/api.js'
import type { ClueRecord } from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { writeRecordsStore, type WorkbenchRecordsData } from '../src/workbench/records-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedRecords,
} from '../src/workbench/seeds.js'
import {
  readRecentViewedRecord,
  readWorkbenchListContext,
  writeRecentViewedRecord,
  writeWorkbenchListContext,
} from '../src/workbench/list-context.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

// qemu 并发下渲染/请求可超过默认 1000ms，本文件所有等待统一放宽到慢用例上限。
const WAIT = { timeout: SLOW_QEMU_TIMEOUT_MS }
const waitFor = <T,>(
  callback: () => T | Promise<T>,
  options?: Parameters<typeof rtlWaitFor>[1],
): Promise<T> => rtlWaitFor<T>(callback, { ...WAIT, ...options })
const findByText = (
  text: Parameters<typeof screen.findByText>[0],
  options?: Parameters<typeof screen.findByText>[2],
) => screen.findByText(text, undefined, { ...WAIT, ...options })
const findByTestId = (
  id: Parameters<typeof screen.findByTestId>[0],
  options?: Parameters<typeof screen.findByTestId>[2],
) => screen.findByTestId(id, undefined, { ...WAIT, ...options })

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

function renderDemo(options: RenderOptions = {}) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  if (options.records) {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeRecordsStore(options.records, { storage: window.localStorage })
  }
  rememberAccessToken('list-filters-token')
  window.history.replaceState(null, '', options.path ?? '/workbench')
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'list-officer',
        displayName: '列表测试用户',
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
  const requests: URL[] = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    )
    requests.push(url)
    return fetchImplBase(input, init)
  }
  const store = createAppStore()
  render(
    <WebProviders store={store}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
  return { store, requests }
}

function recordsRequests(requests: URL[]): URL[] {
  return requests.filter((url) => url.pathname === '/api/workbench/records')
}

function rowNos(): string[] {
  return Array.from(document.querySelectorAll('.ne-workbench__row')).map((element) =>
    (element.getAttribute('data-testid') ?? '').replace('workbench-row-', ''),
  )
}

function findByRow(recordNo: string) {
  return findByTestId(`workbench-row-${recordNo}`)
}

function quickButton(name: string): HTMLElement {
  const group = screen.getByRole('group', { name: '快捷筛选' })
  return within(group).getByRole('button', { name })
}

function openSelect(name: string): HTMLElement {
  const combobox = screen.getByRole('combobox', { name })
  fireEvent.mouseDown(combobox)
  return combobox
}

function clickSelectOption(label: string): void {
  const option = screen.getAllByText(label).find((element) =>
    element.closest('.ant-select-item-option'),
  )
  if (!option) throw new Error(`missing select option ${label}`)
  fireEvent.click(option.closest('.ant-select-item-option') as HTMLElement)
}

function recordsWithExtraClues(extraCount: number): WorkbenchRecordsData {
  const records = buildWorkbenchSeedRecords()
  for (let index = 0; index < extraCount; index += 1) {
    const suffix = String(index + 1).padStart(12, '0')
    const day = String(10 + index).padStart(2, '0')
    const clue: ClueRecord = {
      id: `f0000000-0000-4000-8000-${suffix}`,
      clueNo: `XS-2099-${String(index + 1).padStart(4, '0')}`,
      title: `补充测试线索 ${index + 1}`,
      source: 'satellite',
      sourceDetail: null,
      illegalType: '补充测试',
      description: '补充测试描述',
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

describe('视图 Tab 与快捷筛选', () => {
  it('在办/已结案/全部集合正确，已转案线索不占行；筛选变化 replaceState 同步 URL 不堆历史', async () => {
    const { requests } = renderDemo()
    await findByRow('AJ-2026-0001')
    expect(rowNos()).toEqual([
      'AJ-2026-0001',
      'XS-2026-0003',
      'XS-2026-0004',
      'XS-2026-0002',
      'XS-2026-0001',
    ])
    expect(screen.getByRole('tab', { name: '在办' })).toHaveAttribute('aria-selected', 'true')
    const historyBefore = window.history.length

    fireEvent.click(screen.getByRole('tab', { name: '已结案' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('view')).toBe('closed'))
    await findByRow('XS-2026-0007')
    expect(rowNos()).toEqual(['XS-2026-0007', 'XS-2026-0006'])
    expect(screen.queryByTestId('workbench-row-XS-2026-0005')).toBeNull()
    expect(window.history.length).toBe(historyBefore)
    expect(recordsRequests(requests).at(-1)?.searchParams.get('view')).toBe('closed')

    fireEvent.click(screen.getByRole('tab', { name: '全部' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('view')).toBe('all'))
    await findByRow('XS-2026-0007')
    expect(rowNos()).toEqual([
      'XS-2026-0007',
      'AJ-2026-0001',
      'XS-2026-0003',
      'XS-2026-0004',
      'XS-2026-0002',
      'XS-2026-0001',
      'XS-2026-0006',
    ])
    expect(screen.queryByTestId('workbench-row-XS-2026-0005')).toBeNull()
    expect(window.history.length).toBe(historyBefore)

    fireEvent.click(screen.getByRole('tab', { name: '在办' }))
    await waitFor(() => expect(window.location.search).toBe(''))
    await findByRow('XS-2026-0001')
    expect(window.history.length).toBe(historyBefore)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('主管快捷筛选含 4 项 + 承办人下拉与状态下拉；筛选无结果可清除筛选恢复', async () => {
    renderDemo({ path: '/workbench?view=all' })
    await findByRow('AJ-2026-0001')
    const group = screen.getByRole('group', { name: '快捷筛选' })
    expect(within(group).getByRole('button', { name: '待分派' })).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: '待受理' })).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: '核查中' })).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: '我承办的' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '承办人筛选' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '状态筛选' })).toBeInTheDocument()

    fireEvent.click(quickButton('待分派'))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('quick')).toBe('unassigned'))
    await findByRow('XS-2026-0001')
    expect(rowNos()).toEqual(['XS-2026-0001'])

    fireEvent.click(quickButton('待受理'))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('quick')).toBe('assigned'))
    await findByRow('XS-2026-0002')
    expect(rowNos()).toEqual(['XS-2026-0002'])

    fireEvent.click(quickButton('核查中'))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('quick')).toBe('verifying'))
    await findByRow('XS-2026-0003')
    expect(rowNos()).toEqual(['XS-2026-0003', 'XS-2026-0004'])

    fireEvent.click(quickButton('我承办的'))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('quick')).toBe('mine'))
    await findByText('未找到符合条件的记录')
    expect(rowNos()).toEqual([])
    fireEvent.click(
      within(screen.getByTestId('workbench-list-empty')).getByRole('button', {
        name: '清除筛选',
      }),
    )
    await findByRow('AJ-2026-0001')
    expect(new URLSearchParams(window.location.search).get('quick')).toBeNull()
    expect(new URLSearchParams(window.location.search).get('view')).toBe('all')
    expect(rowNos()).toHaveLength(7)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('有生效筛选且有结果时工具栏显示「清除筛选」；点击一次清除全部筛选并同步 URL、搜索框与旧反馈', async () => {
    renderDemo({
      path: `/workbench?view=all&quick=verifying&status=verifying&assignee=${WORKBENCH_ACTOR_IDS.handler1}&q=%E6%9E%97%E5%9C%B0`,
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        const method = (
          init?.method ??
          (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
        ).toUpperCase()
        if (
          method === 'GET' &&
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}`
        ) {
          return json({ statusCode: 500, error: 'Error', message: 'backend boom' }, 500)
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0004')
    const toolbar = screen.getByTestId('workbench-toolbar')
    const clearButton = within(toolbar).getByRole('button', { name: '清除筛选' })
    const searchbox = screen.getByRole('searchbox', {
      name: '搜索关键字',
    }) as HTMLInputElement
    expect(searchbox.value).toBe('林地')

    // 先产生旧反馈（行操作失败），并保留未提交的搜索草稿
    fireEvent.click(screen.getByRole('button', { name: /^督办 XS-2026-0004/ }))
    const staleFeedback = await screen.findByTestId(
      'workbench-feedback',
      undefined,
      { timeout: SLOW_QEMU_TIMEOUT_MS },
    )
    expect(staleFeedback).toHaveAttribute('role', 'alert')
    fireEvent.change(searchbox, { target: { value: '未提交草稿' } })

    fireEvent.click(clearButton)
    await findByRow('AJ-2026-0001')
    const params = new URLSearchParams(window.location.search)
    expect(params.get('view')).toBe('all')
    expect(params.get('quick')).toBeNull()
    expect(params.get('status')).toBeNull()
    expect(params.get('assignee')).toBeNull()
    expect(params.get('q')).toBeNull()
    expect(searchbox.value).toBe('')
    expect(screen.queryByTestId('workbench-feedback')).toBeNull()
    expect(rowNos()).toHaveLength(7)
    expect(within(toolbar).queryByRole('button', { name: '清除筛选' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('无生效筛选时工具栏不显示「清除筛选」', async () => {
    renderDemo({ path: '/workbench?view=all' })
    await findByRow('AJ-2026-0001')
    expect(
      within(screen.getByTestId('workbench-toolbar')).queryByRole('button', {
        name: '清除筛选',
      }),
    ).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('状态下拉仅提供未分派/已分派/核查中/办理中/结案，不含已转案；可按状态筛选', async () => {
    renderDemo({ path: '/workbench?view=all' })
    await findByRow('AJ-2026-0001')

    openSelect('状态筛选')
    const statusOptions = Array.from(
      document.querySelectorAll('.ant-select-item-option-content'),
    ).map((element) => element.textContent?.trim())
    expect(statusOptions).toEqual(['未分派', '已分派', '核查中', '办理中', '结案'])
    expect(statusOptions).not.toContain('已转案')
    clickSelectOption('办理中')
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('status')).toBe('in_progress'),
    )
    await findByRow('AJ-2026-0001')
    expect(rowNos()).toEqual(['AJ-2026-0001'])
  }, SLOW_QEMU_TIMEOUT_MS)

  it('主管可按承办人下拉筛选（周敏）', async () => {
    renderDemo({ path: '/workbench?view=all' })
    await findByRow('AJ-2026-0001')
    openSelect('承办人筛选')
    clickSelectOption('周敏')
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('assignee')).toBe(
        WORKBENCH_ACTOR_IDS.handler1,
      ),
    )
    await findByRow('XS-2026-0007')
    expect(rowNos()).toEqual(['XS-2026-0007', 'XS-2026-0004', 'XS-2026-0002'])
  }, SLOW_QEMU_TIMEOUT_MS)

  it('URL query 反向驱动控件选中态与请求 query（view/quick/status/assignee/q/pageSize）', async () => {
    const { requests } = renderDemo({
      path: `/workbench?view=all&quick=verifying&status=verifying&assignee=${WORKBENCH_ACTOR_IDS.handler1}&q=%E6%9E%97%E5%9C%B0&pageSize=10`,
    })
    await findByRow('XS-2026-0004')
    expect(screen.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true')
    expect(quickButton('核查中')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('searchbox', { name: '搜索关键字' })).toHaveValue('林地')
    const selectionTexts = Array.from(
      document.querySelectorAll('.ne-workbench__filters .ant-select'),
    ).map((element) => element.textContent?.trim())
    expect(selectionTexts).toEqual(['核查中', '周敏'])
    expect(rowNos()).toEqual(['XS-2026-0004'])
    const last = recordsRequests(requests).at(-1)
    expect(last?.searchParams.get('view')).toBe('all')
    expect(last?.searchParams.get('quick')).toBe('verifying')
    expect(last?.searchParams.get('status')).toBe('verifying')
    expect(last?.searchParams.get('assignee')).toBe(WORKBENCH_ACTOR_IDS.handler1)
    expect(last?.searchParams.get('q')).toBe('林地')
    expect(last?.searchParams.get('pageSize')).toBe('10')
    expect(last?.searchParams.get('page')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('默认每页 20 条（可选 10/20/50），第 1 页显示 20 行并显示总条数', async () => {
    renderDemo({ records: recordsWithExtraClues(20) })
    await findByRow('AJ-2026-0001')
    expect(rowNos()).toHaveLength(20)
    expect(screen.getByTestId('workbench-pagination')).toHaveTextContent('共 25 条')
    expect(screen.getByTestId('workbench-pagination')).toHaveTextContent('20 条/页')
    expect(new URLSearchParams(window.location.search).get('pageSize')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('办案人员筛选与越权边界', () => {
  it('办案人员仅待受理/我在办的快捷筛选，无承办人筛选且不请求可分配用户目录', async () => {
    const { requests } = renderDemo({ actorId: WORKBENCH_ACTOR_IDS.handler2 })
    await findByRow('AJ-2026-0001')
    expect(screen.queryByRole('combobox', { name: '承办人筛选' })).toBeNull()
    const group = screen.getByRole('group', { name: '快捷筛选' })
    expect(within(group).queryByRole('button', { name: '待分派' })).toBeNull()
    expect(within(group).queryByRole('button', { name: '核查中' })).toBeNull()
    expect(within(group).queryByRole('button', { name: '我承办的' })).toBeNull()
    expect(within(group).getByRole('button', { name: '待受理' })).toBeInTheDocument()
    expect(within(group).getByRole('button', { name: '我在办的' })).toBeInTheDocument()

    fireEvent.click(quickButton('待受理'))
    await findByText('未找到符合条件的记录')
    expect(new URLSearchParams(window.location.search).get('quick')).toBe('assigned')

    fireEvent.click(quickButton('我在办的'))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('quick')).toBe('mine'))
    await findByRow('AJ-2026-0001')
    expect(rowNos()).toEqual(['AJ-2026-0001', 'XS-2026-0003'])
    expect(recordsRequests(requests).at(-1)?.searchParams.get('quick')).toBe('mine')
    expect(requests.some((url) => url.pathname === '/api/workbench/assignable-users')).toBe(false)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('办案人员携带 assignee 与非法参数静默回退，不扩大范围，URL 与列表上下文为回退后的实际地址', async () => {
    const { requests } = renderDemo({
      actorId: WORKBENCH_ACTOR_IDS.handler1,
      path: `/workbench?assignee=${WORKBENCH_ACTOR_IDS.handler2}&view=bogus&quick=unassigned&status=converted&page=0&pageSize=15`,
    })
    await findByRow('XS-2026-0002')
    expect(window.location.pathname + window.location.search).toBe('/workbench')
    expect(rowNos()).toEqual(['XS-2026-0004', 'XS-2026-0002'])
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler1)).toBe('/workbench')
    expect(recordsRequests(requests).at(-1)?.search).toBe('')
    expect(screen.getByRole('tab', { name: '在办' })).toHaveAttribute('aria-selected', 'true')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('任意角色携带非法 view/quick/status/assignee/pageSize 均静默回退默认，不报错', async () => {
    const { requests } = renderDemo({
      path: '/workbench?view=bogus&quick=bogus&status=converted&assignee=not-uuid&page=0&pageSize=15',
    })
    await findByRow('AJ-2026-0001')
    expect(window.location.pathname + window.location.search).toBe('/workbench')
    expect(rowNos()).toHaveLength(5)
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor)).toBe('/workbench')
    expect(recordsRequests(requests).at(-1)?.search).toBe('')
    expect(screen.getByRole('tab', { name: '在办' })).toHaveAttribute('aria-selected', 'true')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('单关键字搜索', () => {
  it('回车或按钮触发，仅匹配编号/标题/来源/违法类型，不搜描述，清空恢复', async () => {
    const { requests } = renderDemo({ path: '/workbench?view=all' })
    await findByRow('AJ-2026-0001')
    const input = screen.getByRole('searchbox', { name: '搜索关键字' })
    const before = recordsRequests(requests).length

    // 输入未提交时不触发请求、不改 URL
    fireEvent.change(input, { target: { value: '钢结构厂房' } })
    expect(recordsRequests(requests).length).toBe(before)
    expect(new URLSearchParams(window.location.search).get('q')).toBeNull()

    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    await findByText('未找到符合条件的记录')
    expect(recordsRequests(requests).length).toBe(before + 1)
    expect(recordsRequests(requests).at(-1)?.searchParams.get('q')).toBe('钢结构厂房')
    expect(new URLSearchParams(window.location.search).get('q')).toBe('钢结构厂房')

    // 清空输入并点击搜索恢复
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    await findByRow('AJ-2026-0001')
    expect(new URLSearchParams(window.location.search).get('q')).toBeNull()
    expect(rowNos()).toHaveLength(7)

    // 不区分大小写匹配编号
    fireEvent.change(input, { target: { value: 'xs-2026-0001' } })
    fireEvent.click(screen.getByRole('button', { name: '搜索' }))
    await findByRow('XS-2026-0001')
    expect(new URLSearchParams(window.location.search).get('q')).toBe('xs-2026-0001')
    expect(rowNos()).toEqual(['XS-2026-0001'])

    // 清空搜索按钮直接恢复
    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }))
    await findByRow('AJ-2026-0001')
    expect(new URLSearchParams(window.location.search).get('q')).toBeNull()
    expect((input as HTMLInputElement).value).toBe('')
  }, SLOW_QEMU_TIMEOUT_MS)
})

function go(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

describe('排序、分页与页码重置', () => {
  it('默认排序更新时间倒序同刻接收时间倒序；10/20/50 分页、显示总条数、无勾选列', async () => {
    const { requests } = renderDemo({
      path: '/workbench?pageSize=10',
      records: recordsWithExtraClues(6),
    })
    await findByRow('AJ-2026-0001')
    expect(rowNos()).toEqual([
      'AJ-2026-0001',
      'XS-2026-0003',
      'XS-2026-0004',
      'XS-2026-0002',
      'XS-2026-0001',
      'XS-2099-0006',
      'XS-2099-0005',
      'XS-2099-0004',
      'XS-2099-0003',
      'XS-2099-0002',
    ])
    const pagination = screen.getByTestId('workbench-pagination')
    expect(pagination).toHaveTextContent('共 11 条')
    expect(
      within(screen.getByRole('table', { name: '线索与案件列表' })).queryByRole('checkbox'),
    ).toBeNull()
    for (const header of screen.getAllByRole('columnheader')) {
      expect(header.querySelector('button')).toBeNull()
      expect(header).not.toHaveAttribute('aria-sort')
    }
    const historyBefore = window.history.length

    const page2Item = within(pagination).getByTitle('2')
    fireEvent.click(page2Item.querySelector('a') ?? page2Item)
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('page')).toBe('2'))
    await findByRow('XS-2099-0001')
    expect(rowNos()).toEqual(['XS-2099-0001'])
    expect(recordsRequests(requests).at(-1)?.searchParams.get('page')).toBe('2')
    expect(window.history.length).toBe(historyBefore)

    const sizeCombobox = within(screen.getByTestId('workbench-pagination')).getByRole('combobox')
    fireEvent.mouseDown(sizeCombobox)
    const sizeTexts = Array.from(document.querySelectorAll('.ant-select-item-option-content')).map(
      (element) => element.textContent?.trim(),
    )
    expect(sizeTexts).toEqual(expect.arrayContaining(['10 条/页', '20 条/页', '50 条/页']))
    clickSelectOption('20 条/页')
    await waitFor(() => expect(window.location.search).toBe(''))
    await waitFor(() => expect(rowNos()).toHaveLength(11))
    expect(new URLSearchParams(window.location.search).get('page')).toBeNull()
    expect(new URLSearchParams(window.location.search).get('pageSize')).toBeNull()
    expect(window.history.length).toBe(historyBefore)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('任一筛选变化重置页码为第 1 页；请求 query 与页面 URL 同名同义', async () => {
    const { requests } = renderDemo({
      path: '/workbench?page=2&pageSize=10',
      records: recordsWithExtraClues(6),
    })
    await findByRow('XS-2099-0001')
    expect(rowNos()).toEqual(['XS-2099-0001'])
    fireEvent.click(quickButton('待分派'))
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('quick')).toBe('unassigned'),
    )
    expect(new URLSearchParams(window.location.search).get('page')).toBeNull()
    expect(new URLSearchParams(window.location.search).get('pageSize')).toBe('10')
    await waitFor(() => expect(rowNos()).toHaveLength(7))
    const last = recordsRequests(requests).at(-1)
    expect(last?.searchParams.get('quick')).toBe('unassigned')
    expect(last?.searchParams.get('page')).toBeNull()
    expect(last?.searchParams.get('pageSize')).toBe('10')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('当前页最后一条因状态变更移出当前视图时自动回退一页', async () => {
    const records = recordsWithExtraClues(6)
    const { store } = renderDemo({ path: '/workbench?page=2&pageSize=10', records })
    await findByRow('XS-2099-0001')
    expect(rowNos()).toEqual(['XS-2099-0001'])

    const updated = recordsWithExtraClues(6)
    updated.clues = updated.clues.filter((clue) => clue.clueNo !== 'XS-2099-0001')
    writeRecordsStore(updated, { storage: window.localStorage })
    act(() => {
      store.dispatch(neApi.util.invalidateTags(['WorkbenchRecords']))
    })
    await waitFor(() => expect(rowNos()).toHaveLength(10))
    expect(new URLSearchParams(window.location.search).get('page')).toBeNull()
    expect(new URLSearchParams(window.location.search).get('pageSize')).toBe('10')
    expect(screen.queryByTestId('workbench-list-empty')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('第 1 页为空时显示空态，不回退也不死循环', async () => {
    const onlyClosed = buildWorkbenchSeedRecords()
    onlyClosed.clues = onlyClosed.clues.filter((clue) => clue.status === 'closed')
    onlyClosed.cases = []
    renderDemo({ path: '/workbench?page=2&pageSize=10', records: onlyClosed })
    await findByText('暂无线索，可点击『模拟接收线索』开始演示')
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('page')).toBeNull())
    expect(new URLSearchParams(window.location.search).get('pageSize')).toBe('10')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('列显示与窄屏结构', () => {
  it('标题链接保留完整 title 可查看全文，非空单元格均带 data-label，表格容器可横向滚动', async () => {
    renderDemo({ path: '/workbench?view=all' })
    const row = await findByRow('XS-2026-0002')
    const link = within(row).getByRole('link', {
      name: '海珠区南洲街道居民反映夜间施工噪声扰民线索',
    })
    expect(link).toHaveAttribute(
      'title',
      '海珠区南洲街道居民反映夜间施工噪声扰民线索',
    )
    for (const child of Array.from(row.children)) {
      expect(child.getAttribute('data-label')).toBeTruthy()
    }
    for (const cell of Array.from(row.querySelectorAll('[role="cell"]'))) {
      expect(cell.getAttribute('data-label')).toBeTruthy()
    }
    const table = screen.getByRole('table', { name: '线索与案件列表' })
    expect(table.className).toContain('ne-table--workbench')
    expect(screen.getByTestId('workbench-toolbar').className).toContain('ne-workbench__toolbar')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('列表四态：加载、失败与重试', () => {
  it('切换视图时仅表格区显示 loading，保留页头、工具栏与表头', async () => {
    let releaseGate: (() => void) | null = null
    let gate: Promise<void> | null = null
    let gateNext = false
    renderDemo({
      path: '/workbench?view=all',
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (url.pathname === '/api/workbench/records' && gateNext && gate) {
          gateNext = false
          await gate
        }
        return base(input, init)
      },
    })
    await findByRow('AJ-2026-0001')
    gate = new Promise<void>((resolve) => {
      releaseGate = resolve
    })
    gateNext = true
    fireEvent.click(screen.getByRole('tab', { name: '已结案' }))
    expect(await findByTestId('workbench-list-loading')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { level: 1, name: '线索与案件工作台' }),
    ).toBeInTheDocument()
    for (const label of [
      '编号',
      '标题',
      '类别与状态',
      '线索来源/违法类型',
      '承办人',
      '督办',
      '更新时间',
      '操作',
    ]) {
      expect(screen.getByRole('columnheader', { name: label })).toBeInTheDocument()
    }
    expect(screen.getByRole('tab', { name: '已结案' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: '快捷筛选' })).toBeInTheDocument()
    expect(screen.queryByTestId('workbench-row-AJ-2026-0001')).toBeNull()
    await act(async () => {
      releaseGate?.()
    })
    await findByRow('XS-2026-0007')
    expect(screen.queryByTestId('workbench-list-loading')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('加载失败显示 ErrorNotice「列表加载失败」+「重试」，保留筛选并在重试后恢复', async () => {
    let failNext = true
    const { requests } = renderDemo({
      path: '/workbench?view=all&q=%E9%9D%9E%E6%B3%95%E9%87%87%E7%A0%82',
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (url.pathname === '/api/workbench/records' && failNext) {
          failNext = false
          return json({ statusCode: 500, message: 'boom' }, 500)
        }
        return base(input, init)
      },
    })
    expect(await findByText('列表加载失败')).toBeInTheDocument()
    expect(screen.getByTestId('workbench-list-error')).toBeInTheDocument()
    expect(screen.getByRole('searchbox', { name: '搜索关键字' })).toHaveValue('非法采砂')
    expect(screen.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('columnheader', { name: '编号' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('q')).toBe('非法采砂')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await findByRow('AJ-2026-0001')
    expect(screen.queryByText('列表加载失败')).toBeNull()
    expect(recordsRequests(requests).at(-1)?.searchParams.get('q')).toBe('非法采砂')
    expect(recordsRequests(requests).at(-1)?.searchParams.get('view')).toBe('all')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('列表上下文、历史恢复与最近查看高亮', () => {
  it('首次显示即按 userId 记录实际地址；筛选更新记录；无 query 直接访问重置默认；详情保留上下文', async () => {
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    writeWorkbenchListContext(supervisor, '/workbench?view=all&page=2')
    renderDemo({ path: '/workbench' })
    await findByRow('AJ-2026-0001')
    await waitFor(() => expect(readWorkbenchListContext(supervisor)).toBe('/workbench'))

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: '/workbench?view=all&status=verifying&pageSize=10' })
    await findByRow('XS-2026-0003')
    await waitFor(() =>
      expect(readWorkbenchListContext(supervisor)).toBe(
        '/workbench?view=all&status=verifying&pageSize=10',
      ),
    )
    fireEvent.click(screen.getByRole('tab', { name: '已结案' }))
    await waitFor(() =>
      expect(readWorkbenchListContext(supervisor)).toBe(
        '/workbench?view=closed&status=verifying&pageSize=10',
      ),
    )
    act(() => {
      go('/workbench/clues/c1')
    })
    expect(screen.getByTestId('workbench-clue-detail')).toBeInTheDocument()
    expect(readWorkbenchListContext(supervisor)).toBe(
      '/workbench?view=closed&status=verifying&pageSize=10',
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('进入行/标题链接用 pushState；浏览器后退恢复列表 view/筛选/关键字/页码并高亮最近查看行', async () => {
    renderDemo({ path: '/workbench?view=all&q=%E8%BF%9D%E6%B3%95&pageSize=10' })
    await findByRow('XS-2026-0001')
    const historyBefore = window.history.length
    fireEvent.click(screen.getByTestId('workbench-row-XS-2026-0001'))
    expect(window.location.pathname).toBe(`/workbench/clues/${WORKBENCH_CLUE_IDS.a}`)
    expect(window.history.length).toBe(historyBefore + 1)
    expect(readRecentViewedRecord(WORKBENCH_ACTOR_IDS.supervisor)).toMatchObject({
      recordType: 'clue',
      id: WORKBENCH_CLUE_IDS.a,
    })

    act(() => {
      window.history.back()
    })
    await waitFor(() =>
      expect(window.location.pathname + window.location.search).toBe(
        '/workbench?view=all&q=%E8%BF%9D%E6%B3%95&pageSize=10',
      ),
    )
    await findByRow('XS-2026-0001')
    expect(screen.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('searchbox', { name: '搜索关键字' })).toHaveValue('违法')
    expect(screen.getByTestId('workbench-row-XS-2026-0001')).toHaveAttribute(
      'aria-current',
      'true',
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('浏览器后退恢复页码与最近查看高亮', async () => {
    renderDemo({ path: '/workbench?page=2&pageSize=10', records: recordsWithExtraClues(6) })
    await findByRow('XS-2099-0001')
    fireEvent.click(screen.getByTestId('workbench-row-XS-2099-0001'))
    expect(window.location.pathname).toContain('/workbench/clues/')
    act(() => {
      window.history.back()
    })
    await waitFor(() =>
      expect(window.location.pathname + window.location.search).toBe(
        '/workbench?page=2&pageSize=10',
      ),
    )
    await findByRow('XS-2099-0001')
    expect(rowNos()).toEqual(['XS-2099-0001'])
    expect(screen.getByTestId('workbench-row-XS-2099-0001')).toHaveAttribute(
      'aria-current',
      'true',
    )
    expect(screen.getByRole('tab', { name: '在办' })).toHaveAttribute('aria-selected', 'true')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('筛选 replaceState 不移动焦点、不改标题主部分；返回工作台恢复高亮；已转案溯源按案件行高亮', async () => {
    renderDemo({ path: '/workbench?view=all' })
    await findByRow('AJ-2026-0001')
    const heading = screen.getByTestId('workbench-title')
    const quick = quickButton('待分派')
    quick.focus()
    expect(document.activeElement).toBe(quick)
    fireEvent.click(quick)
    await findByRow('XS-2026-0001')
    expect(document.activeElement).toBe(quick)
    expect(document.activeElement).not.toBe(heading)
    expect(document.title).toBe(`线索与案件工作台 · ${SYSTEM_NAME}`)
    expect(screen.getByTestId('workbench-title')).toBe(heading)
    expect(new URLSearchParams(window.location.search).get('quick')).toBe('unassigned')

    fireEvent.click(quick)
    await findByRow('AJ-2026-0001')
    fireEvent.click(screen.getByTestId('workbench-row-XS-2026-0004'))
    expect(window.location.pathname).toBe(
      `/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`,
    )
    fireEvent.click(screen.getByTestId('back-to-workbench'))
    await findByRow('XS-2026-0004')
    expect(screen.getByTestId('workbench-row-XS-2026-0004')).toHaveAttribute(
      'aria-current',
      'true',
    )

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    writeRecentViewedRecord(WORKBENCH_ACTOR_IDS.supervisor, {
      recordType: 'clue',
      id: WORKBENCH_CLUE_IDS.e,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
    })
    renderDemo({ path: '/workbench?view=all' })
    await findByRow('AJ-2026-0001')
    expect(screen.getByTestId('workbench-row-AJ-2026-0001')).toHaveAttribute(
      'aria-current',
      'true',
    )
    expect(screen.queryByTestId('workbench-row-XS-2026-0005')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('页面不存在空态的「返回工作台」使用按用户记录的列表地址（含 query）', async () => {
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    writeWorkbenchListContext(supervisor, '/workbench?view=all&pageSize=10')
    renderDemo({ path: '/points' })
    expect(await findByTestId('business-not-found')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('back-to-workbench'))
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/workbench?view=all&pageSize=10'))
    await findByRow('XS-2026-0007')
    expect(window.location.search).toBe('?view=all&pageSize=10')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('搜索草稿与筛选/视图一致、超长关键字防静默丢失（M5）', () => {
  it('输入关键词后直接点快捷筛选：提交当前关键字并同步结果、URL 与请求', async () => {
    const { requests } = renderDemo({ path: '/workbench?view=all' })
    await findByRow('AJ-2026-0001')
    const input = screen.getByRole('searchbox', { name: '搜索关键字' })
    fireEvent.change(input, { target: { value: ' 违法 ' } })

    fireEvent.click(quickButton('核查中'))
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('quick')).toBe('verifying'),
    )
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('q')).toBe('违法'))
    await findByRow('XS-2026-0004')
    expect(rowNos()).toEqual(['XS-2026-0004'])
    expect(input).toHaveValue('违法')
    const last = recordsRequests(requests).at(-1)
    expect(last?.searchParams.get('quick')).toBe('verifying')
    expect(last?.searchParams.get('q')).toBe('违法')
    expect(last?.searchParams.get('view')).toBe('all')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('输入关键词后直接切换视图 Tab：提交当前关键字并同步结果、URL 与请求', async () => {
    const { requests } = renderDemo({ path: '/workbench' })
    await findByRow('AJ-2026-0001')
    const input = screen.getByRole('searchbox', { name: '搜索关键字' })
    fireEvent.change(input, { target: { value: '违法' } })

    fireEvent.click(screen.getByRole('tab', { name: '已结案' }))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('view')).toBe('closed'))
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('q')).toBe('违法'))
    await findByRow('XS-2026-0006')
    expect(rowNos()).toEqual(['XS-2026-0006'])
    expect(input).toHaveValue('违法')
    const last = recordsRequests(requests).at(-1)
    expect(last?.searchParams.get('view')).toBe('closed')
    expect(last?.searchParams.get('q')).toBe('违法')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('超长关键字有 maxLength 限制与可见 role=alert 提示，不静默清空输入或丢结果', async () => {
    const { requests } = renderDemo({ path: '/workbench?view=all' })
    await findByRow('AJ-2026-0001')
    const input = screen.getByRole('searchbox', { name: '搜索关键字' })
    expect(input).toHaveAttribute('maxLength', '200')

    const tooLong = '法'.repeat(201)
    fireEvent.change(input, { target: { value: tooLong } })
    expect(input).toHaveValue(tooLong)
    const alert = await screen.findByTestId('workbench-search-error')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert.textContent).toMatch(/200/)

    const requestCountBefore = recordsRequests(requests).length
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    expect(input).toHaveValue(tooLong)
    expect(new URLSearchParams(window.location.search).get('q')).toBeNull()
    expect(recordsRequests(requests).length).toBe(requestCountBefore)
    expect(screen.getByTestId('workbench-row-AJ-2026-0001')).toBeInTheDocument()

    // 缩短到合法长度后提示消失，可正常提交
    fireEvent.change(input, { target: { value: '违法' } })
    expect(screen.queryByTestId('workbench-search-error')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('q')).toBe('违法'))
    await findByRow('XS-2026-0006')
    expect(input).toHaveValue('违法')
  }, SLOW_QEMU_TIMEOUT_MS)
})
