// 尼尔森可用性 review B 组修复回归（H2/H3/M8/M9/M10/M11/M12）：
// - H2 对话发送/停止/重试失败与失权提示可见并清理；
// - H3 清理本地演示数据需二次确认（默认焦点安全项、Esc/取消保留、确认后清空并可见状态）；
// - M8 左栏折叠态保留 Bot 状态徽标与可访问名称；
// - M9 版本冲突确认页默认聚焦返回、阶段播报、Enter 不丢草稿；
// - M10 有未保存草稿恢复旧版本先确认，无草稿直接恢复；
// - M11 离开确认列出受影响成果标题与数量，无标题回退 ID；
// - M12 成果切换器 listbox 键盘交互、roving tabindex、Esc/点外关闭与视觉指示。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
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
import {
  DeliverableVersionSchema,
  WORKBENCH_BOT_DELIVERABLE_TARGETS,
  WORKBENCH_CONVERSATION_SCRIPTS,
  type DeliverableVersion,
} from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { UNAVAILABLE_TEXT } from '../src/session/failure.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import {
  bootstrapWorkbenchDemoStorage,
} from '../src/workbench/bootstrap.js'
import { readDeliverableDraft, writeDeliverableDraft } from '../src/workbench/deliverable-drafts.js'
import { DEMO_ACTOR_KEY, DEMO_STORAGE_PREFIX } from '../src/workbench/storage.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_SEED_BOTS,
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import {
  PERMISSION_PRIORITY_MESSAGE,
} from '../src/workbench/deliverable-conflict.js'
import { WorkspaceLeftRail } from '../src/workbench/workspace/WorkspaceLeftRail.js'
import { VersionConflictModal } from '../src/workbench/workspace/DeliverableDialogs.js'
import { UnsavedDraftsLeaveModal } from '../src/workbench/workspace/UnsavedDraftsLeaveModal.js'
import {
  useUnsavedDeliverableDraftsGuard,
  type UnsavedDraftsLeaveChoice,
} from '../src/workbench/workspace/use-unsaved-deliverable-drafts-guard.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

// 保留真实定时器用于让 React 调度/微任务落地；假定时器仅推进流式切片。
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis)

const C = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.c.material,
  versionId: 'f2000000-0000-4000-8000-000000000001',
  recordNo: 'XS-2026-0003',
  title: '白云区太和镇疑似非法开采砂石线索',
}
const D = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.d,
  materialId: WORKBENCH_DELIVERABLE_IDS.d.material,
  pointsId: WORKBENCH_DELIVERABLE_IDS.d.points,
  record: WORKBENCH_SEED_RECORDS.clues.find(
    (item) => item.id === WORKBENCH_CLUE_IDS.d,
  ),
}
const HANDLER1 = WORKBENCH_ACTOR_IDS.handler1
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2

const waitFor = <T,>(
  callback: () => T | Promise<T>,
  options?: Parameters<typeof rtlWaitFor>[1],
): Promise<T> => rtlWaitFor<T>(callback, { timeout: SLOW_QEMU_TIMEOUT_MS, ...options })

afterEach(() => {
  cleanup()
  forgetAccessToken()
  vi.useRealTimers()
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

type FetchOverride = (url: URL, method: string) => Response | null | undefined

interface RenderOptions {
  path: string
  actorId?: string
  fetchOverride?: FetchOverride
}

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('nielsen-workspace-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'nielsen-officer',
        displayName: '可用性测试用户',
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
  const requests: Array<{ url: URL; method: string; body: unknown; status?: number }> = []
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
    const entry: { url: URL; method: string; body: unknown; status?: number } = {
      url,
      method,
      body,
    }
    requests.push(entry)
    const override = options.fetchOverride?.(url, method)
    if (override instanceof Response) {
      const cloned = override.clone()
      entry.status = cloned.status
      return cloned
    }
    const response = await baseDemo(input, init)
    entry.status = response.status
    return response
  }
  const view = render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
  return { ...view, requests }
}

function workspacePath(workspaceId: string, botId = 'clue-verification'): string {
  return `/workbench/workspaces/${workspaceId}/bots/${botId}`
}

async function waitForWorkspaceTitle(recordNo: string, title: string) {
  const heading = await screen.findByRole(
    'heading',
    { level: 1, name: new RegExp(title) },
    { timeout: 5000 },
  )
  await waitFor(() => expect(document.title).toContain(`${recordNo} ${title}`))
  return heading
}

async function openPanel() {
  const toggle = await screen.findByTestId('workbench-deliverables-toggle')
  toggle.focus()
  fireEvent.click(toggle)
  const panel = await screen.findByTestId('workbench-deliverables')
  return { toggle, panel }
}

async function flush() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      nativeSetTimeout(() => resolve(), 0)
    })
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

