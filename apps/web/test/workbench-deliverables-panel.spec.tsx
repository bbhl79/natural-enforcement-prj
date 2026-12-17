// 成果右栏集成测试（#206 / WB-DELIV-01/02/03/04/11、WB-WS-07/08、WB-A11Y-03）：
// 真实 BusinessApp + demo fetch + RTK Query + History + localStorage/sessionStorage。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { DeliverableVersionSchema } from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY, userDraftsStorageKey } from '../src/workbench/storage.js'
import { readDeliverableDraft, writeDeliverableDraft } from '../src/workbench/deliverable-drafts.js'
import { readDeliverablePanelState, writeDeliverablePanelState } from '../src/workbench/user-prefs.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_SEED_BOTS,
  WORKBENCH_VERSION_IDS,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedRecords,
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
  const requests: Array<{ url: URL; method: string; body: unknown; auth?: string | null }> = []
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

const C = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.c.material,
  versionId: WORKBENCH_VERSION_IDS.c.materialV1,
}
const D = { workspaceId: WORKBENCH_WORKSPACE_IDS.d }
const F2 = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.f2.material,
  versionId: WORKBENCH_VERSION_IDS.f2.materialV1,
}

function workspacePath(workspaceId: string): string {
  return `/workbench/workspaces/${workspaceId}/bots/clue-verification`
}

/** 情境 D 自 #209 起预置多份多版本成果；需空工作区的用例先清空 D 的成果与版本。 */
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

function readStoredDrafts(actorId: string) {
  const key = userDraftsStorageKey(actorId)
  const raw = window.localStorage.getItem(key)
  if (raw === null) return {}
  const parsed = JSON.parse(raw) as { data: { deliverableDrafts?: Record<string, unknown> } }
  return parsed.data.deliverableDrafts ?? {}
}

