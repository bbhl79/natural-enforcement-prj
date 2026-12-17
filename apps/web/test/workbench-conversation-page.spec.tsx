// 办案工作页独立对话 UI 集成测试（#204 / WB-BOT-01/03/04/05/06/11、WB-WS-04、WB-A11Y-08）：
// 真实 BusinessApp + demo fetch + RTK Query + 无头运行时 + 假定时器确定性推进。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import {
  WORKBENCH_CONVERSATION_SCRIPTS,
  WORKBENCH_CONVERSATION_TRIGGERS,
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
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_SEED_BOTS,
  WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS,
  WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGES,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

// 保留真实定时器用于让 React 调度/微任务落地的宏任务让渡；假定时器仅推进流式切片。
const nativeSetTimeout = globalThis.setTimeout.bind(globalThis)

const INTERVAL = WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS
const C_WORKSPACE = WORKBENCH_WORKSPACE_IDS.c
const D_WORKSPACE = WORKBENCH_WORKSPACE_IDS.d
const F2_WORKSPACE = WORKBENCH_WORKSPACE_IDS.f2
const FIXED_NOW = '2026-12-01T00:00:00.000Z'

afterEach(() => {
  forgetAccessToken()
  vi.useRealTimers()
  cleanup()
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

interface RenderOptions {
  path: string
  actorId?: string
}

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('conversation-page-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'conversation-officer',
        displayName: '对话测试用户',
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
  const baseDemo = createWorkbenchDemoFetch({
    realFetch,
    now: () => FIXED_NOW,
  })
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

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  await flush()
}

async function waitForAssertion(
  assertion: () => void | Promise<void>,
  attempts = 60,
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

function scriptOf(botId: BotId, index = 0) {
  return WORKBENCH_CONVERSATION_SCRIPTS[botId][index]!
}

async function openConversation(path: string, actorId: string) {
  const view = renderDemo({ path, actorId })
  await waitForAssertion(() => {
    expect(screen.getByRole('heading', { level: 2 })).toBeInTheDocument()
  })
  return view
}

async function waitForMessagesLoaded() {
  await waitForAssertion(() => {
    expect(screen.queryByText('正在加载对话…')).toBeNull()
  })
}

async function typeAndSend(input: HTMLElement, text: string) {
  fireEvent.change(input, { target: { value: text } })
  const sendButton = screen.getByRole('button', { name: '发送' })
  expect(sendButton).not.toBeDisabled()
  fireEvent.click(sendButton)
  await waitForAssertion(() => {
    expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
  })
}

function messageNodes() {
  return document.querySelectorAll('.ne-workbench__message')
}

describe('空对话、建议提问、发送与切片流式', () => {
  it('空对话显示 Bot 名称/职责/3 条建议提问；发送后输入可编辑、发送替换为停止、切片推进文本到完成并播报一次', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { requests } = await openConversation(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      WORKBENCH_ACTOR_IDS.handler2,
    )
    await waitForMessagesLoaded()

    const conversation = screen.getByTestId('workbench-conversation')
    expect(within(conversation).getByRole('heading', { level: 2, name: '线索核查辅助' })).toBeInTheDocument()
    expect(within(conversation).getByText(WORKBENCH_SEED_BOTS[0]!.intro)).toBeInTheDocument()
    const bot = WORKBENCH_SEED_BOTS[0]!
    for (const prompt of bot.suggestedPrompts) {
      expect(within(conversation).getByRole('button', { name: prompt })).toBeInTheDocument()
    }
    expect(messageNodes()).toHaveLength(0)
    expect(screen.queryByText('正在加载对话…')).toBeNull()

    const input = screen.getByRole('textbox', { name: '输入消息' }) as HTMLTextAreaElement
    expect(input).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled()

    // Shift+Enter 不发送；IME 组合态 Enter 不发送
    fireEvent.change(input, { target: { value: '第一行' } })
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    await flush()
    expect(
      requests.filter(
        (item) => item.method === 'POST' && item.url.pathname.endsWith('/messages'),
      ),
    ).toHaveLength(0)

    const script = scriptOf('clue-verification', 0)
    const prompt = `请说明${script.keywords[0]}`
    fireEvent.change(input, { target: { value: prompt } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
    })
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull()
    const sentPost = requests.find(
      (item) => item.method === 'POST' && item.url.pathname.endsWith('/messages'),
    )
    expect(sentPost?.body).toEqual({ content: prompt })
    expect(input.value).toBe('')

    // 用户消息即时显示，助手占位 streaming 标记「生成中」
    const userNodes = document.querySelectorAll('.ne-workbench__message--user')
    expect(userNodes).toHaveLength(1)
    expect(userNodes[0]!.textContent).toContain(prompt)
    const assistantNodes = document.querySelectorAll('.ne-workbench__message--assistant')
    expect(assistantNodes).toHaveLength(1)
    expect(assistantNodes[0]!.textContent).toContain('生成中')

    // streaming 时输入框保持可编辑（准备下一条草稿）
    fireEvent.change(input, { target: { value: '下一条草稿' } })
    expect(input.value).toBe('下一条草稿')

    // 逐切片更新 DOM，但实时播报区不逐字变化
    const announcementBefore = screen.queryByTestId('workbench-conversation-announcement')
    const announcementTextBefore = announcementBefore?.textContent ?? ''
    await advance(INTERVAL)
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        script.chunks[0],
      )
    })
    expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
      '生成中',
    )
    expect(screen.queryByTestId('workbench-conversation-announcement')?.textContent ?? '').toBe(
      announcementTextBefore,
    )
    expect(document.querySelector('.ne-workbench__messages')?.getAttribute('aria-live')).toBeNull()

    await advance(INTERVAL * (script.chunks.length + 2))
    await waitForAssertion(() => {
      const assistant = document.querySelector('.ne-workbench__message--assistant')!
      expect(assistant.textContent).toContain(script.chunks.join(''))
      expect(assistant.textContent).not.toContain('生成中')
    })
    const announcement = screen.getByTestId('workbench-conversation-announcement')
    expect(announcement).toHaveAttribute('role', 'status')
    expect(announcement.textContent).toContain('回复已完成')
    // 发送按钮恢复且输入框草稿仍在
    expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
    expect(input.value).toBe('下一条草稿')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('点击建议提问直接以该问题发送并触发回复；流式时建议提问不再可发送', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { requests } = await openConversation(
      workspacePath(C_WORKSPACE, 'document-drafting'),
      WORKBENCH_ACTOR_IDS.handler2,
    )
    await waitForMessagesLoaded()
    const prompt = WORKBENCH_SEED_BOTS[1]!.suggestedPrompts[0]!
    fireEvent.click(screen.getByRole('button', { name: prompt }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
    })
    const post = requests.find(
      (item) => item.method === 'POST' && item.url.pathname.endsWith('/messages'),
    )
    expect(post?.body).toEqual({ content: prompt })
    const userNodes = document.querySelectorAll('.ne-workbench__message--user')
    expect(userNodes[0]!.textContent).toContain(prompt)
    // 空态建议提问已消失，不能再次发送/排队
    expect(screen.queryByRole('button', { name: prompt })).toBeNull()
    const script = scriptOf('document-drafting', 0)
    await advance(INTERVAL)
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        script.chunks[0],
      )
    })
    // 停止后恢复发送
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
    })
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('停止、确定性失败与原位重试', () => {
  it('停止保留部分内容并标注已停止生成；重试原位完整重新生成，不重复插入用户消息或新气泡', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await openConversation(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      WORKBENCH_ACTOR_IDS.handler2,
    )
    await waitForMessagesLoaded()
    const script = scriptOf('clue-verification', 0)
    const input = screen.getByRole('textbox', { name: '输入消息' })
    await typeAndSend(input, `请说明${script.keywords[0]}`)
    await advance(INTERVAL)
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        script.chunks[0],
      )
    })
    const assistantId = document
      .querySelector('.ne-workbench__message--assistant')!
      .getAttribute('data-message-id')

    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        '已停止生成',
      )
    })
    const announcement = screen.getByTestId('workbench-conversation-announcement')
    expect(announcement).toHaveAttribute('role', 'status')
    expect(announcement.textContent).toContain('已停止生成')
    expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    const retryButton = screen.getByRole('button', { name: '重试' })
    expect(retryButton).toBeInTheDocument()

    // 停止后继续推进定时器不改变已输出内容
    await advance(INTERVAL * 8)
    expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
      script.chunks[0],
    )
    expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).not.toContain(
      script.chunks[1]!,
    )
    expect(
      document.querySelector(`[data-message-id="${assistantId}"]`)?.textContent,
    ).toContain('已停止生成')

    // 原位重试：同一气泡、不重复用户消息
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
    })
    expect(messageNodes()).toHaveLength(2)
    expect(document.querySelectorAll('.ne-workbench__message--user')).toHaveLength(1)
    expect(document.querySelectorAll('.ne-workbench__message--assistant')).toHaveLength(1)
    expect(document.querySelector('.ne-workbench__message--assistant')!.getAttribute('data-message-id')).toBe(
      assistantId,
    )
    expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
      '生成中',
    )
    await advance(INTERVAL * (script.chunks.length + 2))
    await waitForAssertion(() => {
      const assistant = document.querySelector('.ne-workbench__message--assistant')!
      expect(assistant.textContent).toContain(script.chunks.join(''))
      expect(assistant.textContent).not.toContain('已停止生成')
    })
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    expect(messageNodes()).toHaveLength(2)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('停止后发送新消息：旧停止回复保留标记但不再提供重试，新回复完整生成', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await openConversation(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      WORKBENCH_ACTOR_IDS.handler2,
    )
    await waitForMessagesLoaded()
    const script = scriptOf('clue-verification', 0)
    const input = screen.getByRole('textbox', { name: '输入消息' })
    await typeAndSend(input, `请说明${script.keywords[0]}`)
    await advance(INTERVAL)
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        script.chunks[0],
      )
    })
    fireEvent.click(screen.getByRole('button', { name: '停止' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    })
    const stoppedId = document
      .querySelector('.ne-workbench__message--assistant')!
      .getAttribute('data-message-id')

    await typeAndSend(input, `请再次说明${script.keywords[0]}`)
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    expect(document.querySelector(`[data-message-id="${stoppedId}"]`)?.textContent).toContain(
      '已停止生成',
    )
    await advance(INTERVAL * (script.chunks.length + 2))
    await waitForAssertion(() => {
      const assistants = document.querySelectorAll('.ne-workbench__message--assistant')
      expect(assistants).toHaveLength(2)
      expect(assistants[1]!.textContent).toContain(script.chunks.join(''))
    })
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    expect(document.querySelector(`[data-message-id="${stoppedId}"]`)?.textContent).toContain(
      '已停止生成',
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('确定性失败保留部分内容并显示回复生成失败 + 重试；alert 播报一次，重试可完整生成', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await openConversation(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      WORKBENCH_ACTOR_IDS.handler2,
    )
    await waitForMessagesLoaded()
    const script = scriptOf('clue-verification', 0)
    const input = screen.getByRole('textbox', { name: '输入消息' })
    await typeAndSend(
      input,
      `请说明${script.keywords[0]} ${WORKBENCH_CONVERSATION_TRIGGERS.fail}`,
    )
    await advance(INTERVAL)
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        '回复生成失败',
      )
    })
    const assistant = document.querySelector('.ne-workbench__message--assistant')!
    expect(assistant.textContent).toContain(script.chunks[0])
    expect(assistant.textContent).toContain('回复生成失败')
    const announcement = screen.getByTestId('workbench-conversation-announcement')
    expect(announcement).toHaveAttribute('role', 'alert')
    expect(announcement.textContent).toContain('回复生成失败')
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
    })
    expect(messageNodes()).toHaveLength(2)
    await advance(INTERVAL * (script.chunks.length + 2))
    await waitForAssertion(() => {
      const done = document.querySelector('.ne-workbench__message--assistant')!
      expect(done.textContent).toContain(script.chunks.join(''))
      expect(done.textContent).not.toContain('回复生成失败')
    })
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('跨 Bot 并行与后台推进、刷新中断与只读', () => {
  it('切换 Bot 后原对话在后台继续推进；左栏显示生成中；不同 Bot 可同时 streaming', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await openConversation(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      WORKBENCH_ACTOR_IDS.handler2,
    )
    await waitForMessagesLoaded()
    const verifyScript = scriptOf('clue-verification', 0)
    const draftScript = scriptOf('document-drafting', 0)
    const input = screen.getByRole('textbox', { name: '输入消息' })
    await typeAndSend(input, `请说明${verifyScript.keywords[0]}`)
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    await waitForAssertion(() => {
      expect(
        within(rail).getByTestId('workbench-rail-bot-status-clue-verification'),
      ).toHaveTextContent('生成中')
    })

    // 切到另一个 Bot 继续发送：原对话在后台推进
    fireEvent.click(within(rail).getByTestId('workbench-rail-bot-document-drafting'))
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2, name: '文书起草辅助' })).toBeInTheDocument()
      expect(screen.queryByText('正在加载对话…')).toBeNull()
    })
    const draftInput = screen.getByRole('textbox', { name: '输入消息' })
    await typeAndSend(draftInput, `请帮我${draftScript.keywords[0]}`)
    expect(
      within(rail).getByTestId('workbench-rail-bot-status-clue-verification'),
    ).toHaveTextContent('生成中')
    expect(
      within(rail).getByTestId('workbench-rail-bot-status-document-drafting'),
    ).toHaveTextContent('生成中')

    await advance(INTERVAL)
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        draftScript.chunks[0],
      )
    })
    // 切回第一个 Bot：后台已推进到首个切片并保持 streaming
    fireEvent.click(within(rail).getByTestId('workbench-rail-bot-clue-verification'))
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2, name: '线索核查辅助' })).toBeInTheDocument()
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        verifyScript.chunks[0],
      )
    })
    await advance(INTERVAL * (Math.max(verifyScript.chunks.length, draftScript.chunks.length) + 2))
    await waitForAssertion(() => {
      const assistant = document.querySelector('.ne-workbench__message--assistant')!
      expect(assistant.textContent).toContain(verifyScript.chunks.join(''))
      expect(assistant.textContent).not.toContain('生成中')
    })
    expect(
      within(rail).queryByTestId('workbench-rail-bot-status-clue-verification'),
    ).toBeNull()
    // 另一个 Bot 也已完成
    fireEvent.click(within(rail).getByTestId('workbench-rail-bot-document-drafting'))
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        draftScript.chunks.join(''),
      )
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('刷新后遗留 streaming 转 stopped 并保留已输出内容，可原位重试；只读场景隐藏全部写入口并显示只读提示', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await openConversation(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      WORKBENCH_ACTOR_IDS.handler2,
    )
    await waitForMessagesLoaded()
    const script = scriptOf('clue-verification', 0)
    const input = screen.getByRole('textbox', { name: '输入消息' })
    await typeAndSend(input, `请说明${script.keywords[0]}`)
    await advance(INTERVAL)
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        script.chunks[0],
      )
    })

    // 模拟页面刷新：卸载后以同一本地存储重新装配 App（无头运行时重建）
    cleanup()
    await openConversation(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      WORKBENCH_ACTOR_IDS.handler2,
    )
    await waitForAssertion(() => {
      const assistant = document.querySelector('.ne-workbench__message--assistant')
      expect(assistant?.textContent).toContain('已停止生成')
      expect(assistant?.textContent).toContain(script.chunks[0])
      expect(assistant?.textContent).not.toContain('生成中')
    })
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    expect(screen.getByRole('button', { name: '发送' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitForAssertion(() => {
      expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
    })
    await advance(INTERVAL * (script.chunks.length + 2))
    await waitForAssertion(() => {
      expect(document.querySelector('.ne-workbench__message--assistant')!.textContent).toContain(
        script.chunks.join(''),
      )
    })

    // 只读场景：非承办主管查看 D 长历史，仅初始 20 条、时间正序、只读提示、无任何写入口
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.localStorage.clear()
    window.sessionStorage.clear()
    await openConversation(
      workspacePath(D_WORKSPACE, WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID),
      WORKBENCH_ACTOR_IDS.supervisor,
    )
    await waitForMessagesLoaded()
    await waitForAssertion(() => {
      expect(screen.getByText('仅当前承办人可对话，当前为只读模式')).toBeInTheDocument()
      expect(messageNodes()).toHaveLength(20)
    })
    const rendered = Array.from(document.querySelectorAll('.ne-workbench__message'))
    expect(rendered[0]!.getAttribute('data-message-id')).toBe(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGES[40]!.id,
    )
    expect(rendered[19]!.getAttribute('data-message-id')).toBe(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGES[59]!.id,
    )
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull()
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    for (const prompt of WORKBENCH_SEED_BOTS[0]!.suggestedPrompts) {
      expect(screen.queryByRole('button', { name: prompt })).toBeNull()
    }

    // 切到 D 的另一 Bot：stopped/failed 标记保留但重试不存在
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    fireEvent.click(within(rail).getByTestId('workbench-rail-bot-document-drafting'))
    await waitForAssertion(() => {
      const messagesText = document.querySelector('.ne-workbench__messages')?.textContent ?? ''
      expect(messagesText).toContain('已停止生成')
      expect(messagesText).toContain('回复生成失败')
    })
    expect(
      document.querySelector(
        `[data-message-id="${WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant}"]`,
      )?.textContent,
    ).toContain('回复生成失败')
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()

    // 已结案工作区只读提示
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    await openConversation(
      workspacePath(F2_WORKSPACE, 'clue-verification'),
      WORKBENCH_ACTOR_IDS.handler1,
    )
    await waitForAssertion(() => {
      expect(screen.getByText('已结案，对话内容只读')).toBeInTheDocument()
    })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: '发送' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})
