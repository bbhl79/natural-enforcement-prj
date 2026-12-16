// 线索详情页（#202 / WB-ROUTE-06/09/12/13、WB-ACTION-04、WB-LIST-10 相关部分）：
// 渲染真实 BusinessApp + demo fetch + 真实 RTK Query/History/localStorage。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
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

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('clue-detail-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'detail-officer',
        displayName: '详情测试用户',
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

function requestsTo(
  requests: Array<{ url: URL; method: string; body: unknown }>,
  pathname: string,
  method?: string,
) {
  return requests.filter(
    (item) =>
      item.url.pathname === pathname &&
      (method === undefined || item.method === method.toUpperCase()),
  )
}

function cluePath(clueId: string): string {
  return `/workbench/clues/${clueId}`
}

async function waitForDetailTitle(clueNo: string, title: string) {
  const heading = await screen.findByRole('heading', { level: 1, name: title }, { timeout: 5000 })
  await waitFor(() => expect(document.title).toBe(`${clueNo} ${title} · ${SYSTEM_NAME}`))
  return heading
}

async function waitForNoAccess() {
  const heading = await screen.findByRole(
    'heading',
    { level: 1, name: '无权访问或记录不存在' },
    { timeout: 5000 },
  )
  await waitFor(() => expect(document.title).toBe(`无权访问或记录不存在 · ${SYSTEM_NAME}`))
  return heading
}

describe('线索详情页：未受理线索（unassigned / assigned）', () => {
  it('主管查看未分派线索：同步文档标题、聚焦 h1、显示详情与分派操作；分派后原地更新状态', async () => {
    const { requests } = renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.a) })
    const title = '越秀区流花街道违法占用耕地建设厂房线索'
    const heading = await waitForDetailTitle(WORKBENCH_RECORD_NUMBERS.clues.a, title)
    await waitFor(() => expect(heading).toHaveFocus())
    expect(document.title).toBe(`XS-2026-0001 ${title} · ${SYSTEM_NAME}`)

    expect(screen.getByTestId('workbench-clue-detail')).toBeInTheDocument()
    expect(screen.getByText('XS-2026-0001')).toBeInTheDocument()
    expect(screen.getByText('未分派')).toBeInTheDocument()
    expect(screen.getByText('卫片执法')).toBeInTheDocument()
    expect(screen.getByText('越秀区')).toBeInTheDocument()
    expect(screen.getByText('违法占用耕地')).toBeInTheDocument()
    expect(screen.getByText(/钢结构厂房/)).toBeInTheDocument()
    // 无线索工作区：不渲染三栏/右栏/成果已就绪
    expect(document.querySelector('.ne-workbench__workspace')).toBeNull()
    expect(screen.queryByText('成果已就绪')).toBeNull()
    expect(screen.queryByRole('button', { name: '受理' })).toBeNull()

    expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '分派' }))
    const dialog = await screen.findByRole('dialog', { name: '分派线索' })
    await within(dialog).findByRole('radio', { name: /周敏/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /周敏/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认分派' }))

    expect(await screen.findByText('已分派给 周敏')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByText('已分派')).toBeInTheDocument())
    expect(screen.getByText('周敏')).toBeInTheDocument()
    const post = requestsTo(
      requests,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`,
      'POST',
    )
    expect(post).toHaveLength(1)
    expect(post[0]?.body).toEqual({
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      expectedRevision: 1,
    })
    // 非承办主管在 assigned 详情：退回未分派可点，受理置灰并说明原因
    expect(screen.getByRole('button', { name: '退回未分派' })).toBeInTheDocument()
    const accept = screen.getByRole('button', { name: '受理' })
    expect(accept).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByText('仅当前承办人可受理')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '分派' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('主管分派给自己（兼任承办人）：可退回未分派、可受理，不出现置灰受理与督办入口', async () => {
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.a) })
    await waitForDetailTitle(WORKBENCH_RECORD_NUMBERS.clues.a, '越秀区流花街道违法占用耕地建设厂房线索')
    fireEvent.click(screen.getByRole('button', { name: '分派' }))
    const dialog = await screen.findByRole('dialog', { name: '分派线索' })
    await within(dialog).findByRole('radio', { name: /林海涛/ })
    fireEvent.click(within(dialog).getByRole('radio', { name: /林海涛/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: '确认分派' }))
    expect(await screen.findByText('已分派给 林海涛')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('已分派')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: '退回未分派' })).toBeInTheDocument()
    const accept = screen.getByRole('button', { name: '受理' })
    expect(accept).not.toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByText('仅当前承办人可受理')).toBeNull()
    expect(screen.queryByRole('button', { name: '督办' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('非承办主管查看 assigned 线索：受理置灰并可聚焦读原因，不发起受理请求；可退回未分派', async () => {
    const { requests } = renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.b) })
    const title = '海珠区南洲街道居民反映夜间施工噪声扰民线索'
    await waitForDetailTitle(WORKBENCH_RECORD_NUMBERS.clues.b, title)
    expect(screen.getByText('已分派')).toBeInTheDocument()
    expect(screen.getByText('周敏')).toBeInTheDocument()

    const accept = screen.getByRole('button', { name: '受理' })
    expect(accept).toHaveAttribute('aria-disabled', 'true')
    accept.focus()
    expect(accept).toHaveFocus()
    const reason = screen.getByText('仅当前承办人可受理')
    expect(reason).toBeVisible()
    const describedBy = accept.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    expect(
      describedBy
        ?.split(/\s+/)
        .map((id) => document.getElementById(id))
        .some((node) => node?.textContent?.includes('仅当前承办人可受理')),
    ).toBe(true)
    fireEvent.click(accept)
    expect(requests.some((item) => item.url.pathname.endsWith('/accept'))).toBe(false)

    // 退回未分派
    fireEvent.click(screen.getByRole('button', { name: '退回未分派' }))
    const dialog = await screen.findByRole('dialog', { name: '退回未分派' })
    expect(within(dialog).getByText(/原承办人/)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '确认退回' }))
    expect(await screen.findByText('已退回未分派')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByText('未分派')).toBeInTheDocument())
    expect(screen.queryByText('周敏')).toBeNull()
    expect(screen.getByRole('button', { name: '分派' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '退回未分派' })).toBeNull()
    expect(screen.queryByRole('button', { name: '受理' })).toBeNull()
    const posts = requestsTo(
      requests,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/return-to-unassigned`,
      'POST',
    )
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({ expectedRevision: 2 })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('退回未分派后原承办人失去访问权：重新访问统一显示无权空态且不泄露标题/状态', async () => {
    const path = cluePath(WORKBENCH_CLUE_IDS.b)
    renderDemo({ path })
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.b,
      '海珠区南洲街道居民反映夜间施工噪声扰民线索',
    )
    fireEvent.click(screen.getByRole('button', { name: '退回未分派' }))
    const dialog = await screen.findByRole('dialog', { name: '退回未分派' })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认退回' }))
    await waitFor(() => expect(screen.getByText('未分派')).toBeInTheDocument())

    cleanup()
    setApiFetch(undefined)
    forgetAccessToken()
    renderDemo({ path, actorId: WORKBENCH_ACTOR_IDS.handler1 })
    await waitForNoAccess()
    expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()
    const bodyText = document.body.textContent ?? ''
    expect(bodyText).not.toContain('海珠区南洲街道居民反映夜间施工噪声扰民线索')
    expect(bodyText).not.toContain('已分派')
    expect(screen.queryByText('周敏')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('退回未分派 Esc 不提交并回焦点；409 冲突提示并关闭弹窗刷新详情', async () => {
    let conflictNext = false
    const { requests } = renderDemo({
      path: cluePath(WORKBENCH_CLUE_IDS.b),
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          conflictNext &&
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/return-to-unassigned` &&
          methodOf(input, init) === 'POST'
        ) {
          conflictNext = false
          return json(
            {
              statusCode: 409,
              error: 'Conflict',
              code: 'STATE_CONFLICT',
              message: '状态已变更',
              revision: 3,
              status: 'verifying',
            },
            409,
          )
        }
        return base(input, init)
      },
    })
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.b,
      '海珠区南洲街道居民反映夜间施工噪声扰民线索',
    )
    const trigger = screen.getByRole('button', { name: '退回未分派' })
    trigger.focus()
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: '退回未分派' })
    fireEvent.keyDown(dialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(
      requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/return-to-unassigned`, 'POST'),
    ).toHaveLength(0)
    await waitFor(() => expect(trigger).toHaveFocus())

    const clueDetailPath = `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`
    const detailReadsBefore = requestsTo(requests, clueDetailPath, 'GET').length
    conflictNext = true
    fireEvent.click(trigger)
    const dialog2 = await screen.findByRole('dialog', { name: '退回未分派' })
    fireEvent.click(within(dialog2).getByRole('button', { name: '确认退回' }))
    expect(await screen.findByText('记录状态已变更，请刷新后重试')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, clueDetailPath, 'GET').length).toBeGreaterThan(detailReadsBefore),
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('线索详情页：只读骨架（verifying / closed / converted）与无权空态', () => {
  it('verifying 线索显示只读详情与「进入工作区」入口及主管转派/督办入口，不渲染三栏/右栏', async () => {
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.c) })
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.c,
      '白云区太和镇疑似非法开采砂石线索',
    )
    expect(screen.getByText('核查中')).toBeInTheDocument()
    expect(screen.getByText('吴磊')).toBeInTheDocument()
    expect(document.querySelector('.ne-workbench__workspace')).toBeNull()
    expect(screen.queryByText('成果已就绪')).toBeNull()
    expect(screen.getByRole('button', { name: '进入工作区' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '转派' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '督办' })).toBeInTheDocument()
    for (const name of [
      '分派',
      '退回未分派',
      '受理',
      '结案',
      '确认转案',
      '查看工作区',
      '查看案件',
    ]) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('closed 与 converted 线索只读详情：标题同步、路径不重定向、无状态变更动作', async () => {
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.f2) })
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.f2,
      '荔湾区东漖街道地块闲置核查线索',
    )
    expect(screen.getByText('结案')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看工作区' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /分派|退回|受理|转派|督办|结案|确认转案|查看案件/ })).toBeNull()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.e) })
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.e,
      '番禺区石碁镇非法采砂案线索',
    )
    expect(screen.getByText('已转案')).toBeInTheDocument()
    expect(window.location.pathname).toBe(cluePath(WORKBENCH_CLUE_IDS.e))
    expect(screen.getByRole('button', { name: '查看案件' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /分派|退回|受理|转派|督办|结案|确认转案|进入工作区|查看工作区/ })).toBeNull()
    expect(screen.queryByText('成果已就绪')).toBeNull()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.f1) })
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.f1,
      '天河区棠下街道重复反映违法建设线索',
    )
    expect(screen.getByText('结案')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /分派|退回|受理|转派|督办|结案|确认转案|查看工作区|查看案件/ })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('办案人员本人承办的 assigned 线索可受理，无主管状态变更按钮、不请求承办人目录', async () => {
    const { requests } = renderDemo({
      path: cluePath(WORKBENCH_CLUE_IDS.b),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.b,
      '海珠区南洲街道居民反映夜间施工噪声扰民线索',
    )
    expect(screen.getByText('已分派')).toBeInTheDocument()
    expect(screen.getByText('周敏')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()
    const accept = screen.getByRole('button', { name: '受理' })
    expect(accept).not.toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByText('仅当前承办人可受理')).toBeNull()
    for (const name of ['分派', '退回未分派', '转派', '督办', '结案', '确认转案']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(requestsTo(requests, '/api/workbench/assignable-users')).toHaveLength(0)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('办案人员访问未分派/他人承办/不存在线索统一无权空态，不泄露存在性、标题或状态', async () => {
    const hiddenPaths = [
      cluePath(WORKBENCH_CLUE_IDS.a),
      cluePath(WORKBENCH_CLUE_IDS.c),
      cluePath(WORKBENCH_CLUE_IDS.e),
      '/workbench/clues/00000000-0000-4000-8000-0000000000ff',
    ]
    for (const path of hiddenPaths) {
      cleanup()
      forgetAccessToken()
      setApiFetch(undefined)
      renderDemo({ path, actorId: WORKBENCH_ACTOR_IDS.handler1 })
      const heading = await waitForNoAccess()
      await waitFor(() => expect(heading).toHaveFocus())
      expect(screen.getByTestId('workbench-clue-detail')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()
      const text = document.body.textContent ?? ''
      expect(text).not.toContain('越秀区流花街道违法占用耕地建设厂房线索')
      expect(text).not.toContain('白云区太和镇疑似非法开采砂石线索')
      expect(text).not.toContain('番禺区石碁镇非法采砂案线索')
      expect(text).not.toContain('未分派')
      expect(text).not.toContain('核查中')
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('线索详情页：返回工作台与列表上下文、标题焦点', () => {
  it('「返回工作台」用 pushState 回记录列表地址（含 query）并恢复最近查看高亮与 h1 焦点', async () => {
    renderDemo({ path: '/workbench?view=all&q=%E8%BF%9D%E6%B3%95&pageSize=10' })
    const rowA = await screen.findByTestId('workbench-row-XS-2026-0001', undefined, {
      timeout: 5000,
    })
    const historyBeforeOpen = window.history.length
    fireEvent.click(rowA)
    await waitFor(() => expect(window.location.pathname).toBe(cluePath(WORKBENCH_CLUE_IDS.a)))
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.a,
      '越秀区流花街道违法占用耕地建设厂房线索',
    )
    expect(window.history.length).toBe(historyBeforeOpen + 1)

    const historyAtDetail = window.history.length
    fireEvent.click(screen.getByTestId('back-to-workbench'))
    await waitFor(() =>
      expect(window.location.pathname + window.location.search).toBe(
        '/workbench?view=all&q=%E8%BF%9D%E6%B3%95&pageSize=10',
      ),
    )
    expect(window.history.length).toBe(historyAtDetail + 1)
    const rowBack = await screen.findByTestId('workbench-row-XS-2026-0001', undefined, {
      timeout: 5000,
    })
    expect(rowBack).toHaveAttribute('aria-current', 'true')
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())
    expect(document.title).toBe(`线索与案件工作台 · ${SYSTEM_NAME}`)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('无列表记录时「返回工作台」回 /workbench；无权限空态同样可用', async () => {
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.a) })
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.a,
      '越秀区流花街道违法占用耕地建设厂房线索',
    )
    fireEvent.click(screen.getByTestId('back-to-workbench'))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(window.location.search).toBe('')
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', cluePath(WORKBENCH_CLUE_IDS.a))
    renderDemo({
      path: cluePath(WORKBENCH_CLUE_IDS.a),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await waitForNoAccess()
    fireEvent.click(screen.getByTestId('back-to-workbench'))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('路由从一条线索切换到另一条线索时同步标题并聚焦新页 h1', async () => {
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.a) })
    await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.a,
      '越秀区流花街道违法占用耕地建设厂房线索',
    )
    window.history.pushState(null, '', cluePath(WORKBENCH_CLUE_IDS.b))
    window.dispatchEvent(new PopStateEvent('popstate'))
    const headingB = await waitForDetailTitle(
      WORKBENCH_RECORD_NUMBERS.clues.b,
      '海珠区南洲街道居民反映夜间施工噪声扰民线索',
    )
    await waitFor(() => expect(headingB).toHaveFocus())
    expect(window.location.pathname).toBe(cluePath(WORKBENCH_CLUE_IDS.b))
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('线索详情页：加载失败、错误分级与重试（H1）', () => {
  it('线索详情 5xx 显示明确加载失败与重试，不泄露标题/状态，重试成功后恢复内容', async () => {
    let failDetail = true
    const title = '越秀区流花街道违法占用耕地建设厂房线索'
    const { requests } = renderDemo({
      path: cluePath(WORKBENCH_CLUE_IDS.a),
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          failDetail &&
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}` &&
          methodOf(input, init) === 'GET'
        ) {
          failDetail = false
          return json({ statusCode: 500, error: 'Error', message: 'backend boom' }, 500)
        }
        return base(input, init)
      },
    })

    expect(await screen.findByTestId('workbench-clue-load-error', undefined, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByText('线索加载失败')).toBeInTheDocument()
    expect(screen.getByText('服务暂时不可用，请稍后重试。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: '无权访问或记录不存在' })).toBeNull()
    expect(screen.queryByText(title)).toBeNull()
    expect(screen.queryByText('未分派')).toBeNull()
    expect(document.title).toBe(`线索详情 · ${SYSTEM_NAME}`)
    expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitForDetailTitle(WORKBENCH_RECORD_NUMBERS.clues.a, title)
    expect(screen.queryByTestId('workbench-clue-load-error')).toBeNull()
    expect(screen.getByText('未分派')).toBeInTheDocument()
    expect(requestsTo(requests, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`, 'GET')).toHaveLength(2)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('线索详情断网（FETCH_ERROR）显示网络异常与重试，重试成功后恢复内容', async () => {
    let offline = true
    const title = '越秀区流花街道违法占用耕地建设厂房线索'
    renderDemo({
      path: cluePath(WORKBENCH_CLUE_IDS.a),
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          offline &&
          url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}` &&
          methodOf(input, init) === 'GET'
        ) {
          offline = false
          throw new TypeError('Failed to fetch')
        }
        return base(input, init)
      },
    })

    expect(await screen.findByTestId('workbench-clue-load-error', undefined, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.getByText('网络异常，请稍后重试。')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 1, name: '无权访问或记录不存在' })).toBeNull()
    expect(screen.queryByText(title)).toBeNull()
    expect(document.title).toBe(`线索详情 · ${SYSTEM_NAME}`)

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await waitForDetailTitle(WORKBENCH_RECORD_NUMBERS.clues.a, title)
    expect(screen.getByText('未分派')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('真实 403 与 404 同走统一无权空态（无重试、不泄露存在性/标题/状态）', async () => {
    for (const status of [403, 404]) {
      cleanup()
      forgetAccessToken()
      setApiFetch(undefined)
      window.history.replaceState(null, '', cluePath(WORKBENCH_CLUE_IDS.a))
      renderDemo({
        path: cluePath(WORKBENCH_CLUE_IDS.a),
        wrapFetch: (base) => async (input, init) => {
          const url = new URL(
            typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
          )
          if (url.pathname === `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`) {
            return json(
              {
                statusCode: status,
                error: status === 403 ? 'Forbidden' : 'Not Found',
                code: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND_OR_FORBIDDEN',
                message: '无权访问或记录不存在',
              },
              status,
            )
          }
          return base(input, init)
        },
      })
      await waitForNoAccess()
      expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
      expect(screen.queryByTestId('workbench-clue-load-error')).toBeNull()
      expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()
      const text = document.body.textContent ?? ''
      expect(text).not.toContain('越秀区流花街道违法占用耕地建设厂房线索')
      expect(text).not.toContain('未分派')
      expect(text).toContain('无权访问或记录不存在')
      expect(text).not.toContain('该记录存在')
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('线索详情页：切换演示身份后的无权空态说明（M7）', () => {
  it('切换演示身份后提示当前演示身份且不泄露原记录标题/状态，可返回工作台', async () => {
    const title = '越秀区流花街道违法占用耕地建设厂房线索'
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.a) })
    await waitForDetailTitle(WORKBENCH_RECORD_NUMBERS.clues.a, title)

    const handlerRadio = await screen.findByRole('radio', { name: '吴磊（办案人员）' })
    fireEvent.click(handlerRadio)
    await waitForNoAccess()
    await waitFor(() =>
      expect(document.body.textContent ?? '').toContain(
        '当前演示身份「吴磊（办案人员）」',
      ),
    )
    const text = document.body.textContent ?? ''
    expect(text).toContain('可切换演示身份')
    expect(text).not.toContain(title)
    expect(text).not.toContain('未分派')
    expect(screen.getByRole('button', { name: '返回工作台' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '返回工作台' }))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