async function waitForAssertion(
  assertion: () => void | Promise<void>,
  attempts = 80,
): Promise<void> {
  let lastError: unknown
  for (let index = 0; index < attempts; index += 1) {
    try {
      await assertion()
      return
    } catch (error) {
      lastError = error
      await flush()
    }
  }
  throw lastError
}

function listDemoKeys(): string[] {
  const keys: string[] = []
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index)
    if (key !== null && key.startsWith(DEMO_STORAGE_PREFIX)) keys.push(key)
  }
  return keys.sort()
}

// ---------- H2 对话失败可见反馈 ----------

describe('H2 对话发送/停止/重试失败与失权提示可见', () => {
  it('发送失败显示可见错误并保留草稿；切换 Bot 清理；失权提示可见；下一次发送成功清理', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let mode: 'fail' | 'forbidden' | 'ok' = 'fail'
    renderDemo({
      path: workspacePath(C.workspaceId, 'clue-verification'),
      actorId: HANDLER2,
      fetchOverride: (url, method) => {
        if (
          method === 'POST' &&
          /\/api\/workbench\/workspaces\/[^/]+\/bots\/[^/]+\/messages$/.test(url.pathname)
        ) {
          if (mode === 'fail') return json({ code: 'INTERNAL_ERROR', message: '服务异常' }, 500)
          if (mode === 'forbidden') return json({ code: 'FORBIDDEN', message: '无权访问' }, 403)
        }
        return null
      },
    })
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2 })).toBeInTheDocument()
    })
    await waitForAssertion(() => expect(screen.queryByText('正在加载对话…')).toBeNull())

    const input = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '发送失败保留草稿' } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitForAssertion(() => {
      const alert = screen.getByTestId('workbench-conversation-action-error')
      expect(alert).toHaveAttribute('role', 'alert')
      expect(alert.textContent).toContain(UNAVAILABLE_TEXT)
    })
    expect(input.value).toBe('发送失败保留草稿')
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()

    // 切换 Bot 清理上一对话可见错误
    const drafting = screen.getByTestId('workbench-rail-bot-document-drafting')
    fireEvent.click(drafting)
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2 }).textContent).toContain('文书起草辅助')
      expect(screen.queryByTestId('workbench-conversation-action-error')).toBeNull()
    })

    // 切回原 Bot 草稿仍在，失权提示可见
    fireEvent.click(screen.getByTestId('workbench-rail-bot-clue-verification'))
    await waitForAssertion(() => {
      const restored = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
      expect(restored.value).toBe('发送失败保留草稿')
    })
    mode = 'forbidden'
    const inputAgain = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitForAssertion(() => {
      const alert = screen.getByTestId('workbench-conversation-action-error')
      expect(alert).toHaveAttribute('role', 'alert')
      expect(alert.textContent).toContain(PERMISSION_PRIORITY_MESSAGE)
    })
    expect(inputAgain.value).toBe('发送失败保留草稿')

    // 下一次发送成功清除错误（草稿发送成功后清空）
    mode = 'ok'
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
      expect(screen.queryByTestId('workbench-conversation-action-error')).toBeNull()
    })
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
      expect(screen.queryByTestId('workbench-conversation-action-error')).toBeNull()
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('停止失败显示可见错误，再次停止成功后清理', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let stopFailed = true
    renderDemo({
      path: workspacePath(C.workspaceId, 'clue-verification'),
      actorId: HANDLER2,
      fetchOverride: (url, method) => {
        if (method === 'POST' && url.pathname.endsWith('/stop') && stopFailed) {
          return json({ code: 'INTERNAL_ERROR', message: '停止失败' }, 500)
        }
        return null
      },
    })
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2 })).toBeInTheDocument()
    })
    await waitForAssertion(() => expect(screen.queryByText('正在加载对话…')).toBeNull())
    const script = WORKBENCH_CONVERSATION_SCRIPTS['clue-verification'][0]!
    const input = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: `请说明${script.keywords[0]}` } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitForAssertion(() => {
      const alert = screen.getByTestId('workbench-conversation-action-error')
      expect(alert).toHaveAttribute('role', 'alert')
      expect(alert.textContent).toContain(UNAVAILABLE_TEXT)
    })
    // 停止失败后流式仍在进行，再次停止成功清理错误
    stopFailed = false
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
      expect(screen.queryByTestId('workbench-conversation-action-error')).toBeNull()
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('重试失败显示可见错误，重试成功后清理', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let retryFailed = true
    renderDemo({
      path: workspacePath(D.workspaceId, 'document-drafting'),
      actorId: HANDLER1,
      fetchOverride: (url, method) => {
        if (method === 'POST' && url.pathname.endsWith('/retry') && retryFailed) {
          return json({ code: 'INTERNAL_ERROR', message: '重试失败' }, 500)
        }
        return null
      },
    })
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2 })).toBeInTheDocument()
    })
    await waitForAssertion(() => expect(screen.queryByText('正在加载对话…')).toBeNull())
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitForAssertion(() => {
      const alert = screen.getByTestId('workbench-conversation-action-error')
      expect(alert).toHaveAttribute('role', 'alert')
      expect(alert.textContent).toContain(UNAVAILABLE_TEXT)
    })
    retryFailed = false
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
      expect(screen.queryByTestId('workbench-conversation-action-error')).toBeNull()
    })
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
    })
  }, SLOW_QEMU_TIMEOUT_MS)
})

