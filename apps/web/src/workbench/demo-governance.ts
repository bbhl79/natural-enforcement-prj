// 演示存储治理（#213 / SPEC §5）：
// - 产品「重置演示数据」：仅删除 ne:workbench-demo: 命名空间下的全部键（localStorage +
//   sessionStorage 演示键），随后重新注入种子；不删备份（ne:workbench-demo-backup:*）、
//   演示身份键 ne:workbench-demo-actor、业务回跳键 ne:auth:return-to:business 或任何认证键；
// - 产品「清除我的草稿与界面偏好」：仅清除当前演示 userId 的 prefs/drafts/unread 与
//   sessionStorage 滚动位置，不影响已保存消息/成果版本/其他用户/认证键，清除后下次进入对话定位到底部；
// - 存储健康诊断：供产品提示「演示数据已损坏/缺失，可重置演示数据」，覆盖键级解析失败、
//   未知 schemaVersion、meta/records/工作区键缺失或损坏，单条记录损坏不升级为整体重置。
import { z } from 'zod'
import {
  DEMO_NAMESPACE_PREFIX,
  DEMO_STORAGE_KEYS,
  DEMO_STORAGE_PREFIX,
  DemoMetaSchema,
  listStorageKeys,
  readDemoEnvelope,
  readRawValue,
  removeRawValue,
  resolveLocalStorage,
  resolveSessionStorage,
  scrollStorageKey,
  userDraftsStorageKey,
  userPrefsStorageKey,
  userUnreadStorageKey,
  workspaceStorageKey,
  type DemoReadOptions,
} from './storage.js'
import { seedWorkbenchDemoStorage } from './bootstrap.js'
import { readRecordsStore } from './records-store.js'
import { readWorkspaceData } from './workspace-store.js'
import { WORKBENCH_SEED_WORKSPACES } from './seeds.js'

export const DEMO_DATA_CHANGED_EVENT = 'workbench-demo-data-changed'
export const DEMO_PERSONAL_DATA_CLEARED_EVENT = 'workbench-demo-personal-data-cleared'
export const DEMO_DATA_RESET_EVENT = 'workbench-demo-data-reset'
export const DEMO_DELIVERABLE_CACHE_CLEARED_EVENT = 'workbench-demo-deliverable-cache-cleared'

export interface DemoPersonalDataClearedDetail {
  readonly userId: string
}

const UnknownDataSchema = z.unknown()

function dispatchDemoEvent(name: string, detail?: unknown): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  try {
    window.dispatchEvent(
      detail === undefined ? new Event(name) : new CustomEvent(name, { detail }),
    )
  } catch {
    // 非浏览器环境或事件构造不可用时忽略。
  }
}

export interface ResetDemoDataOptions {
  localStorage?: Storage
  sessionStorage?: Storage
}

export interface ResetDemoDataResult {
  readonly status: 'reset'
  readonly removedKeys: readonly string[]
  readonly seeded: true
}

export interface ClearPersonalDemoDataOptions {
  localStorage?: Storage
  sessionStorage?: Storage
}

export interface ClearPersonalDemoDataResult {
  readonly userId: string
  readonly removedKeys: readonly string[]
}

function removeNamespaceKeys(storage: Storage, removed: string[]): void {
  for (const key of listStorageKeys(storage)) {
    if (!key.startsWith(DEMO_NAMESPACE_PREFIX)) continue
    removeRawValue(key, storage)
    removed.push(key)
  }
}

/**
 * 产品「重置演示数据」：删除 ne:workbench-demo: 命名空间下的全部演示键并重新注入种子。
 * 备份命名空间（ne:workbench-demo-backup:*）与 -actor / return-to 键不在该前缀内，天然保留。
 */
export function resetWorkbenchDemoData(
  options: ResetDemoDataOptions = {},
): ResetDemoDataResult {
  const local = options.localStorage ?? resolveLocalStorage()
  const session = options.sessionStorage ?? resolveSessionStorage()
  const removedKeys: string[] = []
  removeNamespaceKeys(local, removedKeys)
  removeNamespaceKeys(session, removedKeys)
  seedWorkbenchDemoStorage({ storage: local })
  dispatchDemoEvent(DEMO_DATA_RESET_EVENT)
  return { status: 'reset', removedKeys, seeded: true }
}

/**
 * 产品「清除我的草稿与界面偏好」：仅删除当前 userId 的 prefs/drafts/unread 与
 * sessionStorage 滚动位置（scroll:<userId>）。不触碰已保存成果/消息、列表上下文、
 * 其他用户键、认证键、演示身份或回跳记录。
 */
export function clearWorkbenchPersonalDemoData(
  userId: string,
  options: ClearPersonalDemoDataOptions = {},
): ClearPersonalDemoDataResult {
  const local = options.localStorage ?? resolveLocalStorage()
  const session = options.sessionStorage ?? resolveSessionStorage()
  const targets: Array<readonly [Storage, string]> = [
    [local, userPrefsStorageKey(userId)],
    [local, userDraftsStorageKey(userId)],
    [local, userUnreadStorageKey(userId)],
    [session, scrollStorageKey(userId)],
  ]
  const removedKeys: string[] = []
  for (const [storage, key] of targets) {
    if (readRawValue(key, storage) === null) continue
    removeRawValue(key, storage)
    removedKeys.push(key)
  }
  dispatchDemoEvent(DEMO_PERSONAL_DATA_CLEARED_EVENT, { userId })
  return { userId, removedKeys }
}

export interface ClearDeliverableDemoCacheOptions {
  localStorage?: Storage
  sessionStorage?: Storage
}

