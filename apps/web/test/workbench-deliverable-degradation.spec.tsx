// 成果存储异常降级集成测试（#214 / WB-DELIV-08、09）：
// 真实 BusinessApp + demo fetch + RTK Query + localStorage/sessionStorage；
// 经文档化 localStorage 键注入单条成果/版本/草稿损坏，经 Storage API 边界注入配额不足/不可用。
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
import { DeliverableVersionSchema, type DeliverableVersion } from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import {
  DEMO_ACTOR_KEY,
  DEMO_STORAGE_PREFIX,
  userDraftsStorageKey,
  workspaceStorageKey,
} from '../src/workbench/storage.js'
import {
  readDeliverableDraft,
  writeDeliverableDraft,
} from '../src/workbench/deliverable-drafts.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_VERSION_IDS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const waitFor = <T,>(
  callback: () => T | Promise<T>,
  options?: Parameters<typeof rtlWaitFor>[1],
): Promise<T> => rtlWaitFor<T>(callback, { timeout: SLOW_QEMU_TIMEOUT_MS, ...options })

const ORIGINAL_RESIZE_OBSERVER = globalThis.ResizeObserver
const restoreFns: Array<() => void> = []

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  globalThis.ResizeObserver = ORIGINAL_RESIZE_OBSERVER
  while (restoreFns.length > 0) restoreFns.pop()?.()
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

interface StorageFailureControl {
  failWrites: boolean
  failReads: boolean
  kind: 'quota' | 'unavailable'
  match: (key: string) => boolean
}

/** 在 Storage API 边界安装可开关的故障代理（通过替换 window.localStorage 注入）。 */
function installLocalStorageFailure(control: StorageFailureControl): void {
  const real = window.localStorage
  const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')
  const throwIfNeeded = (key: string): void => {
    if (!control.match(key)) return
    if (control.kind === 'quota') {
      const error = new Error('quota exceeded')
      error.name = 'QuotaExceededError'
      throw error
    }
    throw new Error('storage unavailable')
  }
  const proxy: Storage = {
    get length(): number {
      return real.length
    },
    clear(): void {
      real.clear()
    },
    getItem(key: string): string | null {
      if (control.failReads) throwIfNeeded(key)
      return real.getItem(key)
    },
    key(index: number): string | null {
      return real.key(index)
    },
    removeItem(key: string): void {
      real.removeItem(key)
    },
    setItem(key: string, value: string): void {
      if (control.failWrites) throwIfNeeded(key)
      real.setItem(key, value)
    },
  }
  Object.defineProperty(window, 'localStorage', { configurable: true, value: proxy })
  restoreFns.push(() => {
    if (descriptor) Object.defineProperty(window, 'localStorage', descriptor)
    else Object.defineProperty(window, 'localStorage', { configurable: true, value: real })
  })
}

interface RenderOptions {
  path: string
  actorId?: string
}

function renderDemo(options: RenderOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('deliverable-degradation-page-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'degradation-officer',
        displayName: '降级测试用户',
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
  const fetchImpl = createWorkbenchDemoFetch({ realFetch })
  return render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
}

const C = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.c.material,
  versionId: WORKBENCH_VERSION_IDS.c.materialV1,
  title: '白云区太和镇疑似非法开采砂石线索',
  recordNo: 'XS-2026-0003',
}
const D = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.d,
  material: WORKBENCH_DELIVERABLE_IDS.d.material,
  points: WORKBENCH_DELIVERABLE_IDS.d.points,
  filingForm: WORKBENCH_DELIVERABLE_IDS.d.filingForm,
  title: '黄埔区新龙镇违法占用林地建设堆场线索',
  recordNo: 'XS-2026-0004',
}
const HANDLER1 = WORKBENCH_ACTOR_IDS.handler1
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2
const SUPERVISOR = WORKBENCH_ACTOR_IDS.supervisor

