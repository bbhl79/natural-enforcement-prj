// 窄屏抽屉上叠加弹窗的 Esc 层级处理（H4）：
// 只在最顶层可关闭层处理 Esc：弹窗打开时 Esc 只关弹窗，抽屉保留；弹窗关闭后再 Esc 才关抽屉并归还焦点。
// 渲染真实 BusinessApp + demo fetch + 真实 RTK Query/History/localStorage。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DeliverableVersionSchema, type DeliverableVersion } from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_SEED_ACTORS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const defaultMatchMedia = window.matchMedia

type MediaChangeListener = (event: MediaQueryListEvent) => void

interface ViewportController {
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
    restore() {
      window.matchMedia = defaultMatchMedia
    },
  }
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
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2
const HANDLER2_NAME = WORKBENCH_SEED_ACTORS.handler2.displayName

function workspacePath(workspaceId: string): string {
  return `/workbench/workspaces/${workspaceId}/bots/clue-verification`
}

function versionIdOf(versionNumber: number): string {
  return `f5000000-0000-4000-8000-${String(versionNumber).padStart(12, '0')}`
}

function buildVersion(versionNumber: number, markdown: string, note: string): DeliverableVersion {
  return DeliverableVersionSchema.parse({
    id: versionIdOf(versionNumber),
    deliverableId: C.deliverableId,
    workspaceId: C.workspaceId,
    versionNumber,
    note,
    content: { kind: 'markdown', markdown },
    savedBy: { id: HANDLER2, displayName: HANDLER2_NAME, kind: 'user' },
    createdAt: new Date(Date.UTC(2026, 2, 1, 2, 0, versionNumber)).toISOString(),
  })
}

function installCVersions(): void {
  bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
  const base = readWorkspaceData(C.workspaceId, { storage: window.localStorage }).data!
  const original = base.deliverables.find((item) => item.id === C.deliverableId)!
  const versions = [
    buildVersion(1, '# 第一版\n\n初稿内容', '初稿'),
    buildVersion(2, '# 第二版\n\n补充核查', '补充核查'),
    buildVersion(3, '# 最新\n\n最终结论', '最终稿'),
  ]
  const latest = versions[versions.length - 1]!
  writeWorkspaceData(
    C.workspaceId,
    {
      ...base,
      deliverables: base.deliverables.map((item) =>
        item.id === C.deliverableId
          ? {
              ...original,
              latestVersionId: latest.id,
              latestVersionNumber: latest.versionNumber,
              revision: 4,
            }
          : item,
      ),
      versions,
    },
    { storage: window.localStorage },
  )
}

function renderDemo(options: { path: string; actorId?: string }) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('layer-escape-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'layer-officer',
        displayName: '层级测试用户',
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
  const fetchImpl: typeof fetch = async (input, init) => baseDemo(input, init)
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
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

describe('窄屏抽屉与弹窗的 Esc 层级（H4）', () => {
  it('右抽屉上打开删除版本弹窗：首次 Esc 只关弹窗、抽屉仍在；再次 Esc 才关抽屉并归还焦点', async () => {
    installViewport(390)
    installCVersions()
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)

    const toggle = screen.getByTestId('workbench-deliverables-toggle')
    fireEvent.click(toggle)
    const drawer = await screen.findByRole('dialog', { name: '成果' })
    await waitFor(() =>
      expect(within(drawer).getByTestId('workbench-deliverables-title')).toHaveFocus(),
    )
    const deleteButton = await within(drawer).findByTestId('deliverable-version-delete-2')
    fireEvent.click(deleteButton)

    const modal = await screen.findByRole('dialog', { name: '删除历史版本' })
    expect(modal).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '成果' })).toBeInTheDocument()

    // Esc 只关闭最上层弹窗；抽屉与页面仍保留
    fireEvent.keyDown(modal, { key: 'Escape', code: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '删除历史版本' })).toBeNull(),
    )
    const remainingDrawer = screen.getByRole('dialog', { name: '成果' })
    expect(remainingDrawer).toBeInTheDocument()
    expect(screen.getByTestId('workbench-workspace')).toBeInTheDocument()

    // 弹窗关闭后再次 Esc 才关闭抽屉，焦点归还顶部「成果」入口
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('workbench-deliverables-toggle')).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('仅有窄屏抽屉时 Esc 仍直接关闭抽屉并归还焦点（既有行为回归）', async () => {
    installViewport(390)
    installCVersions()
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)

    const toggle = screen.getByTestId('workbench-deliverables-toggle')
    fireEvent.click(toggle)
    await screen.findByRole('dialog', { name: '成果' })
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '成果' })).toBeNull())
    await waitFor(() => expect(screen.getByTestId('workbench-deliverables-toggle')).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)

  it('无抽屉时普通弹窗 Esc 仍关闭弹窗（既有行为回归）', async () => {
    installCVersions()
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    const drawerToggle = screen.getByTestId('workbench-deliverables-toggle')
    fireEvent.click(drawerToggle)
    const panel = await screen.findByTestId('workbench-deliverables')
    fireEvent.click(await within(panel).findByTestId('deliverable-version-delete-2'))
    const modal = await screen.findByRole('dialog', { name: '删除历史版本' })
    fireEvent.keyDown(modal, { key: 'Escape', code: 'Escape' })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '删除历史版本' })).toBeNull(),
    )
    expect(screen.getByTestId('workbench-deliverables')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
