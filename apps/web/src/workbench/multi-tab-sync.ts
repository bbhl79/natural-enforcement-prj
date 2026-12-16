// 工作台多标签同步基础（#215 / SPEC §5、WB-STORE-08）：
// - 只接受 ne:workbench-demo: 前缀的 localStorage storage 事件（actor/backup/认证键均忽略）；
// - 按变更键解析出 meta / records / workspace:<id> / user:<id>:prefs|drafts|unread；
// - 按信封 revision 比对，忽略相同或回退的过期事件；
// - 输出精准的 RTK Query 标签失效集合（不全局 resetApiState）；
// - 首版不新增跨标签登出监听：本页令牌确认有效后他页登出的滞后窗口作为接受边界。
import {
  DEMO_NAMESPACE_PREFIX,
  DEMO_STORAGE_KEYS,
  DEMO_STORAGE_PREFIX,
} from './storage.js'

export type WorkbenchStorageKeyDescriptor =
  | { readonly kind: 'meta'; readonly key: string }
  | { readonly kind: 'records'; readonly key: string }
  | { readonly kind: 'workspace'; readonly key: string; readonly workspaceId: string }
  | { readonly kind: 'user-prefs'; readonly key: string; readonly userId: string }
  | { readonly kind: 'user-drafts'; readonly key: string; readonly userId: string }
  | { readonly kind: 'user-unread'; readonly key: string; readonly userId: string }
  | { readonly kind: 'unknown'; readonly key: string }

export interface WorkbenchStorageChange {
  readonly key: string
  readonly descriptor: WorkbenchStorageKeyDescriptor
  readonly oldRevision: number | null
  readonly newRevision: number | null
  readonly removed: boolean
}

export type WorkbenchInvalidationTag =
  | { type: 'WorkbenchActor' }
  | { type: 'WorkbenchRecords'; id?: string }

export interface WorkbenchStorageEventLike {
  readonly key: string | null | undefined
  readonly oldValue?: string | null
  readonly newValue?: string | null
  readonly storageArea?: Storage | null
}

const WORKSPACE_KEY_PREFIX = `${DEMO_STORAGE_PREFIX}workspace:`
const USER_KEY_RE = /^ne:workbench-demo:v1:user:([^:]+):(prefs|drafts|unread)$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseWorkbenchStorageKey(key: string): WorkbenchStorageKeyDescriptor | null {
  if (!key.startsWith(DEMO_NAMESPACE_PREFIX)) return null
  if (key === DEMO_STORAGE_KEYS.meta) return { kind: 'meta', key }
  if (key === DEMO_STORAGE_KEYS.records) return { kind: 'records', key }
  if (key.startsWith(WORKSPACE_KEY_PREFIX)) {
    const workspaceId = key.slice(WORKSPACE_KEY_PREFIX.length)
    if (workspaceId.length > 0 && !workspaceId.includes(':')) {
      return { kind: 'workspace', key, workspaceId }
    }
  }
  const userMatch = USER_KEY_RE.exec(key)
  if (userMatch) {
    const userId = userMatch[1]!
    const field = userMatch[2]
    if (field === 'prefs') return { kind: 'user-prefs', key, userId }
    if (field === 'drafts') return { kind: 'user-drafts', key, userId }
    if (field === 'unread') return { kind: 'user-unread', key, userId }
  }
  return { kind: 'unknown', key }
}

export function parseWorkbenchEnvelopeRevision(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!isRecord(parsed)) return null
  const schemaVersion = parsed['schemaVersion']
  const revision = parsed['revision']
  if (
    typeof schemaVersion !== 'number' ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < 0 ||
    typeof revision !== 'number' ||
    !Number.isInteger(revision) ||
    revision <= 0
  ) {
    return null
  }
  return revision
}

function isForeignStorageArea(storageArea: Storage | null | undefined): boolean {
  if (storageArea === null || storageArea === undefined) return false
  if (typeof window === 'undefined') return false
  try {
    return storageArea !== window.localStorage
  } catch {
    return false
  }
}

export function classifyWorkbenchStorageEvent(
  event: WorkbenchStorageEventLike,
): WorkbenchStorageChange | null {
  const key = event.key
  if (typeof key !== 'string' || !key.startsWith(DEMO_NAMESPACE_PREFIX)) return null
  if (isForeignStorageArea(event.storageArea)) return null
  const descriptor = parseWorkbenchStorageKey(key)
  if (descriptor === null) return null
  const oldValue = event.oldValue ?? null
  const newValue = event.newValue ?? null
  const oldRevision = parseWorkbenchEnvelopeRevision(oldValue)
  const newRevision = parseWorkbenchEnvelopeRevision(newValue)

  if (newValue === null) {
    if (oldValue === null) return null
    return { key, descriptor, oldRevision, newRevision: null, removed: true }
  }
  if (oldValue === null) {
    return { key, descriptor, oldRevision: null, newRevision, removed: false }
  }
  if (oldRevision !== null && newRevision !== null && newRevision <= oldRevision) {
    return null
  }
  if (oldRevision === null && newRevision === null && oldValue === newValue) {
    return null
  }
  return { key, descriptor, oldRevision, newRevision, removed: false }
}

export function workbenchTagsForStorageChange(
  change: WorkbenchStorageChange,
): WorkbenchInvalidationTag[] {
  switch (change.descriptor.kind) {
    case 'meta':
      return [{ type: 'WorkbenchRecords' }]
    case 'records':
      return [{ type: 'WorkbenchRecords', id: 'records' }]
    case 'workspace':
      return [{ type: 'WorkbenchRecords', id: `workspace:${change.descriptor.workspaceId}` }]
    case 'user-prefs':
    case 'user-drafts':
    case 'user-unread':
    case 'unknown':
      return []
  }
}

export type WorkbenchStorageChangeListener = (change: WorkbenchStorageChange) => void

const storageChangeListeners = new Set<WorkbenchStorageChangeListener>()

export function subscribeWorkbenchStorageChanges(
  listener: WorkbenchStorageChangeListener,
): () => void {
  storageChangeListeners.add(listener)
  return () => {
    storageChangeListeners.delete(listener)
  }
}

export function publishWorkbenchStorageChange(change: WorkbenchStorageChange): void {
  for (const listener of [...storageChangeListeners]) {
    try {
      listener(change)
    } catch {
      // 某一个订阅方异常不影响其他订阅方与缓存失效。
    }
  }
}