function workspacePath(workspaceId: string): string {
  return `/workbench/workspaces/${workspaceId}/bots/clue-verification`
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

function mutateWorkspaceRaw(
  workspaceId: string,
  mutate: (data: Record<string, unknown>) => void,
): void {
  const key = workspaceStorageKey(workspaceId)
  const raw = window.localStorage.getItem(key)
  if (raw === null) throw new Error('workspace key missing')
  const parsed = JSON.parse(raw) as { data: Record<string, unknown> }
  mutate(parsed.data)
  window.localStorage.setItem(key, JSON.stringify(parsed))
}

function versionIdOf(versionNumber: number): string {
  return `f7000000-0000-4000-8000-${String(versionNumber).padStart(12, '0')}`
}

function installThreeVersions(): { versions: DeliverableVersion[]; latest: DeliverableVersion; revision: number } {
  bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
  const base = readWorkspaceData(C.workspaceId, { storage: window.localStorage }).data!
  const original = base.deliverables.find((item) => item.id === C.deliverableId)!
  const versions = [1, 2, 3].map((versionNumber) =>
    DeliverableVersionSchema.parse({
      id: versionIdOf(versionNumber),
      deliverableId: C.deliverableId,
      workspaceId: C.workspaceId,
      versionNumber,
      note: `第 ${versionNumber} 版说明`,
      content: { kind: 'markdown', markdown: `# 第 ${versionNumber} 版正文\n\n内容 ${versionNumber}` },
      savedBy: { id: HANDLER2, displayName: '吴磊', kind: 'user' },
      createdAt: `2026-03-01T0${versionNumber}:00:00.000Z`,
    }),
  )
  const latest = versions[2]!
  const revision = 4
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
              revision,
              updatedAt: latest.createdAt,
            }
          : item,
      ),
      versions,
    },
    { storage: window.localStorage },
  )
  return { versions, latest, revision }
}

function readRawWorkspace(workspaceId: string): {
  data: {
    deliverables: Array<Record<string, unknown>>
    versions: Array<Record<string, unknown>>
  }
} {
  const raw = window.localStorage.getItem(workspaceStorageKey(workspaceId))
  if (raw === null) throw new Error('workspace key missing')
  return JSON.parse(raw) as {
    data: {
      deliverables: Array<Record<string, unknown>>
      versions: Array<Record<string, unknown>>
    }
  }
}

interface CapturedDownload {
  blob: Blob | null
  fileName: string
}

function captureDownloads() {
  const downloads: CapturedDownload[] = []
  const originalCreate = URL.createObjectURL
  const originalRevoke = URL.revokeObjectURL
  const originalClick = HTMLAnchorElement.prototype.click
  const pending: Array<CapturedDownload> = []
  URL.createObjectURL = (blob: Blob | MediaSource) => {
    const entry: CapturedDownload = {
      blob: blob instanceof Blob ? blob : null,
      fileName: '',
    }
    pending.push(entry)
    downloads.push(entry)
    return `blob:degradation-download-${downloads.length}`
  }
  URL.revokeObjectURL = () => undefined
  HTMLAnchorElement.prototype.click = function click() {
    const entry = pending[pending.length - 1]
    if (entry) entry.fileName = this.download
  }
  restoreFns.push(() => {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
    HTMLAnchorElement.prototype.click = originalClick
  })
  return downloads
}

