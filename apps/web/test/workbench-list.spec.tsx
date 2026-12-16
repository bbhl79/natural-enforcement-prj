// 工作台记录列表组件（#199 / 规格 §6 基础、§10 基础）：
// 列与链接目标、行点击/行内按钮、角色可见范围与空态、加载/失败重试保留筛选、
// 切换演示身份时新数据就绪前不渲染上一身份列表。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { writeRecordsStore } from '../src/workbench/records-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedRecords,
} from '../src/workbench/seeds.js'
import { WorkbenchList, type WorkbenchListProps } from '../src/workbench/WorkbenchList.js'
import { onDemoActorSwitched } from '../src/workbench/actor-session.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length(): number {
    return this.map.size
  }
  clear(): void {
    this.map.clear()
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value))
  }
}

const TOKEN = 'workbench-list-token'
const NOW = '2026-12-01T00:00:00.000Z'
const COLUMN_LABELS = [
  '编号',
  '标题',
  '类别与状态',
  '线索来源/违法类型',
  '承办人',
  '督办',
  '更新时间',
  '操作',
] as const

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  window.history.replaceState(null, '', '/')
  window.localStorage.clear()
  window.sessionStorage.clear()
  vi.restoreAllMocks()
})

interface SetupOptions {
  /** 写入 sessionStorage 的原始演示身份值（可为非法值） */
  actorId?: string
  props?: WorkbenchListProps
  emptyRecords?: boolean
  wrapFetch?: (base: typeof fetch) => typeof fetch
}

