// 对话长历史、草稿、未读与滚动恢复页面集成测试（#205 / WB-BOT-07/08/09、WB-A11Y-10）：
// 真实 BusinessApp + demo fetch + RTK Query + 无头运行时 + localStorage/sessionStorage。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import {
  WORKBENCH_CONVERSATION_SCRIPTS,
  WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS,
  type BotId,
} from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import {
  readConversationDraft,
  readWorkspaceConversationDrafts,
  writeConversationDraft,
} from '../src/workbench/conversation-drafts.js'
import {
  readConversationScrollPosition,
  writeConversationScrollPosition,
} from '../src/workbench/conversation-scroll.js'
import {
  readUnreadEntry,
  readWorkspaceUnreadTotal,
  writeConversationUnreadEntry,
} from '../src/workbench/conversation-unread.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { readRecordsStore, writeRecordsStore } from '../src/workbench/records-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_SEED_D_AUX_BOT_ID,
  WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS,
  WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT,
  WORKBENCH_SEED_D_UNREAD,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

// 保留真实定时器用于让 React 调度/微任务落地的宏任务让渡；假定时器仅推进流式切片。
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis)

const D_WORKSPACE = WORKBENCH_WORKSPACE_IDS.d
const C_WORKSPACE = WORKBENCH_WORKSPACE_IDS.c
const F2_WORKSPACE = WORKBENCH_WORKSPACE_IDS.f2
const LONG_BOT = WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID
const DRAFTING_BOT = WORKBENCH_SEED_D_AUX_BOT_ID
const VERIFY_BOT: BotId = 'clue-verification'
const INTERVAL = WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS
const FIXED_NOW = '2026-12-01T00:00:00.000Z'

const prototypeRestores: Array<() => void> = []

afterEach(() => {
  while (prototypeRestores.length > 0) prototypeRestores.pop()?.()
  cleanup()
  forgetAccessToken()
  vi.useRealTimers()
  setApiFetch(undefined)
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface DeferredGate {
  readonly waitForPending: () => Promise<void>
  releaseAll: () => void
  pendingCount: () => number
  push: (resolve: () => void) => void
}

function createGate(): DeferredGate {
  const resolvers: Array<() => void> = []
  const waiters: Array<() => void> = []
  return {
    waitForPending: async () => {
      if (resolvers.length > 0) return
      await new Promise<void>((resolve) => {
        waiters.push(resolve)
      })
    },
    releaseAll: () => {
      while (resolvers.length > 0) {
        resolvers.shift()?.()
        while (waiters.length > 0) waiters.shift()?.()
      }
    },
    pendingCount: () => resolvers.length,
    push: (resolve: () => void) => {
      resolvers.push(resolve)
      while (waiters.length > 0) waiters.shift()?.()
    },
  }
}

interface RenderOptions {
  path: string
  actorId?: string
  gateBeforeMessages?: DeferredGate
}

interface RecordedRequest {
  readonly url: URL
  readonly method: string
  readonly body: unknown
}

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('conversation-state-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'conversation-state-officer',
        displayName: '对话状态测试用户',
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
  const requests: RecordedRequest[] = []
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
    if (
      options.gateBeforeMessages &&
      method === 'GET' &&
      url.pathname.endsWith('/messages') &&
      url.searchParams.has('before')
    ) {
      await new Promise<void>((resolve) => {
        options.gateBeforeMessages!.push(resolve)
      })
    }
    return baseDemo(input, init)
  }
  const view = render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
  return { ...view, requests }
}

async function flush() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      nativeSetTimeout(() => resolve(), 0)
    })
  })
  await act(async () => {
    await new Promise<void>((resolve) => {
      nativeSetTimeout(() => resolve(), 0)
    })
  })
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  await flush()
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

function workspacePath(workspaceId: string, botId: string): string {
  return `/workbench/workspaces/${workspaceId}/bots/${botId}`
}

function messageNodes(): NodeListOf<Element> {
  return document.querySelectorAll('.ne-workbench__message')
}

async function waitForMessagesLoaded() {
  await waitForAssertion(() => {
    expect(screen.queryByText('正在加载对话…')).toBeNull()
    expect(document.querySelector('.ne-workbench__messages')).not.toBeNull()
  })
}

