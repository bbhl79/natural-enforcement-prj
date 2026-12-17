// 核查要点表右栏集成测试（#207 / WB-DELIV-01/03、WB-A11Y-11、WB-A11Y-02）：
// 真实 BusinessApp + demo fetch + RTK Query + History + localStorage/sessionStorage。
// 覆盖：右栏始终逐行卡片降级、编辑增删行与保存校验、草稿与显式保存版本、手动新建空白表格成果。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DeliverableVersionSchema } from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { readDeliverableDraft, writeDeliverableDraft } from '../src/workbench/deliverable-drafts.js'
import { readDeliverablePanelState, writeDeliverablePanelState } from '../src/workbench/user-prefs.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_SEED_BOTS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const ORIGINAL_RESIZE_OBSERVER = globalThis.ResizeObserver

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  globalThis.ResizeObserver = ORIGINAL_RESIZE_OBSERVER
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
}

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('table-deliverable-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'table-officer',
        displayName: '表格测试用户',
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

const C = { workspaceId: WORKBENCH_WORKSPACE_IDS.c }
const D = { workspaceId: WORKBENCH_WORKSPACE_IDS.d }
const TABLE_DELIVERABLE_ID = 'f1000000-0000-4000-8000-000000000077'
const TABLE_VERSION_ID = 'f2000000-0000-4000-8000-000000000077'

function workspacePath(workspaceId: string): string {
  return `/workbench/workspaces/${workspaceId}/bots/clue-verification`
}

/** 情境 D 自 #209 起预置成果；需空工作区的用例先清空 D 的成果与版本。 */
function clearWorkspaceDDeliverables(): void {
  bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
  const read = readWorkspaceData(WORKBENCH_WORKSPACE_IDS.d, { storage: window.localStorage })
  if (read.status !== 'ok' || read.data === null) return
  writeWorkspaceData(
    WORKBENCH_WORKSPACE_IDS.d,
    { ...read.data, deliverables: [], versions: [] },
    { storage: window.localStorage },
  )
}

async function waitForWorkspace(recordNo: string, title: string) {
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

async function openPanel() {
  const toggle = await screen.findByTestId('workbench-deliverables-toggle')
  toggle.focus()
  fireEvent.click(toggle)
  const panel = await screen.findByTestId('workbench-deliverables')
  return { toggle, panel }
}

function selectOption(combobox: HTMLElement, optionLabel: string): void {
  fireEvent.mouseDown(combobox)
  const option = screen
    .getAllByText(optionLabel)
    .find((element) => element.closest('.ant-select-item-option'))
  if (!option) throw new Error(`missing option ${optionLabel}`)
  fireEvent.click(option.closest('.ant-select-item-option') as HTMLElement)
}

/** 给工作区 C 追加一份带 2 行的已保存核查要点表成果（v1）。 */
function seedTableDeliverable(): void {
  bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
  const base = readWorkspaceData(C.workspaceId, { storage: window.localStorage }).data!
  writeWorkspaceData(
    C.workspaceId,
    {
      ...base,
      deliverables: [
        ...base.deliverables,
        {
          id: TABLE_DELIVERABLE_ID,
          workspaceId: C.workspaceId,
          title: '核查要点表',
          kind: 'table',
          origin: 'bot',
          latestVersionId: TABLE_VERSION_ID,
          latestVersionNumber: 1,
          createdAt: '2026-03-07T00:00:00.000Z',
          updatedAt: '2026-03-07T00:00:00.000Z',
          revision: 1,
        },
      ],
      versions: [
        ...base.versions,
        DeliverableVersionSchema.parse({
          id: TABLE_VERSION_ID,
          deliverableId: TABLE_DELIVERABLE_ID,
          workspaceId: C.workspaceId,
          versionNumber: 1,
          note: null,
          content: {
            kind: 'table',
            template: 'verification_points',
            rows: [
              { id: 'r-init-1', item: '用地审批', finding: '未提供', remark: '待补充' },
              { id: 'r-init-2', item: '现场情况', finding: '与图斑一致', remark: '' },
            ],
          },
          savedBy: {
            id: WORKBENCH_SEED_BOTS[0]!.id,
            displayName: WORKBENCH_SEED_BOTS[0]!.name,
            kind: 'bot',
          },
          createdAt: '2026-03-07T00:00:00.000Z',
        }),
      ],
    },
    { storage: window.localStorage },
  )
}

/** 只对核查要点表预览容器上报宽容器宽度，验证右栏仍强制卡片降级。 */
function stubWideTableContainer(): void {
  class WideTableResizeObserver {
    private readonly callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    observe(target: Element): void {
      if (!(target instanceof HTMLElement)) return
      if (target.getAttribute('data-testid') !== 'verification-points-preview') return
      this.callback(
        [
          {
            target,
            contentRect: {
              width: 800,
              height: 0,
              top: 0,
              left: 0,
              bottom: 0,
              right: 800,
              x: 0,
              y: 0,
              toJSON: () => ({}),
            },
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          } as unknown as ResizeObserverEntry,
        ],
        this as unknown as ResizeObserver,
      )
    }
    unobserve(): void {}
    disconnect(): void {}
  }
  globalThis.ResizeObserver = WideTableResizeObserver as unknown as typeof ResizeObserver
}

async function openSeededTableFor(actorId: string) {
  writeDeliverablePanelState(actorId, C.workspaceId, {
    isOpen: true,
    selectedDeliverableId: TABLE_DELIVERABLE_ID,
  })
  renderDemo({ path: workspacePath(C.workspaceId), actorId })
  await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
  const panel = await screen.findByTestId('workbench-deliverables')
  const preview = await within(panel).findByTestId('verification-points-preview', undefined, {
    timeout: 5000,
  })
  return { panel, preview }
}

describe('核查要点表右栏预览与只读（WB-A11Y-11、WB-DELIV-03）', () => {
  it('右栏内嵌态即使容器宽度 ≥560px 仍使用逐行卡片与 data-label；只读场景不渲染任何写入口', async () => {
    seedTableDeliverable()
    stubWideTableContainer()
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    const { panel, preview } = await openSeededTableFor(handler2)

    expect(within(panel).queryByRole('table')).toBeNull()
    const list = within(preview).getByRole('list', { name: '核查要点表' })
    const cards = within(list).getAllByRole('listitem')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.querySelector('[data-label="序号"]')?.textContent).toBe('1')
    expect(cards[0]!.querySelector('[data-label="核查事项"]')?.textContent).toBe('用地审批')
    expect(cards[0]!.querySelector('[data-label="核查情况"]')?.textContent).toBe('未提供')
    expect(cards[0]!.querySelector('[data-label="备注"]')?.textContent).toBe('待补充')
    expect(cards[1]!.querySelector('[data-label="序号"]')?.textContent).toBe('2')
    expect(within(panel).getByRole('button', { name: '编辑' })).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: '保存版本' })).toBeNull()

    // 只读主管：遗留草稿不加载、只展示已保存版本、无编辑/新建/保存/删除等写入口
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    writeDeliverableDraft(supervisor, {
      workspaceId: C.workspaceId,
      deliverableId: TABLE_DELIVERABLE_ID,
      baseVersionId: TABLE_VERSION_ID,
      baseVersionNumber: 1,
      content: {
        kind: 'table',
        template: 'verification_points',
        rows: [{ id: 'draft-row', item: '只读用户不得看到的草稿', finding: 'x', remark: '' }],
      },
      updatedAt: '2026-03-11T00:00:00.000Z',
    })
    stubWideTableContainer()
    const { panel: readonlyPanel, preview: readonlyPreview } = await openSeededTableFor(supervisor)
    expect(within(readonlyPanel).queryByRole('table')).toBeNull()
    expect(within(readonlyPreview).getByRole('list', { name: '核查要点表' })).toBeInTheDocument()
    expect(readonlyPreview.textContent).toContain('用地审批')
    expect(readonlyPreview.textContent).not.toContain('只读用户不得看到的草稿')
    for (const name of ['编辑', '保存版本', '重命名', '新建成果', '添加一行', '删除该行']) {
      expect(within(readonlyPanel).queryByRole('button', { name })).toBeNull()
    }
    expect(within(readonlyPanel).queryByRole('button', { name: /删除该行/ })).toBeNull()
    expect(within(readonlyPanel).queryByRole('textbox')).toBeNull()
    expect(within(readonlyPanel).queryByLabelText(/核查事项/)).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('核查要点表编辑、草稿与保存版本（WB-DELIV-03、WB-A11Y-02）', () => {
  it('增删行、校验 0 行/空单元格/超 500 字/说明超长、草稿隔离、保存生成 v2 并清草稿', async () => {
    seedTableDeliverable()
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    const { requests } = renderDemo({ path: workspacePath(C.workspaceId), actorId: handler2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-preview')
    // 选择核查要点表
    fireEvent.click(within(panel).getByTestId('deliverable-switcher-trigger'))
    const options = within(panel).getAllByRole('option')
    fireEvent.click(options[1]!)
    const preview = await within(panel).findByTestId('verification-points-preview')
    expect(within(preview).getByRole('list', { name: '核查要点表' })).toBeInTheDocument()

    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    expect(within(panel).getByLabelText('第 1 行 核查事项')).toHaveValue('用地审批')
    expect(within(panel).queryByLabelText(/序号/)).toBeNull()
    expect(within(panel).getByRole('button', { name: '删除该行（第 1 行）' })).toBeInTheDocument()
    expect(within(panel).getByLabelText(/版本说明/)).toBeInTheDocument()
    // 未做修改时与最新版本一致：保存置灰并显示零改动原因
    const unchangedSave = within(panel).getByRole('button', { name: '保存版本' })
    expect(unchangedSave).toBeDisabled()
    expect(
      document.getElementById(unchangedSave.getAttribute('aria-describedby')!)?.textContent,
    ).toMatch(/一致|无需保存/)

    // 添加一行并填写：草稿自动暂存，按用户 + 工作区 + 成果隔离
    fireEvent.click(within(panel).getByRole('button', { name: '添加一行' }))
    const row3Item = await within(panel).findByLabelText('第 3 行 核查事项')
    await waitFor(() => expect(row3Item).toHaveFocus())
    fireEvent.change(row3Item, { target: { value: '新增事项' } })
    fireEvent.change(within(panel).getByLabelText('第 3 行 核查情况'), {
      target: { value: '补充核查' },
    })
    const draft = readDeliverableDraft(handler2, C.workspaceId, TABLE_DELIVERABLE_ID)
    expect(draft).toMatchObject({
      workspaceId: C.workspaceId,
      deliverableId: TABLE_DELIVERABLE_ID,
      baseVersionId: TABLE_VERSION_ID,
      baseVersionNumber: 1,
      content: {
        kind: 'table',
        template: 'verification_points',
        rows: expect.arrayContaining([
          expect.objectContaining({ item: '新增事项', finding: '补充核查', remark: '' }),
        ]),
      },
    })
    expect(
      (draft?.content.kind === 'table' ? draft.content.rows : []).length,
    ).toBe(3)
    expect(within(panel).getByTestId('deliverable-unsaved')).toBeInTheDocument()

    // 编辑/预览切换草稿不丢
    fireEvent.click(within(panel).getByRole('button', { name: '预览' }))
    expect(within(panel).getByTestId('verification-points-preview').textContent).toContain('新增事项')
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    expect(within(panel).getByLabelText('第 3 行 核查事项')).toHaveValue('新增事项')

    // 删除行：可访问名称含行号，行序自动重排；可删到 0 行
    fireEvent.click(within(panel).getByRole('button', { name: '删除该行（第 2 行）' }))
    expect(within(panel).getByLabelText('第 2 行 核查事项')).toHaveValue('新增事项')
    expect(within(panel).queryByLabelText('第 3 行 核查事项')).toBeNull()
    fireEvent.click(within(panel).getByRole('button', { name: '删除该行（第 2 行）' }))
    fireEvent.click(within(panel).getByRole('button', { name: '删除该行（第 1 行）' }))
    expect(within(panel).queryAllByRole('button', { name: /删除该行/ })).toHaveLength(0)

    // 0 行不可保存且显示可见原因
    let saveButton = within(panel).getByRole('button', { name: '保存版本' })
    expect(saveButton).toBeDisabled()
    expect(
      document.getElementById(saveButton.getAttribute('aria-describedby')!)?.textContent,
    ).toMatch(/至少需要 1 行/)

    // 加一行但全空/纯空白：不可保存且原因为非空单元格
    fireEvent.click(within(panel).getByRole('button', { name: '添加一行' }))
    fireEvent.change(within(panel).getByLabelText('第 1 行 核查事项'), {
      target: { value: '   ' },
    })
    fireEvent.change(within(panel).getByLabelText('第 1 行 核查情况'), {
      target: { value: ' \n ' },
    })
    saveButton = within(panel).getByRole('button', { name: '保存版本' })
    expect(saveButton).toBeDisabled()
    expect(
      document.getElementById(saveButton.getAttribute('aria-describedby')!)?.textContent,
    ).toMatch(/非空/)

    // 单元格超 500 字不可保存且原因可见
    fireEvent.change(within(panel).getByLabelText('第 1 行 核查事项'), {
      target: { value: 'x'.repeat(501) },
    })
    saveButton = within(panel).getByRole('button', { name: '保存版本' })
    expect(saveButton).toBeDisabled()
    expect(
      document.getElementById(saveButton.getAttribute('aria-describedby')!)?.textContent,
    ).toMatch(/500/)

    // 合法内容 + 版本说明超 100 仍不可保存
    fireEvent.change(within(panel).getByLabelText('第 1 行 核查事项'), {
      target: { value: '复核事项' },
    })
    fireEvent.change(within(panel).getByLabelText('第 1 行 核查情况'), {
      target: { value: '已核实' },
    })
    fireEvent.change(within(panel).getByLabelText('第 1 行 备注'), {
      target: { value: '无' },
    })
    fireEvent.change(within(panel).getByLabelText(/版本说明/), {
      target: { value: 'x'.repeat(101) },
    })
    saveButton = within(panel).getByRole('button', { name: '保存版本' })
    expect(saveButton).toBeDisabled()
    expect(
      document.getElementById(saveButton.getAttribute('aria-describedby')!)?.textContent,
    ).toMatch(/100/)
    fireEvent.change(within(panel).getByLabelText(/版本说明/), { target: { value: '' } })
    expect(within(panel).getByRole('button', { name: '保存版本' })).toBeEnabled()

    // 显式保存：请求体不含序号字段；保存成功生成 v2、清空草稿
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    const saveRequest = await waitFor(() => {
      const found = requests.find(
        (item) =>
          item.url.pathname === `/api/workbench/deliverables/${TABLE_DELIVERABLE_ID}/versions` &&
          item.method === 'POST',
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(saveRequest.body).toEqual({
      baseVersionId: TABLE_VERSION_ID,
      content: {
        kind: 'table',
        template: 'verification_points',
        rows: [
          {
            id: expect.any(String),
            item: '复核事项',
            finding: '已核实',
            remark: '无',
          },
        ],
      },
      expectedRevision: 1,
    })
    const savedRow = (
      saveRequest.body as {
        content: { rows: Array<Record<string, unknown>> }
      }
    ).content.rows[0]!
    expect(Object.keys(savedRow).sort()).toEqual(['finding', 'id', 'item', 'remark'])
    expect(JSON.stringify(saveRequest.body)).not.toContain('序号')

    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v2'),
    )
    expect(readDeliverableDraft(handler2, C.workspaceId, TABLE_DELIVERABLE_ID)).toBeNull()
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()

    // 保存后内容与最新版本一致：保存置灰并显示原因
    const afterSave = within(panel).getByRole('button', { name: '保存版本' })
    expect(afterSave).toBeDisabled()
    expect(
      document.getElementById(afterSave.getAttribute('aria-describedby')!)?.textContent,
    ).toMatch(/一致|无需保存/)
    fireEvent.click(within(panel).getByRole('button', { name: '预览' }))
    const savedPreview = within(panel).getByTestId('verification-points-preview')
    expect(savedPreview.textContent).toContain('复核事项')
    expect(savedPreview.querySelector('[data-label="核查情况"]')?.textContent).toBe('已核实')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('手动新建空白核查要点表（WB-DELIV-01、WB-DELIV-03）', () => {
  it('可编辑用户新建 table 成果：类型选择/标题校验、0 版进入编辑态、首次保存生成 v1、切换器与右栏记忆恢复', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    clearWorkspaceDDeliverables()
    const { requests } = renderDemo({ path: workspacePath(D.workspaceId), actorId: handler1 })
    await waitForWorkspace('XS-2026-0004', '黄埔区新龙镇违法占用林地建设堆场线索')
    const { panel } = await openPanel()
    expect(within(panel).getByText('暂无成果')).toBeInTheDocument()
    fireEvent.click(within(panel).getByRole('button', { name: '新建成果' }))
    const dialog = await screen.findByRole('dialog', { name: '新建成果' })

    // 类型支持表格（固定列核查要点表）
    selectOption(within(dialog).getByLabelText('类型'), '核查要点表（表格）')
    const titleInput = within(dialog).getByLabelText('标题')
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    await within(dialog).findByText(/请输入/)
    expect(
      requests.some(
        (item) =>
          item.url.pathname === `/api/workbench/workspaces/${D.workspaceId}/deliverables` &&
          item.method === 'POST',
      ),
    ).toBe(false)
    fireEvent.change(titleInput, { target: { value: 'x'.repeat(51) } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    await within(dialog).findByText(/50/)
    fireEvent.change(titleInput, { target: { value: '  核查要点表  ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    const createRequest = await waitFor(() => {
      const found = requests.find(
        (item) =>
          item.url.pathname === `/api/workbench/workspaces/${D.workspaceId}/deliverables` &&
          item.method === 'POST',
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(createRequest.body).toEqual({ title: '核查要点表', kind: 'table' })

    // 创建后直接进入编辑态并聚焦右栏标题；0 版表格 0 行，提示至少 1 行
    const panelAfter = screen.getByTestId('workbench-deliverables')
    const editor = await within(panelAfter).findByTestId('verification-points-editor')
    expect(within(panelAfter).getByTestId('deliverable-title').textContent).toBe('核查要点表')
    expect(within(panelAfter).getByTestId('deliverable-unsaved')).toBeInTheDocument()
    await waitFor(() =>
      expect(within(panelAfter).getByTestId('workbench-deliverables-title')).toHaveFocus(),
    )
    expect(within(editor).queryByRole('textbox')).toBeNull()
    const blankSave = within(panelAfter).getByRole('button', { name: '保存版本' })
    expect(blankSave).toBeDisabled()
    expect(
      document.getElementById(blankSave.getAttribute('aria-describedby')!)?.textContent,
    ).toMatch(/至少需要 1 行/)
    const panelStateAfterCreate = readDeliverablePanelState(handler1, D.workspaceId)
    const createdId = panelStateAfterCreate?.selectedDeliverableId
    expect(panelStateAfterCreate?.isOpen).toBe(true)
    expect(createdId).toBeTruthy()

    // 添加一行填写并首次显式保存生成 v1
    fireEvent.click(within(panelAfter).getByRole('button', { name: '添加一行' }))
    fireEvent.change(within(panelAfter).getByLabelText('第 1 行 核查事项'), {
      target: { value: '用地审批' },
    })
    fireEvent.change(within(panelAfter).getByLabelText('第 1 行 核查情况'), {
      target: { value: '未提供' },
    })
    fireEvent.change(within(panelAfter).getByLabelText('第 1 行 备注'), {
      target: { value: '待补充' },
    })
    fireEvent.click(within(panelAfter).getByRole('button', { name: '保存版本' }))
    const saveRequest = await waitFor(() => {
      const found = requests.find(
        (item) =>
          item.url.pathname === `/api/workbench/deliverables/${createdId}/versions` &&
          item.method === 'POST',
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(saveRequest.body).toEqual({
      baseVersionId: null,
      content: {
        kind: 'table',
        template: 'verification_points',
        rows: [
          {
            id: expect.any(String),
            item: '用地审批',
            finding: '未提供',
            remark: '待补充',
          },
        ],
      },
      expectedRevision: 1,
    })
    await waitFor(() =>
      expect(within(panelAfter).getByTestId('deliverable-version').textContent).toContain('v1'),
    )
    expect(within(panelAfter).queryByTestId('deliverable-unsaved')).toBeNull()
    expect(readDeliverableDraft(handler1, D.workspaceId, createdId!)).toBeNull()
    const trigger = within(panelAfter).getByTestId('deliverable-switcher-trigger')
    expect(trigger.textContent).toContain('核查要点表')
    expect(trigger.textContent).toContain('表格')
    expect(trigger.textContent).toContain('v1')

    // 预览默认逐行卡片，带 data-label 与自动序号
    fireEvent.click(within(panelAfter).getByRole('button', { name: '预览' }))
    const preview = within(panelAfter).getByTestId('verification-points-preview')
    expect(within(preview).queryByRole('table')).toBeNull()
    expect(preview.querySelector('[data-label="序号"]')?.textContent).toBe('1')
    expect(preview.querySelector('[data-label="核查事项"]')?.textContent).toBe('用地审批')
    expect(preview.querySelector('[data-label="核查情况"]')?.textContent).toBe('未提供')

    // 模拟刷新（保留 localStorage）：右栏开合与选中成果恢复并展示已保存 v1
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: workspacePath(D.workspaceId), actorId: handler1 })
    await waitForWorkspace('XS-2026-0004', '黄埔区新龙镇违法占用林地建设堆场线索')
    const restoredPanel = await screen.findByTestId('workbench-deliverables')
    await waitFor(() =>
      expect(
        within(restoredPanel).getByTestId('deliverable-switcher-trigger').textContent,
      ).toContain('核查要点表'),
    )
    const restoredPreview = await within(restoredPanel).findByTestId(
      'verification-points-preview',
    )
    expect(within(restoredPreview).getByRole('list', { name: '核查要点表' })).toBeInTheDocument()
    expect(restoredPreview.textContent).toContain('用地审批')
    expect(within(restoredPanel).getByTestId('deliverable-version').textContent).toContain('v1')
  }, SLOW_QEMU_TIMEOUT_MS)
})