describe('右栏开合记忆、切换器与焦点（WB-DELIV-02、WB-WS-07/08、WB-A11Y-03）', () => {
  it('首次默认关闭；点开关焦点留开关并维护 aria-expanded/aria-controls；关闭回开关；不入 URL 不新增 pushState；刷新恢复开合与选中', async () => {
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    renderDemo({ path: workspacePath(C.workspaceId), actorId: handler2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const toggle = screen.getByTestId('workbench-deliverables-toggle')
    await waitFor(() => expect(toggle).toHaveAttribute('aria-expanded', 'false'))
    expect(screen.queryByRole('complementary', { name: '成果' })).toBeNull()

    const historyBefore = window.history.length
    const urlBefore = window.location.pathname + window.location.search
    toggle.focus()
    fireEvent.click(toggle)
    const panel = await screen.findByRole('complementary', { name: '成果' })
    const panelId = toggle.getAttribute('aria-controls')
    expect(panelId).toBeTruthy()
    expect(panel.id).toBe(panelId)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveFocus()
    expect(window.history.length).toBe(historyBefore)
    expect(window.location.pathname + window.location.search).toBe(urlBefore)

    // 固定演示边界说明
    expect(within(panel).getByTestId('workbench-deliverables-boundary').textContent).toMatch(/浏览器/)
    expect(within(panel).getByTestId('workbench-deliverables-boundary').textContent).toMatch(
      /不代表服务端归档/,
    )

    // 切换器默认选中第一份，默认预览
    const trigger = within(panel).getByTestId('deliverable-switcher-trigger')
    expect(trigger.textContent).toContain('核查材料')
    expect(trigger.textContent).toContain('文档')
    expect(trigger.textContent).toContain('v1')
    const initialPreview = await within(panel).findByTestId('deliverable-preview')
    expect(initialPreview.textContent).toContain('核查材料')
    expect(within(panel).queryByRole('tablist')).toBeNull()

    // 选择交互不写 URL、不 pushState
    fireEvent.click(trigger)
    expect(within(panel).getByRole('listbox', { name: '成果切换器' })).toBeInTheDocument()
    expect(window.history.length).toBe(historyBefore)

    // 关闭按钮：焦点回到「成果」开关，记忆为关闭
    fireEvent.click(within(panel).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('complementary', { name: '成果' })).toBeNull())
    expect(toggle).toHaveFocus()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(readDeliverablePanelState(handler2, C.workspaceId)).toMatchObject({ isOpen: false })

    // 再打开并新建第二份成果，选中记忆为第二份；刷新后恢复开合与选中
    fireEvent.click(toggle)
    const opened = await screen.findByTestId('workbench-deliverables')
    fireEvent.click(within(opened).getByRole('button', { name: '新建成果' }))
    const newDialog = await screen.findByRole('dialog', { name: '新建成果' })
    fireEvent.change(within(newDialog).getByLabelText('标题'), {
      target: { value: '补充核查说明' },
    })
    fireEvent.click(within(newDialog).getByRole('button', { name: '创建' }))
    await waitFor(() =>
      expect(within(screen.getByTestId('workbench-deliverables')).getByTestId('deliverable-title').textContent).toBe(
        '补充核查说明',
      ),
    )
    const panelState = readDeliverablePanelState(handler2, C.workspaceId)
    expect(panelState?.isOpen).toBe(true)
    const createdId = panelState?.selectedDeliverableId
    expect(createdId).toBeTruthy()
    expect(createdId).not.toBe(C.deliverableId)
    // 不写入访问令牌
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index) ?? ''
      expect(window.localStorage.getItem(key) ?? '').not.toContain('workspace-page-token')
    }

    // 模拟刷新（保留 localStorage）
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: workspacePath(C.workspaceId), actorId: handler2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const restoredPanel = await screen.findByTestId('workbench-deliverables')
    await waitFor(() =>
      expect(
        within(restoredPanel).getByTestId('deliverable-switcher-trigger').textContent,
      ).toContain('补充核查说明'),
    )
    expect(screen.getByTestId('workbench-deliverables-toggle')).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('选中成果不存在时回退第一份；空工作区只读/可编辑空态文案不同', async () => {
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    writeDeliverablePanelState(handler2, C.workspaceId, {
      isOpen: true,
      selectedDeliverableId: '00000000-0000-4000-8000-0000000000ff',
    })
    renderDemo({ path: workspacePath(C.workspaceId), actorId: handler2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const panel = await screen.findByTestId('workbench-deliverables')
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-switcher-trigger').textContent).toContain(
        '核查材料',
      ),
    )

    // 空工作区 D：可编辑用户（handler1 承办）看到空态 + 新建成果 + Bot 提示
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    clearWorkspaceDDeliverables()
    renderDemo({ path: workspacePath(D.workspaceId), actorId: WORKBENCH_ACTOR_IDS.handler1 })
    await waitForWorkspace('XS-2026-0004', '黄埔区新龙镇违法占用林地建设堆场线索')
    const { panel: emptyPanel } = await openPanel()
    expect(within(emptyPanel).getByText('暂无成果')).toBeInTheDocument()
    expect(within(emptyPanel).getByRole('button', { name: '新建成果' })).toBeInTheDocument()
    expect(within(emptyPanel).getByText(/也可通过 Bot 对话生成/)).toBeInTheDocument()

    // 空工作区 D：只读用户（非承办主管）只显示空态，无写入口与 Bot 提示
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    clearWorkspaceDDeliverables()
    renderDemo({ path: workspacePath(D.workspaceId), actorId: WORKBENCH_ACTOR_IDS.supervisor })
    await waitForWorkspace('XS-2026-0004', '黄埔区新龙镇违法占用林地建设堆场线索')
    const { panel: readonlyPanel } = await openPanel()
    expect(within(readonlyPanel).getByText('暂无成果')).toBeInTheDocument()
    expect(within(readonlyPanel).queryByRole('button', { name: '新建成果' })).toBeNull()
    expect(within(readonlyPanel).queryByText(/也可通过 Bot 对话生成/)).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('切换器列出标题/类型/版本/更新时间/未保存；按创建时间正序固定，新建追加末尾不随保存时间跳动', async () => {
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    renderDemo({ path: workspacePath(C.workspaceId), actorId: handler2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-switcher-trigger')

    // 新建第二份成果并编辑产生草稿
    fireEvent.click(within(panel).getByRole('button', { name: '新建成果' }))
    const dialog = await screen.findByRole('dialog', { name: '新建成果' })
    expect(within(dialog).getByLabelText('类型')).toBeInTheDocument()
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: '现场补充记录' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    const textarea = await within(screen.getByTestId('workbench-deliverables')).findByLabelText(
      'Markdown 正文',
    )
    fireEvent.change(textarea, { target: { value: '# 补充记录\n\n草稿内容' } })
    await waitFor(() =>
      expect(
        Object.values(readStoredDrafts(handler2)).some((entry) =>
          JSON.stringify(entry).includes('草稿内容'),
        ),
      ).toBe(true),
    )

    // 下拉项：第一份核查材料在前、新建在后；含类型/版本/更新时间/未保存
    fireEvent.click(within(panel).getByTestId('deliverable-switcher-trigger'))
    const listbox = within(panel).getByRole('listbox', { name: '成果切换器' })
    const options = within(listbox).getAllByRole('option')
    expect(options).toHaveLength(2)
    expect(options[0]!.textContent).toContain('核查材料')
    expect(options[0]!.textContent).toContain('文档')
    expect(options[0]!.textContent).toContain('v1')
    expect(options[0]!.textContent).toMatch(/\d{4}-\d{2}-\d{2}/)
    expect(options[1]!.textContent).toContain('现场补充记录')
    expect(options[1]!.textContent).toContain('文档')
    expect(options[1]!.textContent).toMatch(/0 版|未保存/)
    expect(options[1]!.textContent).toContain('未保存')
    // 当前标题与触发按钮也显示未保存
    expect(within(panel).getByTestId('deliverable-unsaved')).toBeInTheDocument()
    expect(within(panel).getByTestId('deliverable-switcher-trigger').textContent).toContain('未保存')

    // 选中新建项并保存 v1；保存后列表顺序不变（仍排第二），未保存标记清除
    fireEvent.click(options[1]!)
    const saveButton = await within(screen.getByTestId('workbench-deliverables')).findByRole(
      'button',
      { name: '保存版本' },
    )
    fireEvent.click(saveButton)
    await waitFor(() =>
      expect(within(screen.getByTestId('workbench-deliverables')).getByTestId('deliverable-version').textContent).toContain('v1'),
    )
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()
    fireEvent.click(within(panel).getByTestId('deliverable-switcher-trigger'))
    const afterOptions = within(
      within(panel).getByRole('listbox', { name: '成果切换器' }),
    ).getAllByRole('option')
    expect(afterOptions.map((option) => option.textContent?.includes('现场补充记录'))).toEqual([
      false,
      true,
    ])
    expect(afterOptions[0]!.textContent).toContain('核查材料')
    expect(afterOptions[1]!.textContent).toContain('v1')
    expect(afterOptions[1]!.textContent).not.toContain('未保存')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('同一工作区切换成果：两份成果草稿按成果隔离、静默保留，切回恢复编辑态草稿内容', async () => {
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    renderDemo({ path: workspacePath(C.workspaceId), actorId: handler2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-preview')

    // 新建第二份成果并写入草稿
    fireEvent.click(within(panel).getByRole('button', { name: '新建成果' }))
    const dialog = await screen.findByRole('dialog', { name: '新建成果' })
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: '第二份成果' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    const secondTextarea = await within(screen.getByTestId('workbench-deliverables')).findByLabelText(
      'Markdown 正文',
    )
    fireEvent.change(secondTextarea, { target: { value: '第二份草稿内容' } })
    const panelState = readDeliverablePanelState(handler2, C.workspaceId)
    const secondId = panelState?.selectedDeliverableId
    expect(secondId).toBeTruthy()
    expect(secondId).not.toBe(C.deliverableId)

    // 通过切换器切回第一份（核查材料），写入第一份草稿
    fireEvent.click(within(panel).getByTestId('deliverable-switcher-trigger'))
    const options = within(panel).getAllByRole('option')
    fireEvent.click(options[0]!)
    await within(panel).findByTestId('deliverable-preview')
    expect(within(panel).getByTestId('deliverable-title').textContent).toBe('核查材料')
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    const firstTextarea = within(panel).getByLabelText('Markdown 正文')
    fireEvent.change(firstTextarea, { target: { value: '第一份草稿内容' } })

    // 两份草稿分别落盘且标记未保存
    expect(readDeliverableDraft(handler2, C.workspaceId, C.deliverableId)?.content).toEqual({
      kind: 'markdown',
      markdown: '第一份草稿内容',
    })
    expect(readDeliverableDraft(handler2, C.workspaceId, secondId!)?.content).toEqual({
      kind: 'markdown',
      markdown: '第二份草稿内容',
    })
    fireEvent.click(within(panel).getByTestId('deliverable-switcher-trigger'))
    const marked = within(panel).getAllByRole('option')
    expect(marked[0]!.textContent).toContain('未保存')
    expect(marked[1]!.textContent).toContain('未保存')
    // 切回第二份：草稿仍在
    fireEvent.click(marked[1]!)
    const secondAgain = await within(panel).findByTestId('deliverable-preview')
    expect(secondAgain.textContent).toContain('第二份草稿内容')
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    expect((within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value).toBe(
      '第二份草稿内容',
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('类型徽标：表格成果在切换器中显示「表格」', async () => {
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    // 直接经初始化入口写入种子后，给工作区 C 追加一份表格成果
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    const base = readWorkspaceData(C.workspaceId, { storage: window.localStorage }).data!
    const tableDeliverableId = 'f1000000-0000-4000-8000-000000000099'
    const tableVersionId = 'f2000000-0000-4000-8000-000000000099'
    writeWorkspaceData(
      C.workspaceId,
      {
        ...base,
        deliverables: [
          ...base.deliverables,
          {
            id: tableDeliverableId,
            workspaceId: C.workspaceId,
            title: '核查要点表',
            kind: 'table',
            origin: 'bot',
            latestVersionId: tableVersionId,
            latestVersionNumber: 1,
            createdAt: '2026-03-07T00:00:00.000Z',
            updatedAt: '2026-03-07T00:00:00.000Z',
            revision: 1,
          },
        ],
        versions: [
          ...base.versions,
          DeliverableVersionSchema.parse({
            id: tableVersionId,
            deliverableId: tableDeliverableId,
            workspaceId: C.workspaceId,
            versionNumber: 1,
            note: null,
            content: {
              kind: 'table',
              template: 'verification_points',
              rows: [{ id: 'r1', item: '用地审批', finding: '未提供', remark: '' }],
            },
            savedBy: { id: WORKBENCH_SEED_BOTS[0]!.id, displayName: WORKBENCH_SEED_BOTS[0]!.name, kind: 'bot' },
            createdAt: '2026-03-07T00:00:00.000Z',
          }),
        ],
      },
      { storage: window.localStorage },
    )
    renderDemo({ path: workspacePath(C.workspaceId), actorId: handler2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    fireEvent.click(within(panel).getByTestId('deliverable-switcher-trigger'))
    const options = within(panel).getAllByRole('option')
    expect(options).toHaveLength(2)
    expect(options[1]!.textContent).toContain('核查要点表')
    expect(options[1]!.textContent).toContain('表格')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('预览、编辑、草稿与保存版本（WB-DELIV-03/04/11）', () => {
  it('默认预览；点编辑进入等宽纯文本编辑；编辑/预览切换草稿不丢；自动暂存草稿并在切换/刷新后恢复；显式保存追加 vN 并清空草稿；零改动置灰有原因', async () => {
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    const { requests } = renderDemo({ path: workspacePath(C.workspaceId), actorId: handler2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    const preview = await within(panel).findByTestId('deliverable-preview')
    expect(preview.textContent).toContain('核查材料')
    expect(preview.textContent).toContain('核查要点')
    expect(within(panel).queryByRole('textbox')).toBeNull()
    expect(within(panel).queryByRole('heading', { level: 1 })).toBeNull()

    // 点编辑进入：等宽纯文本文本域，无富文本/导入入口
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    const textarea = within(panel).getByLabelText('Markdown 正文')
    expect(textarea.tagName).toBe('TEXTAREA')
    expect(textarea).toHaveClass('ne-deliverable-editor__textarea')
    expect(textarea).not.toHaveAttribute('contenteditable')
    expect(within(panel).queryByText(/导入/)).toBeNull()
    expect(within(panel).queryByRole('button', { name: /导入/ })).toBeNull()

    // 清空正文：保存置灰并显示可见原因；草稿自动暂存
    fireEvent.change(textarea, { target: { value: '   \n ' } })
    const saveButton = within(panel).getByRole('button', { name: '保存版本' })
    expect(saveButton).toBeDisabled()
    const reasonId = saveButton.getAttribute('aria-describedby')
    expect(reasonId).toBeTruthy()
    expect(document.getElementById(reasonId!)?.textContent).toMatch(/正文/)

    // 输入新内容：草稿按用户+工作区+成果隔离暂存
    const nextMarkdown = ['# 核查材料', '', '## 核查结论', '', '经现场核查，情况属实。'].join('\n')
    fireEvent.change(textarea, { target: { value: nextMarkdown } })
    expect(saveButton).not.toBeDisabled()
    const draft = readDeliverableDraft(handler2, C.workspaceId, C.deliverableId)
    expect(draft).toMatchObject({
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: C.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: nextMarkdown },
    })
    expect(within(panel).getByTestId('deliverable-unsaved')).toBeInTheDocument()

    // 编辑/预览切换草稿不丢
    fireEvent.click(within(panel).getByRole('button', { name: '预览' }))
    expect(within(panel).getByTestId('deliverable-preview').textContent).toContain('情况属实')
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    expect((within(panel).getByLabelText('Markdown 正文') as HTMLTextAreaElement).value).toBe(
      nextMarkdown,
    )

    // 填写版本说明并保存
    const noteInput = within(panel).getByLabelText(/版本说明/)
    fireEvent.change(noteInput, { target: { value: '  补充核查结论  ' } })
    const saveClicked = within(panel).getByRole('button', { name: '保存版本' })
    fireEvent.click(saveClicked)
    const saveRequest = await waitFor(() => {
      const found = requests.find(
        (item) =>
          item.url.pathname === `/api/workbench/deliverables/${C.deliverableId}/versions` &&
          item.method === 'POST',
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(saveRequest.body).toEqual({
      baseVersionId: C.versionId,
      content: { kind: 'markdown', markdown: nextMarkdown },
      note: '补充核查结论',
      expectedRevision: 1,
    })
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v2'),
    )
    expect(readDeliverableDraft(handler2, C.workspaceId, C.deliverableId)).toBeNull()
    expect(readStoredDrafts(handler2)).not.toHaveProperty(`${C.workspaceId}:${C.deliverableId}`)
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()

    // 保存后内容与最新版本一致：保存按钮置灰并显示零改动原因
    const currentSave = within(panel).getByRole('button', { name: '保存版本' })
    expect(currentSave).toBeDisabled()
    expect(document.getElementById(currentSave.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /一致|无需保存/,
    )
    // 预览展示已保存正文
    fireEvent.click(within(panel).getByRole('button', { name: '预览' }))
    expect(within(panel).getByTestId('deliverable-preview').textContent).toContain('情况属实')

    // 再次编辑写入草稿 → 关闭右栏再打开 → 恢复草稿并在默认预览中保留未保存内容
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    const textarea2 = within(panel).getByLabelText('Markdown 正文')
    const thirdMarkdown = `${nextMarkdown}\n\n待补充事项`
    fireEvent.change(textarea2, { target: { value: thirdMarkdown } })
    fireEvent.click(within(panel).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByTestId('workbench-deliverables')).toBeNull())
    const toggle = screen.getByTestId('workbench-deliverables-toggle')
    fireEvent.click(toggle)
    const reopened = await screen.findByTestId('workbench-deliverables')
    await within(reopened).findByTestId('deliverable-preview')
    await waitFor(() =>
      expect(within(reopened).getByTestId('deliverable-unsaved')).toBeInTheDocument(),
    )
    expect((await within(reopened).findByTestId('deliverable-preview')).textContent).toContain(
      '待补充事项',
    )
    fireEvent.click(await within(reopened).findByRole('button', { name: '编辑' }))
    expect(
      (await within(reopened).findByLabelText('Markdown 正文') as HTMLTextAreaElement).value,
    ).toBe(thirdMarkdown)
    // 刷新（保留 localStorage）后仍可恢复草稿（可编辑用户）
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo({ path: workspacePath(C.workspaceId), actorId: handler2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const restoredPanel = await screen.findByTestId('workbench-deliverables')
    await within(restoredPanel).findByTestId('deliverable-preview')
    await waitFor(() =>
      expect(within(restoredPanel).getByTestId('deliverable-unsaved')).toBeInTheDocument(),
    )
    fireEvent.click(await within(restoredPanel).findByRole('button', { name: '编辑' }))
    expect(
      (await within(restoredPanel).findByLabelText('Markdown 正文') as HTMLTextAreaElement).value,
    ).toBe(thirdMarkdown)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只读场景不加载遗留草稿、不显示写入口，只展示已保存版本并固定展示演示边界说明', async () => {
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    // 预设主管在 C 工作区的遗留草稿（只读查看时不得加载或表现为未保存）
    writeDeliverableDraft(supervisor, {
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: C.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: '只读用户不得看到的遗留草稿' },
      updatedAt: '2026-03-11T00:00:00.000Z',
    })
    renderDemo({ path: workspacePath(C.workspaceId), actorId: supervisor })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    const preview = await within(panel).findByTestId('deliverable-preview')
    expect(preview.textContent).toContain('核查材料')
    expect(preview.textContent).not.toContain('只读用户不得看到的遗留草稿')
    expect(within(panel).queryByTestId('deliverable-unsaved')).toBeNull()
    expect(within(panel).queryByRole('button', { name: '编辑' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '保存版本' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '重命名' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '新建成果' })).toBeNull()
    expect(within(panel).queryByRole('textbox')).toBeNull()
    expect(within(panel).getByTestId('workbench-deliverables-boundary')).toBeInTheDocument()
    // 遗留草稿未被删除或改写
    expect(readDeliverableDraft(supervisor, C.workspaceId, C.deliverableId)?.content).toEqual({
      kind: 'markdown',
      markdown: '只读用户不得看到的遗留草稿',
    })

    // 已结案工作区 F2：承办人只读，无写入口，不加载遗留草稿
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    writeDeliverableDraft(handler1, {
      workspaceId: F2.workspaceId,
      deliverableId: F2.deliverableId,
      baseVersionId: F2.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: '结案后遗留草稿' },
      updatedAt: '2026-03-11T00:00:00.000Z',
    })
    renderDemo({ path: workspacePath(F2.workspaceId), actorId: handler1 })
    await waitForWorkspace('XS-2026-0007', '荔湾区东漖街道地块闲置核查线索')
    const { panel: f2Panel } = await openPanel()
    const f2Preview = await within(f2Panel).findByTestId('deliverable-preview')
    expect(f2Preview.textContent).not.toContain('结案后遗留草稿')
    expect(within(f2Panel).queryByRole('button', { name: '编辑' })).toBeNull()
    expect(within(f2Panel).queryByRole('button', { name: '新建成果' })).toBeNull()
    expect(within(f2Panel).queryByRole('button', { name: '重命名' })).toBeNull()

    // 已转案线索溯源页不渲染三栏与右栏
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    renderDemo({
      path: `/workbench/clues/${buildWorkbenchSeedRecords().clues.find((c) => c.status === 'converted')!.id}`,
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    await screen.findByRole('heading', { level: 1, name: /非法采砂案线索/ }, { timeout: 5000 })
    expect(screen.queryByTestId('workbench-deliverables-toggle')).toBeNull()
    expect(screen.queryByRole('complementary', { name: '成果' })).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('手动新建、重命名与空态（WB-DELIV-01）', () => {
  it('可编辑用户新建 Markdown：标题校验 1–50；创建 0 版空白成果直接进入编辑态并聚焦右栏标题；首次保存生成 v1；重命名仅改元数据不生成版本', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    clearWorkspaceDDeliverables()
    const { requests } = renderDemo({ path: workspacePath(D.workspaceId), actorId: handler1 })
    await waitForWorkspace('XS-2026-0004', '黄埔区新龙镇违法占用林地建设堆场线索')
    const { panel } = await openPanel()
    expect(within(panel).getByText('暂无成果')).toBeInTheDocument()
    const newButton = within(panel).getByRole('button', { name: '新建成果' })
    newButton.focus()
    fireEvent.click(newButton)
    const dialog = await screen.findByRole('dialog', { name: '新建成果' })
    expect(within(dialog).getByLabelText('类型')).toBeInTheDocument()
    const titleInput = within(dialog).getByLabelText('标题')

    // 空标题校验
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    await within(dialog).findByText(/请输入/)
    expect(
      requests.some(
        (item) =>
          item.url.pathname === `/api/workbench/workspaces/${D.workspaceId}/deliverables` &&
          item.method === 'POST',
      ),
    ).toBe(false)

    // 超过 50 字校验
    fireEvent.change(titleInput, { target: { value: 'x'.repeat(51) } })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    await within(dialog).findByText(/50/)

    // 合法标题（带首尾空白，提交时去空白）
    fireEvent.change(titleInput, { target: { value: '  现场补充记录  ' } })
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
    expect(createRequest.body).toEqual({ title: '现场补充记录', kind: 'markdown' })

    // 创建后直接进入编辑态，焦点移到右栏标题
    const panelAfter = screen.getByTestId('workbench-deliverables')
    const textarea = await within(panelAfter).findByLabelText('Markdown 正文')
    expect(within(panelAfter).getByTestId('deliverable-title').textContent).toBe('现场补充记录')
    expect(within(panelAfter).getByTestId('deliverable-unsaved')).toBeInTheDocument()
    await waitFor(() =>
      expect(within(panelAfter).getByTestId('workbench-deliverables-title')).toHaveFocus(),
    )
    // 0 版空白：保存置灰并显示原因
    const blankSave = within(panelAfter).getByRole('button', { name: '保存版本' })
    expect(blankSave).toBeDisabled()
    expect(document.getElementById(blankSave.getAttribute('aria-describedby')!)?.textContent).toMatch(
      /正文/,
    )

    // 首次显式保存生成 v1
    const markdown = '# 现场补充记录\n\n已完成现场复核。'
    fireEvent.change(textarea, { target: { value: markdown } })
    fireEvent.click(within(panelAfter).getByRole('button', { name: '保存版本' }))
    const saveRequest = await waitFor(() => {
      const found = requests.find(
        (item) =>
          item.url.pathname.startsWith('/api/workbench/deliverables/') &&
          item.url.pathname.endsWith('/versions') &&
          item.method === 'POST',
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(saveRequest.body).toMatchObject({
      baseVersionId: null,
      content: { kind: 'markdown', markdown },
      expectedRevision: 1,
    })
    await waitFor(() =>
      expect(within(panelAfter).getByTestId('deliverable-version').textContent).toContain('v1'),
    )
    expect(within(panelAfter).queryByTestId('deliverable-unsaved')).toBeNull()

    // 重命名当前成果：仅改元数据不生成版本
    const versionsBefore = requests.filter(
      (item) => item.url.pathname.endsWith('/versions') && item.method === 'POST',
    ).length
    fireEvent.click(within(panelAfter).getByRole('button', { name: '重命名' }))
    const renameDialog = await screen.findByRole('dialog', { name: '重命名成果' })
    const renameInput = within(renameDialog).getByLabelText('标题') as HTMLInputElement
    expect(renameInput.value).toBe('现场补充记录')
    fireEvent.change(renameInput, { target: { value: '   ' } })
    fireEvent.click(within(renameDialog).getByRole('button', { name: '保存' }))
    await within(renameDialog).findByText(/请输入/)
    fireEvent.change(renameInput, { target: { value: '  现场补充记录（修订） ' } })
    fireEvent.click(within(renameDialog).getByRole('button', { name: '保存' }))
    const patchRequest = await waitFor(() => {
      const found = requests.find(
        (item) =>
          item.url.pathname.startsWith('/api/workbench/deliverables/') &&
          item.method === 'PATCH',
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(patchRequest.body).toEqual({ title: '现场补充记录（修订）', expectedRevision: 2 })
    await waitFor(() =>
      expect(within(panelAfter).getByTestId('deliverable-title').textContent).toBe(
        '现场补充记录（修订）',
      ),
    )
    await waitFor(() =>
      expect(within(panelAfter).getByTestId('deliverable-switcher-trigger').textContent).toContain(
        '现场补充记录（修订）',
      ),
    )
    expect(
      requests.filter(
        (item) => item.url.pathname.endsWith('/versions') && item.method === 'POST',
      ).length,
    ).toBe(versionsBefore)
    expect(within(panelAfter).getByTestId('deliverable-version').textContent).toContain('v1')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只读空态与可编辑空态边界；可编辑空态新建入口可用', async () => {
    // 已在上一用例与右栏记忆用例覆盖空态差异；此处验证可编辑空态切器无残留
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    clearWorkspaceDDeliverables()
    renderDemo({ path: workspacePath(D.workspaceId), actorId: handler1 })
    await waitForWorkspace('XS-2026-0004', '黄埔区新龙镇违法占用林地建设堆场线索')
    const { panel } = await openPanel()
    expect(within(panel).queryByRole('listbox')).toBeNull()
    expect(within(panel).queryByTestId('deliverable-switcher-trigger')).toBeNull()
    expect(within(panel).getByRole('button', { name: '新建成果' })).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
