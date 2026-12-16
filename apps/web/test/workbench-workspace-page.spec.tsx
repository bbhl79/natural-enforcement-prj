// 受理线索与三栏办案工作页骨架集成测试（#203 / WB-ACTION-08、WB-WS-01/02/06、WB-ROUTE-06/08/09/10/11/12/13）：
// 真实 BusinessApp + demo fetch + RTK Query + History + localStorage/sessionStorage。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { writeWorkbenchListContext } from '../src/workbench/list-context.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_WORKSPACE_IDS,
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
  path: string
  actorId?: string
  wrapFetch?: (base: typeof fetch) => typeof fetch
}

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('workspace-page-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'workspace-officer',
        displayName: '工作区测试用户',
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
  const wrappedDemo = options.wrapFetch ? options.wrapFetch(baseDemo) : baseDemo
  const requests: Array<{ url: URL; method: string; body: unknown }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    )
    const method = (init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')).toUpperCase()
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
    return wrappedDemo(input, init)
  }
  const view = render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
  return { ...view, requests }
}

const B = {
  clueId: WORKBENCH_CLUE_IDS.b,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.b,
  title: '海珠区南洲街道居民反映夜间施工噪声扰民线索',
}
const C = {
  clueId: WORKBENCH_CLUE_IDS.c,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.c,
  title: '白云区太和镇疑似非法开采砂石线索',
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
}
const D = {
  clueId: WORKBENCH_CLUE_IDS.d,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.d,
  title: '黄埔区新龙镇违法占用林地建设堆场线索',
  workspaceId: WORKBENCH_WORKSPACE_IDS.d,
}
const E = {
  clueId: WORKBENCH_CLUE_IDS.e,
  caseId: WORKBENCH_CASE_IDS.e,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.e,
  caseNo: WORKBENCH_RECORD_NUMBERS.cases.e,
  caseTitle: '番禺区石碁镇非法采砂案',
  clueTitle: '番禺区石碁镇非法采砂案线索',
  workspaceId: WORKBENCH_WORKSPACE_IDS.e,
}
const F2 = {
  clueId: WORKBENCH_CLUE_IDS.f2,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.f2,
  title: '荔湾区东漖街道地块闲置核查线索',
  workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
}

function workspacePath(workspaceId: string, botId?: string): string {
  return botId
    ? `/workbench/workspaces/${workspaceId}/bots/${botId}`
    : `/workbench/workspaces/${workspaceId}`
}