function setup(options: SetupOptions = {}) {
  const local = new MemoryStorage()
  const session = new MemoryStorage()
  if (options.actorId) session.setItem(DEMO_ACTOR_KEY, options.actorId)
  if (options.emptyRecords) {
    bootstrapWorkbenchDemoStorage({ storage: local, now: NOW })
    const seed = buildWorkbenchSeedRecords()
    writeRecordsStore(
      { actors: seed.actors, clues: [], cases: [], supervisions: [] },
      { storage: local, now: NOW },
    )
  }
  rememberAccessToken(TOKEN)
  const realFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(new Request(input, init).url).pathname
    if (path === '/auth/me') {
      return new Response(JSON.stringify({ message: 'session ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ statusCode: 404, message: '不应触达真实 fetch' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  })
  const base = createWorkbenchDemoFetch({
    realFetch: realFetch as unknown as typeof fetch,
    localStorage: local,
    sessionStorage: session,
    now: () => NOW,
  })
  setApiFetch(options.wrapFetch ? options.wrapFetch(base) : base)
  const store = createAppStore()
  const view = render(
    <WebProviders store={store}>
      <WorkbenchList {...options.props} />
    </WebProviders>,
  )
  return { ...view, store, local, session, realFetch }
}

function findRow(recordNo: string) {
  return screen.findByTestId(`workbench-row-${recordNo}`, undefined, {
    timeout: SLOW_QEMU_TIMEOUT_MS,
  })
}

function findText(text: string) {
  return screen.findByText(text, undefined, { timeout: SLOW_QEMU_TIMEOUT_MS })
}

function cell(row: HTMLElement, label: string): HTMLElement {
  const element = row.querySelector<HTMLElement>(`[data-label="${label}"]`)
  if (!element) throw new Error(`missing cell ${label}`)
  return element
}

describe('主管列表：列、来源/承办人/督办投影、真实链接与行目标', () => {
  it('默认展示在办线索与案件（5 行），已结案/已转案不占行，列与 data-label 完整', async () => {
    setup()
    await findRow('XS-2026-0001')

    // 默认 view=active：A/B/C/D + 案件 E，不含已结案 F1/F2 与已转案线索 E
    expect(document.querySelectorAll('.ne-workbench__row')).toHaveLength(5)
    for (const no of ['XS-2026-0001', 'XS-2026-0002', 'XS-2026-0003', 'XS-2026-0004', 'AJ-2026-0001']) {
      expect(screen.getByTestId(`workbench-row-${no}`)).toBeInTheDocument()
    }
    expect(screen.queryByTestId('workbench-row-XS-2026-0007')).toBeNull()
    expect(screen.queryByTestId('workbench-row-XS-2026-0006')).toBeNull()
    expect(screen.queryByTestId('workbench-row-XS-2026-0005')).toBeNull()
    expect(screen.queryByText('XS-2026-0005')).toBeNull()

    for (const label of COLUMN_LABELS) {
      expect(screen.getByRole('columnheader', { name: label })).toBeInTheDocument()
    }

    const rowA = screen.getByTestId('workbench-row-XS-2026-0001')
    for (const child of Array.from(rowA.children)) {
      expect(child.getAttribute('data-label')).toBeTruthy()
    }
    expect(cell(rowA, '编号').textContent).toBe('XS-2026-0001')
    expect(within(rowA).getByText('未分派')).toBeInTheDocument()
    expect(within(rowA).getByText('线索', { selector: '.ne-workbench__category-label' })).toBeInTheDocument()
    expect(cell(rowA, '线索来源/违法类型').textContent).toBe('违法占用耕地')
    expect(cell(rowA, '承办人').textContent).toBe('—')
    expect(cell(rowA, '督办').textContent).toBe('—')
    expect(cell(rowA, '更新时间').textContent).toMatch(/^2026-/)

    // B：illegalType 为空，来源回退中文「群众举报」；已分派给周敏
    const rowB = screen.getByTestId('workbench-row-XS-2026-0002')
    expect(cell(rowB, '线索来源/违法类型').textContent).toBe('群众举报')
    expect(cell(rowB, '承办人').textContent).toBe('周敏')
    expect(within(rowB).getByText('已分派')).toBeInTheDocument()

    // D：有督办时间
    const rowD = screen.getByTestId('workbench-row-XS-2026-0004')
    expect(cell(rowD, '督办').textContent).toMatch(/^2026-/)
    expect(cell(rowD, '督办').textContent).not.toBe('—')
    expect(cell(rowD, '承办人').textContent).toBe('周敏')

    // 案件行：类别「案件」、状态「办理中」、来源沿用来源线索违法类型
    const rowCase = screen.getByTestId('workbench-row-AJ-2026-0001')
    expect(within(rowCase).getByText('案件', { selector: '.ne-workbench__category-label' })).toBeInTheDocument()
    expect(within(rowCase).getByText('办理中')).toBeInTheDocument()
    expect(cell(rowCase, '线索来源/违法类型').textContent).toBe('非法采砂')
    expect(cell(rowCase, '承办人').textContent).toBe('吴磊')
    expect(cell(rowCase, '督办').textContent).toMatch(/^2026-/)

    // 真实 <a href>：workspaceId 非空 → 工作区；为空 → 线索详情
    expect(screen.getByRole('link', { name: '越秀区流花街道违法占用耕地建设厂房线索' })).toHaveAttribute(
      'href',
      `/workbench/clues/${WORKBENCH_CLUE_IDS.a}`,
    )
    expect(screen.getByRole('link', { name: '海珠区南洲街道居民反映夜间施工噪声扰民线索' })).toHaveAttribute(
      'href',
      `/workbench/clues/${WORKBENCH_CLUE_IDS.b}`,
    )
    expect(screen.getByRole('link', { name: '白云区太和镇疑似非法开采砂石线索' })).toHaveAttribute(
      'href',
      `/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`,
    )
    expect(screen.getByRole('link', { name: '番禺区石碁镇非法采砂案' })).toHaveAttribute(
      'href',
      `/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.e}`,
    )

    // 主管可见「模拟接收线索」入口
    expect(screen.getByRole('button', { name: '模拟接收线索' })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('行点击与标题链接按目标调用 onNavigate；行内按钮阻止冒泡且独立可聚焦', async () => {
    const onNavigate = vi.fn()
    setup({ props: { onNavigate } })
    await findRow('XS-2026-0001')

    fireEvent.click(cell(screen.getByTestId('workbench-row-XS-2026-0001'), '编号'))
    expect(onNavigate).toHaveBeenLastCalledWith(`/workbench/clues/${WORKBENCH_CLUE_IDS.a}`)
    expect(onNavigate).toHaveBeenCalledTimes(1)

    const linkC = screen.getByRole('link', { name: '白云区太和镇疑似非法开采砂石线索' })
    linkC.focus()
    expect(linkC).toHaveFocus()
    fireEvent.click(linkC)
    expect(onNavigate).toHaveBeenLastCalledWith(`/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`)
    expect(onNavigate).toHaveBeenCalledTimes(2)

    const actionA = screen.getByRole('button', { name: /查看 XS-2026-0001/ })
    actionA.focus()
    expect(actionA).toHaveFocus()
    fireEvent.click(actionA)
    expect(onNavigate).toHaveBeenCalledTimes(3)
    expect(onNavigate).toHaveBeenLastCalledWith(`/workbench/clues/${WORKBENCH_CLUE_IDS.a}`)

    // 自定义行内操作：点击按钮不触发行点击；按钮独立可聚焦
    cleanup()
    forgetAccessToken()
    const customNavigate = vi.fn()
    setup({
      props: {
        onNavigate: customNavigate,
        rowActions: (record) => <button type="button">处理 {record.recordNo}</button>,
      },
    })
    await findRow('AJ-2026-0001')
    const customButton = screen.getByRole('button', { name: '处理 AJ-2026-0001' })
    customButton.focus()
    expect(customButton).toHaveFocus()
    fireEvent.click(customButton)
    expect(customNavigate).not.toHaveBeenCalled()
  })

  it('未传 onNavigate 时用 pushState + popstate 切换地址', async () => {
    setup()
    await findRow('XS-2026-0001')
    const popstate = vi.fn()
    window.addEventListener('popstate', popstate)
    window.history.replaceState(null, '', '/workbench')
    fireEvent.click(cell(screen.getByTestId('workbench-row-XS-2026-0004'), '编号'))
    expect(window.location.pathname).toBe(`/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`)
    expect(popstate).toHaveBeenCalledTimes(1)
    window.removeEventListener('popstate', popstate)
  })
})

describe('办案人员可见范围与角色空态', () => {
  it('周敏只看到分配给自己的记录（默认在办 B/D；view=all 时含已结案 F2 并指向工作区），无主管入口', async () => {
    setup({ actorId: WORKBENCH_ACTOR_IDS.handler1 })
    await findRow('XS-2026-0002')
    expect(screen.getByTestId('workbench-row-XS-2026-0004')).toBeInTheDocument()
    expect(document.querySelectorAll('.ne-workbench__row')).toHaveLength(2)
    for (const hidden of ['XS-2026-0001', 'XS-2026-0003', 'XS-2026-0005', 'XS-2026-0006', 'XS-2026-0007', 'AJ-2026-0001']) {
      expect(screen.queryByTestId(`workbench-row-${hidden}`)).toBeNull()
    }
    expect(screen.queryByRole('button', { name: '模拟接收线索' })).toBeNull()
  })

  it('办案人员 view=all 包含本人承办期间已结案记录 F2（只读展示，无状态变更按钮）', async () => {
    setup({ actorId: WORKBENCH_ACTOR_IDS.handler1, props: { query: { view: 'all' } } })
    await findRow('XS-2026-0007')
    expect(screen.getByTestId('workbench-row-XS-2026-0004')).toBeInTheDocument()
    expect(screen.getByTestId('workbench-row-XS-2026-0002')).toBeInTheDocument()
    expect(screen.queryByTestId('workbench-row-XS-2026-0001')).toBeNull()
    expect(screen.queryByTestId('workbench-row-XS-2026-0003')).toBeNull()
    expect(screen.queryByTestId('workbench-row-AJ-2026-0001')).toBeNull()
    const rowF2 = screen.getByTestId('workbench-row-XS-2026-0007')
    expect(within(rowF2).getByText('结案')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '荔湾区东漖街道地块闲置核查线索' })).toHaveAttribute(
      'href',
      `/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.f2}`,
    )
    // 已结案/无权限行内不出现分派/结案等状态变更按钮，只有基础「查看」
    expect(screen.queryByRole('button', { name: /分派|结案|转派|督办/ })).toBeNull()
  })

  it('主管列表为空时显示引导空态与模拟接收线索入口', async () => {
    const onSimulateReceive = vi.fn()
    setup({ emptyRecords: true, props: { onSimulateReceive } })
    await findText('暂无线索，可点击『模拟接收线索』开始演示')
    expect(screen.getByTestId('workbench-list-empty')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '模拟接收线索' }))
    expect(onSimulateReceive).toHaveBeenCalledTimes(1)
  })

  it('办案人员列表为空时显示暂无分配空态，且不出现模拟接收线索入口', async () => {
    setup({ emptyRecords: true, actorId: WORKBENCH_ACTOR_IDS.handler1 })
    await findText('暂无分配给您的线索或案件')
    expect(screen.queryByRole('button', { name: '模拟接收线索' })).toBeNull()
  })

  it('筛选无结果显示「未找到符合条件的记录」+「清除筛选」，并保留工具栏占位', async () => {
    const onClearFilters = vi.fn()
    setup({
      props: {
        query: { q: '不存在的关键字' },
        toolbarSlot: <span>筛选占位</span>,
        onClearFilters,
      },
    })
    await findText('未找到符合条件的记录')
    expect(screen.getByTestId('workbench-toolbar')).toHaveTextContent('筛选占位')
    expect(
      within(screen.getByTestId('workbench-list-empty')).getByRole('button', {
        name: '清除筛选',
      }),
    ).toBeInTheDocument()
    fireEvent.click(
      within(screen.getByTestId('workbench-list-empty')).getByRole('button', {
        name: '清除筛选',
      }),
    )
    expect(onClearFilters).toHaveBeenCalledTimes(1)
  })

  it('sessionStorage 演示身份非法时回退默认主管列表', async () => {
    setup({ actorId: 'not-a-seed-actor' })
    await findRow('XS-2026-0001')
    expect(screen.getByTestId('workbench-row-AJ-2026-0001')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '模拟接收线索' })).toBeInTheDocument()
  })
})

describe('加载与失败重试状态', () => {
  it('加载中仅表格区显示 loading，保留页头、工具栏与表头', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    setup({
      props: { toolbarSlot: <span>筛选占位</span> },
      wrapFetch: (base) => async (input, init) => {
        await gate
        return base(input, init)
      },
    })
    expect(screen.getByRole('heading', { level: 1, name: '线索与案件工作台' })).toBeInTheDocument()
    expect(screen.getByTestId('workbench-toolbar')).toHaveTextContent('筛选占位')
    for (const label of COLUMN_LABELS) {
      expect(screen.getByRole('columnheader', { name: label })).toBeInTheDocument()
    }
    expect(screen.getByTestId('workbench-list-loading')).toHaveTextContent('加载中')
    expect(screen.queryByTestId('workbench-row-XS-2026-0001')).toBeNull()

    release()
    await findRow('XS-2026-0001')
    expect(screen.queryByTestId('workbench-list-loading')).toBeNull()
    expect(screen.getByTestId('workbench-row-AJ-2026-0001')).toBeInTheDocument()
  })

  it('加载失败显示 ErrorNotice「列表加载失败」+「重试」，重试保留筛选条件并恢复数据', async () => {
    let failNext = true
    const recordUrls: string[] = []
    setup({
      props: { query: { q: 'XS-2026-0001' }, toolbarSlot: <span>筛选占位</span> },
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (url.pathname === '/api/workbench/records') {
          recordUrls.push(url.toString())
          if (failNext) {
            failNext = false
            return new Response(JSON.stringify({ statusCode: 500, message: 'boom' }), {
              status: 500,
              headers: { 'content-type': 'application/json' },
            })
          }
        }
        return base(input, init)
      },
    })

    await findText('列表加载失败')
    expect(screen.getByTestId('workbench-list-error')).toBeInTheDocument()
    expect(screen.getByTestId('workbench-toolbar')).toHaveTextContent('筛选占位')
    expect(screen.queryByTestId('workbench-row-XS-2026-0001')).toBeNull()
    expect(recordUrls).toHaveLength(1)
    expect(recordUrls[0]).toContain('q=XS-2026-0001')

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await findRow('XS-2026-0001')
    expect(recordUrls).toHaveLength(2)
    expect(recordUrls[1]).toContain('q=XS-2026-0001')
    expect(screen.queryByText('列表加载失败')).toBeNull()
    expect(screen.getByTestId('workbench-toolbar')).toHaveTextContent('筛选占位')
  })

  it('actor 请求失败也显示列表加载失败并可重试', async () => {
    let failActor = true
    setup({
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (url.pathname === '/api/workbench/actor' && failActor) {
          failActor = false
          return new Response(JSON.stringify({ statusCode: 500, message: 'actor boom' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          })
        }
        return base(input, init)
      },
    })
    await findText('列表加载失败')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await findRow('XS-2026-0001')
    expect(screen.queryByText('列表加载失败')).toBeNull()
  })
})

