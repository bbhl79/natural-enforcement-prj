// 多标签同步集成测试共用助手（#215）：真实 BusinessApp + demo fetch + localStorage，
// 通过直接改写 localStorage + 手动派发 storage 事件模拟“另一个标签页”。
import { act, cleanup, fireEvent, render, screen, waitFor as rtlWaitFor } from '@testing-library/react'
import { expect, vi } from 'vitest'
import { DeliverableVersionSchema, type DeliverableVersion } from '@ne/contracts'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { DEMO_ACTOR_KEY, DEMO_STORAGE_KEYS, workspaceStorageKey } from '../src/workbench/storage.js'
import {
  readWorkspaceData,
  writeWorkspaceData,
  type WorkspaceData,
} from '../src/workbench/workspace-store.js'
import {
  readRecordsStore,
  writeRecordsStore,
  type WorkbenchRecordsData,
} from '../src/workbench/records-store.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_SEED_ACTORS,
} from '../src/workbench/seeds.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

export const waitFor = <T,>(
  callback: () => T | Promise<T>,
  options?: Parameters<typeof rtlWaitFor>[1],
): Promise<T> => rtlWaitFor<T>(callback, { timeout: SLOW_QEMU_TIMEOUT_MS, ...options })

export const OTHER_TAB_NOW = '2026-12-20T00:00:00.000Z'

let versionSequence = 0

export function resetMultiTabTestState(): void {
  versionSequence = 0
}

function nextVersionId(): string {
  versionSequence += 1
  return `f9000000-0000-4000-8000-${String(versionSequence).padStart(12, '0')}`
}

export function cleanupMultiTabTest(): void {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  document.title = SYSTEM_NAME
  resetMultiTabTestState()
  vi.restoreAllMocks()
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

export interface RecordedRequest {
  readonly url: URL
  readonly method: string
  readonly body: unknown
  readonly status: number
}

export interface RenderDemoOptions {
  readonly path: string
  readonly actorId?: string
}

export function renderMultitabDemo(options: RenderDemoOptions) {
  if (options.actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, options.actorId)
  rememberAccessToken('multitab-sync-token')
  window.history.replaceState(null, '', options.path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'multitab-officer',
        displayName: '多标签测试用户',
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
    const response = await baseDemo(input, init)
    requests.push({ url, method, body, status: response.status })
    return response
  }
  const store = createAppStore()
  const view = render(
    <WebProviders store={store}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
  return { ...view, requests, store }
}

export function requestsTo(
  requests: readonly RecordedRequest[],
  pathname: string,
  method?: string,
) {
  return requests.filter(
    (item) =>
      item.url.pathname === pathname &&
      (method === undefined || item.method === method.toUpperCase()),
  )
}

export async function waitForWorkspace(recordNo: string, title: string): Promise<HTMLElement> {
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

export async function openPanel(): Promise<{ panel: HTMLElement; toggle: HTMLElement }> {
  const toggle = await screen.findByTestId('workbench-deliverables-toggle')
  fireEvent.click(toggle)
  const panel = await screen.findByTestId('workbench-deliverables')
  return { panel, toggle }
}

export async function flushAsync(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0)
    })
  })
}

export function dispatchStorageEvent(
  key: string,
  oldValue: string | null,
  newValue: string | null,
): void {
  window.dispatchEvent(
    new StorageEvent('storage', {
      key,
      oldValue,
      newValue,
      storageArea: window.localStorage,
    }),
  )
}

export interface StorageMutation {
  readonly key: string
  readonly oldValue: string | null
  readonly newValue: string | null
}

export function mutateWorkspaceStorage(
  workspaceId: string,
  updater: (data: WorkspaceData) => WorkspaceData,
): StorageMutation {
  const key = workspaceStorageKey(workspaceId)
  const oldValue = window.localStorage.getItem(key)
  const read = readWorkspaceData(workspaceId, { storage: window.localStorage })
  if (read.status !== 'ok' || read.data === null) {
    throw new Error(`workspace ${workspaceId} is not readable`)
  }
  writeWorkspaceData(workspaceId, updater(read.data), {
    storage: window.localStorage,
    now: OTHER_TAB_NOW,
  })
  return { key, oldValue, newValue: window.localStorage.getItem(key) }
}

export function mutateRecordsStorage(
  updater: (data: WorkbenchRecordsData) => WorkbenchRecordsData,
): StorageMutation {
  const key = DEMO_STORAGE_KEYS.records
  const oldValue = window.localStorage.getItem(key)
  const read = readRecordsStore({ storage: window.localStorage })
  writeRecordsStore(updater(read.data), {
    storage: window.localStorage,
    now: OTHER_TAB_NOW,
  })
  return { key, oldValue, newValue: window.localStorage.getItem(key) }
}

