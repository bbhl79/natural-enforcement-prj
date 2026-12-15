// 线索结案界面集成测试（#211 / WB-ACTION-07、WB-LIST-08/10、WB-WS-05）：
// 渲染真实 BusinessApp + demo fetch + 真实 RTK Query/History/localStorage：
// - 列表行内结案入口仅主管、未转案线索按状态出现；无案件结案入口；统一「结案」术语；
// - 结案弹窗两套理由/去向联动校验、两类确认文案、useId 唯一 id、loading 防重、失败保留、Esc 关闭、409 冲突；
// - 状态回流：默认在办视图移除；全部视图保留只读；不强制切视图；末条移出分页回退；
// - 线索详情 unassigned/assigned 结案入口、结案后只读字段完整、承办人只读访问、种子 F 只读详情。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ClueRecord } from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { formatLocalTime } from '../src/lib/format.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { writeRecordsStore, type WorkbenchRecordsData } from '../src/workbench/records-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_SEED_TIMESTAMPS,
  buildWorkbenchSeedRecords,
} from '../src/workbench/seeds.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const STATE_CONFLICT_TEXT = '记录状态已变更，请刷新后重试'
const CLOSE_SUCCESS_TEXT = '线索已结案'
const NO_WORKSPACE_CONFIRM_TEXT = '结案后详情只读，不可再分派、转派或督办'
const WORKSPACE_CONFIRM_TEXT = '结案后工作区、对话与成果转为只读，不可再督办、转派或转案'
const A_TITLE = '越秀区流花街道违法占用耕地建设厂房线索'
const B_TITLE = '海珠区南洲街道居民反映夜间施工噪声扰民线索'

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

function renderDemo(options: RenderOptions = {}) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  if (options.records) {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeRecordsStore(options.records, { storage: window.localStorage })
  }
  rememberAccessToken('clue-close-token')
  window.history.replaceState(null, '', options.path ?? '/workbench')
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'close-officer',
        displayName: '结案测试用户',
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

function closePath(clueId: string): string {
  return `/api/workbench/clues/${clueId}/close`
}

function cluePath(clueId: string): string {
  return `/workbench/clues/${clueId}`
}

async function findByRow(recordNo: string) {
  return screen.findByTestId(`workbench-row-${recordNo}`, undefined, { timeout: 5000 })
}

async function waitForClueTitle(clueNo: string, title: string) {
  const heading = await screen.findByRole('heading', { level: 1, name: title }, { timeout: 5000 })
  await waitFor(() => expect(document.title).toBe(`${clueNo} ${title} · ${SYSTEM_NAME}`))
  return heading
}

function detailRegion(): HTMLElement {
  return screen.getByRole('region', { name: '线索详情' })
}

function fieldValue(section: HTMLElement, label: string): string {
  const dt = Array.from(section.querySelectorAll('dt')).find(
    (item) => item.textContent === label,
  )
  if (!dt) throw new Error(`missing detail field ${label}`)
  return dt.nextElementSibling?.textContent ?? ''
}

function pickRadio(dialog: HTMLElement, name: string): void {
  fireEvent.click(within(dialog).getByRole('radio', { name }))
}