describe('切换演示身份', () => {
  it('旧身份列表在数据失效后立即撤下；新身份数据就绪前只显示加载态，完成后显示新身份记录', async () => {
    let blockRecords = false
    let releaseRecords!: () => void
    const blocked = new Promise<void>((resolve) => {
      releaseRecords = resolve
    })
    const { store, session } = setup({
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (blockRecords && url.pathname === '/api/workbench/records') await blocked
        return base(input, init)
      },
    })
    await findRow('XS-2026-0001')
    expect(screen.getByTestId('workbench-row-XS-2026-0003')).toBeInTheDocument()

    blockRecords = true
    act(() => {
      onDemoActorSwitched(store.dispatch, WORKBENCH_ACTOR_IDS.handler1, { sessionStorage: session })
    })

    // 主管的未分派/他人记录不得继续显示
    await waitFor(() => {
      expect(screen.queryByTestId('workbench-row-XS-2026-0001')).toBeNull()
    })
    expect(screen.getByTestId('workbench-list-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('workbench-row-XS-2026-0003')).toBeNull()
    expect(screen.queryByTestId('workbench-row-AJ-2026-0001')).toBeNull()

    releaseRecords()
    await findRow('XS-2026-0002')
    expect(screen.getByTestId('workbench-row-XS-2026-0004')).toBeInTheDocument()
    expect(screen.queryByTestId('workbench-row-XS-2026-0001')).toBeNull()
    expect(screen.queryByTestId('workbench-row-XS-2026-0003')).toBeNull()
    expect(screen.queryByRole('button', { name: '模拟接收线索' })).toBeNull()
    // 排序时间戳来自种子常量（确保夹具时间与测试一致）
    expect(WORKBENCH_SEED_TIMESTAMPS.dUpdatedAt).toBe('2026-03-06T06:00:00.000Z')
  })
})
