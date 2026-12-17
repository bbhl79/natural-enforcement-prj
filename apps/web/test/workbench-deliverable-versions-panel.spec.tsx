// 成果版本历史、恢复、删除、下载与 50 版上限集成测试（#208 / WB-DELIV-04、WB-DELIV-05）：
// 真实 BusinessApp + demo fetch + RTK Query + History + localStorage/sessionStorage。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor as rtlWaitFor,
  within,
} from '@testing-library/react'
import {
  DELIVERABLE_VERSION_LIMIT,
  DeliverableVersionSchema,
  type DeliverableVersion,
} from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { formatLocalTime } from '../src/lib/format.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { readDeliverableDraft } from '../src/workbench/deliverable-drafts.js'
import { readDeliverablePanelState, writeDeliverablePanelState } from '../src/workbench/user-prefs.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_SEED_ACTORS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const ORIGINAL_RESIZE_OBSERVER = globalThis.ResizeObserver

// qemu 并发下渲染/请求可超过默认 1000ms，本文件所有等待统一放宽到慢用例上限。
const waitFor = <T,>(
  callback: () => T | Promise<T>,
  options?: Parameters<typeof rtlWaitFor>[1],
): Promise<T> => rtlWaitFor<T>(callback, { timeout: SLOW_QEMU_TIMEOUT_MS, ...options })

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
  rememberAccessToken('deliverable-versions-page-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'versions-officer',
        displayName: '版本测试用户',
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

const C = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.c.material,
}
const F2 = {
  workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
  deliverableId: WORKBENCH_DELIVERABLE_IDS.f2.material,
}
const HANDLER1 = WORKBENCH_ACTOR_IDS.handler1
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2
const SUPERVISOR = WORKBENCH_ACTOR_IDS.supervisor
const HANDLER2_NAME = WORKBENCH_SEED_ACTORS.handler2.displayName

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

function versionIdOf(versionNumber: number): string {
  return `f5000000-0000-4000-8000-${String(versionNumber).padStart(12, '0')}`
}

interface VersionSpec {
  readonly versionNumber: number
  readonly markdown: string
  readonly note: string
  readonly savedByName?: string
  readonly createdAt?: string
}

const DEFAULT_TIME = (versionNumber: number): string =>
  new Date(Date.UTC(2026, 2, 1, 2, 0, versionNumber)).toISOString()

function buildVersion(
  deliverableId: string,
  workspaceId: string,
  spec: VersionSpec,
): DeliverableVersion {
  return DeliverableVersionSchema.parse({
    id: versionIdOf(spec.versionNumber),
    deliverableId,
    workspaceId,
    versionNumber: spec.versionNumber,
    note: spec.note,
    content: { kind: 'markdown', markdown: spec.markdown },
    savedBy: {
      id: HANDLER2,
      displayName: spec.savedByName ?? HANDLER2_NAME,
      kind: 'user',
    },
    createdAt: spec.createdAt ?? DEFAULT_TIME(spec.versionNumber),
  })
}

/** 经真实初始化入口写入种子后，为工作区 C 的核查材料安装确定版本集合。 */
function installCVersions(
  specs: readonly VersionSpec[],
  options: { readonly deliverableRevision?: number } = {},
) {
  bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
  const base = readWorkspaceData(C.workspaceId, { storage: window.localStorage }).data!
  const original = base.deliverables.find((item) => item.id === C.deliverableId)!
  const versions = specs.map((spec) =>
    buildVersion(C.deliverableId, C.workspaceId, spec),
  )
  const latest = versions[versions.length - 1]!
  const deliverableRevision = options.deliverableRevision ?? 4
  writeWorkspaceData(
    C.workspaceId,
    {
      ...base,
      deliverables: base.deliverables.map((item) =>
        item.id === C.deliverableId
          ? {
              ...original,
              latestVersionId: latest.id,
              latestVersionNumber: latest.versionNumber,
              revision: deliverableRevision,
            }
          : item,
      ),
      versions,
    },
    { storage: window.localStorage },
  )
  return { versions, latest, deliverableRevision }
}

const THREE_SPECS: readonly VersionSpec[] = [
  {
    versionNumber: 1,
    markdown: '# 第一版旧正文\n\n旧版核查结论，仅供快照查看。',
    note: '初稿',
    savedByName: '李静',
  },
  {
    versionNumber: 2,
    markdown: '# 第二版正文\n\n补充核查情况。',
    note: '补充核查',
  },
  {
    versionNumber: 3,
    markdown: '# 最新正文\n\n最终结论，当前正文。',
    note: '最终稿',
  },
]

function storedCWorkspace() {
  return readWorkspaceData(C.workspaceId, { storage: window.localStorage }).data!
}

function snapshotStorage(storage: Storage): Record<string, string> {
  const result: Record<string, string> = {}
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index)
    if (key !== null) result[key] = storage.getItem(key) ?? ''
  }
  return result
}

interface CapturedDownload {
  blob: Blob | null
  fileName: string
}

