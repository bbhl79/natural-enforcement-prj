// 对话消息存储辅助（#204 / SPEC §4、§5、§8）：
// - 消息时间正序比较、游标分页（before 指向更早消息、nextCursor 指向本页最早一条）；
// - 工作区聚合写入时递增 CaseWorkspace.revision/updatedAt（每次成功变更）；
// - 重试资格纯函数：仅最新一条 stopped/failed 助手回复且之后无新用户消息可重试；
// - 跨键定位消息（stop/retry 端点只有 messageId）。
import type {
  BotId,
  Conversation,
  ConversationMessage,
  ConversationMessagePage,
  ConversationSummary,
  CursorPage,
} from '@ne/contracts'
import { ConversationMessageSchema } from '@ne/contracts'
import {
  DEMO_STORAGE_PREFIX,
  listStorageKeys,
  type DemoWriteOptions,
} from './storage.js'
import {
  readWorkspaceData,
  summarizeConversations,
  writeWorkspaceData,
  type WorkspaceData,
} from './workspace-store.js'

const WORKSPACE_KEY_PREFIX = `${DEMO_STORAGE_PREFIX}workspace:`

export function compareConversationMessages(
  a: ConversationMessage,
  b: ConversationMessage,
): number {
  const byCreated = Date.parse(a.createdAt) - Date.parse(b.createdAt)
  if (byCreated !== 0) return byCreated
  return a.id.localeCompare(b.id)
}

export function sortConversationMessages(
  messages: readonly ConversationMessage[],
): ConversationMessage[] {
  return [...messages].sort(compareConversationMessages)
}

export function conversationMessages(
  data: WorkspaceData,
  conversationId: string,
): ConversationMessage[] {
  return sortConversationMessages(
    data.messages.filter((message) => message.conversationId === conversationId),
  )
}

export function findConversationByBot(
  data: WorkspaceData,
  botId: BotId,
): Conversation | undefined {
  return data.conversations.find((conversation) => conversation.botId === botId)
}

export interface ConversationPaginationResult {
  readonly page: ConversationMessagePage
  readonly cursorFound: boolean
}

/**
 * 游标分页（SPEC §4 / §8）：不带 before 取最近 limit 条；带 before 取该消息之前的
 * 最近 limit 条。items 按时间正序；nextCursor 指向本页最早一条（无更早时为 null）。
 */
export function paginateConversationMessages(
  messages: readonly ConversationMessage[],
  before: string | undefined,
  limit: number,
): ConversationPaginationResult {
  const sorted = sortConversationMessages(messages)
  let end = sorted.length
  if (before !== undefined) {
    const index = sorted.findIndex((message) => message.id === before)
    if (index === -1) {
      return {
        page: { items: [], nextCursor: null, hasMore: false },
        cursorFound: false,
      }
    }
    end = index
  }
  const start = Math.max(0, end - limit)
  const items = sorted.slice(start, end)
  const hasMore = start > 0
  const page: CursorPage<ConversationMessage> = {
    items,
    nextCursor: hasMore && items.length > 0 ? items[0]!.id : null,
    hasMore,
  }
  return { page, cursorFound: true }
}

export function conversationSummaryForBot(
  data: WorkspaceData,
  workspaceId: string,
  botId: BotId,
): ConversationSummary | null {
  return (
    summarizeConversations(workspaceId, data.conversations, data.messages).find(
      (summary) => summary.botId === botId,
    ) ?? null
  )
}

export interface ConversationMessageTimestamps {
  readonly userMessageAt: string
  readonly assistantMessageAt: string
}

/**
 * 生成严格递增的消息时间戳：即使注入固定时钟，也保证新消息晚于工作区中已有消息，
 * 且助手占位晚于用户消息（保证时间正序渲染与分页比较确定）。
 */
export function nextConversationMessageTimestamps(
  data: WorkspaceData,
  now: string,
): ConversationMessageTimestamps {
  const parsedBase = Date.parse(now)
  const base = Number.isNaN(parsedBase) ? Date.now() : parsedBase
  let latest = Number.NEGATIVE_INFINITY
  for (const message of data.messages) {
    const value = Date.parse(message.createdAt)
    if (!Number.isNaN(value) && value > latest) latest = value
  }
  const start = Number.isFinite(latest) ? Math.max(base, latest + 1) : base
  return {
    userMessageAt: new Date(start).toISOString(),
    assistantMessageAt: new Date(start + 1).toISOString(),
  }
}

/**
 * 写入对话变更后的工作区聚合：递增 CaseWorkspace.revision 与 updatedAt，
 * 信封 revision 由 writeWorkspaceData 递增。
 */
export function writeConversationWorkspace(
  workspaceId: string,
  data: WorkspaceData,
  options: DemoWriteOptions = {},
): WorkspaceData {
  const updatedAt = options.now ?? new Date().toISOString()
  const workspace = {
    ...data.workspace,
    updatedAt,
    revision: data.workspace.revision + 1,
  }
  const next: WorkspaceData = { ...data, workspace }
  writeWorkspaceData(workspaceId, next, options)
  return next
}

export function withUpdatedMessage(
  data: WorkspaceData,
  message: ConversationMessage,
): WorkspaceData {
  return {
    ...data,
    messages: data.messages.map((item) => (item.id === message.id ? message : item)),
  }
}

export function withUpdatedConversation(
  data: WorkspaceData,
  conversationId: string,
  updatedAt: string,
): WorkspaceData {
  return {
    ...data,
    conversations: data.conversations.map((conversation) =>
      conversation.id === conversationId ? { ...conversation, updatedAt } : conversation,
    ),
  }
}

/** 仅最新一条 stopped/failed 助手回复且其后没有新消息（含用户消息）时可重试。 */
export function isRetryableAssistantMessage(
  messages: readonly ConversationMessage[],
  messageId: string,
): boolean {
  const sorted = sortConversationMessages(messages)
  const latest = sorted[sorted.length - 1]
  if (!latest || latest.id !== messageId) return false
  return (
    latest.role === 'assistant' &&
    (latest.replyStatus === 'stopped' || latest.replyStatus === 'failed')
  )
}

export function findRetryableAssistantMessageId(
  messages: readonly ConversationMessage[],
): string | null {
  const sorted = sortConversationMessages(messages)
  const latest = sorted[sorted.length - 1]
  if (!latest || latest.role !== 'assistant') return null
  if (latest.replyStatus !== 'stopped' && latest.replyStatus !== 'failed') return null
  return latest.id
}

export interface LocatedConversationMessage {
  readonly workspaceId: string
  readonly data: WorkspaceData
  readonly message: ConversationMessage
}

/** 按 messageId 跨工作区键定位消息（stop / retry 端点没有 workspaceId 路径参数）。 */
export function locateConversationMessage(
  storage: Storage,
  messageId: string,
): LocatedConversationMessage | null {
  let keys: string[]
  try {
    keys = listStorageKeys(storage)
  } catch {
    return null
  }
  for (const key of keys) {
    if (!key.startsWith(WORKSPACE_KEY_PREFIX)) continue
    const workspaceId = key.slice(WORKSPACE_KEY_PREFIX.length)
    if (workspaceId.length === 0) continue
    let read
    try {
      read = readWorkspaceData(workspaceId, { storage })
    } catch {
      continue
    }
    if (read.status !== 'ok' || read.data === null) continue
    const message = read.data.messages.find((item) => item.id === messageId)
    if (message) return { workspaceId, data: read.data, message }
  }
  return null
}

export function parseConversationMessage(raw: unknown): ConversationMessage {
  return ConversationMessageSchema.parse(raw)
}