export interface ClearDeliverableDemoCacheResult {
  readonly removedKeys: readonly string[]
}

/**
 * 存储异常恢复出口「清理本地演示成果缓存」：
 * 只删除业务演示命名空间 `ne:workbench-demo:` 前缀内的键（localStorage + sessionStorage），
 * 绝不触碰认证键（`ne.loginName`、`ne-refresh-claim-*`）、`ne:workbench-demo-actor`、
 * `ne:auth:return-to:business`、备份命名空间 `ne:workbench-demo-backup:` 或其他系统键。
 */
export function clearWorkbenchDeliverableDemoCache(
  options: ClearDeliverableDemoCacheOptions = {},
): ClearDeliverableDemoCacheResult {
  const local = options.localStorage ?? resolveLocalStorage()
  const session = options.sessionStorage ?? resolveSessionStorage()
  const removedKeys: string[] = []
  removeNamespaceKeys(local, removedKeys)
  removeNamespaceKeys(session, removedKeys)
  dispatchDemoEvent(DEMO_DELIVERABLE_CACHE_CLEARED_EVENT)
  return { removedKeys }
}

export interface DemoStorageDiagnosisIssue {
  readonly key: string
  readonly kind: 'missing' | 'corrupted'
  readonly message: string
}

export interface DemoStorageDiagnosis {
  readonly initialized: boolean
  readonly resetNeeded: boolean
  readonly issues: readonly DemoStorageDiagnosisIssue[]
}

export interface DemoStorageDiagnoseOptions {
  storage?: Storage
  now?: string
  migrations?: DemoReadOptions['migrations']
}

/**
 * 诊断 localStorage 演示命名空间健康度：
 * - 未初始化（meta 不存在）不报错；
 * - meta/records 键缺失或损坏、已引用/种子工作区键缺失或损坏、其它演示键级 JSON 解析失败
 *   或未知 schemaVersion → resetNeeded=true；
 * - 单条记录损坏仅降级该条，不判整体需要重置。
 */
export function diagnoseWorkbenchDemoStorage(
  options: DemoStorageDiagnoseOptions = {},
): DemoStorageDiagnosis {
  const storage = options.storage ?? resolveLocalStorage()
  const readOptions: DemoReadOptions = {
    storage,
    ...(options.now ? { now: options.now } : {}),
    ...(options.migrations ? { migrations: options.migrations } : {}),
  }
  const metaRaw = readRawValue(DEMO_STORAGE_KEYS.meta, storage)
  if (metaRaw === null) {
    return { initialized: false, resetNeeded: false, issues: [] }
  }

  const issues: DemoStorageDiagnosisIssue[] = []
  const handled = new Set<string>()
  const addIssue = (issue: DemoStorageDiagnosisIssue): void => {
    handled.add(issue.key)
    issues.push(issue)
  }

  const metaRead = readDemoEnvelope(DEMO_STORAGE_KEYS.meta, DemoMetaSchema, readOptions)
  handled.add(DEMO_STORAGE_KEYS.meta)
  if (metaRead.status === 'reset_needed') {
    addIssue({
      key: DEMO_STORAGE_KEYS.meta,
      kind: 'corrupted',
      message: metaRead.message,
    })
  }

  const workspaceIds = new Set<string>(Object.keys(WORKBENCH_SEED_WORKSPACES))
  handled.add(DEMO_STORAGE_KEYS.records)
  const recordsRead = readRecordsStore(readOptions)
  if (recordsRead.status === 'missing') {
    issues.push({
      key: DEMO_STORAGE_KEYS.records,
      kind: 'missing',
      message: '本地演示记录数据缺失，可重置演示数据',
    })
  } else if (recordsRead.status === 'reset_needed') {
    issues.push({
      key: DEMO_STORAGE_KEYS.records,
      kind: 'corrupted',
      message: '本地演示记录数据已损坏，可重置演示数据',
    })
  } else {
    for (const clue of recordsRead.data.clues) {
      if (clue.workspaceId !== null) workspaceIds.add(clue.workspaceId)
    }
    for (const item of recordsRead.data.cases) {
      if (item.workspaceId !== null) workspaceIds.add(item.workspaceId)
    }
  }

  for (const workspaceId of [...workspaceIds].sort()) {
    const key = workspaceStorageKey(workspaceId)
    handled.add(key)
    if (readRawValue(key, storage) === null) {
      issues.push({
        key,
        kind: 'missing',
        message: '本地演示工作区数据缺失，可重置演示数据',
      })
      continue
    }
    const workspaceRead = readWorkspaceData(workspaceId, readOptions)
    if (workspaceRead.status === 'reset_needed') {
      issues.push({
        key,
        kind: 'corrupted',
        message: '本地演示工作区数据已损坏，可重置演示数据',
      })
    } else if (workspaceRead.status === 'missing') {
      issues.push({
        key,
        kind: 'missing',
        message: '本地演示工作区数据缺失，可重置演示数据',
      })
    }
  }

  // 其余演示键（用户 prefs/drafts/unread 等）做键级信封/JSON/版本校验，捕获解析失败与未知版本。
  for (const key of listStorageKeys(storage)) {
    if (!key.startsWith(DEMO_STORAGE_PREFIX) || handled.has(key)) continue
    handled.add(key)
    const read = readDemoEnvelope(key, UnknownDataSchema, readOptions)
    if (read.status === 'reset_needed') {
      issues.push({ key, kind: 'corrupted', message: read.message })
    }
  }

  return {
    initialized: metaRead.status === 'ok',
    resetNeeded: issues.length > 0,
    issues,
  }
}