function expectedStamp(iso: string): string {
  const at = new Date(iso)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return (
    `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-` +
    `${pad(at.getHours())}${pad(at.getMinutes())}`
  )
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
    return `blob:deliverable-download-${downloads.length}`
  }
  URL.revokeObjectURL = () => undefined
  HTMLAnchorElement.prototype.click = function click() {
    const entry = pending[pending.length - 1]
    if (entry) entry.fileName = this.download
  }
  const restore = (): void => {
    URL.createObjectURL = originalCreate
    URL.revokeObjectURL = originalRevoke
    HTMLAnchorElement.prototype.click = originalClick
  }
  return { downloads, restore }
}

describe('版本列表与只读快照预览（WB-DELIV-04）', () => {
  it('版本列表显示版本号/版本说明/保存人/保存时间；点击历史版本只读快照预览、不写 URL/记忆，刷新回最新正文', async () => {
    installCVersions(THREE_SPECS)
    const { panel } = await (async () => {
      renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
      await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
      return openPanel()
    })()
    const versionsSection = await within(panel).findByTestId('deliverable-versions')
    // 版本列表最新在前
    const rows = within(versionsSection).getAllByTestId(/deliverable-version-row-/)
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'deliverable-version-row-3',
      'deliverable-version-row-2',
      'deliverable-version-row-1',
    ])
    const row1 = within(panel).getByTestId('deliverable-version-row-1')
    expect(row1.textContent).toContain('v1')
    expect(row1.textContent).toContain('初稿')
    expect(row1.textContent).toContain('李静')
    expect(row1.textContent).toContain(formatLocalTime(DEFAULT_TIME(1)))
    const row2 = within(panel).getByTestId('deliverable-version-row-2')
    expect(row2.textContent).toContain('v2')
    expect(row2.textContent).toContain('补充核查')
    expect(row2.textContent).toContain(HANDLER2_NAME)
    expect(row2.textContent).toContain(formatLocalTime(DEFAULT_TIME(2)))
    const row3 = within(panel).getByTestId('deliverable-version-row-3')
    expect(row3.textContent).toContain('最新')
    expect(row3.textContent).toContain('最终稿')
    expect(row3.textContent).toContain(formatLocalTime(DEFAULT_TIME(3)))

    // 当前正文恒等于最新已保存版本
    const preview = await within(panel).findByTestId('deliverable-preview')
    expect(preview.textContent).toContain('最终结论，当前正文')
    expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v3')

    const urlBefore = window.location.pathname + window.location.search
    const historyBefore = window.history.length
    const localBefore = snapshotStorage(window.localStorage)
    const sessionBefore = snapshotStorage(window.sessionStorage)

    // 点击历史版本进入只读快照预览
    fireEvent.click(within(row1).getByTestId('deliverable-version-select-1'))
    const snapshot = await within(panel).findByTestId('deliverable-snapshot-preview')
    expect(snapshot.textContent).toContain('旧版核查结论，仅供快照查看')
    expect(snapshot.textContent).not.toContain('最终结论，当前正文')
    expect(snapshot.textContent).toMatch(/只读快照/)
    expect(within(panel).queryByTestId('deliverable-preview')).toBeNull()
    expect(within(panel).queryByRole('button', { name: '编辑' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '保存版本' })).toBeNull()
    expect(within(panel).queryByRole('button', { name: '重命名' })).toBeNull()
    expect(within(panel).queryByRole('textbox')).toBeNull()
    // 版本预览不写入 URL 与本地记忆/存储
    expect(window.location.pathname + window.location.search).toBe(urlBefore)
    expect(window.history.length).toBe(historyBefore)
    expect(snapshotStorage(window.localStorage)).toEqual(localBefore)
    expect(snapshotStorage(window.sessionStorage)).toEqual(sessionBefore)

    // 返回最新版本后回到正文预览（编辑草稿模式保持）
    fireEvent.click(within(panel).getByRole('button', { name: '返回最新版本' }))
    await waitFor(() => expect(within(panel).queryByTestId('deliverable-snapshot-preview')).toBeNull())
    expect(within(panel).getByTestId('deliverable-preview').textContent).toContain(
      '最终结论，当前正文',
    )

    // 再次打开历史版本快照后模拟刷新：回到最新正文预览
    fireEvent.click(within(panel).getByTestId('deliverable-version-select-1'))
    await within(panel).findByTestId('deliverable-snapshot-preview')
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    window.history.replaceState(null, '', '/')
    renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const reopened = await screen.findByTestId('workbench-deliverables')
    await within(reopened).findByTestId('deliverable-preview')
    expect(within(reopened).queryByTestId('deliverable-snapshot-preview')).toBeNull()
    expect(within(reopened).getByTestId('deliverable-preview').textContent).toContain(
      '最终结论，当前正文',
    )
  }, SLOW_QEMU_TIMEOUT_MS)

  it('恢复旧版本为追加式：复制内容生成新版本并标「恢复自 vN」，不改写任何历史版本', async () => {
    const installed = installCVersions(THREE_SPECS)
    const { requests } = renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-3')
    const row1 = within(panel).getByTestId('deliverable-version-row-1')
    expect(within(row1).getByRole('button', { name: '恢复 v1' })).toBeInTheDocument()
    expect(within(row1).getByRole('button', { name: '删除 v1' })).toBeInTheDocument()
    // 最新版本不提供恢复/删除单个入口
    const row3 = within(panel).getByTestId('deliverable-version-row-3')
    expect(within(row3).queryByRole('button', { name: /恢复/ })).toBeNull()
    expect(within(row3).queryByRole('button', { name: /删除/ })).toBeNull()

    fireEvent.click(within(row1).getByRole('button', { name: '恢复 v1' }))
    const restoreRequest = await waitFor(() => {
      const found = requests.find(
        (item) =>
          item.url.pathname ===
            `/api/workbench/deliverables/${C.deliverableId}/versions/${versionIdOf(1)}/restore` &&
          item.method === 'POST',
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(restoreRequest.body).toEqual({ expectedRevision: installed.deliverableRevision })

    const row4 = await within(panel).findByTestId('deliverable-version-row-4')
    expect(row4.textContent).toContain('v4')
    expect(row4.textContent).toContain('恢复自 v1')
    expect(row4.textContent).toContain(HANDLER2_NAME)
    expect(row4.textContent).toContain('最新')
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v4'),
    )
    // 恢复后当前正文为旧版本内容
    expect(within(panel).getByTestId('deliverable-preview').textContent).toContain(
      '旧版核查结论，仅供快照查看',
    )
    // 历史版本未被改写
    const stored = storedCWorkspace()
    expect(stored.versions).toHaveLength(4)
    for (const original of installed.versions) {
      expect(stored.versions.find((item) => item.id === original.id)).toEqual(original)
    }
    const latestStored = stored.versions.find((item) => item.versionNumber === 4)!
    expect(latestStored).toMatchObject({
      deliverableId: C.deliverableId,
      workspaceId: C.workspaceId,
      versionNumber: 4,
      note: '恢复自 v1',
      content: { kind: 'markdown', markdown: THREE_SPECS[0]!.markdown },
      savedBy: { id: HANDLER2, displayName: HANDLER2_NAME, kind: 'user' },
    })
    expect(stored.deliverables.find((item) => item.id === C.deliverableId)).toMatchObject({
      latestVersionId: latestStored.id,
      latestVersionNumber: 4,
      revision: installed.deliverableRevision + 1,
    })
  }, SLOW_QEMU_TIMEOUT_MS)
  it('恢复前本地状态已变时返回 409：显示可见错误并刷新列表，重试后成功', async () => {
    const installed = installCVersions(THREE_SPECS)
    const { requests } = renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-1')
    // 模拟其他标签页已更新该成果 metadata（revision +1、更新时间变化）
    const base = storedCWorkspace()
    const changedAt = '2026-12-31T00:00:00.000Z'
    writeWorkspaceData(
      C.workspaceId,
      {
        ...base,
        deliverables: base.deliverables.map((item) =>
          item.id === C.deliverableId
            ? { ...item, revision: installed.deliverableRevision + 1, updatedAt: changedAt }
            : item,
        ),
      },
      { storage: window.localStorage },
    )
    fireEvent.click(within(panel).getByRole('button', { name: '恢复 v1' }))
    const alert = await within(panel).findByTestId('deliverable-action-error')
    expect(alert.textContent).toMatch(/已变更|刷新/)
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-view').textContent).toContain(
        formatLocalTime(changedAt),
      ),
    )
    const restoreRequests = () =>
      requests.filter(
        (item) =>
          item.method === 'POST' &&
          item.url.pathname ===
            `/api/workbench/deliverables/${C.deliverableId}/versions/${versionIdOf(1)}/restore`,
      )
    expect(restoreRequests()).toHaveLength(1)
    expect(restoreRequests()[0]!.body).toEqual({ expectedRevision: installed.deliverableRevision })

    // 刷新后携带最新 revision 重试成功
    await waitFor(() =>
      expect(within(panel).getByRole('button', { name: '恢复 v1' })).not.toBeDisabled(),
    )
    fireEvent.click(within(panel).getByRole('button', { name: '恢复 v1' }))
    await within(panel).findByTestId('deliverable-version-row-4')
    expect(restoreRequests()).toHaveLength(2)
    expect(restoreRequests()[1]!.body).toEqual({
      expectedRevision: installed.deliverableRevision + 1,
    })
    expect(storedCWorkspace().versions.find((item) => item.versionNumber === 4)?.note).toBe(
      '恢复自 v1',
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('成果下载（WB-DELIV-05）', () => {
  it('可下载当前正文或任一历史版本：.md 文件名格式正确且内容与版本一致；只读也能下载', async () => {
    installCVersions(THREE_SPECS)
    const capture = captureDownloads()
    try {
      renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
      await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
      const { panel } = await openPanel()
      await within(panel).findByTestId('deliverable-version-row-1')

      // 下载历史版本 v1
      fireEvent.click(
        within(within(panel).getByTestId('deliverable-version-row-1')).getByRole('button', {
          name: '下载 v1',
        }),
      )
      await waitFor(() => expect(capture.downloads).toHaveLength(1))
      expect(capture.downloads[0]!.fileName).toBe(
        `核查材料_v1_${expectedStamp(DEFAULT_TIME(1))}.md`,
      )
      expect(
        await capture.downloads[0]!.blob!.text(),
      ).toBe(THREE_SPECS[0]!.markdown)

      // 下载当前正文（最新版本 v3）
      fireEvent.click(within(panel).getByRole('button', { name: '下载当前版本' }))
      await waitFor(() => expect(capture.downloads).toHaveLength(2))
      expect(capture.downloads[1]!.fileName).toBe(
        `核查材料_v3_${expectedStamp(DEFAULT_TIME(3))}.md`,
      )
      expect(await capture.downloads[1]!.blob!.text()).toBe(THREE_SPECS[2]!.markdown)

      // 只读主管同样可下载当前与历史版本
      cleanup()
      forgetAccessToken()
      setApiFetch(undefined)
      window.history.replaceState(null, '', '/')
      renderDemo({ path: workspacePath(C.workspaceId), actorId: SUPERVISOR })
      await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
      const { panel: readonlyPanel } = await openPanel()
      await within(readonlyPanel).findByTestId('deliverable-version-row-1')
      fireEvent.click(within(readonlyPanel).getByRole('button', { name: '下载 v2' }))
      await waitFor(() => expect(capture.downloads).toHaveLength(3))
      expect(capture.downloads[2]!.fileName).toBe(
        `核查材料_v2_${expectedStamp(DEFAULT_TIME(2))}.md`,
      )
      expect(await capture.downloads[2]!.blob!.text()).toBe(THREE_SPECS[1]!.markdown)
    } finally {
      capture.restore()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('快照预览时顶部按钮按当前预览版本标注并下载该版本；普通预览仍下载最新版', async () => {
    installCVersions(THREE_SPECS)
    const capture = captureDownloads()
    try {
      renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
      await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
      const { panel } = await openPanel()
      await within(panel).findByTestId('deliverable-version-row-1')

      // 普通预览：下载最新版本 v3
      expect(within(panel).getByTestId('deliverable-download-current')).toHaveTextContent(
        '下载当前版本',
      )
      fireEvent.click(within(panel).getByTestId('deliverable-download-current'))
      await waitFor(() => expect(capture.downloads).toHaveLength(1))
      expect(capture.downloads[0]!.fileName).toBe(
        `核查材料_v3_${expectedStamp(DEFAULT_TIME(3))}.md`,
      )
      expect(await capture.downloads[0]!.blob!.text()).toBe(THREE_SPECS[2]!.markdown)

      // 进入历史快照 v1：顶部按钮改为下载当前预览版本 v1
      fireEvent.click(within(panel).getByTestId('deliverable-version-select-1'))
      await within(panel).findByTestId('deliverable-snapshot-preview')
      const snapshotDownload = within(panel).getByTestId('deliverable-download-current')
      expect(snapshotDownload).toHaveTextContent('下载 v1')
      fireEvent.click(snapshotDownload)
      await waitFor(() => expect(capture.downloads).toHaveLength(2))
      expect(capture.downloads[1]!.fileName).toBe(
        `核查材料_v1_${expectedStamp(DEFAULT_TIME(1))}.md`,
      )
      expect(await capture.downloads[1]!.blob!.text()).toBe(THREE_SPECS[0]!.markdown)

      // 返回最新版本后恢复「下载当前版本」并下载 v3
      fireEvent.click(within(panel).getByRole('button', { name: '返回最新版本' }))
      await waitFor(() =>
        expect(within(panel).queryByTestId('deliverable-snapshot-preview')).toBeNull(),
      )
      expect(within(panel).getByTestId('deliverable-download-current')).toHaveTextContent(
        '下载当前版本',
      )
      fireEvent.click(within(panel).getByTestId('deliverable-download-current'))
      await waitFor(() => expect(capture.downloads).toHaveLength(3))
      expect(capture.downloads[2]!.fileName).toBe(
        `核查材料_v3_${expectedStamp(DEFAULT_TIME(3))}.md`,
      )
      expect(await capture.downloads[2]!.blob!.text()).toBe(THREE_SPECS[2]!.markdown)
    } finally {
      capture.restore()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('table 成果下载为 UTF-8 带 BOM 的 .csv：带列头并正确转义逗号/引号/换行', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
    const base = readWorkspaceData(C.workspaceId, { storage: window.localStorage }).data!
    const tableId = 'f1000000-0000-4000-8000-000000000088'
    const tableVersionId = 'f2000000-0000-4000-8000-000000000088'
    const createdAt = new Date(Date.UTC(2026, 2, 7, 3, 5, 0)).toISOString()
    writeWorkspaceData(
      C.workspaceId,
      {
        ...base,
        deliverables: [
          ...base.deliverables,
          {
            id: tableId,
            workspaceId: C.workspaceId,
            title: '核查要点表',
            kind: 'table',
            origin: 'bot',
            latestVersionId: tableVersionId,
            latestVersionNumber: 1,
            createdAt,
            updatedAt: createdAt,
            revision: 1,
          },
        ],
        versions: [
          ...base.versions,
          DeliverableVersionSchema.parse({
            id: tableVersionId,
            deliverableId: tableId,
            workspaceId: C.workspaceId,
            versionNumber: 1,
            note: 'Bot 生成',
            content: {
              kind: 'table',
              template: 'verification_points',
              rows: [
                {
                  id: 'r1',
                  item: '用地审批,手续',
                  finding: '负责人称"已办理"',
                  remark: '第一行\n第二行',
                },
                { id: 'r2', item: '现场核查', finding: '已完成', remark: '' },
              ],
            },
            savedBy: { id: HANDLER2, displayName: '线索核查辅助', kind: 'bot' },
            createdAt,
          }),
        ],
      },
      { storage: window.localStorage },
    )
    writeDeliverablePanelState(HANDLER2, C.workspaceId, {
      isOpen: true,
      selectedDeliverableId: tableId,
    })
    const capture = captureDownloads()
    try {
      renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
      await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
      const panel = await screen.findByTestId('workbench-deliverables')
      await waitFor(() =>
        expect(within(panel).getByTestId('deliverable-title').textContent).toBe('核查要点表'),
      )
      await within(panel).findByTestId('deliverable-version-row-1')
      fireEvent.click(within(panel).getByRole('button', { name: '下载 v1' }))
      await waitFor(() => expect(capture.downloads).toHaveLength(1))
      expect(capture.downloads[0]!.fileName).toBe(
        `核查要点表_v1_${expectedStamp(createdAt)}.csv`,
      )
      expect(capture.downloads[0]!.fileName.endsWith('.csv')).toBe(true)
      const bytes = new Uint8Array(await capture.downloads[0]!.blob!.arrayBuffer())
      expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
      const csv = new TextDecoder().decode(bytes.slice(3))
      expect(csv.split('\r\n')[0]).toBe('序号,核查事项,核查情况,备注')
      expect(csv).toContain('1,"用地审批,手续","负责人称""已办理""","第一行\n第二行"')
      expect(csv).toContain('2,现场核查,已完成,')
    } finally {
      capture.restore()
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('删除历史版本与删除空成果（WB-DELIV-04）', () => {
  it('非最新历史版本可二次确认删除、最新不可删；删除后版本号不复用；冲突时弹窗保留并显示错误', async () => {
    const installed = installCVersions(THREE_SPECS)
    const { requests } = renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-3')
    const row3 = within(panel).getByTestId('deliverable-version-row-3')
    expect(within(row3).queryByRole('button', { name: /删除/ })).toBeNull()

    // 打开删除确认：取消不发送请求
    fireEvent.click(
      within(within(panel).getByTestId('deliverable-version-row-2')).getByRole('button', {
        name: '删除 v2',
      }),
    )
    const dialog = await screen.findByRole('dialog', { name: '删除历史版本' })
    expect(dialog.textContent).toContain('v2')
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '删除历史版本' })).toBeNull(),
    )
    expect(
      requests.some(
        (item) =>
          item.method === 'DELETE' &&
          item.url.pathname.includes(`/deliverables/${C.deliverableId}/versions/`),
      ),
    ).toBe(false)

    // 冲突场景：弹窗打开期间其他标签更新了 revision → 409 保留弹窗并显示错误，刷新后重试成功
    fireEvent.click(
      within(within(panel).getByTestId('deliverable-version-row-2')).getByRole('button', {
        name: '删除 v2',
      }),
    )
    const conflictDialog = await screen.findByRole('dialog', { name: '删除历史版本' })
    const base = storedCWorkspace()
    writeWorkspaceData(
      C.workspaceId,
      {
        ...base,
        deliverables: base.deliverables.map((item) =>
          item.id === C.deliverableId
            ? { ...item, revision: installed.deliverableRevision + 1 }
            : item,
        ),
      },
      { storage: window.localStorage },
    )
    fireEvent.click(within(conflictDialog).getByRole('button', { name: '确认删除' }))
    await within(conflictDialog).findByRole('alert')
    expect(within(conflictDialog).getByRole('alert').textContent).toMatch(/已变更|刷新/)
    expect(screen.getByRole('dialog', { name: '删除历史版本' })).toBeInTheDocument()
    expect(within(panel).getByTestId('deliverable-version-row-2')).toBeInTheDocument()

    // 弹窗刷新到最新 revision 后再次确认成功
    await waitFor(() =>
      expect(within(screen.getByRole('dialog', { name: '删除历史版本' })).getByRole('button', {
        name: '确认删除',
      })).toBeEnabled(),
    )
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '删除历史版本' })).getByRole('button', {
        name: '确认删除',
      }),
    )
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '删除历史版本' })).toBeNull(),
    )
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-version-row-2')).toBeNull(),
    )
    const deleteRequests = requests.filter(
      (item) =>
        item.method === 'DELETE' &&
        item.url.pathname ===
          `/api/workbench/deliverables/${C.deliverableId}/versions/${versionIdOf(2)}`,
    )
    expect(deleteRequests).toHaveLength(2)
    expect(deleteRequests[0]!.body).toEqual({
      expectedRevision: installed.deliverableRevision,
    })
    expect(deleteRequests[1]!.body).toEqual({
      expectedRevision: installed.deliverableRevision + 1,
    })
    // 最新版本仍为 v3，历史未被改写
    expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v3')
    const afterDelete = storedCWorkspace()
    expect(afterDelete.versions.map((item) => item.versionNumber)).toEqual([1, 3])
    expect(afterDelete.deliverables.find((item) => item.id === C.deliverableId)).toMatchObject({
      latestVersionId: installed.latest.id,
      latestVersionNumber: 3,
      revision: installed.deliverableRevision + 2,
    })
    expect(afterDelete.versions.find((item) => item.versionNumber === 1)).toEqual(
      installed.versions[0],
    )

    // 删除 v1 后再次保存：新版本号取历史最大值 3 + 1 = 4，不复用被删的编号
    fireEvent.click(
      within(within(panel).getByTestId('deliverable-version-row-1')).getByRole('button', {
        name: '删除 v1',
      }),
    )
    const dialog2 = await screen.findByRole('dialog', { name: '删除历史版本' })
    fireEvent.click(within(dialog2).getByRole('button', { name: '确认删除' }))
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-version-row-1')).toBeNull(),
    )
    await waitFor(() =>
      expect(
        storedCWorkspace().deliverables.find((item) => item.id === C.deliverableId)
          ?.revision,
      ).toBe(installed.deliverableRevision + 3),
    )

    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    const textarea = within(panel).getByLabelText('Markdown 正文')
    fireEvent.change(textarea, {
      target: { value: '# 最新正文\n\n删除旧版本后再次保存。' },
    })
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    await within(panel).findByTestId('deliverable-version-row-4')
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v4'),
    )
    const finalStored = storedCWorkspace()
    expect(finalStored.versions.map((item) => item.versionNumber)).toEqual([3, 4])
    expect(finalStored.versions.find((item) => item.versionNumber === 4)?.content).toEqual({
      kind: 'markdown',
      markdown: '# 最新正文\n\n删除旧版本后再次保存。',
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it('仅手动新建且从未保存的空白成果可整份删除（二次确认并清草稿）；已有版本/只读不提供删除入口', async () => {
    const { requests } = renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-preview')
    // 种子成果已有版本：不提供删除整份成果入口
    expect(within(panel).queryByRole('button', { name: '删除成果' })).toBeNull()
    expect(within(panel).queryByTestId('deliverable-delete-button')).toBeNull()

    // 新建手动空白成果 → 写入草稿 → 整份删除
    fireEvent.click(within(panel).getByRole('button', { name: '新建成果' }))
    const newDialog = await screen.findByRole('dialog', { name: '新建成果' })
    fireEvent.change(within(newDialog).getByLabelText('标题'), {
      target: { value: '临时空白记录' },
    })
    fireEvent.click(within(newDialog).getByRole('button', { name: '创建' }))
    const livePanel = screen.getByTestId('workbench-deliverables')
    await waitFor(() =>
      expect(within(livePanel).getByTestId('deliverable-title').textContent).toBe('临时空白记录'),
    )
    const textarea = await within(livePanel).findByLabelText('Markdown 正文')
    fireEvent.change(textarea, { target: { value: '尚未保存的草稿' } })
    const newId = readDeliverablePanelState(HANDLER2, C.workspaceId)?.selectedDeliverableId
    expect(newId).toBeTruthy()
    expect(newId).not.toBe(C.deliverableId)
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, newId!)).not.toBeNull()

    const deleteButton = await within(livePanel).findByRole('button', { name: '删除成果' })
    fireEvent.click(deleteButton)
    const confirm = await screen.findByRole('dialog', { name: '删除成果' })
    fireEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '删除成果' })).toBeNull(),
    )
    expect(
      storedCWorkspace().deliverables.some((item) => item.id === newId),
    ).toBe(true)

    fireEvent.click(within(livePanel).getByRole('button', { name: '删除成果' }))
    const confirm2 = await screen.findByRole('dialog', { name: '删除成果' })
    fireEvent.click(within(confirm2).getByRole('button', { name: '确认删除' }))
    const deleteRequest = await waitFor(() => {
      const found = requests.find(
        (item) =>
          item.method === 'DELETE' &&
          item.url.pathname === `/api/workbench/deliverables/${newId}`,
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(deleteRequest.body).toEqual({ expectedRevision: 1 })
    await waitFor(() =>
      expect(within(livePanel).getByTestId('deliverable-title').textContent).toBe('核查材料'),
    )
    const deletedFeedback = await within(livePanel).findByTestId(
      'deliverable-deleted-feedback',
    )
    expect(deletedFeedback).toHaveAttribute('role', 'status')
    expect(deletedFeedback).toHaveTextContent('已删除成果')
    expect(screen.queryByRole('dialog', { name: '删除成果' })).toBeNull()
    await waitFor(() =>
      expect(within(livePanel).getByTestId('deliverable-switcher-trigger')).toHaveFocus(),
    )
    expect(readDeliverableDraft(HANDLER2, C.workspaceId, newId!)).toBeNull()
    expect(storedCWorkspace().deliverables.map((item) => item.id)).toEqual([C.deliverableId])

    // 新建另一份手动成果并保存 v1：新操作清除旧反馈，已保存过版本后不再提供整份删除入口
    fireEvent.click(within(livePanel).getByRole('button', { name: '新建成果' }))
    expect(within(livePanel).queryByTestId('deliverable-deleted-feedback')).toBeNull()
    const newDialog2 = await screen.findByRole('dialog', { name: '新建成果' })
    fireEvent.change(within(newDialog2).getByLabelText('标题'), {
      target: { value: '保存后不可整份删除' },
    })
    fireEvent.click(within(newDialog2).getByRole('button', { name: '创建' }))
    const savablePanel = screen.getByTestId('workbench-deliverables')
    await waitFor(() =>
      expect(within(savablePanel).getByTestId('deliverable-title').textContent).toBe(
        '保存后不可整份删除',
      ),
    )
    const textarea2 = await within(savablePanel).findByLabelText('Markdown 正文')
    fireEvent.change(textarea2, { target: { value: '# 首版\n\n已保存内容' } })
    fireEvent.click(within(savablePanel).getByRole('button', { name: '保存版本' }))
    await waitFor(() =>
      expect(within(savablePanel).getByTestId('deliverable-version').textContent).toContain('v1'),
    )
    expect(within(savablePanel).queryByRole('button', { name: '删除成果' })).toBeNull()
    expect(within(savablePanel).queryByTestId('deliverable-delete-button')).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只读场景（非承办主管与已结案）显示版本列表与下载，但不渲染恢复/删除等写入口', async () => {
    installCVersions(THREE_SPECS)
    const capture = captureDownloads()
    try {
      renderDemo({ path: workspacePath(C.workspaceId), actorId: SUPERVISOR })
      await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
      const { panel } = await openPanel()
      await within(panel).findByTestId('deliverable-version-row-1')
      for (const name of ['恢复 v1', '删除 v1', '删除成果', '编辑', '保存版本', '重命名', '新建成果']) {
        expect(within(panel).queryByRole('button', { name })).toBeNull()
      }
      expect(within(panel).queryByRole('button', { name: /恢复 v/ })).toBeNull()
      expect(within(panel).queryByRole('button', { name: /删除 v/ })).toBeNull()
      // 只读仍可预览历史快照与下载
      fireEvent.click(within(panel).getByTestId('deliverable-version-select-1'))
      const snapshot = await within(panel).findByTestId('deliverable-snapshot-preview')
      expect(snapshot.textContent).toContain('旧版核查结论，仅供快照查看')
      expect(within(panel).queryByRole('button', { name: '返回最新版本' })).toBeInTheDocument()
      const snapshotDownload = within(panel).getByTestId('deliverable-download-current')
      expect(snapshotDownload).toHaveTextContent('下载 v1')
      fireEvent.click(snapshotDownload)
      await waitFor(() => expect(capture.downloads).toHaveLength(1))
      expect(capture.downloads[0]!.fileName).toBe(
        `核查材料_v1_${expectedStamp(DEFAULT_TIME(1))}.md`,
      )
      expect(await capture.downloads[0]!.blob!.text()).toBe(THREE_SPECS[0]!.markdown)

      // 已结案工作区 F2：承办人只读，仅版本列表与下载
      cleanup()
      forgetAccessToken()
      setApiFetch(undefined)
      window.history.replaceState(null, '', '/')
      renderDemo({ path: workspacePath(F2.workspaceId), actorId: HANDLER1 })
      await waitForWorkspace('XS-2026-0007', '荔湾区东漖街道地块闲置核查线索')
      const { panel: f2Panel } = await openPanel()
      await within(f2Panel).findByTestId('deliverable-version-row-1')
      expect(within(f2Panel).queryByRole('button', { name: /恢复 v/ })).toBeNull()
      expect(within(f2Panel).queryByRole('button', { name: /删除 v/ })).toBeNull()
      expect(within(f2Panel).queryByRole('button', { name: '删除成果' })).toBeNull()
      expect(within(f2Panel).getByRole('button', { name: '下载 v1' })).toBeInTheDocument()
      expect(
        within(f2Panel).getByTestId(`deliverable-version-row-1`).textContent,
      ).toContain(formatLocalTime('2026-02-12T02:00:00.000Z'))
    } finally {
      capture.restore()
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('50 版上限（WB-DELIV-04）', () => {
  it('达到 50 版时保存/恢复阻止并提示导出或删除旧版本；删除历史版本后保留数下降可恢复，新版本号取历史最大 + 1', async () => {
    const specs: VersionSpec[] = Array.from({ length: DELIVERABLE_VERSION_LIMIT }, (_, index) => ({
      versionNumber: index + 1,
      markdown: `# 第 ${index + 1} 版正文`,
      note: `第 ${index + 1} 版`,
    }))
    const installed = installCVersions(specs, { deliverableRevision: 5 })
    const { requests } = renderDemo({ path: workspacePath(C.workspaceId), actorId: HANDLER2 })
    await waitForWorkspace('XS-2026-0003', '白云区太和镇疑似非法开采砂石线索')
    const { panel } = await openPanel()
    await within(panel).findByTestId('deliverable-version-row-50')

    // 达到上限：可见提示 + 恢复按钮禁用并关联原因
    expect(within(panel).getByTestId('deliverable-limit-reason').textContent).toContain(
      '请先导出或删除旧版本',
    )
    const restoreV1 = within(panel).getByRole('button', { name: '恢复 v1' })
    expect(restoreV1).toBeDisabled()
    expect(restoreV1.getAttribute('aria-describedby')).toBeTruthy()
    expect(
      document.getElementById(restoreV1.getAttribute('aria-describedby')!)?.textContent,
    ).toContain('请先导出或删除旧版本')

    // 编辑态保存按钮同样禁用并显示上限原因
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    expect(within(panel).getByLabelText(/版本说明/)).toHaveAttribute('maxlength', '100')
    const saveButton = within(panel).getByRole('button', { name: '保存版本' })
    expect(saveButton).toBeDisabled()
    expect(
      document.getElementById(saveButton.getAttribute('aria-describedby')!)?.textContent,
    ).toContain('请先导出或删除旧版本')
    fireEvent.change(within(panel).getByLabelText('Markdown 正文'), {
      target: { value: '# 超限后尝试保存' },
    })
    expect(within(panel).getByRole('button', { name: '保存版本' })).toBeDisabled()

    // 删除一个非最新历史版本 → 保留数下降至 49，上限提示消失，恢复按钮恢复可用
    fireEvent.click(within(panel).getByRole('button', { name: '删除 v1' }))
    const dialog = await screen.findByRole('dialog', { name: '删除历史版本' })
    fireEvent.click(within(dialog).getByRole('button', { name: '确认删除' }))
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-version-row-1')).toBeNull(),
    )
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-limit-reason')).toBeNull(),
    )
    const restoreV2 = within(panel).getByRole('button', { name: '恢复 v2' })
    await waitFor(() => expect(restoreV2).not.toBeDisabled())

    // 当前编辑态存在未保存草稿：恢复先二次确认（M10），确认后成功恢复；新版本号 = 历史最大值 50 + 1 = 51
    fireEvent.click(restoreV2)
    const restoreConfirm = await screen.findByRole('dialog', { name: '恢复版本确认' })
    fireEvent.click(within(restoreConfirm).getByRole('button', { name: '确认恢复为 v2' }))
    const restoreRequest = await waitFor(() => {
      const found = requests.find(
        (item) =>
          item.method === 'POST' &&
          item.url.pathname ===
            `/api/workbench/deliverables/${C.deliverableId}/versions/${versionIdOf(2)}/restore`,
      )
      expect(found).toBeDefined()
      return found!
    })
    expect(restoreRequest.body).toEqual({ expectedRevision: installed.deliverableRevision + 1 })
    const row51 = await within(panel).findByTestId('deliverable-version-row-51')
    expect(row51.textContent).toContain('v51')
    expect(row51.textContent).toContain('恢复自 v2')
    expect(row51.textContent).toContain('最新')
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v51'),
    )
    const stored = storedCWorkspace()
    expect(stored.versions).toHaveLength(DELIVERABLE_VERSION_LIMIT)
    expect(stored.versions.map((item) => item.versionNumber)).toEqual([
      2,
      3,
      ...Array.from({ length: 47 }, (_, index) => index + 4),
      51,
    ])
    expect(stored.versions.find((item) => item.versionNumber === 51)).toMatchObject({
      note: '恢复自 v2',
      content: { kind: 'markdown', markdown: '# 第 2 版正文' },
    })
    // 再次回到 50 版：上限提示重新出现
    await within(panel).findByTestId('deliverable-limit-reason')
  }, SLOW_QEMU_TIMEOUT_MS)
})
