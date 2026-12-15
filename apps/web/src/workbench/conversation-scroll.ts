// 对话滚动位置本地存储（#205 / SPEC §5、§8）：
// sessionStorage 键 `ne:workbench-demo:v1:scroll:<userId>`（版本信封），按「工作区 + Bot」记录；
// 同标签页刷新可恢复、不同标签页互不抢夺；滚动位置是便利状态，读写失败或损坏均静默降级。
import { z } from 'zod'
import { BotIdSchema, type BotId } from '@ne/contracts'
import {
  readDemoEnvelope,
  resolveSessionStorage,
  scrollStorageKey,
  writeDemoEnvelope,
} from './storage.js'

const StoredScrollDataSchema = z.record(z.string(), z.unknown())

const ScrollEntrySchema = z
  .object({
    workspaceId: z.string().min(1),
    botId: BotIdSchema,
    scrollTop: z.number().finite().min(0),
  })
  .strict()
type ScrollEntry = z.infer<typeof ScrollEntrySchema>

export function conversationScrollEntryKey(workspaceId: string, botId: BotId): string {
  return `${workspaceId}:${botId}`
}

function safeSession(storage?: Storage): Storage | null {
  try {
    return storage ?? resolveSessionStorage()
  } catch {
    return null
  }
}

function readData(
  userId: string,
  session: Storage,
): { data: Record<string, unknown> } | 'missing' | 'unusable' {
  try {
    const read = readDemoEnvelope(scrollStorageKey(userId), StoredScrollDataSchema, {
      storage: session,
    })
    if (read.status === 'ok') return { data: read.envelope.data }
    if (read.status === 'missing') return 'missing'
    return 'unusable'
  } catch {
    return 'unusable'
  }
}

function positionsMap(data: Record<string, unknown> | null): Record<string, unknown> {
  if (!data) return {}
  const positions = data['positions']
  return typeof positions === 'object' && positions !== null && !Array.isArray(positions)
    ? (positions as Record<string, unknown>)
    : {}
}

function parseScrollEntry(raw: unknown, workspaceId: string, botId: BotId): number | null {
  const parsed = ScrollEntrySchema.safeParse(raw)
  if (!parsed.success) return null
  if (parsed.data.workspaceId !== workspaceId || parsed.data.botId !== botId) return null
  return parsed.data.scrollTop
}

export function readConversationScrollPosition(
  userId: string,
  workspaceId: string,
  botId: BotId,
  storage?: Storage,
): number | null {
  const session = safeSession(storage)
  if (!session) return null
  const read = readData(userId, session)
  if (read === 'missing' || read === 'unusable') return null
  const entryKey = conversationScrollEntryKey(workspaceId, botId)
  return parseScrollEntry(positionsMap(read.data)[entryKey], workspaceId, botId)
}

export function writeConversationScrollPosition(
  userId: string,
  workspaceId: string,
  botId: BotId,
  scrollTop: number,
  storage?: Storage,
): void {
  const session = safeSession(storage)
  if (!session) return
  const normalized = Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0
  const entry: ScrollEntry = { workspaceId, botId, scrollTop: normalized }
  const read = readData(userId, session)
  if (read === 'unusable') return
  const data = read === 'missing' ? {} : read.data
  const nextData: Record<string, unknown> = {
    ...data,
    positions: {
      ...positionsMap(data),
      [conversationScrollEntryKey(workspaceId, botId)]: entry,
    },
  }
  try {
    writeDemoEnvelope(scrollStorageKey(userId), nextData, { storage: session })
  } catch {
    // 滚动位置是便利缓存，会话存储不可用时静默降级。
  }
}

export function clearConversationScrollPosition(
  userId: string,
  workspaceId: string,
  botId: BotId,
  storage?: Storage,
): void {
  const session = safeSession(storage)
  if (!session) return
  const read = readData(userId, session)
  if (read === 'missing' || read === 'unusable') return
  const entryKey = conversationScrollEntryKey(workspaceId, botId)
  const map = positionsMap(read.data)
  if (!(entryKey in map)) return
  const nextMap = { ...map }
  delete nextMap[entryKey]
  try {
    writeDemoEnvelope(
      scrollStorageKey(userId),
      { ...read.data, positions: nextMap },
      { storage: session },
    )
  } catch {
    // ignore
  }
}