interface ScrollMetrics {
  setScrollTop: (value: number) => void
  readonly scrollTop: () => number
}

function installScrollMetrics(
  container: HTMLElement,
  input: { clientHeight: number; scrollHeight: number | (() => number); scrollTop: number },
): ScrollMetrics {
  let top = input.scrollTop
  Object.defineProperty(container, 'clientHeight', {
    configurable: true,
    get: () => input.clientHeight,
  })
  Object.defineProperty(container, 'scrollHeight', {
    configurable: true,
    get: () => (typeof input.scrollHeight === 'function' ? input.scrollHeight() : input.scrollHeight),
  })
  Object.defineProperty(container, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value
    },
  })
  return {
    setScrollTop: (value: number) => {
      top = value
    },
    scrollTop: () => top,
  }
}

/** 在元素挂载前模拟滚动视口：覆盖 HTMLElement 原型尺寸与各自 scrollTop 存储。 */
function overridePrototypeScroll(input: {
  scrollHeight: number
  clientHeight: number
  offsetTop?: number
}): void {
  const tops = new WeakMap<HTMLElement, number>()
  const proto = HTMLElement.prototype
  const originalScrollHeight = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
  const originalClientHeight = Object.getOwnPropertyDescriptor(proto, 'clientHeight')
  const originalScrollTop = Object.getOwnPropertyDescriptor(proto, 'scrollTop')
  const originalOffsetTop = Object.getOwnPropertyDescriptor(proto, 'offsetTop')
  Object.defineProperty(proto, 'scrollHeight', {
    configurable: true,
    get: () => input.scrollHeight,
  })
  Object.defineProperty(proto, 'clientHeight', {
    configurable: true,
    get: () => input.clientHeight,
  })
  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      return tops.get(this) ?? 0
    },
    set(this: HTMLElement, value: number) {
      tops.set(this, value)
    },
  })
  if (input.offsetTop !== undefined) {
    Object.defineProperty(proto, 'offsetTop', {
      configurable: true,
      get: () => input.offsetTop,
    })
  }
  prototypeRestores.push(() => {
    if (originalScrollHeight) Object.defineProperty(proto, 'scrollHeight', originalScrollHeight)
    else delete (proto as unknown as Record<string, unknown>)['scrollHeight']
    if (originalClientHeight) Object.defineProperty(proto, 'clientHeight', originalClientHeight)
    else delete (proto as unknown as Record<string, unknown>)['clientHeight']
    if (originalScrollTop) Object.defineProperty(proto, 'scrollTop', originalScrollTop)
    else delete (proto as unknown as Record<string, unknown>)['scrollTop']
    if (originalOffsetTop) Object.defineProperty(proto, 'offsetTop', originalOffsetTop)
    else delete (proto as unknown as Record<string, unknown>)['offsetTop']
  })
}

function messagesContainer(): HTMLElement {
  return document.querySelector('.ne-workbench__messages') as HTMLElement
}

async function openWorkspace(path: string, actorId: string, gate?: DeferredGate) {
  const view = renderDemo({ path, actorId, gateBeforeMessages: gate })
  await waitForAssertion(() => {
    expect(screen.queryByText('正在加载工作区…')).toBeNull()
    expect(document.querySelector('.ne-workbench__conversation')).not.toBeNull()
  })
  await waitForMessagesLoaded()
  return view
}

