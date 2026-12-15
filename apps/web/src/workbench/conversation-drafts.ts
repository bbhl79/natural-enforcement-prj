// 对话草稿本地存储（#205 / SPEC §5、§8）：
// 键 `ne:workbench-demo:v1:user:<userId>:drafts`（版本信封），按「用户 + 工作区 + Bot」隔离；
// 与成果草稿同键共存：只读写 `conversationDrafts` 字段并保留同键其他字段与其他草稿；
// 单条草稿独立校验，损坏条目丢弃不影响同键其他草稿；损坏信封不静默覆盖，抛结构化 DemoStorageError。
import { z } from 'zod'
import { ConversationDraftSchema, type BotId, type ConversationDraft } from '@ne/contracts'
import {
  DemoStorageError,
  readDemoEnvelope,
  userDraftsStorageKey,
  writeDemoEnvelope,
} from './storage.js'

const StoredDraftsDataSchema = z.record(z.string(), z.unknown())

export function conversationDraftEntryKey(workspaceId: string, botId: BotId): string {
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
  const read = readDemoEnvelope(userDraftsStorageKey(userId), StoredDraftsDataSchema, options)
  if (read.status === 'reset_needed') {
    throw new DemoStorageError('corrupted', read.message)
  }
  if (read.status === 'missing') return 'missing'
  return { data: read.envelope.data }
}

function readConversationDraftsMap(data: Record<string, unknown> | null): Record<string, unknown> {
  if (!data) return {}
  const map = data['conversationDrafts']
  return isRecord(map) ? map : {}
}

function parseDraftFor(
  raw: unknown,
  workspaceId: string,
  botId: BotId,
): ConversationDraft | null {
  const parsed = ConversationDraftSchema.safeParse(raw)
  if (!parsed.success) return null
  if (parsed.data.workspaceId !== workspaceId || parsed.data.botId !== botId) return null
  return parsed.data
}

/** 读取单份对话草稿；不存在或条目损坏返回 null（损坏条目丢弃，不拖垮同键其他草稿）。 */
export function readConversationDraft(
  userId: string,
  workspaceId: string,
  botId: BotId,
  storage?: Storage,
): ConversationDraft | null {
  try {
    const read = readEnvelopeData(userId, storage)
    if (read === 'missing') return null
    const map = readConversationDraftsMap(read.data)
    const entryKey = conversationDraftEntryKey(workspaceId, botId)
    return parseDraftFor(map[entryKey], workspaceId, botId)
  } catch {
    return null
  }
}

/**
 * 读取某用户在某工作区下的全部合法对话草稿（按 botId 索引）。
 * 单条损坏/归属不符的条目被忽略。
 */
export function readWorkspaceConversationDrafts(
  userId: string,
  workspaceId: string,
  storage?: Storage,
): Partial<Record<BotId, ConversationDraft>> {
  const result: Partial<Record<BotId, ConversationDraft>> = {}
  try {
    const read = readEnvelopeData(userId, storage)
    if (read === 'missing') return result
    const map = readConversationDraftsMap(read.data)
    for (const [entryKey, raw] of Object.entries(map)) {
      const parsed = ConversationDraftSchema.safeParse(raw)
      if (!parsed.success) continue
      const draft = parsed.data
      if (draft.workspaceId !== workspaceId) continue
      if (entryKey !== conversationDraftEntryKey(draft.workspaceId, draft.botId)) continue
      result[draft.botId] = draft
    }
  } catch {
    return {}
  }
  return result
}

/** 写入/覆盖对话草稿；保留同键其他字段与成果草稿；写入失败抛结构化 DemoStorageError。 */
export function writeConversationDraft(
  userId: string,
  draft: ConversationDraft,
  storage?: Storage,
): void {
  const validated = ConversationDraftSchema.parse(draft)
  const options = storage ? { storage } : {}
  const read = readEnvelopeData(userId, storage)
  if (read === 'missing') {
    const nextData: Record<string, unknown> = {
      conversationDrafts: {
        [conversationDraftEntryKey(validated.workspaceId, validated.botId)]: validated,
      },
    }
    writeDemoEnvelope(userDraftsStorageKey(userId), nextData, options)
    return
  }
  const data = read.data
  const map = readConversationDraftsMap(data)
  const nextData: Record<string, unknown> = {
    ...data,
    conversationDrafts: {
      ...map,
      [conversationDraftEntryKey(validated.workspaceId, validated.botId)]: validated,
    },
  }
  writeDemoEnvelope(userDraftsStorageKey(userId), nextData, options)
}

/** 删除指定对话草稿；不存在时安全无副作用；保留同键其他字段、其他草稿与成果草稿。 */
export function deleteConversationDraft(
  userId: string,
  workspaceId: string,
  botId: BotId,
  storage?: Storage,
): void {
  const options = storage ? { storage } : {}
  const read = readEnvelopeData(userId, storage)
  if (read === 'missing') return
  const data = read.data
  const map = readConversationDraftsMap(data)
  const entryKey = conversationDraftEntryKey(workspaceId, botId)
  if (!(entryKey in map)) return
  const nextMap = { ...map }
  delete nextMap[entryKey]
  writeDemoEnvelope(
    userDraftsStorageKey(userId),
    { ...data, conversationDrafts: nextMap },
    options,
  )
}