// ---------- H3 清理本地演示数据二次确认 ----------

describe('H3 清理本地演示数据二次确认', () => {
  it('点击不直接清空；默认焦点取消且确认危险样式；取消/Esc 保留数据与焦点归还；确认后清空并给状态', async () => {
    window.localStorage.setItem('ne.loginName', 'auth-officer')
    window.localStorage.setItem('other:system', 'keep')
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    const { panel } = await openPanel()
    fireEvent.click(await within(panel).findByRole('button', { name: '编辑' }))
    const trigger = within(panel).getByTestId('deliverable-clear-demo-cache')
    trigger.focus()

    const demoKeysBefore = listDemoKeys()
    expect(demoKeysBefore.length).toBeGreaterThan(0)
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '清理本地演示数据' })
    expect(listDemoKeys()).toEqual(demoKeysBefore)
    expect(dialog.textContent).toContain('全部本地演示数据')
    expect(dialog.textContent).toContain('已保存成果与版本')
    expect(dialog.textContent).toMatch(/对话/)
    expect(dialog.textContent).toMatch(/偏好/)
    expect(dialog.textContent).toMatch(/不可恢复/)
    expect(dialog.textContent).toMatch(/认证/)
    const cancel = within(dialog).getByRole('button', { name: '取消' })
    const confirm = within(dialog).getByRole('button', { name: '确认清理' })
    await waitFor(() => expect(cancel).toHaveFocus())
    expect(confirm).not.toHaveFocus()
    expect(confirm.className).toMatch(/ant-btn-dangerous/)

    fireEvent.click(cancel)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '清理本地演示数据' })).toBeNull())
    expect(listDemoKeys()).toEqual(demoKeysBefore)
    await waitFor(() => expect(trigger).toHaveFocus())

    fireEvent.click(trigger)
    const dialog2 = await screen.findByRole('dialog', { name: '清理本地演示数据' })
    fireEvent.keyDown(dialog2, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '清理本地演示数据' })).toBeNull())
    expect(listDemoKeys()).toEqual(demoKeysBefore)
    await waitFor(() => expect(trigger).toHaveFocus())

    fireEvent.click(trigger)
    const dialog3 = await screen.findByRole('dialog', { name: '清理本地演示数据' })
    fireEvent.click(within(dialog3).getByRole('button', { name: '确认清理' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '清理本地演示数据' })).toBeNull())
    const status = await within(panel).findByTestId('deliverable-recovery-status')
    expect(status.textContent).toContain('已清理本地演示成果缓存')
    expect(listDemoKeys()).toEqual([])
    expect(window.localStorage.getItem('ne.loginName')).toBe('auth-officer')
    expect(window.localStorage.getItem('other:system')).toBe('keep')
    await waitFor(() => expect(trigger).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)
})