function extraUnassignedClues(count: number): WorkbenchRecordsData {
  const records = buildWorkbenchSeedRecords()
  for (let index = 0; index < count; index += 1) {
    const suffix = String(index + 1).padStart(12, '0')
    const day = String(10 + index).padStart(2, '0')
    const clue: ClueRecord = {
      id: `f1000000-0000-4000-8000-${suffix}`,
      clueNo: `XS-2098-${String(index + 1).padStart(4, '0')}`,
      title: `补充未分派线索 ${index + 1}`,
      source: 'patrol',
      sourceDetail: null,
      illegalType: '补充测试',
      description: '补充未分派线索描述',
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

describe('列表行内结案入口与权限边界', () => {
  it('主管列表仅未转案线索按状态显示结案；案件行、已结案行与办案人员均无结案入口；无案件结案入口', async () => {
    const { requests } = renderDemo({ path: '/workbench?view=all' })
    await findByRow('XS-2026-0001')

    for (const recordNo of [
      WORKBENCH_RECORD_NUMBERS.clues.a,
      WORKBENCH_RECORD_NUMBERS.clues.b,
      WORKBENCH_RECORD_NUMBERS.clues.c,
      WORKBENCH_RECORD_NUMBERS.clues.d,
    ]) {
      const row = screen.getByTestId(`workbench-row-${recordNo}`)
      expect(within(row).getByRole('button', { name: new RegExp(`结案.*${recordNo}`) })).toBeInTheDocument()
    }
    const caseRow = screen.getByTestId('workbench-row-AJ-2026-0001')
    expect(within(caseRow).queryByRole('button', { name: /结案/ })).toBeNull()

    for (const closedNo of ['XS-2026-0006', 'XS-2026-0007']) {
      const row = screen.getByTestId(`workbench-row-${closedNo}`)
      expect(within(row).queryByRole('button', { name: /分派|转派|督办|结案/ })).toBeNull()
    }
    expect(requestsTo(requests, '/api/workbench/cases', 'POST')).toHaveLength(0)

    const bodyText = document.body.textContent ?? ''
    expect(bodyText).not.toContain('已关闭')
    expect(bodyText).not.toContain('办结')
    expect(bodyText).not.toContain('重开')

    cleanup()
    rememberAccessToken('clue-close-token')
    window.localStorage.clear()
    window.sessionStorage.clear()
    renderDemo({ path: '/workbench?view=all', actorId: WORKBENCH_ACTOR_IDS.handler1 })
    await findByRow('XS-2026-0002')
    expect(screen.queryByRole('button', { name: /分派|转派|督办|结案/ })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('列表结案弹窗：两字段必选、理由/去向联动与 1–500 校验可见、其他/渠道必填、并入选填并提示不合并且提交去空白', async () => {
    const { requests } = renderDemo({ path: '/workbench' })
    await findByRow('XS-2026-0001')
    fireEvent.click(screen.getByRole('button', { name: /结案.*XS-2026-0001/ }))
    const dialog = await screen.findByRole('dialog', { name: '线索结案' })

    // 两类确认文案：unassigned/assigned 无工作区
    await waitFor(() => expect(within(dialog).getByText(NO_WORKSPACE_CONFIRM_TEXT)).toBeVisible())
    expect(within(dialog).queryByText(WORKSPACE_CONFIRM_TEXT)).toBeNull()
    expect(within(dialog).getByText(new RegExp(`XS-2026-0001`))).toBeInTheDocument()

    // 表单 DOM id 唯一
    const ids = Array.from(dialog.querySelectorAll<HTMLElement>('[id]')).map((el) => el.id)
    expect(ids.length).toBeGreaterThan(0)
    expect(new Set(ids).size).toBe(ids.length)

    // 空表单提交：两项必选错误可见，不发请求
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))
    const reasonError = await within(dialog).findByText('请选择结案理由')
    await waitFor(() => expect(reasonError).toBeVisible())
    await waitFor(() => expect(within(dialog).getByText('请选择结案去向')).toBeVisible())
    expect(requestsTo(requests, closePath(WORKBENCH_CLUE_IDS.a), 'POST')).toHaveLength(0)
    expect(within(dialog).queryByLabelText('补充说明')).toBeNull()
    expect(within(dialog).queryByLabelText('渠道说明')).toBeNull()
    expect(within(dialog).queryByLabelText('目标编号或说明')).toBeNull()

    // 选「其他」→ 必填补充说明；选「转其他处理渠道」→ 必填渠道说明
    pickRadio(dialog, '其他')
    const noteInput = await within(dialog).findByLabelText('补充说明')
    pickRadio(dialog, '转其他处理渠道')
    const channelInput = await within(dialog).findByLabelText('渠道说明')
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))
    expect(await within(dialog).findByText('请输入补充说明')).toBeVisible()
    expect(await within(dialog).findByText('请输入渠道说明')).toBeVisible()
    expect(requestsTo(requests, closePath(WORKBENCH_CLUE_IDS.a), 'POST')).toHaveLength(0)

    // 超 500 字校验
    fireEvent.change(noteInput, { target: { value: 'x'.repeat(501) } })
    fireEvent.change(channelInput, { target: { value: 'x'.repeat(501) } })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))
    expect(await within(dialog).findByText('补充说明不能超过 500 字')).toBeVisible()
    expect(await within(dialog).findByText('渠道说明不能超过 500 字')).toBeVisible()
    expect(requestsTo(requests, closePath(WORKBENCH_CLUE_IDS.a), 'POST')).toHaveLength(0)

    // 切换去向到「并入其他线索或案件」：可选目标编号/说明，展示不合并提示
    pickRadio(dialog, '并入其他线索或案件')
    await within(dialog).findByLabelText('目标编号或说明')
    await waitFor(() => expect(within(dialog).getByText(/不合并双方工作区/)).toBeVisible())
    expect(within(dialog).queryByLabelText('渠道说明')).toBeNull()

    // 合法提交（去首尾空白）
    pickRadio(dialog, '其他')
    await within(dialog).findByLabelText('补充说明')
    pickRadio(dialog, '转其他处理渠道')
    await within(dialog).findByLabelText('渠道说明')
    fireEvent.change(within(dialog).getByLabelText('补充说明'), {
      target: { value: '  经核查无违法事实  ' },
    })
    fireEvent.change(within(dialog).getByLabelText('渠道说明'), {
      target: { value: '  移交属地街道处理  ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))

    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(requests, closePath(WORKBENCH_CLUE_IDS.a), 'POST')
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      reason: { kind: 'other', note: '经核查无违法事实' },
      disposition: { kind: 'transferred', detail: '移交属地街道处理' },
      expectedRevision: 1,
    })

    // 并入去向 detail 选填（空即 null）
    await findByRow('XS-2026-0002')
    fireEvent.click(screen.getByRole('button', { name: /结案.*XS-2026-0002/ }))
    const dialogB = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialogB, '重复线索')
    pickRadio(dialogB, '并入其他线索或案件')
    await within(dialogB).findByLabelText('目标编号或说明')
    fireEvent.click(within(dialogB).getByRole('button', { name: '确认结案' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const postsB = requestsTo(requests, closePath(WORKBENCH_CLUE_IDS.b), 'POST')
    expect(postsB).toHaveLength(1)
    expect(postsB[0]?.body).toEqual({
      reason: { kind: 'duplicate', note: null },
      disposition: { kind: 'merged', detail: null },
      expectedRevision: 2,
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('列表结案 loading 防重；失败保持弹窗显示原因；Esc 取消不提交并回焦点；409 冲突提示并关闭刷新', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let gateNext = false
    let failNext = false
    let conflictNext = false
    const { requests } = renderDemo({
      path: '/workbench',
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (url.pathname.endsWith('/close') && methodOf(input, init) === 'POST') {
          if (conflictNext) {
            conflictNext = false
            return json(
              {
                statusCode: 409,
                error: 'Conflict',
                code: 'STATE_CONFLICT',
                message: '状态已变更',
                revision: 2,
                status: 'closed',
              },
              409,
            )
          }
          if (failNext) {
            failNext = false
            return json({ statusCode: 400, message: '结案校验失败原因' }, 400)
          }
          if (gateNext) {
            gateNext = false
            await gate
          }
        }
        return base(input, init)
      },
    })
    await findByRow('XS-2026-0001')
    fireEvent.click(screen.getByRole('button', { name: /结案.*XS-2026-0001/ }))
    const dialog = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialog, '无效或不属实')
    pickRadio(dialog, '存档备查')
    const confirm = within(dialog).getByRole('button', { name: '确认结案' })
    gateNext = true
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await waitFor(() => expect(requestsTo(requests, closePath(WORKBENCH_CLUE_IDS.a), 'POST')).toHaveLength(1))
    expect(confirm.className).toContain('ant-btn-loading')
    release()
    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    // 失败保持弹窗并显示原因
    await findByRow('XS-2026-0002')
    fireEvent.click(screen.getByRole('button', { name: /结案.*XS-2026-0002/ }))
    const dialogB = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialogB, '重复线索')
    pickRadio(dialogB, '存档备查')
    failNext = true
    fireEvent.click(within(dialogB).getByRole('button', { name: '确认结案' }))
    expect(await within(dialogB).findByText('结案校验失败原因')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '线索结案' })).toBeInTheDocument()
    expect(within(dialogB).getByRole('button', { name: '确认结案' })).not.toHaveClass(
      'ant-btn-loading',
    )

    // Esc 关闭不提交并回焦点
    const triggerB = screen.getByRole('button', { name: /结案.*XS-2026-0002/ })
    triggerB.focus()
    fireEvent.keyDown(dialogB, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(requestsTo(requests, closePath(WORKBENCH_CLUE_IDS.b), 'POST')).toHaveLength(1)
    await waitFor(() => expect(triggerB).toHaveFocus())

    // 409 冲突：提示、关闭弹窗并刷新列表
    const recordsBefore = requestsTo(requests, '/api/workbench/records').length
    fireEvent.click(triggerB)
    const dialogB2 = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialogB2, '重复线索')
    pickRadio(dialogB2, '存档备查')
    conflictNext = true
    fireEvent.click(within(dialogB2).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(STATE_CONFLICT_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, '/api/workbench/records').length).toBeGreaterThan(recordsBefore),
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('列表结案状态回流与分页回退', () => {
  it('默认「在办」视图结案后移除行且不切换视图；「全部」视图保留为结案只读行且 URL 不变', async () => {
    const { requests } = renderDemo({ path: '/workbench' })
    await findByRow('XS-2026-0001')
    fireEvent.click(screen.getByRole('button', { name: /结案.*XS-2026-0001/ }))
    const dialog = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialog, '无效或不属实')
    pickRadio(dialog, '无后续去向')
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.queryByTestId('workbench-row-XS-2026-0001')).not.toBeInTheDocument(),
    )
    expect(window.location.pathname).toBe('/workbench')
    expect(window.location.search).toBe('')
    expect(requestsTo(requests, closePath(WORKBENCH_CLUE_IDS.a), 'POST')).toHaveLength(1)

    cleanup()
    rememberAccessToken('clue-close-token')
    window.localStorage.clear()
    window.sessionStorage.clear()
    renderDemo({ path: '/workbench?view=all' })
    await findByRow('XS-2026-0002')
    fireEvent.click(screen.getByRole('button', { name: /结案.*XS-2026-0002/ }))
    const dialogB = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialogB, '重复线索')
    pickRadio(dialogB, '存档备查')
    fireEvent.click(within(dialogB).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    const rowB = await findByRow('XS-2026-0002')
    await waitFor(() => {
      expect(within(rowB).getByText('结案')).toBeInTheDocument()
    })
    expect(within(rowB).queryByRole('button', { name: /结案|分派|转派|督办/ })).toBeNull()
    expect(within(rowB).getByRole('button', { name: /查看.*XS-2026-0002/ })).toBeInTheDocument()
    expect(window.location.pathname + window.location.search).toBe('/workbench?view=all')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('当前页最后一条结案移出当前视图时自动回退一页；单条筛选变空显示筛选空态', async () => {
    const records = extraUnassignedClues(10)
    renderDemo({ path: '/workbench?quick=unassigned&page=2&pageSize=10', records })
    await findByRow('XS-2098-0001')
    fireEvent.click(screen.getByRole('button', { name: /结案.*XS-2098-0001/ }))
    const dialog = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialog, '无效或不属实')
    pickRadio(dialog, '存档备查')
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('page')).toBeNull(),
    )
    expect(new URLSearchParams(window.location.search).get('pageSize')).toBe('10')
    expect(new URLSearchParams(window.location.search).get('quick')).toBe('unassigned')
    await waitFor(() => expect(document.querySelectorAll('.ne-workbench__row')).toHaveLength(10))
    expect(screen.queryByTestId('workbench-row-XS-2098-0001')).toBeNull()

    cleanup()
    rememberAccessToken('clue-close-token')
    window.localStorage.clear()
    window.sessionStorage.clear()
    renderDemo({ path: '/workbench?quick=unassigned' })
    await findByRow('XS-2026-0001')
    fireEvent.click(screen.getByRole('button', { name: /结案.*XS-2026-0001/ }))
    const dialogA = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialogA, '无效或不属实')
    pickRadio(dialogA, '存档备查')
    fireEvent.click(within(dialogA).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    expect(await screen.findByText('未找到符合条件的记录')).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('quick')).toBe('unassigned')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('线索详情结案与只读字段', () => {
  it('未分派线索详情：主管结案后展示完整结案字段、无工作区/对话区/只读提示条与重开入口', async () => {
    const { requests } = renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.a) })
    await waitForClueTitle(WORKBENCH_RECORD_NUMBERS.clues.a, A_TITLE)
    expect(screen.getByRole('button', { name: '分派' })).toBeInTheDocument()
    const closeTrigger = screen.getByRole('button', { name: '结案' })
    closeTrigger.focus()
    fireEvent.click(closeTrigger)
    const dialog = await screen.findByRole('dialog', { name: '线索结案' })
    await waitFor(() => expect(within(dialog).getByText(NO_WORKSPACE_CONFIRM_TEXT)).toBeVisible())
    pickRadio(dialog, '其他')
    fireEvent.change(await within(dialog).findByLabelText('补充说明'), {
      target: { value: '经核查无违法事实' },
    })
    pickRadio(dialog, '转其他处理渠道')
    fireEvent.change(await within(dialog).findByLabelText('渠道说明'), {
      target: { value: '移交属地街道' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))

    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const posts = requestsTo(requests, closePath(WORKBENCH_CLUE_IDS.a), 'POST')
    expect(posts).toHaveLength(1)
    expect(posts[0]?.body).toEqual({
      reason: { kind: 'other', note: '经核查无违法事实' },
      disposition: { kind: 'transferred', detail: '移交属地街道' },
      expectedRevision: 1,
    })

    await waitFor(() => expect(screen.getByText('结案')).toBeInTheDocument())
    const region = detailRegion()
    await waitFor(() => expect(fieldValue(region, '结案理由')).toBe('其他：经核查无违法事实'))
    expect(fieldValue(region, '结案去向')).toBe('转其他处理渠道：移交属地街道')
    expect(fieldValue(region, '结案人')).toBe('林海涛')
    expect(fieldValue(region, '结案时间')).not.toBe('—')
    expect(fieldValue(region, '结案时间')).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    for (const name of ['分派', '退回未分派', '受理', '转派', '督办', '结案', '重开', '查看工作区']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(document.querySelector('.ne-workbench__workspace')).toBeNull()
    expect(screen.queryByText('已结案，对话内容只读')).toBeNull()
    const bodyText = document.body.textContent ?? ''
    expect(bodyText).not.toContain('已关闭')
    expect(bodyText).not.toContain('办结')
    expect(bodyText).not.toContain('重开')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('已分派线索详情结案：承办人结案后保留只读详情访问并显示结案字段；无操作入口', async () => {
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.b) })
    await waitForClueTitle(WORKBENCH_RECORD_NUMBERS.clues.b, B_TITLE)
    expect(screen.getByRole('button', { name: '结案' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '结案' }))
    const dialog = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialog, '重复线索')
    pickRadio(dialog, '并入其他线索或案件')
    fireEvent.change(await within(dialog).findByLabelText('目标编号或说明'), {
      target: { value: '并入 XS-2026-0003 线索' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(CLOSE_SUCCESS_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('结案')).toBeInTheDocument())

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.b), actorId: WORKBENCH_ACTOR_IDS.handler1 })
    await waitForClueTitle(WORKBENCH_RECORD_NUMBERS.clues.b, B_TITLE)
    await waitFor(() => expect(screen.getByText('结案')).toBeInTheDocument())
    const region = detailRegion()
    expect(fieldValue(region, '结案理由')).toBe('重复线索')
    expect(fieldValue(region, '结案去向')).toBe('并入其他线索或案件：并入 XS-2026-0003 线索')
    expect(fieldValue(region, '结案人')).toBe('林海涛')
    expect(fieldValue(region, '结案时间')).not.toBe('—')
    for (const name of ['分派', '退回未分派', '受理', '转派', '督办', '结案', '重开']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(document.querySelector('.ne-workbench__workspace')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('详情结案 409 状态冲突：提示「记录状态已变更，请刷新后重试」、关闭弹窗并刷新详情', async () => {
    let conflictNext = false
    const { requests } = renderDemo({
      path: cluePath(WORKBENCH_CLUE_IDS.a),
      wrapFetch: (base) => async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        if (
          conflictNext &&
          url.pathname === closePath(WORKBENCH_CLUE_IDS.a) &&
          methodOf(input, init) === 'POST'
        ) {
          conflictNext = false
          return json(
            {
              statusCode: 409,
              error: 'Conflict',
              code: 'STATE_CONFLICT',
              message: '状态已变更',
              revision: 2,
              status: 'verified',
            },
            409,
          )
        }
        return base(input, init)
      },
    })
    await waitForClueTitle(WORKBENCH_RECORD_NUMBERS.clues.a, A_TITLE)
    const detailPath = `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`
    const readsBefore = requestsTo(requests, detailPath, 'GET').length
    fireEvent.click(screen.getByRole('button', { name: '结案' }))
    const dialog = await screen.findByRole('dialog', { name: '线索结案' })
    pickRadio(dialog, '无效或不属实')
    pickRadio(dialog, '无后续去向')
    conflictNext = true
    fireEvent.click(within(dialog).getByRole('button', { name: '确认结案' }))
    expect(await screen.findByText(STATE_CONFLICT_TEXT)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(requestsTo(requests, detailPath, 'GET').length).toBeGreaterThan(readsBefore),
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('种子 F 两条已结案线索只读详情：完整显示理由/去向/结案人/时间；F1 无工作区、F2 可查看工作区只读', async () => {
    const f1 = WORKBENCH_SEED_RECORDS.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.f1)!
    const f2 = WORKBENCH_SEED_RECORDS.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.f2)!
    renderDemo({ path: cluePath(WORKBENCH_CLUE_IDS.f1) })
    await waitForClueTitle(WORKBENCH_RECORD_NUMBERS.clues.f1, f1.title)
    let region = detailRegion()
    expect(fieldValue(region, '结案理由')).toBe('重复线索')
    expect(fieldValue(region, '结案去向')).toBe(
      `并入其他线索或案件：${f1.closeDisposition?.detail ?? ''}`,
    )
    expect(fieldValue(region, '结案人')).toBe('林海涛')
    expect(fieldValue(region, '结案时间')).toBe(formatLocalTime(WORKBENCH_SEED_TIMESTAMPS.f1ClosedAt))
    expect(screen.queryByRole('button', { name: /分派|退回|受理|转派|督办|结案|确认转案|查看工作区|查看案件|重开/ })).toBeNull()
    expect(document.querySelector('.ne-workbench__workspace')).toBeNull()
    expect(screen.queryByText('已结案，对话内容只读')).toBeNull()
    expect(document.body.textContent ?? '').not.toContain('办结')

    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({
      path: cluePath(WORKBENCH_CLUE_IDS.f2),
      actorId: WORKBENCH_ACTOR_IDS.handler1,
    })
    await waitForClueTitle(WORKBENCH_RECORD_NUMBERS.clues.f2, f2.title)
    region = detailRegion()
    expect(fieldValue(region, '结案理由')).toBe(`其他：${f2.closeReason?.note ?? ''}`)
    expect(fieldValue(region, '结案去向')).toBe(
      `转其他处理渠道：${f2.closeDisposition?.detail ?? ''}`,
    )
    expect(fieldValue(region, '结案人')).toBe('林海涛')
    expect(fieldValue(region, '结案时间')).toBe(formatLocalTime(WORKBENCH_SEED_TIMESTAMPS.f2ClosedAt))
    expect(screen.getByRole('button', { name: '查看工作区' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /分派|退回|受理|转派|督办|结案|确认转案|重开/ })).toBeNull()
    expect(document.querySelector('.ne-workbench__workspace')).toBeNull()
    expect(screen.queryByText('已结案，对话内容只读')).toBeNull()
    expect(document.body.textContent ?? '').not.toContain('办结')
    expect(document.body.textContent ?? '').not.toContain('已关闭')
  }, SLOW_QEMU_TIMEOUT_MS)
})