export function otherTabSaveVersion(input: {
  readonly workspaceId: string
  readonly deliverableId: string
  readonly markdown: string
  readonly note?: string | null
  readonly savedByName?: string
}): StorageMutation & { readonly version: DeliverableVersion } {
  let saved: DeliverableVersion | null = null
  const mutation = mutateWorkspaceStorage(input.workspaceId, (data) => {
    const deliverable = data.deliverables.find((item) => item.id === input.deliverableId)
    if (!deliverable) throw new Error(`deliverable ${input.deliverableId} not found`)
    const ownVersions = data.versions.filter((item) => item.deliverableId === deliverable.id)
    const max = ownVersions.reduce(
      (acc, item) => Math.max(acc, item.versionNumber),
      deliverable.latestVersionNumber,
    )
    const version = DeliverableVersionSchema.parse({
      id: nextVersionId(),
      deliverableId: deliverable.id,
      workspaceId: input.workspaceId,
      versionNumber: max + 1,
      note: input.note ?? null,
      content: { kind: 'markdown', markdown: input.markdown },
      savedBy: {
        id: WORKBENCH_ACTOR_IDS.handler2,
        displayName: input.savedByName ?? WORKBENCH_SEED_ACTORS.handler2.displayName,
        kind: 'user',
      },
      createdAt: OTHER_TAB_NOW,
    })
    saved = version
    const updatedDeliverable = {
      ...deliverable,
      latestVersionId: version.id,
      latestVersionNumber: version.versionNumber,
      revision: deliverable.revision + 1,
      updatedAt: OTHER_TAB_NOW,
    }
    return {
      ...data,
      workspace: {
        ...data.workspace,
        revision: data.workspace.revision + 1,
        updatedAt: OTHER_TAB_NOW,
      },
      deliverables: data.deliverables.map((item) =>
        item.id === updatedDeliverable.id ? updatedDeliverable : item,
      ),
      versions: [...data.versions, version],
    }
  })
  if (saved === null) throw new Error('version not saved')
  return { ...mutation, version: saved }
}

export function otherTabDeleteVersion(input: {
  readonly workspaceId: string
  readonly deliverableId: string
  readonly versionId: string
}): StorageMutation {
  return mutateWorkspaceStorage(input.workspaceId, (data) => {
    const deliverable = data.deliverables.find((item) => item.id === input.deliverableId)
    if (!deliverable) throw new Error(`deliverable ${input.deliverableId} not found`)
    return {
      ...data,
      workspace: {
        ...data.workspace,
        revision: data.workspace.revision + 1,
        updatedAt: OTHER_TAB_NOW,
      },
      deliverables: data.deliverables.map((item) =>
        item.id === deliverable.id
          ? {
              ...item,
              revision: item.revision + 1,
              updatedAt: OTHER_TAB_NOW,
            }
          : item,
      ),
      versions: data.versions.filter(
        (version) =>
          !(version.id === input.versionId && version.deliverableId === input.deliverableId),
      ),
    }
  })
}

export function otherTabCloseClue(workspaceId: string): StorageMutation {
  return mutateRecordsStorage((data) => ({
    ...data,
    clues: data.clues.map((clue) =>
      clue.workspaceId === workspaceId
        ? {
            ...clue,
            status: 'closed',
            closeReason: { kind: 'invalid', note: null },
            closeDisposition: { kind: 'archived', detail: null },
            closedAt: OTHER_TAB_NOW,
            closedBy: WORKBENCH_ACTOR_IDS.supervisor,
            revision: clue.revision + 1,
            updatedAt: OTHER_TAB_NOW,
          }
        : clue,
    ),
  }))
}

export function otherTabReassignClue(workspaceId: string, assigneeId: string): StorageMutation {
  return mutateRecordsStorage((data) => ({
    ...data,
    clues: data.clues.map((clue) =>
      clue.workspaceId === workspaceId
        ? { ...clue, assigneeId, revision: clue.revision + 1, updatedAt: OTHER_TAB_NOW }
        : clue,
    ),
    cases: data.cases.map((caseRecord) =>
      caseRecord.workspaceId === workspaceId
        ? { ...caseRecord, assigneeId, revision: caseRecord.revision + 1, updatedAt: OTHER_TAB_NOW }
        : caseRecord,
    ),
  }))
}

export interface InstalledVersionSpec {
  readonly versionNumber: number
  readonly markdown: string
  readonly note?: string | null
}

export function versionIdOf(versionNumber: number): string {
  return `f5000000-0000-4000-8000-${String(versionNumber).padStart(12, '0')}`
}

export function installWorkspaceVersions(
  workspaceId: string,
  deliverableId: string,
  specs: readonly InstalledVersionSpec[],
  options: { readonly deliverableRevision?: number } = {},
) {
  bootstrapWorkbenchDemoStorage({ storage: window.localStorage })
  const versions: DeliverableVersion[] = specs.map((spec) =>
    DeliverableVersionSchema.parse({
      id: versionIdOf(spec.versionNumber),
      deliverableId,
      workspaceId,
      versionNumber: spec.versionNumber,
      note: spec.note ?? null,
      content: { kind: 'markdown', markdown: spec.markdown },
      savedBy: {
        id: WORKBENCH_ACTOR_IDS.handler2,
        displayName: WORKBENCH_SEED_ACTORS.handler2.displayName,
        kind: 'user',
      },
      createdAt: new Date(Date.UTC(2026, 2, 1, 2, 0, spec.versionNumber)).toISOString(),
    }),
  )
  const latest = versions[versions.length - 1]!
  const deliverableRevision = options.deliverableRevision ?? 4
  mutateWorkspaceStorage(workspaceId, (data) => {
    const deliverable = data.deliverables.find((item) => item.id === deliverableId)
    if (!deliverable) throw new Error(`deliverable ${deliverableId} not found`)
    return {
      ...data,
      deliverables: data.deliverables.map((item) =>
        item.id === deliverableId
          ? {
              ...item,
              latestVersionId: latest.id,
              latestVersionNumber: latest.versionNumber,
              revision: deliverableRevision,
            }
          : item,
      ),
      versions,
    }
  })
  return { versions, latest, deliverableRevision }
}