describe('成果/正文损坏的单条降级（WB-DELIV-08）', () => {
  it('成果元数据损坏：列表保留并标「已损坏」，选中显示占位，其他成果不受影响', async () => {
    renderDemo({ path: workspacePath(D.workspaceId), actorId: HANDLER1 })
    await waitForWorkspace(D.recordNo, D.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-switcher-trigger')

    mutateWorkspaceRaw(D.workspaceId, (data) => {
      const deliverables = data['deliverables'] as Array<Record<string, unknown>>
      const points = deliverables.find((item) => item['id'] === D.points)!
      points['title'] = 12345
    })
    // 重新加载页面以读取损坏后的本地存储
    cleanup()
    forgetAccessToken()
    window.history.replaceState(null, '', workspacePath(D.workspaceId))
    renderDemo({ path: workspacePath(D.workspaceId), actorId: HANDLER1 })
    await waitForWorkspace(D.recordNo, D.title)
    const reopened = await screen.findByTestId('workbench-deliverables')
    await within(reopened).findByTestId('deliverable-switcher-trigger')
    fireEvent.click(within(reopened).getByTestId('deliverable-switcher-trigger'))
    const listbox = within(reopened).getByRole('listbox', { name: '成果切换器' })
    expect(within(listbox).getAllByRole('option')).toHaveLength(3)
    const pointsOption = within(listbox).getByTestId(`deliverable-option-${D.points}`)
    expect(pointsOption.textContent).toContain('已损坏')
    const materialOption = within(listbox).getByTestId(`deliverable-option-${D.material}`)
    expect(materialOption.textContent).not.toContain('已损坏')

    fireEvent.click(pointsOption)
    const placeholder = await within(reopened).findByTestId('deliverable-corrupted')
    expect(placeholder.textContent).toContain('本地成果数据已损坏')
    expect(within(reopened).getByTestId('deliverable-switcher-trigger').textContent).toContain(
      '已损坏',
    )
    expect(within(reopened).queryByTestId('deliverable-preview')).toBeNull()
    // 损坏成果已有版本，不提供整份删除
    expect(within(reopened).queryByRole('button', { name: '删除成果' })).toBeNull()

    // 切回健康成果仍正常展示正文
    fireEvent.click(within(reopened).getByTestId('deliverable-switcher-trigger'))
    fireEvent.click(
      within(within(reopened).getByRole('listbox')).getByTestId(
        `deliverable-option-${D.material}`,
      ),
    )
    const preview = await within(reopened).findByTestId('deliverable-preview')
    expect(preview.textContent).toContain('核查材料')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只读用户查看损坏成果仅见损坏提示，不显示写操作', async () => {
    installThreeVersions()
    mutateWorkspaceRaw(C.workspaceId, (data) => {
      const versions = data['versions'] as Array<Record<string, unknown>>
      const v3 = versions.find((item) => item['id'] === versionIdOf(3))!
      ;(v3['content'] as Record<string, unknown>)['markdown'] = 123
    })
    renderDemo({ path: workspacePath(C.workspaceId), actorId: SUPERVISOR })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    const placeholder = await within(panel).findByTestId('deliverable-corrupted')
    expect(placeholder.textContent).toContain('本地成果数据已损坏')
    for (const label of ['编辑', '保存版本', '重命名', '删除成果', '重置为空白模板']) {
      expect(within(panel).queryByRole('button', { name: label })).toBeNull()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('损坏的最新正文可「重置为空白模板」并保存追加新版本，不改写历史损坏版本', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    mutateWorkspaceRaw(C.workspaceId, (data) => {
      const versions = data['versions'] as Array<Record<string, unknown>>
      const v1 = versions.find((item) => item['id'] === C.versionId)!
      ;(v1['content'] as Record<string, unknown>)['markdown'] = 123
    })
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    const placeholder = await within(panel).findByTestId('deliverable-corrupted')
    expect(placeholder.textContent).toContain('本地成果数据已损坏')
    expect(within(panel).queryByRole('button', { name: '删除成果' })).toBeNull()

    fireEvent.click(within(panel).getByRole('button', { name: '重置为空白模板' }))
    const textarea = await within(panel).findByLabelText('Markdown 正文')
    expect((textarea as HTMLTextAreaElement).value).toBe('')
    fireEvent.change(textarea, { target: { value: '# 重置后的新正文' } })
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-saved').textContent).toContain('v2'),
    )
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v2'),
    )
    const row1 = within(panel).getByTestId('deliverable-version-row-1')
    expect(row1.textContent).toContain('已损坏')
    expect(within(row1).getByTestId('deliverable-version-select-1')).toBeDisabled()
    expect(within(panel).getByTestId('deliverable-version-row-2').textContent).toContain('最新')

    const raw = readRawWorkspace(C.workspaceId)
    expect(raw.data.versions).toHaveLength(2)
    const rawV1 = raw.data.versions.find((item) => item['id'] === C.versionId)!
    expect(rawV1['content']).toEqual({ kind: 'markdown', markdown: 123 })
    const savedVersion = raw.data.versions.find((item) => item['versionNumber'] === 2)!
    expect(savedVersion['content']).toEqual({ kind: 'markdown', markdown: '# 重置后的新正文' })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('单个历史版本损坏：标「已损坏」，禁用预览/恢复/下载，当前承办人可删除', async () => {
    installThreeVersions()
    mutateWorkspaceRaw(C.workspaceId, (data) => {
      const versions = data['versions'] as Array<Record<string, unknown>>
      const v2 = versions.find((item) => item['id'] === versionIdOf(2))!
      ;(v2['content'] as Record<string, unknown>)['markdown'] = { broken: true }
    })
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    const row2 = await within(panel).findByTestId('deliverable-version-row-2')
    expect(row2.textContent).toContain('已损坏')
    expect(within(row2).getByTestId('deliverable-version-select-2')).toBeDisabled()
    expect(within(row2).getByTestId('deliverable-version-download-2')).toBeDisabled()
    expect(within(row2).getByTestId('deliverable-version-restore-2')).toBeDisabled()
    const deleteButton = within(row2).getByTestId('deliverable-version-delete-2')
    expect(deleteButton).toBeEnabled()
    // 健康版本仍可预览
    fireEvent.click(within(panel).getByTestId('deliverable-version-select-1'))
    await within(panel).findByTestId('deliverable-snapshot-preview')
    fireEvent.click(within(panel).getByTestId('deliverable-snapshot-back'))

    fireEvent.click(deleteButton)
    const dialog = await screen.findByRole('dialog', { name: '删除历史版本' })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '删除历史版本' })).toBeNull(),
    )
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-version-row-2')).toBeNull(),
    )
    expect(within(panel).getByTestId('deliverable-version-row-1')).toBeInTheDocument()
    expect(within(panel).getByTestId('deliverable-version-row-3')).toBeInTheDocument()
    const raw = readRawWorkspace(C.workspaceId)
    expect(raw.data.versions.map((item) => item['versionNumber'])).toEqual([1, 3])
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只读场景查看损坏历史版本不显示恢复/删除写入口', async () => {
    installThreeVersions()
    mutateWorkspaceRaw(C.workspaceId, (data) => {
      const versions = data['versions'] as Array<Record<string, unknown>>
      const v2 = versions.find((item) => item['id'] === versionIdOf(2))!
      ;(v2['content'] as Record<string, unknown>)['markdown'] = { broken: true }
    })
    renderDemo({ path: workspacePath(C.workspaceId), actorId: SUPERVISOR })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    const row2 = await within(panel).findByTestId('deliverable-version-row-2')
    expect(row2.textContent).toContain('已损坏')
    expect(within(row2).queryByRole('button', { name: /恢复/ })).toBeNull()
    expect(within(row2).queryByRole('button', { name: /删除/ })).toBeNull()
    expect(within(row2).getByTestId('deliverable-version-download-2')).toBeDisabled()
    expect(within(row2).getByTestId('deliverable-version-select-2')).toBeDisabled()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('手动新建的空白成果损坏元数据后当前承办人可二次确认删除', async () => {
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    fireEvent.click(within(panel).getByRole('button', { name: '新建成果' }))
    const dialog = await screen.findByRole('dialog', { name: '新建成果' })
    fireEvent.change(within(dialog).getByLabelText('标题'), {
      target: { value: '临时成果' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }))
    await within(panel).findByLabelText('Markdown 正文')

    let createdId = ''
    mutateWorkspaceRaw(C.workspaceId, (data) => {
      const deliverables = data['deliverables'] as Array<Record<string, unknown>>
      const target = deliverables.find((item) => item['title'] === '临时成果')!
      createdId = target['id'] as string
      target['title'] = { broken: true }
    })

    cleanup()
    forgetAccessToken()
    window.history.replaceState(null, '', workspacePath(C.workspaceId))
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const reopened = await screen.findByTestId('workbench-deliverables')
    const placeholder = await within(reopened).findByTestId('deliverable-corrupted')
    expect(placeholder.textContent).toContain('本地成果数据已损坏')
    expect(within(reopened).queryByRole('button', { name: '重置为空白模板' })).toBeNull()
    const deleteButton = within(reopened).getByRole('button', { name: '删除成果' })
    fireEvent.click(deleteButton)
    const confirm = await screen.findByRole('dialog', { name: '删除成果' })
    fireEvent.click(within(confirm).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '删除成果' })).toBeNull())
    await waitFor(() =>
      expect(
        readRawWorkspace(C.workspaceId).data.deliverables.some(
          (item) => item['id'] === createdId,
        ),
      ).toBe(false),
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('草稿损坏：丢弃损坏草稿并提示回退到最新已保存版本，不影响同键其他草稿', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeDeliverableDraft(HANDLER2, {
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: C.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: '# 未保存的草稿' },
      updatedAt: '2026-03-11T02:00:00.000Z',
    })
    const otherDraft = {
      workspaceId: D.workspaceId,
      deliverableId: D.material,
      baseVersionId: null,
      baseVersionNumber: 0,
      content: { kind: 'markdown' as const, markdown: '# 其他草稿' },
      updatedAt: '2026-03-11T02:00:00.000Z',
    }
    writeDeliverableDraft(HANDLER2, otherDraft)
    const key = userDraftsStorageKey(HANDLER2)
    const raw = JSON.parse(window.localStorage.getItem(key)!) as {
      data: { deliverableDrafts: Record<string, Record<string, unknown>> }
    }
    const entry =
      raw.data.deliverableDrafts[`${C.workspaceId}:${C.deliverableId}`]!
    ;(entry['content'] as Record<string, unknown>)['markdown'] = 123
    window.localStorage.setItem(key, JSON.stringify(raw))

    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    const notice = await within(panel).findByTestId('deliverable-draft-corrupted')
    expect(notice.textContent).toContain('未保存草稿已损坏，已回退到最新已保存版本')
    const preview = await within(panel).findByTestId('deliverable-preview')
    expect(preview.textContent).toContain('核查材料')
    expect(preview.textContent).not.toContain('未保存的草稿')
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).toBeNull()
    expect(readDeliverableDraft(HANDLER2, D.workspaceId, D.material)).toEqual(otherDraft)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('跨标签草稿损坏：丢弃损坏草稿、提示回退到最新已保存版本，并保留同键其他草稿', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    writeDeliverableDraft(HANDLER2, {
      workspaceId: C.workspaceId,
      deliverableId: C.deliverableId,
      baseVersionId: C.versionId,
      baseVersionNumber: 1,
      content: { kind: 'markdown', markdown: '# 他页即将损坏的草稿' },
      updatedAt: '2026-03-11T02:00:00.000Z',
    })
    const otherDraft = {
      workspaceId: D.workspaceId,
      deliverableId: D.material,
      baseVersionId: null,
      baseVersionNumber: 0,
      content: { kind: 'markdown' as const, markdown: '# 同键其他草稿' },
      updatedAt: '2026-03-11T02:00:00.000Z',
    }
    writeDeliverableDraft(HANDLER2, otherDraft)

    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-view')
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull()

    const key = userDraftsStorageKey(HANDLER2)
    const oldRaw = window.localStorage.getItem(key)!
    const parsed = JSON.parse(oldRaw) as {
      revision: number
      data: { deliverableDrafts: Record<string, Record<string, unknown>> }
    }
    const corrupted = {
      ...parsed,
      revision: parsed.revision + 1,
      data: {
        deliverableDrafts: {
          ...parsed.data.deliverableDrafts,
          [`${C.workspaceId}:${C.deliverableId}`]: {
            ...parsed.data.deliverableDrafts[`${C.workspaceId}:${C.deliverableId}`],
            content: { kind: 'markdown', markdown: 123 },
          },
        },
      },
    }
    const newRaw = JSON.stringify(corrupted)
    window.localStorage.setItem(key, newRaw)
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key,
          oldValue: oldRaw,
          newValue: newRaw,
          storageArea: window.localStorage,
        }),
      )
    })

    const notice = await within(panel).findByTestId('deliverable-draft-corrupted')
    expect(notice.textContent).toContain('未保存草稿已损坏，已回退到最新已保存版本')
    await waitFor(() =>
      expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).toBeNull(),
    )
    expect(readDeliverableDraft(HANDLER2, D.workspaceId, D.material)).toEqual(otherDraft)
    expect(within(panel).getByTestId('deliverable-preview').textContent).not.toContain(
      '他页即将损坏的草稿',
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('配额不足与存储不可用（WB-DELIV-09）', () => {
  it('自动暂存草稿失败时编辑区顶部常驻警示，内容留在内存可继续输入；恢复后可再次暂存', async () => {
    const control: StorageFailureControl = {
      failWrites: false,
      failReads: false,
      kind: 'quota',
      match: (key) => key === userDraftsStorageKey(HANDLER2),
    }
    installLocalStorageFailure(control)
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    fireEvent.click(await within(panel).findByRole('button', { name: '编辑' }))
    const textarea = (await within(panel).findByLabelText('Markdown 正文')) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '# 暂存前' } })
    await waitFor(() => expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).not.toBeNull())

    control.failWrites = true
    fireEvent.change(textarea, { target: { value: '# 暂存失败后继续编辑' } })
    const warning = await within(panel).findByTestId('deliverable-draft-save-warning')
    expect(warning.textContent).toBe('草稿暂存失败，刷新页面将丢失当前修改')
    expect(textarea.value).toBe('# 暂存失败后继续编辑')
    fireEvent.change(textarea, { target: { value: '# 暂存失败后继续输入' } })
    expect(textarea.value).toBe('# 暂存失败后继续输入')
    expect(within(panel).getByTestId('deliverable-draft-save-warning')).toBeInTheDocument()

    control.failWrites = false
    fireEvent.change(textarea, { target: { value: '# 存储恢复后写入' } })
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-draft-save-warning')).toBeNull(),
    )
    await waitFor(() => {
      const draft = readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)
      expect(draft?.content).toEqual({ kind: 'markdown', markdown: '# 存储恢复后写入' })
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('显式保存版本失败：不更新正文/不追加版本/不清草稿，停留编辑态并提示；配额与不可用均覆盖', async () => {
    const control: StorageFailureControl = {
      failWrites: false,
      failReads: false,
      kind: 'quota',
      match: (key) => key === workspaceStorageKey(C.workspaceId),
    }
    installLocalStorageFailure(control)
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    fireEvent.click(await within(panel).findByRole('button', { name: '编辑' }))
    const textarea = (await within(panel).findByLabelText('Markdown 正文')) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '# 保存失败时的正文' } })
    await waitFor(() => {
      const draft = readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)
      expect(draft?.content).toEqual({ kind: 'markdown', markdown: '# 保存失败时的正文' })
    })

    control.failWrites = true
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    const error = await within(panel).findByTestId('deliverable-save-error')
    expect(error.textContent).toBe('保存失败：浏览器本地存储不可用或空间不足')
    expect(textarea.value).toBe('# 保存失败时的正文')
    expect(within(panel).queryByRole('button', { name: '保存版本' })).toBeInTheDocument()
    expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v1')
    expect(readRawWorkspace(C.workspaceId).data.versions).toHaveLength(1)
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)?.content).toEqual({
      kind: 'markdown',
      markdown: '# 保存失败时的正文',
    })

    // 不可用路径同样提示且不破坏状态
    control.kind = 'unavailable'
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-save-error').textContent).toBe(
        '保存失败：浏览器本地存储不可用或空间不足',
      ),
    )
    expect(textarea.value).toBe('# 保存失败时的正文')
    expect(readRawWorkspace(C.workspaceId).data.versions).toHaveLength(1)

    // 恢复后重试保存成功，追加 v2 并清草稿
    control.failWrites = false
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-saved').textContent).toContain('v2'),
    )
    await waitFor(() =>
      expect(readDeliverableDraft(HANDLER2, C.workspaceId, C.deliverableId)).toBeNull(),
    )
    expect(readRawWorkspace(C.workspaceId).data.versions).toHaveLength(2)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('恢复出口：导出当前编辑内容 .md 且清理本地演示成果缓存只限演示命名空间', async () => {
    installLocalStorageFailure({
      failWrites: false,
      failReads: false,
      kind: 'quota',
      match: () => false,
    })
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace(C.recordNo, C.title)
    const { panel } = await openPanel()
    fireEvent.click(await within(panel).findByRole('button', { name: '编辑' }))
    const textarea = (await within(panel).findByLabelText('Markdown 正文')) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '# 导出当前编辑内容\n\n未保存正文' } })

    const downloads = captureDownloads()
    fireEvent.click(within(panel).getByRole('button', { name: '导出当前编辑内容' }))
    await waitFor(() => expect(downloads).toHaveLength(1))
    expect(downloads[0]!.fileName.endsWith('.md')).toBe(true)
    expect(await downloads[0]!.blob!.text()).toBe('# 导出当前编辑内容\n\n未保存正文')

    // 预置认证/系统键与保留的演示外围键
    window.localStorage.setItem('ne.loginName', 'auth-officer')
    window.localStorage.setItem('ne-refresh-claim-abc', 'claim')
    window.localStorage.setItem('other:system', 'keep')
    window.localStorage.setItem(
      'ne:workbench-demo-backup:2026-12-12T00:00:00.000Z:ne:workbench-demo:v1:records',
      'backup',
    )
    window.sessionStorage.setItem('ne:auth:return-to:business', '/workbench')
    window.sessionStorage.setItem('ne:workbench-demo-actor', HANDLER2)

    const demoKeysBefore = Array.from({ length: window.localStorage.length }, (_, index) =>
      window.localStorage.key(index) ?? '',
    ).filter((key) => key.startsWith(DEMO_STORAGE_PREFIX))
    expect(demoKeysBefore.length).toBeGreaterThan(0)

    fireEvent.click(within(panel).getByRole('button', { name: '清理本地演示成果缓存' }))
    const clearDialog = await screen.findByRole('dialog', { name: '清理本地演示数据' })
    // 二次确认前不清空演示数据
    const keysBeforeConfirm = Array.from({ length: window.localStorage.length }, (_, index) =>
      window.localStorage.key(index) ?? '',
    )
    expect(keysBeforeConfirm.filter((key) => key.startsWith(DEMO_STORAGE_PREFIX)).length).toBeGreaterThan(0)
    fireEvent.click(within(clearDialog).getByRole('button', { name: '确认清理' }))
    const status = await within(panel).findByTestId('deliverable-recovery-status')
    expect(status.textContent).toContain('已清理本地演示成果缓存')
    const keysAfter = Array.from({ length: window.localStorage.length }, (_, index) =>
      window.localStorage.key(index) ?? '',
    )
    expect(keysAfter.filter((key) => key.startsWith(DEMO_STORAGE_PREFIX))).toEqual([])
    expect(window.localStorage.getItem('ne.loginName')).toBe('auth-officer')
    expect(window.localStorage.getItem('ne-refresh-claim-abc')).toBe('claim')
    expect(window.localStorage.getItem('other:system')).toBe('keep')
    expect(
      window.localStorage.getItem(
        'ne:workbench-demo-backup:2026-12-12T00:00:00.000Z:ne:workbench-demo:v1:records',
      ),
    ).toBe('backup')
    expect(window.sessionStorage.getItem('ne:auth:return-to:business')).toBe('/workbench')
    expect(window.sessionStorage.getItem('ne:workbench-demo-actor')).toBe(HANDLER2)
    expect(window.sessionStorage.getItem('ne:workbench-demo:v1:scroll:' + HANDLER2)).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})
