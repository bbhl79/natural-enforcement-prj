// Bot 联动成果 UI 集成测试（#209 / WB-BOT-10、WB-DELIV-07）：
// 「成果已就绪」卡片渲染与点击打开右栏/选中记忆/焦点；只读可查看、未受理无线索工作区不出现；
// 无草稿直接更新提示；有草稿时右栏共存提示与「继续编辑 / 放弃草稿查看新版」两选择；Bot 绝不覆盖草稿。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import {
  WORKBENCH_BOT_DELIVERABLE_TARGETS,
  WORKBENCH_BOT_DELIVERABLE_TEMPLATES,
  WORKBENCH_CONVERSATION_SCRIPTS,
  WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS,
} from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { readDeliverableDraft } from '../src/workbench/deliverable-drafts.js'
import { readDeliverablePanelState } from '../src/workbench/user-prefs.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_SEED_BOTS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const nativeSetTimeout = globalThis.setTimeout.bind(globalThis)
const INTERVAL = WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS
const C_WORKSPACE = WORKBENCH_WORKSPACE_IDS.c
const D_WORKSPACE = WORKBENCH_WORKSPACE_IDS.d
const POINTS_TITLE = WORKBENCH_BOT_DELIVERABLE_TARGETS.verificationPoints.title
const FILING_TITLE = WORKBENCH_BOT_DELIVERABLE_TARGETS.filingForm.title
const VERIFY_SCRIPT = WORKBENCH_CONVERSATION_SCRIPTS['clue-verification'][0]!
const FILING_SCRIPT = WORKBENCH_CONVERSATION_SCRIPTS['document-drafting'][1]!
const POINTS_TEMPLATE = WORKBENCH_BOT_DELIVERABLE_TEMPLATES.verificationPoints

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

function renderDemo(options: { path: string; actorId?: string }) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('bot-linkage-page-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'linkage-officer',
        displayName: '联动测试用户',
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
  const baseDemo = createWorkbenchDemoFetch({ realFetch, now: () => '2026-12-01T00:00:00.000Z' })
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
  if (vi.isFakeTimers()) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
  }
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

async function openWorkspace(path: string, actorId: string, title: string) {
  const view = renderDemo({ path, actorId })
  await waitForAssertion(() => {
    expect(screen.getByRole('heading', { level: 1, name: new RegExp(title) })).toBeInTheDocument()
  })
  await waitForAssertion(() => {
    expect(screen.queryByText('正在加载对话…')).toBeNull()
  })
  return view
}

async function sendAndComplete(
  content: string,
  script: { chunks: readonly string[] } = VERIFY_SCRIPT,
): Promise<void> {
  const input = screen.getByRole('textbox', { name: '输入消息' })
  fireEvent.change(input, { target: { value: content } })
  const send = screen.getByRole('button', { name: '发送' })
  fireEvent.click(send)
  await waitForAssertion(() => {
    expect(screen.getByRole('button', { name: '停止' })).toBeInTheDocument()
  })
  await advance(INTERVAL * (script.chunks.length + 3))
  await waitForAssertion(() => {
    expect(screen.queryByRole('button', { name: '停止' })).toBeNull()
  })
}

function openPanel() {
  const toggle = screen.getByTestId('workbench-deliverables-toggle')
  toggle.focus()
  fireEvent.click(toggle)
  return screen.getByTestId('workbench-deliverables')
}

function storedPointsDeliverable() {
  const read = readWorkspaceData(C_WORKSPACE)
  expect(read.status).toBe('ok')
  const deliverable = read.data!.deliverables.find((item) => item.title === POINTS_TITLE)!
  const versions = read.data!.versions
    .filter((item) => item.deliverableId === deliverable.id)
    .sort((a, b) => a.versionNumber - b.versionNumber)
  return { deliverable, versions }
}

