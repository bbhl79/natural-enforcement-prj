// 对话未读与阅读状态（#205 / SPEC §5、§8、§10）：
// - 未读键 `ne:workbench-demo:v1:user:<userId>:unread`（版本信封），按「用户 + 工作区 + Bot」隔离；
// - Bot 回复完成或失败落盘时，当前用户未停留在该对话底部才计 1 条未读；用户消息不计；
// - 记录首条未读消息标识，供切回对话定位「新消息」分割线；
// - 页面内阅读状态注册表（默认未查看 = 未在底部）供无头运行时判断；流式/未读变化不触碰 DOM 焦点。
import { z } from 'zod'
import { BotIdSchema, type BotId } from '@ne/contracts'
import {
  DemoStorageError,
  readDemoEnvelope,
  userUnreadStorageKey,
  writeDemoEnvelope,
} from './storage.js'

export const UNREAD_DISPLAY_CAP = 99

export function formatUnreadCount(count: number): string {
  return count > UNREAD_DISPLAY_CAP ? `${UNREAD_DISPLAY_CAP}+` : String(count)
}

export function formatUnreadAriaLabel(count: number): string {
  return count > UNREAD_DISPLAY_CAP ? `超过 ${UNREAD_DISPLAY_CAP} 条未读` : `未读 ${count} 条`
}

export const ConversationUnreadEntrySchema = z
  .object({
    workspaceId: z.string().uuid(),
    botId: BotIdSchema,
    count: z.number().int().min(0),
    firstUnreadMessageId: z.string().uuid().nullable(),
    updatedAt: z.string().datetime(),
  })
  .strict()
export type ConversationUnreadEntry = z.infer<typeof ConversationUnreadEntrySchema>

const StoredUnreadDataSchema = z.record(z.string(), z.unknown())
const UNREAD_FIELD = 'unreadByConversation'