function cluePath(clueId: string): string {
  return `/workbench/clues/${clueId}`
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

describe('受理线索并进入三栏办案工作页', () => {
  it('当前承办人受理 assigned 线索：pushState 进入工作区，默认 Bot 解析、三栏骨架与语义区域就位', async () => {
    const { requests } = renderDemo({ path: cluePath(B.clueId), actorId: WORKBENCH_ACTOR_IDS.handler1 })
    const clueHeading = await screen.findByRole('heading', { level: 1, name: B.title }, { timeout: 5000 })
    expect(clueHeading).toBeInTheDocument()
    // 未受理线索没有工作区：前端不请求工作区端点，不渲染三栏
    expect(requests.some((item) => item.url.pathname.startsWith('/api/workbench/workspaces/'))).toBe(false)
    expect(document.querySelector('.ne-workbench__workspace')).toBeNull()

    const acceptButton = screen.getByRole('button', { name: '受理' })
    expect(acceptButton).not.toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(acceptButton)

    const acceptRequest = await waitFor(() => {
      const found = requests.find(
        (item) => item.url.pathname === `/api/workbench/clues/${B.clueId}/accept` && item.method === 'POST',
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(acceptRequest.body).toEqual({ expectedRevision: 2 })

    await waitFor(() => {
      expect(window.location.pathname).toMatch(
        new RegExp(`^/workbench/workspaces/[0-9a-f-]{36}/bots/clue-verification$`),
      )
    })
    const workspaceId = window.location.pathname.split('/')[3] as string
    const heading = await waitForWorkspaceTitle(B.clueNo, B.title)
    await waitFor(() => expect(heading).toHaveFocus())

    // 三块语义区域
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    const conversation = screen.getByRole('region', { name: '对话' })
    expect(rail).toBeInTheDocument()
    expect(conversation).toBeInTheDocument()
    expect(screen.queryByRole('complementary', { name: '成果' })).toBeNull()

    // 左栏上段固定目录顺序 3 个 Bot，当前 Bot aria-current
    const botButtons = [
      within(rail).getByTestId('workbench-rail-bot-clue-verification'),
      within(rail).getByTestId('workbench-rail-bot-document-drafting'),
      within(rail).getByTestId('workbench-rail-bot-regulation-search'),
    ]
    expect(botButtons.map((node) => node.textContent)).toEqual([
      '线索核查辅助',
      '文书起草辅助',
      '法规检索辅助',
    ])
    expect(botButtons[0]).toHaveAttribute('aria-current', 'true')
    expect(botButtons[1]).not.toHaveAttribute('aria-current')

    // 左栏下段工作区列表：当前工作区选中 + 未读合计占位
    const currentWorkspace = within(rail).getByTestId(`workbench-rail-workspace-${workspaceId}`)
    expect(currentWorkspace).toHaveAttribute('aria-current', 'true')
    expect(within(rail).getByTestId('workbench-rail-unread')).toBeInTheDocument()

    // 中栏 h2 分区为当前 Bot；#204 起当前承办人可编辑对话，输入框存在且无只读提示
    expect(within(conversation).getByRole('heading', { level: 2, name: '线索核查辅助' })).toBeInTheDocument()
    expect(within(conversation).queryByText('仅当前承办人可对话，当前为只读模式')).toBeNull()
    expect(within(conversation).getByRole('textbox', { name: '输入消息' })).toBeInTheDocument()

    // 工作区请求已发生
    expect(requests.some((item) => item.url.pathname === `/api/workbench/workspaces/${workspaceId}`)).toBe(true)
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('工作区路由、默认 Bot 与历史导航', () => {
  it('缺省 botId 用 replaceState 补全为目录第一个；非法 botId 静默回退并修正 URL，不显示页面不存在', async () => {
    const beforeLength = window.history.length
    renderDemo({ path: workspacePath(C.workspaceId), actorId: WORKBENCH_ACTOR_IDS.handler2 })
    await waitForWorkspaceTitle(C.clueNo, C.title)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'clue-verification')),
    )
    expect(window.history.length).toBe(beforeLength)
    expect(screen.getByRole('heading', { level: 2, name: '线索核查辅助' })).toBeInTheDocument()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.localStorage.clear()
    window.sessionStorage.clear()
    const beforeInvalid = window.history.length
    renderDemo({
      path: workspacePath(C.workspaceId, 'not-a-bot'),
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    await waitForWorkspaceTitle(C.clueNo, C.title)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'clue-verification')),
    )
    expect(window.history.length).toBe(beforeInvalid)
    expect(screen.queryByText('页面不存在')).toBeNull()
    // 合法但非第一个的 botId 保持选中
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(
      null,
      '',
      workspacePath(C.workspaceId, 'regulation-search'),
    )
    renderDemo({
      path: workspacePath(C.workspaceId, 'regulation-search'),
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    await waitForWorkspaceTitle(C.clueNo, C.title)
    expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'regulation-search'))
    expect(screen.getByRole('heading', { level: 2, name: '法规检索辅助' })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('记住用户 + 工作区上次选中的 Bot；缺省进入时恢复并 replaceState 补全', async () => {
    renderDemo({ path: workspacePath(C.workspaceId), actorId: WORKBENCH_ACTOR_IDS.handler2 })
    await waitForWorkspaceTitle(C.clueNo, C.title)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'clue-verification')),
    )

    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    const draftingButton = within(rail).getByTestId('workbench-rail-bot-document-drafting')
    draftingButton.focus()
    const lengthBefore = window.history.length
    fireEvent.click(draftingButton)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'document-drafting')),
    )
    expect(window.history.length).toBe(lengthBefore + 1)
    expect(draftingButton).toHaveAttribute('aria-current', 'true')
    expect(draftingButton).toHaveFocus()
    expect(screen.getByRole('heading', { level: 2, name: '文书起草辅助' })).toBeInTheDocument()

    // 模拟刷新后缺省 botId 进入：恢复该用户 + 工作区上次选中 Bot
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    const lengthBeforeReload = window.history.length
    renderDemo({ path: workspacePath(C.workspaceId), actorId: WORKBENCH_ACTOR_IDS.handler2 })
    await waitForWorkspaceTitle(C.clueNo, C.title)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'document-drafting')),
    )
    expect(window.history.length).toBe(lengthBeforeReload)
    expect(screen.getByRole('heading', { level: 2, name: '文书起草辅助' })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('左栏切换 Bot / 工作区使用 pushState，popstate 恢复上一地址并聚焦 h1', async () => {
    renderDemo({
      path: workspacePath(C.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    const headingC = await waitForWorkspaceTitle(C.clueNo, C.title)
    await waitFor(() => expect(headingC).toHaveFocus())

    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    const botDrafting = within(rail).getByTestId('workbench-rail-bot-document-drafting')
    botDrafting.focus()
    const beforeBotSwitch = window.history.length
    fireEvent.click(botDrafting)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'document-drafting')),
    )
    expect(window.history.length).toBe(beforeBotSwitch + 1)
    expect(botDrafting).toHaveAttribute('aria-current', 'true')
    expect(botDrafting).toHaveFocus()
    expect(screen.getByRole('heading', { level: 2, name: '文书起草辅助' })).toBeInTheDocument()

    // 浏览器前进/后退（popstate）：回到上一个 Bot 地址并聚焦新页 h1
    const previousUrl = workspacePath(C.workspaceId, 'clue-verification')
    window.history.pushState(null, '', previousUrl)
    window.dispatchEvent(new PopStateEvent('popstate'))
    const restoredHeading = await screen.findByRole('heading', { level: 1, name: C.title }, { timeout: 5000 })
    await waitFor(() => expect(restoredHeading).toHaveFocus())
    expect(window.location.pathname).toBe(previousUrl)
    expect(screen.getByRole('heading', { level: 2, name: '线索核查辅助' })).toBeInTheDocument()
    expect(within(rail).getByTestId('workbench-rail-bot-clue-verification')).toHaveAttribute(
      'aria-current',
      'true',
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('左栏切换工作区：URL、中栏标题、选中态与只读状态同步更新，桌面焦点留在所点按钮', async () => {
    renderDemo({
      path: workspacePath(C.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    await waitForWorkspaceTitle(C.clueNo, C.title)
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    // 主管可见全部可访问工作区（C/D/E/F2）
    for (const workspaceId of [
      C.workspaceId,
      D.workspaceId,
      E.workspaceId,
      F2.workspaceId,
    ]) {
      expect(await within(rail).findByTestId(`workbench-rail-workspace-${workspaceId}`)).toBeInTheDocument()
    }
    // 非承办主管只读提示
    expect(screen.getByText('仅当前承办人可对话，当前为只读模式')).toBeInTheDocument()
    expect(screen.getByTestId('workbench-workspace')).toHaveAttribute('data-access-mode', 'readonly')

    const workspaceD = within(rail).getByTestId(`workbench-rail-workspace-${D.workspaceId}`)
    workspaceD.focus()
    const beforeSwitch = window.history.length
    fireEvent.click(workspaceD)
    await waitForWorkspaceTitle(D.clueNo, D.title)
    expect(window.location.pathname).toBe(workspacePath(D.workspaceId, 'clue-verification'))
    expect(window.history.length).toBe(beforeSwitch + 1)
    expect(workspaceD).toHaveAttribute('aria-current', 'true')
    expect(workspaceD).toHaveFocus()
    expect(within(rail).getByTestId(`workbench-rail-workspace-${C.workspaceId}`)).not.toHaveAttribute(
      'aria-current',
    )
    expect(screen.getByText('仅当前承办人可对话，当前为只读模式')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: '线索核查辅助' })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('办案人员左栏只列出本人可访问的工作区；已结案工作区显示已结案只读提示', async () => {
    renderDemo({
      path: workspacePath(D.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await waitForWorkspaceTitle(D.clueNo, D.title)
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    expect(await within(rail).findByTestId(`workbench-rail-workspace-${D.workspaceId}`)).toBeInTheDocument()
    expect(await within(rail).findByTestId(`workbench-rail-workspace-${F2.workspaceId}`)).toBeInTheDocument()
    expect(within(rail).queryByTestId(`workbench-rail-workspace-${C.workspaceId}`)).toBeNull()
    expect(within(rail).queryByTestId(`workbench-rail-workspace-${E.workspaceId}`)).toBeNull()
    expect(screen.queryByText('仅当前承办人可对话，当前为只读模式')).toBeNull()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({
      path: workspacePath(F2.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await waitForWorkspaceTitle(F2.clueNo, F2.title)
    expect(screen.getByText('已结案，对话内容只读')).toBeInTheDocument()
    expect(screen.getByTestId('workbench-workspace')).toHaveAttribute('data-access-mode', 'readonly')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('无权访问或记录不存在', () => {
  it('硬拼他人工作区 / 不存在工作区统一空态：不泄露标题或状态、不自动重定向、可返回工作台', async () => {
    renderDemo({
      path: workspacePath(C.workspaceId),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    const heading = await screen.findByRole(
      'heading',
      { level: 1, name: '无权访问或记录不存在' },
      { timeout: 5000 },
    )
    await waitFor(() =>
      expect(document.title).toBe(`无权访问或记录不存在 · ${SYSTEM_NAME}`),
    )
    await waitFor(() => expect(heading).toHaveFocus())
    expect(window.location.pathname).toBe(workspacePath(C.workspaceId))
    const text = document.body.textContent ?? ''
    expect(text).not.toContain(C.title)
    expect(text).not.toContain('核查中')
    expect(screen.queryByText('页面不存在')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '返回工作台' }))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(
      null,
      '',
      workspacePath('00000000-0000-4000-8000-0000000000ff', 'clue-verification'),
    )
    renderDemo({
      path: workspacePath('00000000-0000-4000-8000-0000000000ff', 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
    })
    const unknownHeading = await screen.findByRole(
      'heading',
      { level: 1, name: '无权访问或记录不存在' },
      { timeout: 5000 },
    )
    await waitFor(() => expect(unknownHeading).toHaveFocus())
    expect(window.location.pathname).toBe(
      workspacePath('00000000-0000-4000-8000-0000000000ff', 'clue-verification'),
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('案件工作区按案件记录标题与编号展示，来源线索为次要链接（只读溯源地址不被改写）', async () => {
    renderDemo({
      path: workspacePath(E.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    await waitForWorkspaceTitle(E.caseNo, E.caseTitle)
    const sourceLink = screen.getByRole('link', {
      name: `来源线索 ${E.clueNo}`,
    })
    expect(sourceLink).toHaveAttribute('href', cluePath(E.clueId))
    const before = window.history.length
    fireEvent.click(sourceLink)
    await waitFor(() => expect(window.location.pathname).toBe(cluePath(E.clueId)))
    expect(window.history.length).toBe(before + 1)
    const clueHeading = await screen.findByRole('heading', { level: 1, name: E.clueTitle }, { timeout: 5000 })
    await waitFor(() =>
      expect(document.title).toBe(`${E.clueNo} ${E.clueTitle} · ${SYSTEM_NAME}`),
    )
    expect(window.location.pathname).toBe(cluePath(E.clueId))
    expect(clueHeading).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看案件' })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('「返回工作台」使用列表上下文地址 pushState 返回并恢复筛选与 h1 焦点', async () => {
    const listContext = '/workbench?view=all&pageSize=10'
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.handler2, listContext)
    renderDemo({
      path: workspacePath(C.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    await waitForWorkspaceTitle(C.clueNo, C.title)
    const before = window.history.length
    fireEvent.click(screen.getByRole('button', { name: '返回工作台' }))
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe(listContext))
    expect(window.history.length).toBe(before + 1)
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())
    expect(document.title).toBe(`线索与案件工作台 · ${SYSTEM_NAME}`)
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('线索详情分状态入口', () => {
  it('verifying 显示「进入工作区」并 pushState 进入工作区；closed 显示「查看工作区」只读', async () => {
    renderDemo({ path: cluePath(C.clueId), actorId: WORKBENCH_ACTOR_IDS.handler2 })
    const heading = await screen.findByRole('heading', { level: 1, name: C.title }, { timeout: 5000 })
    await waitFor(() => expect(heading).toHaveFocus())
    const enter = screen.getByRole('button', { name: '进入工作区' })
    const before = window.history.length
    fireEvent.click(enter)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(C.workspaceId, 'clue-verification')),
    )
    expect(window.history.length).toBe(before + 1)
    await waitForWorkspaceTitle(C.clueNo, C.title)

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: cluePath(F2.clueId), actorId: WORKBENCH_ACTOR_IDS.handler1 })
    const f2Heading = await screen.findByRole('heading', { level: 1, name: F2.title }, { timeout: 5000 })
    await waitFor(() => expect(f2Heading).toHaveFocus())
    const viewButton = screen.getByRole('button', { name: '查看工作区' })
    const beforeF2 = window.history.length
    fireEvent.click(viewButton)
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(F2.workspaceId, 'clue-verification')),
    )
    expect(window.history.length).toBe(beforeF2 + 1)
    await waitForWorkspaceTitle(F2.clueNo, F2.title)
    expect(screen.getByText('已结案，对话内容只读')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('converted 线索保持只读溯源地址，点击「查看案件」经案件端点解析 workspaceId 后进入工作区', async () => {
    const { requests } = renderDemo({
      path: cluePath(E.clueId),
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    const heading = await screen.findByRole('heading', { level: 1, name: E.clueTitle }, { timeout: 5000 })
    await waitFor(() => expect(heading).toHaveFocus())
    expect(window.location.pathname).toBe(cluePath(E.clueId))
    expect(document.title).toBe(`${E.clueNo} ${E.clueTitle} · ${SYSTEM_NAME}`)
    expect(screen.queryByRole('button', { name: '进入工作区' })).toBeNull()
    // 打开后等待片刻也不自动改写溯源地址
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(window.location.pathname).toBe(cluePath(E.clueId))

    const viewCase = screen.getByRole('button', { name: '查看案件' })
    const before = window.history.length
    fireEvent.click(viewCase)
    await waitFor(() =>
      expect(requests.some((item) => item.url.pathname === `/api/workbench/cases/${E.caseId}`)).toBe(true),
    )
    await waitFor(() =>
      expect(window.location.pathname).toBe(workspacePath(E.workspaceId, 'clue-verification')),
    )
    expect(window.history.length).toBe(before + 1)
    await waitForWorkspaceTitle(E.caseNo, E.caseTitle)
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('切换演示身份时工作区等待新身份数据就绪（WB-STORE-05）', () => {
  it('旧身份工作区详情在 workspace/records 新身份重取完成前不渲染；完成前只显示加载态', async () => {
    let blockData = false
    let releaseData!: () => void
    const blocked = new Promise<void>((resolve) => {
      releaseData = resolve
    })
    renderDemo({
      path: workspacePath(D.workspaceId, 'clue-verification'),
      actorId: WORKBENCH_ACTOR_IDS.supervisor,
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          blockData &&
          (url.pathname === `/api/workbench/workspaces/${D.workspaceId}` ||
            url.pathname === '/api/workbench/records')
        ) {
          await blocked
        }
        return base(input, init)
      },
    })
    await waitForWorkspaceTitle(D.clueNo, D.title)
    expect(screen.getByText('仅当前承办人可对话，当前为只读模式')).toBeInTheDocument()

    blockData = true
    fireEvent.click(screen.getByRole('radio', { name: /周敏/ }))

    // 新身份 actor 已可返回，但 workspace/records 仍在重取：不得渲染上一身份详情
    await waitFor(() =>
      expect(screen.getByTestId('workbench-workspace-loading')).toBeInTheDocument(),
    )
    await waitFor(() => {
      expect(
        screen.queryByRole('heading', { level: 1, name: new RegExp(D.title) }),
      ).toBeNull()
    })
    expect(screen.queryByText('仅当前承办人可对话，当前为只读模式')).toBeNull()
    expect(document.title).not.toContain(D.title)

    releaseData()
    await waitForWorkspaceTitle(D.clueNo, D.title)
    expect(await screen.findByRole('textbox', { name: '输入消息' })).toBeInTheDocument()
    expect(screen.queryByText('仅当前承办人可对话，当前为只读模式')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})