describe('成果已就绪卡片与右栏联动（WB-BOT-10、WB-DELIV-07）', () => {
  it('Bot 生成成果后消息渲染卡片；点击打开右栏选中成果、更新记忆与焦点；提示 Bot 已生成；不改主状态；只读可查看', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    const { requests } = await openWorkspace(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      handler2,
      '白云区太和镇疑似非法开采砂石线索',
    )
    await sendAndComplete(`请说明${VERIFY_SCRIPT.keywords[0]}`)

    const conversation = screen.getByTestId('workbench-conversation')
    const card = within(conversation).getByRole('button', { name: /成果已就绪/ })
    expect(card.textContent).toContain(POINTS_TITLE)
    expect(card.textContent).toContain('v1')
    expect(card.textContent).toContain('成果已就绪')

    // 无草稿时提示 Bot 已生成《xxx》至 vN（对话播报）
    await waitForAssertion(() => {
      expect(screen.getByTestId('workbench-conversation-announcement').textContent).toContain(
        `Bot 已生成《${POINTS_TITLE}》至 v1`,
      )
      expect(
        within(screen.getByTestId('workbench-conversation')).getByTestId(
          'conversation-bot-linkage-notice',
        ).textContent,
      ).toBe(`Bot 已生成《${POINTS_TITLE}》至 v1`)
    })
    // 不改变主状态、不自动转案
    expect(screen.getByRole('heading', { level: 1, name: /白云区太和镇疑似非法开采砂石线索/ })).toBeInTheDocument()
    expect(requests.some((item) => item.url.pathname.includes('convert-to-case'))).toBe(false)
    const stored = readWorkspaceData(C_WORKSPACE).data!
    expect(stored.workspace.caseId).toBeNull()

    const historyBefore = window.history.length
    const urlBefore = window.location.pathname + window.location.search
    fireEvent.click(card)
    const openedPanel = screen.getByTestId('workbench-deliverables')
    await waitForAssertion(() => {
      expect(within(openedPanel).getByTestId('deliverable-switcher-trigger').textContent).toContain(
        POINTS_TITLE,
      )
    })
    const state = readDeliverablePanelState(handler2, C_WORKSPACE)
    const points = storedPointsDeliverable().deliverable
    expect(state).toMatchObject({ isOpen: true, selectedDeliverableId: points.id })
    expect(window.history.length).toBe(historyBefore)
    expect(window.location.pathname + window.location.search).toBe(urlBefore)
    await waitForAssertion(() => {
      expect(within(openedPanel).getByTestId('workbench-deliverables-title')).toHaveFocus()
    })
    expect(within(openedPanel).getByTestId('bot-linkage-ready-notice').textContent).toContain(
      `Bot 已生成《${POINTS_TITLE}》至 v1`,
    )
    await waitForAssertion(() => {
      expect(
        within(openedPanel).getByTestId('verification-points-preview').textContent,
      ).toContain('用地审批手续')
    })

    // 只读用户（非承办主管）可查看卡片并打开只读右栏，不出现写入口
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({
      path: workspacePath(C_WORKSPACE, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2, name: '线索核查辅助' })).toBeInTheDocument()
    })
    await waitForAssertion(() => {
      expect(screen.queryByText('正在加载对话…')).toBeNull()
    })
    const readonlyConversation = screen.getByTestId('workbench-conversation')
    const readonlyCard = within(readonlyConversation).getByRole('button', { name: /成果已就绪/ })
    fireEvent.click(readonlyCard)
    const readonlyPanel = screen.getByTestId('workbench-deliverables')
    await waitForAssertion(() => {
      expect(within(readonlyPanel).getByTestId('deliverable-switcher-trigger').textContent).toContain(
        POINTS_TITLE,
      )
    })
    await waitForAssertion(() => {
      expect(within(readonlyPanel).getByTestId('verification-points-preview').textContent).toContain(
        '用地审批手续',
      )
    })
    expect(within(readonlyPanel).queryByRole('button', { name: '编辑' })).toBeNull()
    expect(within(readonlyPanel).queryByRole('button', { name: '保存版本' })).toBeNull()
    expect(within(readonlyPanel).queryByRole('button', { name: '新建成果' })).toBeNull()
    expect(within(readonlyPanel).queryByTestId('deliverable-unsaved')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('无草稿时对已有成果直接更新并提示 Bot 已更新《xxx》至 vN（情境 D 种子多版本）', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    await openWorkspace(
      workspacePath(D_WORKSPACE, 'clue-verification'),
      handler1,
      '黄埔区新龙镇违法占用林地建设堆场线索',
    )
    // 种子 D 的核查要点表已是 v2（Bot 更新），再触发一次更新为 v3
    await sendAndComplete(`请说明${VERIFY_SCRIPT.keywords[0]}`)
    const conversation = screen.getByTestId('workbench-conversation')
    const card = within(conversation).getByRole('button', { name: /成果已就绪/ })
    expect(card.textContent).toContain(POINTS_TITLE)
    expect(card.textContent).toContain('v3')
    await waitForAssertion(() => {
      expect(screen.getByTestId('workbench-conversation-announcement').textContent).toContain(
        `Bot 已更新《${POINTS_TITLE}》至 v3`,
      )
    })
    const points = readWorkspaceData(D_WORKSPACE).data!.deliverables.find(
      (item) => item.title === POINTS_TITLE,
    )!
    expect(points.latestVersionNumber).toBe(3)
    fireEvent.click(card)
    const panel = screen.getByTestId('workbench-deliverables')
    await waitForAssertion(() => {
      expect(within(panel).getByTestId('bot-linkage-ready-notice').textContent).toContain(
        `Bot 已更新《${POINTS_TITLE}》至 v3`,
      )
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('未受理无线索工作区不出现成果已就绪卡片', async () => {
    renderDemo({
      path: `/workbench/clues/${WORKBENCH_CLUE_IDS.b}`,
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 1, name: /居民反映夜间施工噪声扰民线索/ })).toBeInTheDocument()
    })
    expect(screen.queryByTestId('workbench-conversation')).toBeNull()
    expect(screen.queryByText('成果已就绪')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('Bot 联动与未保存草稿共存（WB-DELIV-07）', () => {
  async function preparePointsDraft(): Promise<{
    pointsId: string
    baseVersionId: string
    draftMarkdown: string
  }> {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    await openWorkspace(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      handler2,
      '白云区太和镇疑似非法开采砂石线索',
    )
    await sendAndComplete(`请说明${VERIFY_SCRIPT.keywords[0]}`)
    const conversation = screen.getByTestId('workbench-conversation')
    fireEvent.click(within(conversation).getByRole('button', { name: /成果已就绪/ }))
    const panel = screen.getByTestId('workbench-deliverables')
    await waitForAssertion(() => {
      expect(within(panel).getByTestId('deliverable-switcher-trigger').textContent).toContain(
        POINTS_TITLE,
      )
    })
    await waitForAssertion(() => {
      expect(within(panel).getByTestId('deliverable-preview')).toBeInTheDocument()
    })
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    const editor = within(panel).getByTestId('verification-points-editor')
    fireEvent.click(within(editor).getByRole('button', { name: '添加一行' }))
    const itemInput = within(editor).getByLabelText('第 4 行 核查事项')
    const draftItem = '用户草稿核查事项'
    fireEvent.change(itemInput, { target: { value: draftItem } })
    await waitForAssertion(() => {
      const points = storedPointsDeliverable()
      const draft = readDeliverableDraft(handler2, C_WORKSPACE, points.deliverable.id)
      expect(draft).not.toBeNull()
    })
    const points = storedPointsDeliverable()
    const v1 = points.versions.find((item) => item.versionNumber === 1)!
    return {
      pointsId: points.deliverable.id,
      baseVersionId: v1.id,
      draftMarkdown: draftItem,
    }
  }

  it('存在草稿时 Bot 仍更新已保存正文至 v2 并提示基于 v1 草稿；继续编辑保留草稿，保存按基准冲突走 409 VERSION_CONFLICT', async () => {
    const prepared = await preparePointsDraft()
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    // 不离开当前工作区/成果，直接再次发送同脚本触发 Bot 更新
    await sendAndComplete(`请说明${VERIFY_SCRIPT.keywords[0]}`)
    const panel = screen.getByTestId('workbench-deliverables')
    await waitForAssertion(() => {
      expect(within(panel).getByTestId('bot-linkage-draft-notice').textContent).toContain(
        `Bot 已更新至 v2，你正在编辑基于 v1 的未保存草稿`,
      )
    })
    // 未保存标记仍在，草稿未被覆盖
    expect(within(panel).getByTestId('deliverable-unsaved')).toBeInTheDocument()
    const stored = storedPointsDeliverable()
    expect(stored.deliverable.latestVersionNumber).toBe(2)
    const v2 = stored.versions.find((item) => item.versionNumber === 2)!
    expect(v2.content).toEqual(POINTS_TEMPLATE.updateContent)
    expect(v2.savedBy).toMatchObject({ id: 'clue-verification', kind: 'bot' })
    const draft = readDeliverableDraft(handler2, C_WORKSPACE, prepared.pointsId)!
    expect(draft).toMatchObject({
      baseVersionId: prepared.baseVersionId,
      baseVersionNumber: 1,
    })
    expect(JSON.stringify(draft.content)).toContain(prepared.draftMarkdown)
    // 编辑器内容仍是用户草稿
    const editor = within(panel).getByTestId('verification-points-editor')
    expect(within(editor).getByDisplayValue(prepared.draftMarkdown)).toBeInTheDocument()

    // 继续编辑：提示收起，草稿保留
    fireEvent.click(within(panel).getByRole('button', { name: '继续编辑' }))
    await waitForAssertion(() => {
      expect(within(panel).queryByTestId('bot-linkage-draft-notice')).toBeNull()
    })
    expect(readDeliverableDraft(handler2, C_WORKSPACE, prepared.pointsId)).not.toBeNull()

    // 保存时仍以原 v1 为基准 → 409 VERSION_CONFLICT，不静默覆盖新版
    const saveResponse = screen.getByRole('button', { name: '保存版本' })
    fireEvent.click(saveResponse)
    await waitForAssertion(() => {
      expect(within(panel).getByTestId('deliverable-save-error').textContent).toMatch(
        /成果已被更新|冲突/,
      )
    })
    const storedAfter = storedPointsDeliverable()
    expect(storedAfter.deliverable.latestVersionNumber).toBe(2)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('存在草稿时选择「放弃草稿查看新版」清除草稿并展示 Bot 更新后的 v2 正文', async () => {
    const prepared = await preparePointsDraft()
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    await sendAndComplete(`请说明${VERIFY_SCRIPT.keywords[0]}`)
    const panel = screen.getByTestId('workbench-deliverables')
    await waitForAssertion(() => {
      expect(within(panel).getByTestId('bot-linkage-draft-notice').textContent).toContain(
        'Bot 已更新至 v2，你正在编辑基于 v1 的未保存草稿',
      )
    })
    fireEvent.click(within(panel).getByRole('button', { name: '放弃草稿查看新版' }))
    await waitForAssertion(() => {
      expect(readDeliverableDraft(handler2, C_WORKSPACE, prepared.pointsId)).toBeNull()
    })
    await waitForAssertion(() => {
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v2')
    })
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()
    expect(within(panel).queryByTestId('bot-linkage-draft-notice')).toBeNull()
    const preview = within(panel).getByTestId('verification-points-preview')
    expect(preview.textContent).toContain('历史遗留问题')
    expect(preview.textContent).not.toContain(prepared.draftMarkdown)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('Bot 联动不覆盖草稿：不同成果的草稿保持隔离；起草 Markdown 呈批表草稿同样可共存', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    await openWorkspace(
      workspacePath(C_WORKSPACE, 'clue-verification'),
      handler2,
      '白云区太和镇疑似非法开采砂石线索',
    )
    // 给种子核查材料写一份草稿
    const panel = openPanel()
    await waitForAssertion(() => {
      expect(within(panel).getByTestId('deliverable-switcher-trigger').textContent).toContain('核查材料')
    })
    await waitForAssertion(() => {
      expect(within(panel).getByTestId('deliverable-preview')).toBeInTheDocument()
    })
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    const textarea = within(panel).getByLabelText('Markdown 正文')
    fireEvent.change(textarea, { target: { value: '# 我的核查材料草稿' } })
    const materialDraft = readWorkspaceData(C_WORKSPACE).data!.deliverables.find(
      (item) => item.title === '核查材料',
    )!
    expect(
      readDeliverableDraft(handler2, C_WORKSPACE, materialDraft.id)?.content,
    ).toEqual({ kind: 'markdown', markdown: '# 我的核查材料草稿' })

    // 切到文书起草 Bot，发送呈批表脚本生成新成果
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    fireEvent.click(within(rail).getByTestId('workbench-rail-bot-document-drafting'))
    await waitForAssertion(() => {
      expect(screen.getByRole('heading', { level: 2, name: WORKBENCH_SEED_BOTS[1]!.name })).toBeInTheDocument()
    })
    await waitForAssertion(() => {
      expect(screen.queryByText('正在加载对话…')).toBeNull()
    })
    await sendAndComplete(`请说明${FILING_SCRIPT.keywords[0]}`, FILING_SCRIPT)
    const stored = readWorkspaceData(C_WORKSPACE).data!
    const filing = stored.deliverables.find((item) => item.title === FILING_TITLE)!
    expect(filing.kind).toBe('markdown')
    expect(filing.latestVersionNumber).toBe(1)
    // 原核查材料草稿不受影响
    expect(
      readDeliverableDraft(handler2, C_WORKSPACE, materialDraft.id)?.content,
    ).toEqual({ kind: 'markdown', markdown: '# 我的核查材料草稿' })
    const filingVersions = stored.versions.filter((item) => item.deliverableId === filing.id)
    expect(filingVersions[0]?.savedBy).toMatchObject({
      id: 'document-drafting',
      displayName: WORKBENCH_SEED_BOTS[1]!.name,
      kind: 'bot',
    })
  }, SLOW_QEMU_TIMEOUT_MS)
})
