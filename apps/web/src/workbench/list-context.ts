// 工作台列表上下文（筛选/搜索/页码/最近查看）按 userId 存在 sessionStorage（#199 基础辅助 / #200 扩展）。
// 键名由实施确定但按 userId 隔离；登出或切换演示身份时清理当前标签页上下文。
import type { WorkbenchRecordType } from '@ne/contracts'
import { DEMO_STORAGE_PREFIX, resolveSessionStorage } from './storage.js'

export const DEMO_LIST_CONTEXT_PREFIX = `${DEMO_STORAGE_PREFIX}list-context:`

export function listContextStorageKey(userId: string): string {
  return `${DEMO_LIST_CONTEXT_PREFIX}${userId}`
}

/** 最近查看记录：仍留在当前结果页时用于 aria-current 高亮（含 workspaceId 供转案后案件行匹配）。 */
export interface RecentViewedRecord {
  readonly recordType: WorkbenchRecordType
  readonly id: string
  readonly workspaceId: string | null
}

export function recentViewedStorageKey(userId: string): string {
  return `${DEMO_LIST_CONTEXT_PREFIX}${userId}:recent-viewed`
}

function parseRecentViewed(raw: string | null): RecentViewedRecord | null {
  if (raw === null) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return null
    const value = parsed as Record<string, unknown>
    const recordType = value['recordType']
    const id = value['id']
    const workspaceId = value['workspaceId']
    if (recordType !== 'clue' && recordType !== 'case') return null
    if (typeof id !== 'string' || id.length === 0) return null
    if (workspaceId !== null && typeof workspaceId !== 'string') return null
    return { recordType, id, workspaceId }
  } catch {
    return null
  }
}

export function readRecentViewedRecord(
  userId: string,
  storage?: Storage,
): RecentViewedRecord | null {
  const session = safeSession(storage)
  if (!session) return null
  try {
    return parseRecentViewed(session.getItem(recentViewedStorageKey(userId)))
  } catch {
    return null
  }
}

export function writeRecentViewedRecord(
  userId: string,
  record: RecentViewedRecord,
  storage?: Storage,
): void {
  const session = safeSession(storage)
  if (!session) return
  try {
    session.setItem(recentViewedStorageKey(userId), JSON.stringify(record))
  } catch {
    // 最近查看高亮是便利提示，会话存储不可用时静默降级。
  }
}

export function clearRecentViewedRecord(userId: string, storage?: Storage): void {
  const session = safeSession(storage)
  if (!session) return
  try {
    session.removeItem(recentViewedStorageKey(userId))
  } catch {
    // ignore
  }
}

function safeSession(storage?: Storage): Storage | null {
  try {
    return storage ?? resolveSessionStorage()
  } catch {
    return null
  }
}

export function readWorkbenchListContext(userId: string, storage?: Storage): string | null {
  const session = safeSession(storage)
  if (!session) return null
  try {
    return session.getItem(listContextStorageKey(userId))
  } catch {
    return null
  }
}

export function writeWorkbenchListContext(userId: string, pathAndQuery: string, storage?: Storage): void {
  const session = safeSession(storage)
  if (!session) return
  try {
    session.setItem(listContextStorageKey(userId), pathAndQuery)
  } catch {
    // 列表上下文是便利缓存，会话存储不可用时静默降级，不影响页面。
  }
}

export function clearWorkbenchListContext(userId: string, storage?: Storage): void {
  const session = safeSession(storage)
  if (!session) return
  try {
    session.removeItem(listContextStorageKey(userId))
    session.removeItem(recentViewedStorageKey(userId))
  } catch {
    // ignore
  }
}

export function clearAllWorkbenchListContexts(storage?: Storage): void {
  const session = safeSession(storage)
  if (!session) return
  try {
    const keys: string[] = []
    for (let index = 0; index < session.length; index += 1) {
      const key = session.key(index)
      if (key !== null && key.startsWith(DEMO_LIST_CONTEXT_PREFIX)) keys.push(key)
    }
    for (const key of keys) session.removeItem(key)
  } catch {
    // ignore
  }
}

/** 「返回工作台」目标：有合法列表上下文则原样返回（含 query），否则回落 `/workbench`。 */
export function resolveWorkbenchBackPath(userId: string, storage?: Storage): string {
  const stored = readWorkbenchListContext(userId, storage)
  if (stored === null) return '/workbench'
  if (stored === '/workbench') return stored
  if (!stored.startsWith('/workbench?')) return '/workbench'
  if (stored.includes('\\')) return '/workbench'
  for (const char of stored) {
    const code = char.charCodeAt(0)
    if (code <= 0x1f || code === 0x7f || /\s/.test(char)) return '/workbench'
  }
  return stored
}
