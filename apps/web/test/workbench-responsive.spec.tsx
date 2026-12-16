// 办案工作页响应式、抽屉与焦点收口（#216 / WB-WS-02/03/07/08/09/10、WB-A11Y-01–09 剩余部分）：
// - 低于 1200px 左右栏改为带遮罩互斥抽屉、模态语义、背景 inert、焦点陷阱与归还；
// - 页头顶部操作条：返回工作台 / 工作区 / Bot / 成果（n）直接可见，确认转案与更多可达；
// - 右栏桌面记忆与窄屏抽屉临时状态分离；
// - 左栏折叠瞬态状态与跨断点保留；
// - 长文本截断与悬停/聚焦/点击可见全文、减少动效与触控/字号样式基线。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { WORKBENCH_CONVERSATION_SCRIPTS } from '@ne/contracts'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { readDeliverablePanelState, writeDeliverablePanelState } from '../src/workbench/user-prefs.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { readRecordsStore, writeRecordsStore } from '../src/workbench/records-store.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_SEED_BOTS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { WorkspaceLeftRail } from '../src/workbench/workspace/WorkspaceLeftRail.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const defaultMatchMedia = window.matchMedia

type MediaChangeListener = (event: MediaQueryListEvent) => void

interface ViewportController {
  setWidth(width: number): void
  restore(): void
}

function installViewport(initialWidth: number): ViewportController {
  const width = { value: initialWidth }
  const entries = new Map<
    string,
    { mql: MediaQueryList; listeners: Set<MediaChangeListener> }
  >()
  const evaluate = (query: string): boolean => {
    const max = /max-width:\s*(\d+)px/.exec(query)
    if (max) return width.value <= Number(max[1])
    const min = /min-width:\s*(\d+)px/.exec(query)
    if (min) return width.value >= Number(min[1])
    if (/prefers-reduced-motion/.test(query)) {
      return /prefers-reduced-motion:\s*reduce/.test(query)
        ? width.value === -1
        : false
    }
    return false
  }
  const matchMedia = ((query: string): MediaQueryList => {
    let entry = entries.get(query)
    if (!entry) {
      const listeners = new Set<MediaChangeListener>()
      const mql = {
        get matches() {
          return evaluate(query)
        },
        media: query,
        onchange: null,
        addListener: (listener: MediaChangeListener) => listeners.add(listener),
        removeListener: (listener: MediaChangeListener) => listeners.delete(listener),
        addEventListener: (_type: string, listener: MediaChangeListener) =>
          listeners.add(listener),
        removeEventListener: (_type: string, listener: MediaChangeListener) =>
          listeners.delete(listener),
        dispatchEvent: () => false,
      } as unknown as MediaQueryList
      entry = { mql, listeners }
      entries.set(query, entry)
    }
    return entry.mql
  }) as typeof window.matchMedia
  window.matchMedia = matchMedia
  return {
    setWidth(next: number) {
      width.value = next
      for (const [query, entry] of entries) {
        const event = {
          matches: evaluate(query),
          media: query,
        } as MediaQueryListEvent
        for (const listener of entry.listeners) listener(event)
      }
    },
    restore() {
      window.matchMedia = defaultMatchMedia
    },
  }
}

const viewports: ViewportController[] = []

function setViewport(width: number): ViewportController {
  const controller = installViewport(width)
  viewports.push(controller)
  return controller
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
  for (const controller of viewports.splice(0)) controller.restore()
  window.matchMedia = defaultMatchMedia
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const C = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  clueId: WORKBENCH_CLUE_IDS.c,
  recordNo: WORKBENCH_RECORD_NUMBERS.clues.c,
  title: '白云区太和镇疑似非法开采砂石线索',
  deliverableId: WORKBENCH_DELIVERABLE_IDS.c.material,
}
const D = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.d,
  recordNo: WORKBENCH_RECORD_NUMBERS.clues.d,
  title: '黄埔区新龙镇违法占用林地建设堆场线索',
}
function workspacePath(workspaceId: string, botId?: string): string {
  return botId
    ? `/workbench/workspaces/${workspaceId}/bots/${botId}`
    : `/workbench/workspaces/${workspaceId}`
}

