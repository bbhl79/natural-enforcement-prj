// 工作台列表上下文（筛选/搜索/页码/最近查看）按 userId 存在 sessionStorage（#199 基础辅助）。
// 键名由实施确定但按 userId 隔离；登出或切换演示身份时清理当前标签页上下文。
import { DEMO_STORAGE_PREFIX, resolveSessionStorage } from './storage.js'

export const DEMO_LIST_CONTEXT_PREFIX = `${DEMO_STORAGE_PREFIX}list-context:`

export function listContextStorageKey(userId: string): string {
  return `${DEMO_LIST_CONTEXT_PREFIX}${userId}`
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