export function conversationUnreadEntryKey(workspaceId: string, botId: BotId): string {
  return `${workspaceId}:${botId}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readEnvelopeData(
  userId: string,
  storage?: Storage,
): { readonly data: Record<string, unknown> } | 'missing' {
  const options = storage ? { storage } : {}
  const read = readDemoEnvelope(userUnreadStorageKey(userId), StoredUnreadDataSchema, options)
  if (read.status === 'reset_needed') {
    throw new DemoStorageError('corrupted', read.message)
  }
  if (read.status === 'missing') return 'missing'
  return { data: read.envelope.data }
}

function unreadMap(data: Record<string, unknown> | null): Record<string, unknown> {
  if (!data) return {}
  const map = data[UNREAD_FIELD]
  return isRecord(map) ? map : {}
}

function parseEntry(
  raw: unknown,
  workspaceId: string,
  botId: BotId,
): ConversationUnreadEntry | null {
  const parsed = ConversationUnreadEntrySchema.safeParse(raw)
  if (!parsed.success) return null
  if (parsed.data.workspaceId !== workspaceId || parsed.data.botId !== botId) return null
  return parsed.data
}

export function readUserUnreadMap(
  userId: string,
  storage?: Storage,
): Record<string, ConversationUnreadEntry> {
  const result: Record<string, ConversationUnreadEntry> = {}
  try {
    const read = readEnvelopeData(userId, storage)
    if (read === 'missing') return result
    const map = unreadMap(read.data)
    for (const [entryKey, raw] of Object.entries(map)) {
      const parsed = ConversationUnreadEntrySchema.safeParse(raw)
      if (!parsed.success) continue
      const entry = parsed.data
      if (entry.count <= 0) continue
      if (entryKey !== conversationUnreadEntryKey(entry.workspaceId, entry.botId)) continue
      result[entryKey] = entry
    }
  } catch {
    return {}
  }
  return result
}

export function readUnreadEntry(
  userId: string,
  workspaceId: string,
  botId: BotId,
  storage?: Storage,
): ConversationUnreadEntry | null {
  return readUserUnreadMap(userId, storage)[conversationUnreadEntryKey(workspaceId, botId)] ?? null
}

export function readWorkspaceUnreadCounts(
  userId: string,
  workspaceId: string,
  storage?: Storage,
): Partial<Record<BotId, number>> {
  const counts: Partial<Record<BotId, number>> = {}
  for (const entry of Object.values(readUserUnreadMap(userId, storage))) {
    if (entry.workspaceId !== workspaceId) continue
    counts[entry.botId] = (counts[entry.botId] ?? 0) + entry.count
  }
  return counts
}

export function readWorkspaceUnreadTotal(
  userId: string,
  workspaceId: string,
  storage?: Storage,
): number {
  let total = 0
  for (const entry of Object.values(readUserUnreadMap(userId, storage))) {
    if (entry.workspaceId === workspaceId) total += entry.count
  }
  return total
}

export function readUnreadTotalsByWorkspace(
  userId: string,
  storage?: Storage,
): Record<string, number> {
  const totals: Record<string, number> = {}
  for (const entry of Object.values(readUserUnreadMap(userId, storage))) {
    totals[entry.workspaceId] = (totals[entry.workspaceId] ?? 0) + entry.count
  }
  return totals
}

export interface WriteUnreadEntryOptions {
  storage?: Storage
  now?: string
  revision?: number
}

/** 直接写入/覆盖单个未读条目（种子、测试 99+ 注入等使用）；保留同键其他条目与字段。 */
export function writeConversationUnreadEntry(
  userId: string,
  entry: ConversationUnreadEntry,
  options: WriteUnreadEntryOptions = {},
): void {
  const validated = ConversationUnreadEntrySchema.parse(entry)
  const read = readEnvelopeData(userId, options.storage)
  const data = read === 'missing' ? {} : read.data
  const map = unreadMap(data)
  writeDemoEnvelope(
    userUnreadStorageKey(userId),
    {
      ...data,
      [UNREAD_FIELD]: {
        ...map,
        [conversationUnreadEntryKey(validated.workspaceId, validated.botId)]: validated,
      },
    },
    {
      storage: options.storage,
      now: options.now,
      ...(options.revision !== undefined ? { revision: options.revision } : {}),
    },
  )
}

export interface UnreadChangeEvent {
  readonly userId: string
  readonly workspaceId: string
  readonly botId: BotId
}

type UnreadChangeListener = (event: UnreadChangeEvent) => void
const unreadChangeListeners = new Set<UnreadChangeListener>()

export function subscribeUnreadChanges(listener: UnreadChangeListener): () => void {
  unreadChangeListeners.add(listener)
  return () => {
    unreadChangeListeners.delete(listener)
  }
}

function publishUnreadChange(event: UnreadChangeEvent): void {
  for (const listener of [...unreadChangeListeners]) {
    try {
      listener(event)
    } catch {
      // 订阅方异常不影响未读写入与其他订阅者。
    }
  }
}

export interface IncrementUnreadOptions {
  storage?: Storage
  now?: string
}

/** 计 1 条未读并在 count 从 0 变 1 时记录首条未读消息标识；写入失败静默返回 null。 */
export function incrementUnread(
  userId: string,
  workspaceId: string,
  botId: BotId,
  messageId: string,
  options: IncrementUnreadOptions = {},
): ConversationUnreadEntry | null {
  const now = options.now ?? new Date().toISOString()
  try {
    const read = readEnvelopeData(userId, options.storage)
    const data = read === 'missing' ? {} : read.data
    const map = unreadMap(data)
    const entryKey = conversationUnreadEntryKey(workspaceId, botId)
    const existing = parseEntry(map[entryKey], workspaceId, botId)
    const next = ConversationUnreadEntrySchema.parse({
      workspaceId,
      botId,
      count: (existing?.count ?? 0) + 1,
      firstUnreadMessageId:
        existing !== null && existing.count > 0
          ? (existing.firstUnreadMessageId ?? messageId)
          : messageId,
      updatedAt: now,
    })
    writeDemoEnvelope(
      userUnreadStorageKey(userId),
      {
        ...data,
        [UNREAD_FIELD]: {
          ...map,
          [entryKey]: next,
        },
      },
      { storage: options.storage, now },
    )
    publishUnreadChange({ userId, workspaceId, botId })
    return next
  } catch {
    return null
  }
}

/** 清除「用户 + 工作区 + Bot」未读；不影响其他用户、工作区、Bot；失败静默降级。 */
export function clearUnread(
  userId: string,
  workspaceId: string,
  botId: BotId,
  storage?: Storage,
): void {
  try {
    const read = readEnvelopeData(userId, storage)
    if (read === 'missing') return
    const data = read.data
    const map = unreadMap(data)
    const entryKey = conversationUnreadEntryKey(workspaceId, botId)
    if (!(entryKey in map)) return
    const nextMap = { ...map }
    delete nextMap[entryKey]
    writeDemoEnvelope(
      userUnreadStorageKey(userId),
      { ...data, [UNREAD_FIELD]: nextMap },
      { storage },
    )
    publishUnreadChange({ userId, workspaceId, botId })
  } catch {
    // 未读清理为个人阅读状态，存储不可用时静默降级。
  }
}

// ---------- 页面内阅读状态注册表（供无头运行时判断是否停留在对话底部） ----------

const readingStates = new Map<string, boolean>()

function readingKey(userId: string, workspaceId: string, botId: BotId): string {
  return `${userId}:${workspaceId}:${botId}`
}

export function setConversationReadingState(
  userId: string,
  workspaceId: string,
  botId: BotId,
  atBottom: boolean,
): void {
  readingStates.set(readingKey(userId, workspaceId, botId), atBottom)
}

export function clearConversationReadingState(
  userId: string,
  workspaceId: string,
  botId: BotId,
): void {
  readingStates.delete(readingKey(userId, workspaceId, botId))
}

/** 未注册（未停留在该对话）一律视为不在底部。 */
export function isConversationReadingAtBottom(
  userId: string,
  workspaceId: string,
  botId: BotId,
): boolean {
  return readingStates.get(readingKey(userId, workspaceId, botId)) === true
}

export interface ReplyPersistedInput {
  readonly userId?: string
  readonly workspaceId: string
  readonly botId: BotId
  readonly messageId: string
  readonly storage?: Storage
  readonly now?: string
}

/**
 * Bot 回复完成/失败落盘后的未读入口：当前用户正在该对话底部时不计数，否则 +1。
 * 用户消息、停止（stopped）不调用本函数。
 */
export function noteAssistantReplyPersisted(input: ReplyPersistedInput): ConversationUnreadEntry | null {
  if (!input.userId) return null
  if (isConversationReadingAtBottom(input.userId, input.workspaceId, input.botId)) return null
  return incrementUnread(input.userId, input.workspaceId, input.botId, input.messageId, {
    storage: input.storage,
    now: input.now,
  })
}