interface RenderOptions {
  path: string
  actorId?: string
}

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('responsive-a11y-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'responsive-officer',
        displayName: '响应式测试用户',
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
  const requests: Array<{ url: URL; method: string; body: unknown }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    )
    const method = (
      init?.method ??
      (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
    ).toUpperCase()
    let raw: unknown = init?.body
    if (raw === undefined && typeof Request !== 'undefined' && input instanceof Request) {
      if (method !== 'GET' && method !== 'HEAD') {
        try {
          raw = await input.clone().text()
        } catch {
          raw = undefined
        }
      }
    }
    let body: unknown = raw
    if (typeof raw === 'string') {
      try {
        body = JSON.parse(raw) as unknown
      } catch {
        body = raw
      }
    }
    requests.push({ url, method, body })
    return baseDemo(input, init)
  }
  const view = render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
  return { ...view, requests }
}

async function waitForWorkspaceTitle(recordNo: string, title: string) {
  const heading = await screen.findByRole(
    'heading',
    { level: 1, name: new RegExp(title) },
    { timeout: 5000 },
  )
  await waitFor(() =>
    expect(document.title).toBe(`${recordNo} ${title} · 办案工作页 · ${SYSTEM_NAME}`),
  )
  return heading
}

describe('窄屏顶部操作条与左右抽屉焦点收口（WB-WS-07/09、WB-A11Y-01/03/04）', () => {
  it('低于三栏宽度时顶部操作条直接可见，左抽屉模态语义、背景 inert、Esc/遮罩/关闭回焦点、选择 Bot 后关闭并聚焦中栏标题', async () => {
    const viewport = setViewport(390)
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    renderDemo({ path: workspacePath(C.workspaceId, 'clue-verification'), actorId: supervisor })
    const heading = await waitForWorkspaceTitle(C.recordNo, C.title)
    await waitFor(() => expect(heading).toHaveFocus())

    // 低于三栏宽度：左右栏不内嵌
    expect(screen.queryByRole('complementary', { name: 'Bot 与工作区' })).toBeNull()
    expect(screen.queryByRole('complementary', { name: '成果' })).toBeNull()

    // 顶部操作条直接可见：返回工作台 / 工作区 / Bot / 成果（n）/ 确认转案 / 更多
    expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()
    const leftTrigger = screen.getByTestId('workbench-left-drawer-trigger')
    expect(leftTrigger).toHaveAccessibleName('工作区 / Bot')
    expect(leftTrigger).toHaveAttribute('aria-expanded', 'false')
    const deliverablesToggle = screen.getByTestId('workbench-deliverables-toggle')
    expect(deliverablesToggle).toHaveAccessibleName('成果（1）')
    expect(deliverablesToggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: '确认转案' })).toBeInTheDocument()
    expect(screen.getByTestId('workbench-workspace-more')).toBeInTheDocument()

    // 打开左抽屉：模态对话框、焦点进入抽屉内标题、背景 inert
    fireEvent.click(leftTrigger)
    const drawer = await screen.findByRole('dialog', { name: /工作区.*Bot/ })
    expect(drawer).toHaveAttribute('aria-modal', 'true')
    expect(leftTrigger).toHaveAttribute('aria-expanded', 'true')
    const drawerTitle = within(drawer).getByRole('heading', { level: 2 })
    await waitFor(() => expect(drawerTitle).toHaveFocus())
    const workspaceContent = document.querySelector('.ne-workbench__workspace')
    expect(workspaceContent).toHaveAttribute('inert')
    expect(screen.getByRole('complementary', { name: 'Bot 与工作区' })).toBeInTheDocument()

    // 选择另一个 Bot：抽屉关闭并导航，焦点移入中栏页头标题
    const drafting = within(drawer).getByTestId('workbench-rail-bot-document-drafting')
    fireEvent.click(drafting)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'document-drafting')),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /工作区.*Bot/ })).toBeNull(),
    )
    expect(screen.getByRole('heading', { level: 2, name: '文书起草辅助' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())
    expect(workspaceContent).not.toHaveAttribute('inert')

    // Esc 关闭：焦点回到顶部「工作区 / Bot」入口
    fireEvent.click(screen.getByTestId('workbench-left-drawer-trigger'))
    const reopened = await screen.findByRole('dialog', { name: /工作区.*Bot/ })
    await waitFor(() => expect(within(reopened).getByRole('heading', { level: 2 })).toHaveFocus())
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /工作区.*Bot/ })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('workbench-left-drawer-trigger')).toHaveFocus())

    // 遮罩关闭：焦点同样回到顶部入口
    fireEvent.click(screen.getByTestId('workbench-left-drawer-trigger'))
    await screen.findByRole('dialog', { name: /工作区.*Bot/ })
    fireEvent.click(screen.getByTestId('workbench-left-drawer-backdrop'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /工作区.*Bot/ })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('workbench-left-drawer-trigger')).toHaveFocus())

    // 关闭按钮关闭：焦点回到顶部入口
    fireEvent.click(screen.getByTestId('workbench-left-drawer-trigger'))
    const third = await screen.findByRole('dialog', { name: /工作区.*Bot/ })
    fireEvent.click(within(third).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /工作区.*Bot/ })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('workbench-left-drawer-trigger')).toHaveFocus())

    // Tab / Shift+Tab 焦点陷阱在抽屉内循环
    fireEvent.click(screen.getByTestId('workbench-left-drawer-trigger'))
    const trapDrawer = await screen.findByRole('dialog', { name: /工作区.*Bot/ })
    const focusables = Array.from(
      trapDrawer.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    )
    expect(focusables.length).toBeGreaterThan(1)
    const last = focusables[focusables.length - 1]!
    last.focus()
    fireEvent.keyDown(document, { key: 'Tab' })
    expect(focusables[0]).toHaveFocus()
    focusables[0]!.focus()
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true })
    expect(last).toHaveFocus()

    // 跨断点自动关闭已开抽屉：焦点在抽屉内时归还触发入口，焦点在别处时不移动
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /工作区.*Bot/ })).toBeNull())
    fireEvent.click(screen.getByTestId('workbench-left-drawer-trigger'))
    const crossDrawer = await screen.findByRole('dialog', { name: /工作区.*Bot/ })
    await waitFor(() => expect(within(crossDrawer).getByRole('heading', { level: 2 })).toHaveFocus())
    act(() => viewport.setWidth(1280))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /工作区.*Bot/ })).toBeNull())
    const widenedHeading = screen.getByTestId('workbench-title')
    await waitFor(() => expect(widenedHeading).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('跨断点自动关闭已开右抽屉：仅当焦点在抽屉内时归还「成果」入口；焦点在外部时不移动', async () => {
    const viewport = setViewport(800)
    renderDemo({ path: workspacePath(C.workspaceId, 'clue-verification'), actorId: WORKBENCH_ACTOR_IDS.handler2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    const toggle = screen.getByTestId('workbench-deliverables-toggle')
    expect(toggle).toHaveAccessibleName('成果（1）')
    fireEvent.click(toggle)
    const dialog = await screen.findByRole('dialog', { name: '成果' })
    await waitFor(() =>
      expect(within(dialog).getByTestId('workbench-deliverables-title')).toHaveFocus(),
    )
    act(() => viewport.setWidth(1280))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull())
    await waitFor(() =>
      expect(screen.getByTestId('workbench-deliverables-toggle')).toHaveFocus(),
    )

    // 焦点不在抽屉内时跨断点关闭不移动焦点：先让外部标题获得焦点再改宽度
    act(() => viewport.setWidth(800))
    const narrowToggle = await screen.findByTestId('workbench-deliverables-toggle')
    expect(narrowToggle).toHaveAccessibleName('成果（1）')
    fireEvent.click(narrowToggle)
    await screen.findByRole('dialog', { name: '成果' })
    const outside = screen.getByTestId('workbench-title')
    outside.focus()
    expect(document.activeElement).toBe(outside)
    act(() => viewport.setWidth(1280))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(document.activeElement).toBe(outside)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('右抽屉：成果（n）入口打开模态抽屉、焦点进入标题、关闭回入口；选中成果不写 URL；跨断点收起', async () => {
    const viewport = setViewport(390)
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    renderDemo({ path: workspacePath(C.workspaceId, 'clue-verification'), actorId: handler2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)

    const toggle = screen.getByTestId('workbench-deliverables-toggle')
    expect(toggle).toHaveAccessibleName('成果（1）')
    const historyBefore = window.history.length
    const urlBefore = window.location.pathname + window.location.search
    toggle.focus()
    fireEvent.click(toggle)
    const dialog = await screen.findByRole('dialog', { name: '成果' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() =>
      expect(within(dialog).getByTestId('workbench-deliverables-title')).toHaveFocus(),
    )
    expect(document.querySelector('.ne-workbench__workspace')).toHaveAttribute('inert')
    // 抽屉内切换/打开不写 URL、不 pushState
    await within(dialog).findByTestId('deliverable-preview')
    expect(window.history.length).toBe(historyBefore)
    expect(window.location.pathname + window.location.search).toBe(urlBefore)

    // 关闭按钮回顶部「成果（n）」入口
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull())
    await waitFor(() =>
      expect(screen.getByTestId('workbench-deliverables-toggle')).toHaveFocus(),
    )
    expect(document.querySelector('.ne-workbench__workspace')).not.toHaveAttribute('inert')

    // 再打开后跨断点缩放到桌面：抽屉关闭，按记忆（默认关闭）不显示内嵌右栏
    fireEvent.click(screen.getByTestId('workbench-deliverables-toggle'))
    await screen.findByRole('dialog', { name: '成果' })
    act(() => viewport.setWidth(1280))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull())
    expect(screen.queryByRole('complementary', { name: '成果' })).toBeNull()
    expect(screen.getByTestId('workbench-deliverables-toggle')).toHaveAccessibleName('成果')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('右栏记忆与抽屉临时状态分离（WB-WS-08）', () => {
  it('窄屏抽屉只更新选中成果记忆、不改写桌面内嵌开合记忆；回桌面按最新选中恢复', async () => {
    const viewport = setViewport(1280)
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    renderDemo({ path: workspacePath(D.workspaceId, 'clue-verification'), actorId: handler1 })
    await waitForWorkspaceTitle(D.recordNo, D.title)

    // 桌面内嵌：打开右栏并选中第二份成果，写入记忆
    const toggle = screen.getByTestId('workbench-deliverables-toggle')
    expect(toggle).toHaveAccessibleName('成果')
    fireEvent.click(toggle)
    const panel = await screen.findByRole('complementary', { name: '成果' })
    fireEvent.click(within(panel).getByTestId('deliverable-switcher-trigger'))
    fireEvent.click(within(panel).getByTestId(`deliverable-option-${WORKBENCH_DELIVERABLE_IDS.d.points}`))
    await waitFor(() =>
      expect(readDeliverablePanelState(handler1, D.workspaceId)).toEqual({
        isOpen: true,
        selectedDeliverableId: WORKBENCH_DELIVERABLE_IDS.d.points,
      }),
    )
    const historyBefore = window.history.length
    const urlBefore = window.location.pathname + window.location.search

    // 切到 800px（仍窄屏抽屉）：内嵌右栏消失，右抽屉默认关闭，入口显示成果（3）
    act(() => viewport.setWidth(800))
    await waitFor(() => expect(screen.queryByRole('complementary', { name: '成果' })).toBeNull())
    expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull()
    const narrowToggle = screen.getByTestId('workbench-deliverables-toggle')
    expect(narrowToggle).toHaveAccessibleName('成果（3）')
    expect(narrowToggle).toHaveAttribute('aria-expanded', 'false')

    // 打开窄屏抽屉，切换选中成果：只更新选中记忆，不改写桌面内嵌开合记忆，不入 URL
    fireEvent.click(narrowToggle)
    const drawer = await screen.findByRole('dialog', { name: '成果' })
    await waitFor(() =>
      expect(within(drawer).getByTestId('workbench-deliverables-title')).toHaveFocus(),
    )
    fireEvent.click(within(drawer).getByTestId('deliverable-switcher-trigger'))
    fireEvent.click(
      within(drawer).getByTestId(`deliverable-option-${WORKBENCH_DELIVERABLE_IDS.d.filingForm}`),
    )
    await waitFor(() =>
      expect(within(drawer).getByTestId('deliverable-switcher-trigger').textContent).toContain(
        '立案（不予立案）呈批表',
      ),
    )
    expect(readDeliverablePanelState(handler1, D.workspaceId)).toEqual({
      isOpen: true,
      selectedDeliverableId: WORKBENCH_DELIVERABLE_IDS.d.filingForm,
    })
    expect(window.history.length).toBe(historyBefore)
    expect(window.location.pathname + window.location.search).toBe(urlBefore)

    // 关闭窄屏抽屉不改写记忆；焦点回入口
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull())
    expect(readDeliverablePanelState(handler1, D.workspaceId)).toEqual({
      isOpen: true,
      selectedDeliverableId: WORKBENCH_DELIVERABLE_IDS.d.filingForm,
    })

    // 回到桌面：按记忆恢复内嵌右栏并选中更新后的成果
    act(() => viewport.setWidth(1280))
    const restored = await screen.findByRole('complementary', { name: '成果' })
    await waitFor(() =>
      expect(within(restored).getByTestId('deliverable-switcher-trigger').textContent).toContain(
        '立案（不予立案）呈批表',
      ),
    )
    expect(screen.getByTestId('workbench-deliverables-toggle')).toHaveAccessibleName('成果')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('直接以窄屏加载/刷新：即使记忆为开右抽屉也默认关闭，仅显示成果（n）入口；窄屏新建成果打开抽屉并选中', async () => {
    // 预先写入桌面记忆：右栏开 + 选中第二份成果
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    writeDeliverablePanelState(handler1, D.workspaceId, {
      isOpen: true,
      selectedDeliverableId: WORKBENCH_DELIVERABLE_IDS.d.points,
    })

    setViewport(390)
    renderDemo({ path: workspacePath(D.workspaceId, 'clue-verification'), actorId: handler1 })
    await waitForWorkspaceTitle(D.recordNo, D.title)

    // 窄屏加载：抽屉默认关闭，无内嵌右栏
    expect(screen.queryByRole('complementary', { name: '成果' })).toBeNull()
    expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull()
    const toggle = screen.getByTestId('workbench-deliverables-toggle')
    await waitFor(() => expect(toggle).toHaveAccessibleName('成果（3）'))
    expect(readDeliverablePanelState(handler1, D.workspaceId)).toEqual({
      isOpen: true,
      selectedDeliverableId: WORKBENCH_DELIVERABLE_IDS.d.points,
    })

    // 窄屏新建成果：须打开右抽屉并选中新建成果；只更新选中记忆、保留桌面开合记忆
    fireEvent.click(toggle)
    const drawer = await screen.findByRole('dialog', { name: '成果' })
    fireEvent.click(within(drawer).getByRole('button', { name: '新建成果' }))
    const dialog = await screen.findByRole('dialog', { name: '新建成果' })
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: '窄屏新建成果' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    const opened = await screen.findByRole('dialog', { name: '成果' })
    await waitFor(() =>
      expect(within(opened).getByTestId('deliverable-switcher-trigger').textContent).toContain(
        '窄屏新建成果',
      ),
    )
    const created = readWorkspaceData(D.workspaceId, { storage: window.localStorage }).data?.deliverables.find(
      (item) => item.title === '窄屏新建成果',
    )
    expect(created).toBeDefined()
    expect(readDeliverablePanelState(handler1, D.workspaceId)).toEqual({
      isOpen: true,
      selectedDeliverableId: created!.id,
    })
    // 刷新后仍只显示成果（n）入口，抽屉关闭
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: workspacePath(D.workspaceId, 'clue-verification'), actorId: handler1 })
    await waitForWorkspaceTitle(D.recordNo, D.title)
    await waitFor(() =>
      expect(screen.getByTestId('workbench-deliverables-toggle')).toHaveAccessibleName('成果（4）'),
    )
    expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull()
    expect(screen.queryByRole('complementary', { name: '成果' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('窄屏点击「成果已就绪」卡片：打开右抽屉、选中对应成果并更新选中记忆', async () => {
    setViewport(390)
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    renderDemo({ path: workspacePath(C.workspaceId, 'clue-verification'), actorId: handler2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    const script = WORKBENCH_CONVERSATION_SCRIPTS['clue-verification'][0]!
    const input = screen.getByRole('textbox', { name: '输入消息' })
    fireEvent.change(input, {
      target: { value: `请说明${script.keywords[0]}` },
    })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    const card = await screen.findByRole('button', { name: /成果已就绪/ }, { timeout: 5000 })
    fireEvent.click(card)
    const drawer = await screen.findByRole('dialog', { name: '成果' })
    await waitFor(() =>
      expect(within(drawer).getByTestId('deliverable-switcher-trigger').textContent).toContain(
        '核查要点表',
      ),
    )
    await waitFor(() =>
      expect(within(drawer).getByTestId('workbench-deliverables-title')).toHaveFocus(),
    )
    const points = readWorkspaceData(C.workspaceId, { storage: window.localStorage }).data?.deliverables.find(
      (item) => item.title === '核查要点表',
    )
    expect(points).toBeDefined()
    expect(readDeliverablePanelState(handler2, C.workspaceId)).toEqual({
      isOpen: false,
      selectedDeliverableId: points!.id,
    })
    expect(screen.getByTestId('workbench-deliverables-toggle')).toHaveAccessibleName('成果（2）')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('左栏折叠瞬态状态（WB-WS-03、WB-A11Y-04）', () => {
  it('默认展开；SPA 切换 Bot/工作区保持折叠；刷新恢复展开；不新增存储键；跨断点改抽屉保留状态', async () => {
    const viewport = setViewport(1280)
    renderDemo({
      path: workspacePath(C.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    const keysBefore = Array.from({ length: window.localStorage.length }, (_, index) =>
      window.localStorage.key(index),
    )
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    expect(rail).toHaveAttribute('data-collapsed', 'false')
    const collapseButton = within(rail).getByTestId('workbench-rail-collapse')
    expect(collapseButton).toHaveAccessibleName('折叠左栏')
    expect(collapseButton).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(collapseButton)
    await waitFor(() =>
      expect(within(rail).getByTestId('workbench-rail-collapse')).toHaveAccessibleName('展开左栏'),
    )
    expect(rail).toHaveAttribute('data-collapsed', 'true')
    // 折叠后切换 Bot：保持折叠（组件不因路由切换重建状态）
    const railNode = rail
    fireEvent.click(within(rail).getByTestId('workbench-rail-bot-document-drafting'))
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'document-drafting')),
    )
    expect(screen.getByRole('complementary', { name: 'Bot 与工作区' })).toBe(railNode)
    expect(railNode).toHaveAttribute('data-collapsed', 'true')
    // 切换工作区同样保持
    const workspaceD = within(railNode).getByTestId(`workbench-rail-workspace-${D.workspaceId}`)
    fireEvent.click(workspaceD)
    await waitForWorkspaceTitle(D.recordNo, D.title)
    expect(railNode).toHaveAttribute('data-collapsed', 'true')

    // 不新增持久化键
    const keysAfter = Array.from({ length: window.localStorage.length }, (_, index) =>
      window.localStorage.key(index),
    )
    expect(keysAfter).toEqual(keysBefore)

    // 同一 SPA 内经过列表页返回工作区仍保持折叠
    window.history.pushState(null, '', '/workbench')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()
    window.history.pushState(null, '', workspacePath(D.workspaceId, 'clue-verification'))
    window.dispatchEvent(new PopStateEvent('popstate'))
    await waitForWorkspaceTitle(D.recordNo, D.title)
    const remountedRail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    expect(remountedRail).toHaveAttribute('data-collapsed', 'true')

    // 跨断点：窄屏抽屉仍展示完整左栏，返回桌面沿用折叠态
    act(() => viewport.setWidth(800))
    const leftTrigger = await screen.findByTestId('workbench-left-drawer-trigger')
    fireEvent.click(leftTrigger)
    const drawer = await screen.findByRole('dialog', { name: /工作区.*Bot/ })
    expect(within(drawer).getByRole('complementary', { name: 'Bot 与工作区' })).toHaveAttribute(
      'data-collapsed',
      'false',
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /工作区.*Bot/ })).toBeNull())
    act(() => viewport.setWidth(1280))
    await waitFor(() =>
      expect(screen.getByRole('complementary', { name: 'Bot 与工作区' })).toHaveAttribute(
        'data-collapsed',
        'true',
      ),
    )

    // 模拟刷新（新渲染）：恢复默认展开
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', workspacePath(D.workspaceId, 'clue-verification'))
    renderDemo({
      path: workspacePath(D.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await waitForWorkspaceTitle(D.recordNo, D.title)
    expect(screen.getByRole('complementary', { name: 'Bot 与工作区' })).toHaveAttribute(
      'data-collapsed',
      'false',
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('长文本截断与全文可达（WB-WS-10、WB-A11Y-06）', () => {
  const LONG_TITLE =
    '白云区太和镇延长路与广从公路交汇处北侧历史遗留地块疑似非法开采砂石并长期违规堆放建筑废弃物线索复核件'

  function seedLongClueTitle(): void {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    const read = readRecordsStore({ storage: window.localStorage })
    const records = read.data
    const clue = records.clues.find((item) => item.id === C.clueId)
    expect(clue).toBeDefined()
    clue!.title = LONG_TITLE
    writeRecordsStore(records, { storage: window.localStorage })
  }

  it('中栏页头标题与左栏工作区标题保留全文可访问名称与悬停提示，聚焦/点击时显示全文且不隐藏状态徽标', async () => {
    setViewport(1280)
    seedLongClueTitle()
    renderDemo({
      path: workspacePath(C.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    const heading = await waitForWorkspaceTitle(C.recordNo, LONG_TITLE)
    expect(heading).toHaveAccessibleName(LONG_TITLE)
    expect(heading).toHaveAttribute('title', LONG_TITLE)
    expect(heading.textContent).toBe(LONG_TITLE)
    expect(heading).toHaveClass('ne-workbench__ws-title')

    // 聚焦与点击均可看到全文（不只依赖 hover）；失焦后收起
    fireEvent.blur(heading)
    expect(screen.queryByTestId('workbench-title-full')).toBeNull()
    fireEvent.focus(heading)
    expect(screen.getByTestId('workbench-title-full')).toHaveTextContent(LONG_TITLE)
    fireEvent.blur(heading)
    expect(screen.queryByTestId('workbench-title-full')).toBeNull()
    fireEvent.click(heading)
    expect(screen.getByTestId('workbench-title-full')).toHaveTextContent(LONG_TITLE)

    // 截断不隐藏状态徽标：页头仍显示状态文字
    const header = heading.closest('header')
    expect(header).not.toBeNull()
    expect(within(header!).getByText('核查中')).toBeInTheDocument()

    // 左栏工作区标题：可访问名称与悬停全文、聚焦/点击显示全文、未读徽标保留
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    const workspaceButton = within(rail).getByTestId(
      `workbench-rail-workspace-${C.workspaceId}`,
    )
    const fullLabel = `${C.recordNo} ${LONG_TITLE}`
    expect(workspaceButton).toHaveAccessibleName(fullLabel)
    expect(workspaceButton).toHaveAttribute('title', fullLabel)
    const workspaceTitle = workspaceButton.querySelector('.ne-workbench__rail-workspace-title')
    expect(workspaceTitle).toHaveTextContent(LONG_TITLE)
    expect(within(rail).getByTestId('workbench-rail-unread')).toBeInTheDocument()

    fireEvent.blur(workspaceButton)
    expect(
      screen.queryByTestId(`workbench-rail-workspace-full-${C.workspaceId}`),
    ).toBeNull()
    fireEvent.focus(workspaceButton)
    expect(
      screen.getByTestId(`workbench-rail-workspace-full-${C.workspaceId}`),
    ).toHaveTextContent(fullLabel)
    fireEvent.blur(workspaceButton)
    fireEvent.click(workspaceButton)
    expect(
      screen.getByTestId(`workbench-rail-workspace-full-${C.workspaceId}`),
    ).toHaveTextContent(fullLabel)
    expect(within(rail).getByTestId('workbench-rail-unread')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('Bot 名超长时单行省略：可访问名称保留全名、悬停/聚焦/点击可见全文，主标识徽标不被隐藏', () => {
    const longBotName = '线索核查辅助与多源证据比对及法规适用性分析助手（超长名称压力夹具）'
    const bots = [
      { ...WORKBENCH_SEED_BOTS[0]!, name: longBotName },
      ...WORKBENCH_SEED_BOTS.slice(1),
    ]
    render(
      <WorkspaceLeftRail
        bots={bots}
        activeBotId={bots[0]!.id}
        hasSelectedWorkspace
        currentWorkspaceId={C.workspaceId}
        workspaces={[{ workspaceId: C.workspaceId, recordNo: C.recordNo, title: C.title }]}
        unreadByBot={{ [bots[0]!.id]: 3 }}
        onSelectBot={() => {}}
        onSelectWorkspace={() => {}}
      />,
    )
    const button = screen.getByTestId(`workbench-rail-bot-${bots[0]!.id}`)
    expect(button).toHaveAccessibleName(expect.stringContaining(longBotName))
    expect(button).toHaveAttribute('title', longBotName)
    const nameNode = button.querySelector('.ne-workbench__rail-bot-name')
    expect(nameNode).toHaveTextContent(longBotName)
    const badge = within(button).getByTestId(
      `workbench-rail-bot-status-${bots[0]!.id}`,
    )
    expect(badge).toHaveTextContent('3')
    expect(badge).toHaveAttribute('aria-label', '未读 3 条')

    fireEvent.blur(button)
    expect(screen.queryByTestId(`workbench-rail-bot-full-${bots[0]!.id}`)).toBeNull()
    fireEvent.focus(button)
    expect(screen.getByTestId(`workbench-rail-bot-full-${bots[0]!.id}`)).toHaveTextContent(
      longBotName,
    )
    expect(within(button).getByTestId(`workbench-rail-bot-status-${bots[0]!.id}`)).toHaveTextContent(
      '3',
    )
    fireEvent.blur(button)
    fireEvent.click(button)
    expect(screen.getByTestId(`workbench-rail-bot-full-${bots[0]!.id}`)).toHaveTextContent(
      longBotName,
    )
  })
})

describe('响应式与可访问性样式门禁（WB-A11Y-04/05/06/08）', () => {
  const webRoot =
    [process.cwd(), join(process.cwd(), 'apps', 'web')].find((dir) => {
      try {
        readFileSync(join(dir, 'src', 'session', 'WorkbenchRoutes.tsx'))
        return true
      } catch {
        return false
      }
    }) ?? process.cwd()
  const css = readFileSync(join(webRoot, 'src', 'index.css'), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  )

  it('三栏栏宽、抽屉宽度与 100dvh 满宽满高布局；旧窄屏堆叠规则已移除', () => {
    expect(css).toMatch(/\.ne-workbench__rail\s*\{[^}]*width:\s*272px/)
    expect(css).toMatch(/\.ne-workbench__rail--collapsed\s*\{[^}]*width:\s*64px/)
    expect(css).toMatch(
      /\.ne-workbench__deliverables\s*\{[^}]*width:\s*clamp\(384px,\s*32vw,\s*480px\)/,
    )
    expect(css).toMatch(/\.ne-workbench__drawer--left\s*\{[^}]*width:\s*min\(86vw,\s*300px\)/)
    expect(css).toMatch(/\.ne-workbench__drawer--right\s*\{[^}]*width:\s*min\(94vw,\s*420px\)/)
    expect(css).toMatch(/\.ne-shell--workbench\s*\{[^}]*height:\s*100dvh/)
    expect(css).toMatch(/@media \(max-width: 1199px\)[\s\S]*\.ne-workbench__workspace\s*\{[^}]*flex-direction:\s*column/)
    expect(css).toMatch(/@media \(max-height: 479px\)[\s\S]*\.ne-shell--workbench\s*\{[^}]*height:\s*auto/)
  })

  it('长文本截断样式：中栏标题与左栏工作区标题 2 行截断、Bot 名单行省略', () => {
    expect(css).toMatch(
      /\.ne-workbench__ws-title\s*\{[^}]*-webkit-line-clamp:\s*2/,
    )
    expect(css).toMatch(
      /\.ne-workbench__rail-workspace-title\s*\{[^}]*-webkit-line-clamp:\s*2/,
    )
    expect(css).toMatch(
      /\.ne-workbench__rail-bot-name\s*\{[^}]*overflow:\s*hidden[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/,
    )
  })

  it('≤760px 触控区≥40×40、间距≥8、输入字号≥16；减少动效关闭过渡/动画与平滑滚动', () => {
    const mobile =
      Array.from(css.matchAll(/@media \(max-width: 760px\)\s*\{([\s\S]*?)\n\}/g))
        .map((match) => match[1] ?? '')
        .find((block) => block.includes('.ne-workbench__rail-list')) ?? ''
    expect(mobile).toMatch(/min-height:\s*40px/)
    expect(mobile).toMatch(/min-width:\s*40px/)
    expect(mobile).toMatch(/gap:\s*8px/)
    expect(mobile).toMatch(/font-size:\s*16px/)
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*scroll-behavior:\s*auto !important/,
    )
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.ne-workbench__streaming-dot[\s\S]*animation:\s*none !important/,
    )
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*\.ne-workbench__drawer-layer[\s\S]*transition:\s*none !important/,
    )
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ne-color-brand[^}]*outline-offset:\s*2px/)
  })
})