describe('长历史游标分页（WB-BOT-07）', () => {
  it('初始最近 20 条按时间正序；只读场景滚动到顶与点击顶部按钮以 before 分页，loading/锚点/焦点/无更早保持', async () => {
    const gateWithPush = createGate()
    const { requests } = renderDemo({
      path: workspacePath(D_WORKSPACE, LONG_BOT),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
      gateBeforeMessages: gateWithPush,
    })
    await waitForMessagesLoaded()

    expect(messageNodes()).toHaveLength(20)
    const initial = Array.from(messageNodes())
    expect(initial[0]!.getAttribute('data-message-id')).toBe(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[40],
    )
    expect(initial[19]!.getAttribute('data-message-id')).toBe(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[59],
    )
    // 只读：无输入框，但可加载历史
    expect(screen.queryByRole('textbox')).toBeNull()
    const loadButton = screen.getByRole('button', { name: '加载更早消息' })
    expect(screen.queryByText('没有更早的消息了')).toBeNull()

    const container = document.querySelector('.ne-workbench__messages') as HTMLElement
    const metrics = installScrollMetrics(container, {
      clientHeight: 300,
      scrollHeight: () => messageNodes().length * 60,
      scrollTop: 0,
    })
    loadButton.focus()
    expect(loadButton).toHaveFocus()

    // 滚动到顶部触发加载；加载期间顶部 loading 与 aria-busy，请求带 before 游标
    fireEvent.scroll(container)
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '正在加载更早消息…' })).toBeInTheDocument()
    })
    expect(container).toHaveAttribute('aria-busy', 'true')
    await waitForAssertion(() => {
      const beforeRequest = requests.find(
        (item) =>
          item.method === 'GET' &&
          item.url.pathname.endsWith('/messages') &&
          item.url.searchParams.has('before'),
      )
      expect(beforeRequest?.url.searchParams.get('before')).toBe(
        WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[40],
      )
      expect(beforeRequest?.url.searchParams.get('limit')).toBe('20')
    })
    expect(gateWithPush.pendingCount()).toBe(1)
    gateWithPush.releaseAll()

    await waitForAssertion(() => {
      expect(messageNodes()).toHaveLength(40)
      expect(screen.getByRole('button', { name: '加载更早消息' })).toBeInTheDocument()
    })
    const afterFirst = Array.from(messageNodes())
    expect(afterFirst[0]!.getAttribute('data-message-id')).toBe(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[20],
    )
    expect(afterFirst[39]!.getAttribute('data-message-id')).toBe(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[59],
    )
    // 视口锚点保持：旧 scrollHeight=1200，新=2400，旧 scrollTop=0 → 1200
    expect(metrics.scrollTop()).toBe(1200)
    expect(loadButton).toHaveFocus()
    expect(container).toHaveAttribute('aria-busy', 'false')

    // 第二次点击顶部按钮加载最早 20 条
    const previousScrollTop = metrics.scrollTop()
    fireEvent.click(loadButton)
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '正在加载更早消息…' })).toBeInTheDocument()
    })
    await waitForAssertion(() => {
      expect(gateWithPush.pendingCount()).toBe(1)
    })
    gateWithPush.releaseAll()
    await waitForAssertion(() => {
      expect(messageNodes()).toHaveLength(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT)
      expect(screen.getByText('没有更早的消息了')).toBeInTheDocument()
    })
    const all = Array.from(messageNodes())
    expect(all[0]!.getAttribute('data-message-id')).toBe(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[0],
    )
    expect(all[59]!.getAttribute('data-message-id')).toBe(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[59],
    )
    expect(metrics.scrollTop()).toBe(previousScrollTop + 1200)
    const exhausted = screen.getByRole('button', { name: '没有更早的消息了' })
    expect(exhausted).toHaveAttribute('aria-disabled', 'true')
    expect(exhausted).toHaveFocus()

    // 已无更早：再次点击不发请求
    const beforeRequests = requests.filter(
      (item) => item.method === 'GET' && item.url.searchParams.has('before'),
    ).length
    fireEvent.click(exhausted)
    await flush()
    expect(
      requests.filter((item) => item.method === 'GET' && item.url.searchParams.has('before'))
        .length,
    ).toBe(beforeRequests)
    expect(beforeRequests).toBe(2)
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('对话草稿生命周期与隔离（WB-BOT-08）', () => {
  it('按「用户 + 工作区 + Bot」自动暂存；切换 Bot 与刷新恢复；左栏 Bot 项显示草稿', async () => {
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    await openWorkspace(workspacePath(C_WORKSPACE, VERIFY_BOT), handler2)
    const input = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })

    fireEvent.change(input, { target: { value: '第一份草稿' } })
    expect(readConversationDraft(handler2, C_WORKSPACE, VERIFY_BOT)).toMatchObject({
      workspaceId: C_WORKSPACE,
      botId: VERIFY_BOT,
      content: '第一份草稿',
    })
    expect(within(rail).getByTestId('workbench-rail-bot-status-clue-verification')).toHaveTextContent(
      '草稿',
    )
    expect(within(rail).getByTestId('workbench-rail-bot-status-clue-verification')).toHaveAttribute(
      'data-badge',
      'draft',
    )

    // 切换 Bot：另一对话无草稿；各自独立暂存
    fireEvent.click(within(rail).getByTestId('workbench-rail-bot-document-drafting'))
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2, name: '文书起草辅助' })).toBeInTheDocument()
      expect(screen.queryByText('正在加载对话…')).toBeNull()
    })
    const draftingInput = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    expect(draftingInput.value).toBe('')
    expect(
      within(rail).queryByTestId('workbench-rail-bot-status-document-drafting'),
    ).toBeNull()
    fireEvent.change(draftingInput, { target: { value: '第二份草稿' } })
    expect(readConversationDraft(handler2, C_WORKSPACE, 'document-drafting')).toMatchObject({
      content: '第二份草稿',
    })
    expect(
      within(rail).getByTestId('workbench-rail-bot-status-document-drafting'),
    ).toHaveTextContent('草稿')

    // 切回第一个 Bot：恢复该键草稿
    fireEvent.click(within(rail).getByTestId('workbench-rail-bot-clue-verification'))
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2, name: '线索核查辅助' })).toBeInTheDocument()
      expect(
        (screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement).value,
      ).toBe('第一份草稿')
    })
    expect(within(rail).getByTestId('workbench-rail-bot-status-clue-verification')).toHaveTextContent(
      '草稿',
    )

    // 模拟刷新：保留 localStorage/sessionStorage，重新装配 App 后恢复草稿
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    await openWorkspace(workspacePath(C_WORKSPACE, VERIFY_BOT), handler2)
    expect(
      (screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement).value,
    ).toBe('第一份草稿')
    expect(
      within(screen.getByRole('complementary', { name: 'Bot 与工作区' })).getByTestId(
        'workbench-rail-bot-status-clue-verification',
      ),
    ).toHaveTextContent('草稿')

    // 切换工作区：新工作区不串用草稿；切回原工作区恢复原草稿
    const refreshedRail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    const eWorkspaceId = WORKBENCH_WORKSPACE_IDS.e
    await waitForAssertion(() => {
      expect(
        within(refreshedRail).getByTestId(`workbench-rail-workspace-${eWorkspaceId}`),
      ).toBeInTheDocument()
    })
    fireEvent.click(within(refreshedRail).getByTestId(`workbench-rail-workspace-${eWorkspaceId}`))
    await waitForAssertion(() => {
      expect(window.location.pathname).toContain(`/workspaces/${eWorkspaceId}/bots/`)
      expect(screen.queryByText('正在加载工作区…')).toBeNull()
      expect(screen.getByRole('textbox', { name: '输入消息' })).toBeInTheDocument()
    })
    const eInput = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    expect(eInput.value).toBe('')
    fireEvent.change(eInput, { target: { value: '另一工作区草稿' } })
    expect(
      readConversationDraft(handler2, eWorkspaceId, 'clue-verification'),
    ).toMatchObject({ content: '另一工作区草稿' })
    fireEvent.click(
      within(screen.getByRole('complementary', { name: 'Bot 与工作区' })).getByTestId(
        `workbench-rail-workspace-${C_WORKSPACE}`,
      ),
    )
    await waitForAssertion(() => {
      expect(window.location.pathname).toContain(`/workspaces/${C_WORKSPACE}/bots/`)
      expect(
        (screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement).value,
      ).toBe('第一份草稿')
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('发送成功后清空该键草稿与左栏草稿标识', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    await openWorkspace(workspacePath(C_WORKSPACE, VERIFY_BOT), handler2)
    const input = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '发送后应清空' } })
    expect(readConversationDraft(handler2, C_WORKSPACE, VERIFY_BOT)).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
    })
    expect(input.value).toBe('')
    expect(readConversationDraft(handler2, C_WORKSPACE, VERIFY_BOT)).toBeNull()

    const script = WORKBENCH_CONVERSATION_SCRIPTS[VERIFY_BOT][0]!
    await advance(INTERVAL * (script.chunks.length + 2))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
    })
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    expect(within(rail).queryByTestId('workbench-rail-bot-status-clue-verification')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('转派不交接：新承办人看不到旧草稿，原承办人失权后不可续写；只读不加载遗留草稿', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    await openWorkspace(workspacePath(D_WORKSPACE, VERIFY_BOT), handler1)
    const input = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '原承办人未发送草稿' } })
    expect(readConversationDraft(handler1, D_WORKSPACE, VERIFY_BOT)).toMatchObject({
      content: '原承办人未发送草稿',
    })
    expect(
      within(screen.getByRole('complementary', { name: 'Bot 与工作区' })).getByTestId(
        'workbench-rail-bot-status-clue-verification',
      ),
    ).toHaveTextContent('草稿')

    // 模拟转派：仅变更 records 中的承办人（已保存工作区与个人草稿键原样保留）
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    const records = readRecordsStore({ storage: window.localStorage })
    expect(records.status).toBe('ok')
    writeRecordsStore(
      {
        ...records.data,
        clues: records.data.clues.map((clue) =>
          clue.id === WORKBENCH_CLUE_IDS.d
            ? { ...clue, assigneeId: handler2, revision: clue.revision + 1 }
            : clue,
        ),
      },
      { storage: window.localStorage, now: '2026-12-02T00:00:00.000Z' },
    )

    // 新承办人：可编辑但看不到原承办人草稿，也无自己的草稿
    await openWorkspace(workspacePath(D_WORKSPACE, VERIFY_BOT), handler2)
    const newInput = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    expect(newInput.value).toBe('')
    expect(readWorkspaceConversationDrafts(handler2, D_WORKSPACE)).toEqual({})
    expect(
      within(screen.getByRole('complementary', { name: 'Bot 与工作区' })).queryByTestId(
        'workbench-rail-bot-status-clue-verification',
      ),
    ).toBeNull()
    // 旧草稿仍只在原承办人自己的键下，未被复制或交接
    expect(readConversationDraft(handler1, D_WORKSPACE, VERIFY_BOT)).toMatchObject({
      content: '原承办人未发送草稿',
    })

    // 原承办人：失去工作区访问权，不能查看或续写旧草稿
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: workspacePath(D_WORKSPACE, VERIFY_BOT), actorId: handler1 })
    await waitForAssertion(() => {
      expect(
        screen.getByRole('heading', { level: 1, name: '无权访问或记录不存在' }),
      ).toBeInTheDocument()
    })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(document.body.textContent ?? '').not.toContain('原承办人未发送草稿')

    // 只读场景不加载遗留草稿进入输入（不渲染输入且不改写/删除草稿）
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    writeConversationDraft(WORKBENCH_ACTOR_IDS.supervisor, {
      workspaceId: D_WORKSPACE,
      botId: LONG_BOT,
      content: '只读遗留草稿',
      updatedAt: FIXED_NOW,
    })
    await openWorkspace(workspacePath(D_WORKSPACE, LONG_BOT), WORKBENCH_ACTOR_IDS.supervisor)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(document.body.textContent ?? '').not.toContain('只读遗留草稿')
    expect(screen.queryByText('草稿')).toBeNull()
    expect(
      readConversationDraft(WORKBENCH_ACTOR_IDS.supervisor, D_WORKSPACE, LONG_BOT),
    ).toMatchObject({ content: '只读遗留草稿' })
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('未读、分割线与滚动恢复（WB-BOT-09）', () => {
  it('种子未读：切回对话定位首条未读并显示新消息分割线；滚动到底部清除；主管只读只清自己的未读', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    await openWorkspace(workspacePath(D_WORKSPACE, DRAFTING_BOT), handler1)

    // 种子未读：文书起草辅助有 failed 回复（主标识优先显示失败警示），工作区聚合显示未读 1
    expect(screen.getByText('新消息')).toBeInTheDocument()
    const divider = screen.getByTestId('workbench-unread-divider')
    expect(divider.nextElementSibling?.getAttribute('data-message-id')).toBe(
      WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
    )
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    expect(within(rail).getByTestId('workbench-rail-bot-status-document-drafting')).toHaveTextContent(
      '失败',
    )
    expect(within(rail).getByTestId('workbench-rail-unread')).toHaveTextContent('未读 1')
    expect(readUnreadEntry(handler1, D_WORKSPACE, DRAFTING_BOT)).toMatchObject({ count: 1 })
    expect(
      readWorkspaceUnreadTotal(handler1, D_WORKSPACE),
    ).toBe(WORKBENCH_SEED_D_UNREAD.count)

    // 主管只读查看：设置主管自己的未读 2；可定位未读分割线
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    writeConversationUnreadEntry(
      supervisor,
      {
        workspaceId: D_WORKSPACE,
        botId: DRAFTING_BOT,
        count: 2,
        firstUnreadMessageId: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
        updatedAt: FIXED_NOW,
      },
      { storage: window.localStorage },
    )
    await openWorkspace(workspacePath(D_WORKSPACE, DRAFTING_BOT), supervisor)
    expect(screen.getByTestId('workbench-unread-divider')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    const supervisorRail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    expect(within(supervisorRail).getByTestId('workbench-rail-unread')).toHaveTextContent('未读 2')
    // 承办人未读未被主管查看影响
    expect(readUnreadEntry(handler1, D_WORKSPACE, DRAFTING_BOT)).toMatchObject({ count: 1 })

    const container = messagesContainer()
    installScrollMetrics(container, { clientHeight: 300, scrollHeight: 1000, scrollTop: 700 })
    fireEvent.scroll(container)
    await waitForAssertion(() => {
      expect(readUnreadEntry(supervisor, D_WORKSPACE, DRAFTING_BOT)).toBeNull()
      expect(screen.queryByTestId('workbench-unread-divider')).toBeNull()
    })
    expect(within(supervisorRail).getByTestId('workbench-rail-unread')).toHaveTextContent('未读 0')
    expect(readUnreadEntry(handler1, D_WORKSPACE, DRAFTING_BOT)).toMatchObject({ count: 1 })

    // 切回承办人：自己的未读仍在，滚动到底部后清除
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    await openWorkspace(workspacePath(D_WORKSPACE, DRAFTING_BOT), handler1)
    expect(screen.getByTestId('workbench-unread-divider')).toBeInTheDocument()
    const handlerContainer = messagesContainer()
    installScrollMetrics(handlerContainer, {
      clientHeight: 300,
      scrollHeight: 1000,
      scrollTop: 700,
    })
    fireEvent.scroll(handlerContainer)
    await waitForAssertion(() => {
      expect(readUnreadEntry(handler1, D_WORKSPACE, DRAFTING_BOT)).toBeNull()
      expect(screen.queryByTestId('workbench-unread-divider')).toBeNull()
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('查看中但视口不在底部时 Bot 完成计 1 条未读并悬浮回到底部按钮；不打断位置、不抢焦点；点击后清除', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    await openWorkspace(workspacePath(C_WORKSPACE, VERIFY_BOT), handler2)
    const container = messagesContainer()
    const metrics = installScrollMetrics(container, {
      clientHeight: 400,
      scrollHeight: 1000,
      scrollTop: 600,
    })
    fireEvent.scroll(container)

    const input = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    const script = WORKBENCH_CONVERSATION_SCRIPTS[VERIFY_BOT][0]!
    const prompt = `请说明${script.keywords[0]}`
    fireEvent.change(input, { target: { value: prompt } })
    fireEvent.click(screen.getByRole('button', { name: '发送' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
    })
    // 用户自己发送的消息不计未读
    expect(readUnreadEntry(handler2, C_WORKSPACE, VERIFY_BOT)).toBeNull()

    // 回复生成中滚动到上方阅读历史：不自动跟随到底部、不抢焦点
    metrics.setScrollTop(100)
    fireEvent.scroll(container)
    input.focus()
    expect(input).toHaveFocus()
    await advance(INTERVAL)
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        script.chunks[0],
      )
    })
    expect(metrics.scrollTop()).toBe(100)
    expect(input).toHaveFocus()
    expect(readUnreadEntry(handler2, C_WORKSPACE, VERIFY_BOT)).toBeNull()

    // 完成落盘：未停留在底部 → 未读 +1；悬浮提示出现；焦点不变
    await advance(INTERVAL * (script.chunks.length + 2))
    await waitForAssertion(() => {
      expect(readUnreadEntry(handler2, C_WORKSPACE, VERIFY_BOT)).toMatchObject({ count: 1 })
      expect(screen.getByRole('button', { name: '有新消息，回到底部' })).toBeInTheDocument()
    })
    expect(metrics.scrollTop()).toBe(100)
    expect(input).toHaveFocus()
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    expect(within(rail).getByTestId('workbench-rail-bot-status-clue-verification')).toHaveAttribute(
      'aria-label',
      '未读 1 条',
    )
    expect(within(rail).getByTestId('workbench-rail-bot-status-clue-verification')).toHaveTextContent(
      '1',
    )
    expect(within(rail).getByTestId('workbench-rail-unread')).toHaveTextContent('未读 1')

    // 点击回到底部：滚动到底部并清除未读；按钮消失
    fireEvent.click(screen.getByRole('button', { name: '有新消息，回到底部' }))
    await waitForAssertion(() => {
      expect(metrics.scrollTop()).toBe(600)
      expect(readUnreadEntry(handler2, C_WORKSPACE, VERIFY_BOT)).toBeNull()
      expect(screen.queryByRole('button', { name: '有新消息，回到底部' })).toBeNull()
    })
    expect(within(rail).queryByTestId('workbench-rail-bot-status-clue-verification')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('滚动位置按用户+工作区+Bot 恢复；首次进入到底部；有未读时优先定位分割线；演示身份隔离草稿/未读/滚动', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor

    // 首次进入无历史记录：定位到底部；滚动后位置写入 sessionStorage
    overridePrototypeScroll({ scrollHeight: 1200, clientHeight: 300 })
    await openWorkspace(workspacePath(D_WORKSPACE, VERIFY_BOT), handler1)
    const firstContainer = messagesContainer()
    expect(firstContainer.scrollTop).toBe(900)
    firstContainer.scrollTop = 220
    fireEvent.scroll(firstContainer)
    expect(readConversationScrollPosition(handler1, D_WORKSPACE, VERIFY_BOT)).toBe(220)

    // 刷新后无未读：恢复离开时的滚动位置
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    overridePrototypeScroll({ scrollHeight: 1200, clientHeight: 300 })
    await openWorkspace(workspacePath(D_WORKSPACE, VERIFY_BOT), handler1)
    expect(messagesContainer().scrollTop).toBe(220)

    // 切换演示身份：主管不继承承办人的草稿/未读/滚动位置
    const input = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '身份隔离草稿' } })
    expect(readConversationDraft(handler1, D_WORKSPACE, VERIFY_BOT)).not.toBeNull()
    expect(
      within(screen.getByRole('complementary', { name: 'Bot 与工作区' })).getByTestId(
        'workbench-rail-unread',
      ),
    ).toHaveTextContent('未读 1')

    fireEvent.click(screen.getByRole('radio', { name: '林海涛（主管）' }))
    await waitForAssertion(() => {
      expect(screen.queryByRole('textbox')).toBeNull()
      expect(screen.queryByText('身份隔离草稿')).toBeNull()
      expect(screen.getByRole('heading', { level: 2, name: '线索核查辅助' })).toBeInTheDocument()
    })
    // 主管只读：只能看到已保存消息，不加载承办人草稿；未读与滚动为独立键
    expect(readConversationDraft(handler1, D_WORKSPACE, VERIFY_BOT)).toMatchObject({
      content: '身份隔离草稿',
    })
    expect(readConversationDraft(supervisor, D_WORKSPACE, VERIFY_BOT)).toBeNull()
    expect(readConversationScrollPosition(supervisor, D_WORKSPACE, VERIFY_BOT)).toBeNull()
    expect(readConversationScrollPosition(handler1, D_WORKSPACE, VERIFY_BOT)).toBe(220)
    expect(
      within(screen.getByRole('complementary', { name: 'Bot 与工作区' })).getByTestId(
        'workbench-rail-unread',
      ),
    ).toHaveTextContent('未读 0')

    // 只读用户滚动只写自己的 sessionStorage，不污染承办人位置
    const supervisorContainer = messagesContainer()
    supervisorContainer.scrollTop = 55
    fireEvent.scroll(supervisorContainer)
    expect(readConversationScrollPosition(supervisor, D_WORKSPACE, VERIFY_BOT)).toBe(55)
    expect(readConversationScrollPosition(handler1, D_WORKSPACE, VERIFY_BOT)).toBe(220)

    // 切回原承办人：草稿恢复；未读显示为承办人自己的状态
    fireEvent.click(screen.getByRole('radio', { name: '周敏（办案人员）' }))
    await waitForAssertion(() => {
      expect(
        (screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement).value,
      ).toBe('身份隔离草稿')
    })
    // 主管未读状态未被承办人或切换影响
    expect(readUnreadEntry(supervisor, D_WORKSPACE, DRAFTING_BOT)).toBeNull()

    // 有未读时优先定位首条未读并显示分割线（优先于历史滚动位置）
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    writeConversationScrollPosition(handler1, D_WORKSPACE, DRAFTING_BOT, 42)
    overridePrototypeScroll({ scrollHeight: 1000, clientHeight: 300, offsetTop: 180 })
    await openWorkspace(workspacePath(D_WORKSPACE, DRAFTING_BOT), handler1)
    // 定位到分割线 offsetTop=180，而不是保存的 42 或底部 700
    await waitForAssertion(() => {
      expect(screen.getByTestId('workbench-unread-divider')).toBeInTheDocument()
      expect(messagesContainer().scrollTop).toBe(180)
    })
    expect(readUnreadEntry(handler1, D_WORKSPACE, DRAFTING_BOT)).toMatchObject({ count: 1 })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('左栏工作区聚合未读与 99+ 显示', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    bootstrapWorkbenchDemoStorage({
      storage: window.localStorage,
      now: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt,
    })
    writeConversationUnreadEntry(
      handler1,
      {
        workspaceId: D_WORKSPACE,
        botId: VERIFY_BOT,
        count: 100,
        firstUnreadMessageId: WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[50]!,
        updatedAt: FIXED_NOW,
      },
      { storage: window.localStorage },
    )
    writeConversationUnreadEntry(
      handler1,
      {
        workspaceId: D_WORKSPACE,
        botId: DRAFTING_BOT,
        count: 1,
        firstUnreadMessageId: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
        updatedAt: FIXED_NOW,
      },
      { storage: window.localStorage },
    )
    writeConversationUnreadEntry(
      handler1,
      {
        workspaceId: F2_WORKSPACE,
        botId: VERIFY_BOT,
        count: 2,
        firstUnreadMessageId: WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[0]!,
        updatedAt: FIXED_NOW,
      },
      { storage: window.localStorage },
    )
    await openWorkspace(workspacePath(D_WORKSPACE, VERIFY_BOT), handler1)
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    // 当前工作区聚合 100 + 1 = 101 → 99+
    const currentUnread = within(rail).getByTestId('workbench-rail-unread')
    expect(currentUnread).toHaveTextContent('未读 99+')
    expect(currentUnread).toHaveAttribute('aria-label', '未读合计：超过 99 条未读')
    // Bot 未读主标识超过 99 读取可访问名称；失败警示优先于未读
    const verifyBadge = within(rail).getByTestId('workbench-rail-bot-status-clue-verification')
    expect(verifyBadge).toHaveTextContent('99+')
    expect(verifyBadge).toHaveAttribute('aria-label', '超过 99 条未读')
    expect(within(rail).getByTestId('workbench-rail-bot-status-document-drafting')).toHaveTextContent(
      '失败',
    )
    // 另一工作区聚合显示 2
    const f2Unread = within(rail).getByTestId(`workbench-rail-unread-${F2_WORKSPACE}`)
    expect(f2Unread).toHaveTextContent('未读 2')
    expect(f2Unread).toHaveAttribute('aria-label', '未读合计：2 条')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('进入对话且视口处于底部时清除未读（WB-BOT-09）', () => {
  it('短对话定位到分割线后若已在底部（真实布局可滚动高度已测量）清除自己的未读，本次仍保留分割线', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    // 可滚动高度等于可视高度：定位分割线后视口已处于底部
    overridePrototypeScroll({ scrollHeight: 300, clientHeight: 300 })
    await openWorkspace(workspacePath(D_WORKSPACE, DRAFTING_BOT), handler1)
    await waitForAssertion(() => {
      expect(screen.getByTestId('workbench-unread-divider')).toBeInTheDocument()
      expect(readUnreadEntry(handler1, D_WORKSPACE, DRAFTING_BOT)).toBeNull()
    })
    expect(screen.getByText('新消息')).toBeInTheDocument()
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    expect(within(rail).getByTestId('workbench-rail-unread')).toHaveTextContent('未读 0')
  }, SLOW_QEMU_TIMEOUT_MS)
})