// ---------- M8 左栏折叠态状态徽标 ----------

describe('M8 左栏折叠态保留 Bot 状态徽标', () => {
  function renderRail(overrides: Partial<Parameters<typeof WorkspaceLeftRail>[0]> = {}) {
    return render(
      <WorkspaceLeftRail
        bots={WORKBENCH_SEED_BOTS}
        activeBotId="clue-verification"
        hasSelectedWorkspace
        currentWorkspaceId={C.workspaceId}
        workspaces={[{ workspaceId: C.workspaceId, recordNo: C.recordNo, title: C.title }]}
        collapsed
        unreadByBot={{}}
        botStatuses={{}}
        draftBots={{}}
        onSelectBot={() => {}}
        onSelectWorkspace={() => {}}
        {...overrides}
      />,
    )
  }

  it('折叠后 streaming/failed/unread/draft 徽标与可访问名称仍在；CSS 不以 display:none 隐藏且轨宽保持 64px', () => {
    renderRail({
      botStatuses: {
        'clue-verification': 'streaming',
        'document-drafting': 'failed',
        'regulation-search': 'idle',
      },
      unreadByBot: { 'regulation-search': 7 },
    })
    const streaming = screen.getByTestId('workbench-rail-bot-clue-verification')
    expect(streaming).toHaveAccessibleName(expect.stringContaining('生成中'))
    const streamingBadge = within(streaming).getByTestId(
      'workbench-rail-bot-status-clue-verification',
    )
    expect(streamingBadge).toHaveAttribute('data-badge', 'streaming')
    expect(streamingBadge).toHaveTextContent('生成中')

    const failed = screen.getByTestId('workbench-rail-bot-document-drafting')
    expect(failed).toHaveAccessibleName(expect.stringContaining('回复生成失败'))
    const failedBadge = within(failed).getByTestId(
      'workbench-rail-bot-status-document-drafting',
    )
    expect(failedBadge).toHaveAttribute('data-badge', 'failed')
    expect(failedBadge).toHaveAttribute('aria-label', '文书起草辅助：回复生成失败')

    const unread = screen.getByTestId('workbench-rail-bot-regulation-search')
    expect(unread).toHaveAccessibleName(expect.stringContaining('未读 7 条'))
    const unreadBadge = within(unread).getByTestId(
      'workbench-rail-bot-status-regulation-search',
    )
    expect(unreadBadge).toHaveAttribute('data-badge', 'unread')
    expect(unreadBadge).toHaveTextContent('7')

    for (const bot of WORKBENCH_SEED_BOTS) {
      expect(
        screen
          .getByTestId(`workbench-rail-bot-${bot.id}`)
          .querySelectorAll('[data-badge]'),
      ).toHaveLength(1)
    }

    cleanup()
    renderRail({ draftBots: { 'document-drafting': true } })
    const draft = screen.getByTestId('workbench-rail-bot-document-drafting')
    expect(draft).toHaveAccessibleName(expect.stringContaining('草稿'))
    const draftBadge = within(draft).getByTestId(
      'workbench-rail-bot-status-document-drafting',
    )
    expect(draftBadge).toHaveAttribute('data-badge', 'draft')
    expect(draftBadge).toHaveTextContent('草稿')

    const webRoot =
      [process.cwd(), join(process.cwd(), 'apps', 'web')].find((dir) => {
        try {
          readFileSync(join(dir, 'src', 'index.css'))
          return true
        } catch {
          return false
        }
      }) ?? process.cwd()
    const css = readFileSync(join(webRoot, 'src', 'index.css'), 'utf8').replace(
      /\/\*[\s\S]*?\*\//g,
      '',
    )
    expect(css).toMatch(/\.ne-workbench__rail--collapsed\s*\{[^}]*width:\s*64px/)
    expect(css).not.toMatch(
      /\.ne-workbench__rail--collapsed\s+\.ne-workbench__rail-bot-status[^{]*\{[^}]*display:\s*none/,
    )
  })
})

// ---------- M9 版本冲突确认页安全焦点 ----------

describe('M9 版本冲突放弃修改确认页焦点与播报', () => {
  it('进入确认页聚焦返回且危险按钮不自动聚焦；阶段有 status 播报；Enter 不丢草稿；返回回选择页；Esc 取消；确认才执行', async () => {
    const onKeepMineAsNew = vi.fn()
    const onDiscardAndLoadLatest = vi.fn()
    const onCancel = vi.fn()
    const view = render(
      <VersionConflictModal
        open
        baseVersionNumber={1}
        latestVersionNumber={2}
        limitReached={false}
        error={null}
        onKeepMineAsNew={onKeepMineAsNew}
        onDiscardAndLoadLatest={onDiscardAndLoadLatest}
        onCancel={onCancel}
      />,
    )
    const dialog = await screen.findByRole('dialog', { name: '版本冲突' })
    fireEvent.click(
      within(dialog).getByRole('button', { name: '放弃我的修改并加载最新版本' }),
    )
    const confirm = await screen.findByTestId('deliverable-conflict-discard-confirm')
    const back = within(confirm).getByRole('button', { name: '返回' })
    const danger = within(confirm).getByRole('button', { name: '确认放弃并加载最新版本' })
    await waitFor(() => expect(back).toHaveFocus())
    expect(danger).not.toHaveFocus()
    expect(within(confirm).getByRole('status').textContent).toMatch(/确认放弃/)

    // Enter 聚焦在返回：不触发放弃
    fireEvent.keyDown(back, { key: 'Enter' })
    expect(onDiscardAndLoadLatest).not.toHaveBeenCalled()
    expect(confirm).toBeInTheDocument()

    fireEvent.click(back)
    await waitFor(() => expect(screen.queryByTestId('deliverable-conflict-discard-confirm')).toBeNull())
    expect(
      within(dialog).getByRole('button', { name: '保留我的修改并另存为新版本' }),
    ).toBeInTheDocument()

    fireEvent.click(
      within(dialog).getByRole('button', { name: '放弃我的修改并加载最新版本' }),
    )
    const confirmAgain = await screen.findByTestId('deliverable-conflict-discard-confirm')
    fireEvent.click(
      within(confirmAgain).getByRole('button', { name: '确认放弃并加载最新版本' }),
    )
    expect(onDiscardAndLoadLatest).toHaveBeenCalledTimes(1)
    expect(onKeepMineAsNew).not.toHaveBeenCalled()

    onCancel.mockClear()
    fireEvent.keyDown(confirmAgain, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
    view.unmount()
  })
})

// ---------- M10 恢复旧版本与未保存草稿确认 ----------

function versionIdOf(versionNumber: number): string {
  return `f8000000-0000-4000-8000-${String(versionNumber).padStart(12, '0')}`
}

function installCVersions(): void {
  bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
  const base = readWorkspaceData(C.workspaceId, { storage: window.localStorage }).data!
  const original = base.deliverables.find((item) => item.id === C.deliverableId)!
  const specs = [
    { versionNumber: 1, markdown: '# 第一版旧正文\n\n旧版核查结论', note: '初稿' },
    { versionNumber: 2, markdown: '# 第二版正文\n\n补充核查情况', note: '补充核查' },
    { versionNumber: 3, markdown: '# 最新正文\n\n最终结论', note: '最终稿' },
  ]
  const versions: DeliverableVersion[] = specs.map((spec) =>
    DeliverableVersionSchema.parse({
      id: versionIdOf(spec.versionNumber),
      deliverableId: C.deliverableId,
      workspaceId: C.workspaceId,
      versionNumber: spec.versionNumber,
      note: spec.note,
      content: { kind: 'markdown', markdown: spec.markdown },
      savedBy: { id: HANDLER2, displayName: '吴磊', kind: 'user' },
      createdAt: `2026-03-01T0${spec.versionNumber}:00:00.000Z`,
    }),
  )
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
              latestVersionNumber: 3,
              revision: 4,
              updatedAt: latest.createdAt,
            }
          : item,
      ),
      versions,
    },
    { storage: window.localStorage },
  )
}

describe('M10 恢复旧版本未保存草稿确认', () => {
  it('有未保存草稿时点恢复先弹确认：取消保留编辑与草稿，确认后恢复并清草稿', async () => {
    installCVersions()
    const { requests } = renderDemo({
      path: workspacePath(C.workspaceId),
      actorId: HANDLER2,
    })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-3')
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    const textarea = within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '# 当前未保存草稿\n\n尚未保存' } })
    await waitFor(() =>
      expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull(),
    )
    const restoreRequests = () =>
      requests.filter(
        (item) =>
          item.method === 'POST' &&
          item.url.pathname ===
            `/api/workbench/deliverables/${C.deliverableId}/versions/${versionIdOf(1)}/restore`,
      )
    const restoreButton = within(panel).getByRole('button', { name: '恢复 v1' })
    restoreButton.focus()
    fireEvent.click(restoreButton)
    const dialog = await screen.findByRole('dialog', { name: '恢复版本确认' })
    expect(dialog.textContent).toContain('未保存的草稿与编辑')
    expect(dialog.textContent).toContain('导出')
    expect(restoreRequests()).toHaveLength(0)
    const cancel = within(dialog).getByRole('button', { name: '取消' })
    await waitFor(() => expect(cancel).toHaveFocus())
    fireEvent.click(cancel)
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '恢复版本确认' })).toBeNull())
    expect(
      (within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value,
    ).toBe('# 当前未保存草稿\n\n尚未保存')
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v3')
    expect(restoreRequests()).toHaveLength(0)
    await waitFor(() => expect(restoreButton).toHaveFocus())

    fireEvent.click(within(panel).getByRole('button', { name: '恢复 v1' }))
    const dialogAgain = await screen.findByRole('dialog', { name: '恢复版本确认' })
    fireEvent.click(within(dialogAgain).getByRole('button', { name: '确认恢复为 v1' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '恢复版本确认' })).toBeNull())
    await within(panel).findByTestId('deliverable-version-row-4')
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v4'),
    )
    expect(within(panel).getByTestId('deliverable-preview').textContent).toContain('第一版旧正文')
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).toBeNull()
    expect(within(panel).queryByLabelText('Markdown 正文')).toBeNull()
    expect(restoreRequests()).toHaveLength(1)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('无未保存草稿时直接恢复不弹确认', async () => {
    installCVersions()
    const { requests } = renderDemo({
      path: workspacePath(C.workspaceId),
      actorId: HANDLER2,
    })
    await waitForWorkspaceTitle(C.recordNo, C.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-3')
    fireEvent.click(within(panel).getByRole('button', { name: '恢复 v1' }))
    expect(screen.queryByRole('dialog', { name: '恢复版本确认' })).toBeNull()
    await waitFor(() =>
      expect(
        requests.some(
          (item) =>
            item.method === 'POST' &&
            item.url.pathname ===
              `/api/workbench/deliverables/${C.deliverableId}/versions/${versionIdOf(1)}/restore`,
        ),
      ).toBe(true),
    )
    await within(panel).findByTestId('deliverable-version-row-4')
  }, SLOW_QEMU_TIMEOUT_MS)
})

// ---------- M11 离开确认列出受影响成果标题与数量 ----------

describe('M11 离开确认列出受影响成果标题与数量', () => {
  const SECOND_ID = D.pointsId

  function GuardHarness({
    titles,
    onChoice,
  }: {
    titles?: Readonly<Record<string, string>>
    onChoice: (choice: UnsavedDraftsLeaveChoice) => void
  }) {
    const guard = useUnsavedDeliverableDraftsGuard({
      userId: HANDLER2,
      workspaceId: C.workspaceId,
      enabled: true,
      deliverableTitles: titles,
    })
    return (
      <div>
        <button
          type="button"
          data-testid="leave-trigger"
          onClick={(event) => guard.requestLeave(onChoice, { returnFocusTo: event.currentTarget })}
        >
          执行离开动作
        </button>
        <UnsavedDraftsLeaveModal {...guard.modal} />
      </div>
    )
  }

  function seedTwoDrafts(): void {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeDeliverableDraft(HANDLER2, {
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: C.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: '第一份草稿' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })
    writeDeliverableDraft(HANDLER2, {
      workspaceId: C.workspaceId,
      deliverableId: SECOND_ID,
      baseVersionId: null,
      baseVersionNumber: 0,
      content: { kind: 'markdown', markdown: '第二份草稿' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })
  }

  it('传入标题映射时弹窗列出两份标题与数量，三选一与 Esc 行为不回归', async () => {
    seedTwoDrafts()
    const choices: UnsavedDraftsLeaveChoice[] = []
    render(
      <GuardHarness
        titles={{ [C.deliverableId]: '核查材料', [SECOND_ID]: '核查要点表' }}
        onChoice={(choice) => choices.push(choice)}
      />,
    )
    const trigger = screen.getByTestId('leave-trigger')
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '离开确认' })
    expect(dialog.textContent).toContain('2 份')
    const list = within(dialog).getByTestId('unsaved-drafts-list')
    expect(list.textContent).toContain('核查材料')
    expect(list.textContent).toContain('核查要点表')
    expect(within(dialog).getByRole('button', { name: '保留草稿并离开' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '放弃草稿并离开' })).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeInTheDocument()
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '离开确认' })).toBeNull())
    expect(choices).toEqual([])
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, SECOND_ID)).not.toBeNull()
  })

  it('无法得到标题时回退显示成果 ID 与数量', async () => {
    seedTwoDrafts()
    render(<GuardHarness onChoice={() => {}} />)
    fireEvent.click(screen.getByTestId('leave-trigger'))
    const dialog = await screen.findByRole('dialog', { name: '离开确认' })
    expect(dialog.textContent).toContain('2 份')
    const list = within(dialog).getByTestId('unsaved-drafts-list')
    expect(list.textContent).toContain(C.deliverableId)
    expect(list.textContent).toContain(SECOND_ID)
  })

  it('真实工作区弹窗列出受影响成果标题', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeDeliverableDraft(HANDLER1, {
      workspaceId: D.workspaceId,
      deliverableId: D.materialId,
      baseVersionId: 'f2000000-0000-4000-8000-000000000004',
      baseVersionNumber: 3,
      content: { kind: 'markdown', markdown: '材料草稿' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })
    writeDeliverableDraft(HANDLER1, {
      workspaceId: D.workspaceId,
      deliverableId: D.pointsId,
      baseVersionId: 'f2000000-0000-4000-8000-000000000008',
      baseVersionNumber: 2,
      content: { kind: 'markdown', markdown: '要点草稿' },
      updatedAt: '2026-03-12T00:00:00.000Z',
    })
    renderDemo({ path: workspacePath(D.workspaceId), actorId: HANDLER1 })
    const record = D.record!
    await waitForWorkspaceTitle(record.clueNo, record.title)
    fireEvent.click(screen.getByTestId('back-to-workbench'))
    const dialog = await screen.findByRole('dialog', { name: '离开确认' })
    expect(dialog.textContent).toContain('2 份')
    const list = within(dialog).getByTestId('unsaved-drafts-list')
    expect(list.textContent).toContain('核查材料')
    expect(list.textContent).toContain(
      WORKBENCH_BOT_DELIVERABLE_TARGETS.verificationPoints.title,
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})

// ---------- M12 成果切换器 listbox 键盘交互 ----------

describe('M12 成果切换器 listbox 键盘与关闭行为', () => {
  it('触发器 Enter/Space/ArrowDown 打开并聚焦当前项；方向键/Home/End 移动；roving tabindex；Enter/Space 选择后回触发器；Esc 关闭回触发器；点外关闭；有 aria-hidden 指示', async () => {
    const record = WORKBENCH_SEED_RECORDS.clues.find(
      (item) => item.id === WORKBENCH_CLUE_IDS.d,
    )!
    renderDemo({ path: workspacePath(D.workspaceId), actorId: HANDLER1 })
    await waitForWorkspaceTitle(record.clueNo, record.title)
    const { panel } = await openPanel()
    const trigger = within(panel).getByTestId('deliverable-switcher-trigger')
    const caret = trigger.querySelector('[data-testid="deliverable-switcher-caret"]')
    expect(caret).not.toBeNull()
    expect(caret).toHaveAttribute('aria-hidden', 'true')

    // ArrowDown 打开并聚焦当前选中项
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const listbox = await within(panel).findByRole('listbox', { name: '成果切换器' })
    const options = within(listbox).getAllByRole('option')
    expect(options.length).toBeGreaterThanOrEqual(3)
    const selectedIndex = options.findIndex((item) => item.getAttribute('aria-selected') === 'true')
    expect(selectedIndex).toBeGreaterThanOrEqual(0)
    await waitFor(() => expect(options[selectedIndex]!).toHaveFocus())
    expect(options.filter((item) => item.tabIndex === 0)).toHaveLength(1)
    expect(options[selectedIndex]!.tabIndex).toBe(0)

    // ArrowDown / ArrowUp / End / Home 移动焦点且保持 roving tabindex
    const afterDown = (selectedIndex + 1) % options.length
    fireEvent.keyDown(options[selectedIndex]!, { key: 'ArrowDown' })
    await waitFor(() => expect(options[afterDown]!).toHaveFocus())
    expect(options.filter((item) => item.tabIndex === 0)).toHaveLength(1)
    expect(options[afterDown]!.tabIndex).toBe(0)
    fireEvent.keyDown(options[afterDown]!, { key: 'ArrowUp' })
    await waitFor(() => expect(options[selectedIndex]!).toHaveFocus())
    fireEvent.keyDown(options[selectedIndex]!, { key: 'End' })
    await waitFor(() => expect(options[options.length - 1]!).toHaveFocus())
    fireEvent.keyDown(options[options.length - 1]!, { key: 'Home' })
    await waitFor(() => expect(options[0]!).toHaveFocus())

    // Escape 关闭并归还焦点到触发器
    fireEvent.keyDown(options[0]!, { key: 'Escape' })
    await waitFor(() => expect(within(panel).queryByRole('listbox')).toBeNull())
    expect(trigger).toHaveFocus()

    // Enter 打开并聚焦当前项，Space 选择另一份后焦点回触发器且标题更新
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'Enter' })
    const listbox2 = await within(panel).findByRole('listbox', { name: '成果切换器' })
    const options2 = within(listbox2).getAllByRole('option')
    const selected2 = options2.find((item) => item.getAttribute('aria-selected') === 'true')!
    await waitFor(() => expect(selected2).toHaveFocus())
    const target = options2.find((item) => item.getAttribute('aria-selected') !== 'true')!
    const targetTitle = target.querySelector('.ne-deliverable-option__title')!.textContent ?? ''
    fireEvent.keyDown(target, { key: ' ' })
    await waitFor(() => expect(within(panel).queryByRole('listbox')).toBeNull())
    expect(trigger).toHaveFocus()
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-title').textContent).toBe(targetTitle),
    )

    // 鼠标点击触发器打开；点外部关闭
    trigger.focus()
    fireEvent.click(trigger)
    await within(panel).findByRole('listbox', { name: '成果切换器' })
    fireEvent.mouseDown(document.body)
    await waitFor(() => expect(within(panel).queryByRole('listbox')).toBeNull())

    // Space 打开并聚焦当前项；Tab 不遍历所有 option（仅 active option tabIndex=0）
    trigger.focus()
    fireEvent.keyDown(trigger, { key: ' ' })
    const listbox3 = await within(panel).findByRole('listbox', { name: '成果切换器' })
    const options3 = within(listbox3).getAllByRole('option')
    expect(options3.filter((item) => item.tabIndex === 0)).toHaveLength(1)
    const active3 = options3.find((item) => item.tabIndex === 0)!
    await waitFor(() => expect(active3).toHaveFocus())
    // 鼠标点击选择仍工作
    const other = options3.find((item) => item !== active3)!
    fireEvent.click(other)
    await waitFor(() => expect(within(panel).queryByRole('listbox')).toBeNull())
    expect(trigger).toHaveFocus()
  }, SLOW_QEMU_TIMEOUT_MS)
})
