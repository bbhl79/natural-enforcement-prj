// 工作区聚合存储（#203 / SPEC §5）：
// 键 `ne:workbench-demo:v1:workspace:<workspaceId>` 存 3 个 Bot 对话与消息、成果与版本（含工作区元数据）。
// 单条校验边界：信封只校验五段集合形状，每条对话/消息/成果/版本独立过契约 schema；
// 单条损坏仅进入 corrupted 标记或成果摘要的 corrupted 标记，不拖垮整个工作区。
import { z } from 'zod'
import {
  BOT_IDS,
  CaseWorkspaceSchema,
  ConversationMessageSchema,
  ConversationSchema,
  DeliverableSchema,
  DeliverableVersionSchema,
  type CaseWorkspace,
  type Conversation,
  type ConversationGenerationStatus,
  type ConversationMessage,
  type ConversationSummary,
  type Deliverable,
  type DeliverableKind,
  type DeliverableOrigin,
  type DeliverableSummary,
  type DeliverableVersion,
} from '@ne/contracts'
import {
  readWorkspaceStore,
  validateItemList,
  writeWorkspaceStore,
  type CorruptedItemMarker,
  type DemoReadOptions,
  type DemoWriteOptions,
} from './storage.js'

export interface WorkspaceData {
  workspace: CaseWorkspace
  conversations: Conversation[]
  messages: ConversationMessage[]
  deliverables: Deliverable[]
  versions: DeliverableVersion[]
}

const WorkspaceAggregateSchema = z
  .object({
    workspace: z.unknown(),
    conversations: z.array(z.unknown()),
    messages: z.array(z.unknown()),
    deliverables: z.array(z.unknown()),
    versions: z.array(z.unknown()),
  })
  .strict()
type WorkspaceAggregate = z.infer<typeof WorkspaceAggregateSchema>

export interface WorkspaceReadResult {
  readonly status: 'ok' | 'missing' | 'reset_needed'
  readonly resetNeeded: boolean
  readonly data: WorkspaceData | null
  readonly corrupted: CorruptedItemMarker[]
  readonly backupKey: string | null
  readonly conversationSummaries: ConversationSummary[]
  readonly deliverableSummaries: DeliverableSummary[]
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/

/**
 * 对话级生成状态推导（SPEC §8.4）：最新助手消息 completed → idle；
 * streaming → streaming；stopped / failed 跟随该消息；无助手消息 → idle。
 */
export function deriveConversationGenerationStatus(
  messages: readonly ConversationMessage[],
): ConversationGenerationStatus {
  let latest: ConversationMessage | null = null
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    if (latest === null) {
      latest = message
      continue
    }
    const current = Date.parse(message.createdAt)
    const previous = Date.parse(latest.createdAt)
    if (current > previous || (current === previous && message.id > latest.id)) {
      latest = message
    }
  }
  if (latest === null) return 'idle'
  switch (latest.replyStatus) {
    case 'streaming':
      return 'streaming'
    case 'stopped':
      return 'stopped'
    case 'failed':
      return 'failed'
    case 'completed':
    case null:
    default:
      return 'idle'
  }
}

export function summarizeConversations(
  workspaceId: string,
  conversations: readonly Conversation[],
  messages: readonly ConversationMessage[],
): ConversationSummary[] {
  const byId = new Map(conversations.map((conversation) => [conversation.id, conversation]))
  const ordered: ConversationSummary[] = []
  const botOrder = new Map<string, number>(BOT_IDS.map((botId, index) => [botId, index]))
  const sorted = [...conversations].sort(
    (a, b) => (botOrder.get(a.botId) ?? 99) - (botOrder.get(b.botId) ?? 99),
  )
  for (const conversation of sorted) {
    if (conversation.workspaceId !== workspaceId) continue
    if (byId.get(conversation.id) !== conversation) continue
    const ownMessages = messages
      .filter((message) => message.conversationId === conversation.id)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    const lastMessage = ownMessages[ownMessages.length - 1] ?? null
    ordered.push({
      id: conversation.id,
      workspaceId: conversation.workspaceId,
      botId: conversation.botId,
      generationStatus: deriveConversationGenerationStatus(ownMessages),
      messageCount: ownMessages.length,
      lastMessageAt: lastMessage?.createdAt ?? null,
      updatedAt: conversation.updatedAt,
    })
  }
  return ordered
}

function fallbackDeliverableSummary(
  raw: unknown,
  workspaceId: string,
  workspaceCreatedAt: string,
): DeliverableSummary | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const id = record['id']
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) return null
  const title =
    typeof record['title'] === 'string' && record['title'].trim().length > 0
      ? record['title']
      : '已损坏成果'
  const kind: DeliverableKind = record['kind'] === 'table' ? 'table' : 'markdown'
  const origin: DeliverableOrigin =
    record['origin'] === 'seed' || record['origin'] === 'bot' || record['origin'] === 'manual'
      ? record['origin']
      : 'manual'
  const latestVersionId =
    typeof record['latestVersionId'] === 'string' && UUID_PATTERN.test(record['latestVersionId'])
      ? record['latestVersionId']
      : null
  const rawVersionNumber = record['latestVersionNumber']
  const latestVersionNumber =
    typeof rawVersionNumber === 'number' &&
    Number.isInteger(rawVersionNumber) &&
    rawVersionNumber > 0
      ? rawVersionNumber
      : 0
  const createdAtRaw = record['createdAt']
  const updatedAtRaw = record['updatedAt']
  const createdAt =
    typeof createdAtRaw === 'string' && ISO_PATTERN.test(createdAtRaw)
      ? createdAtRaw
      : workspaceCreatedAt
  const updatedAt =
    typeof updatedAtRaw === 'string' && ISO_PATTERN.test(updatedAtRaw) ? updatedAtRaw : createdAt
  const revisionRaw = record['revision']
  const revision =
    typeof revisionRaw === 'number' && Number.isInteger(revisionRaw) && revisionRaw > 0
      ? revisionRaw
      : 1
  return {
    id,
    workspaceId: typeof record['workspaceId'] === 'string' ? workspaceId : workspaceId,
    title: title.slice(0, 50),
    kind,
    origin,
    latestVersionId: latestVersionNumber > 0 ? latestVersionId : null,
    latestVersionNumber: latestVersionNumber > 0 && latestVersionId !== null ? latestVersionNumber : 0,
    createdAt,
    updatedAt,
    revision,
    corrupted: true,
  }
}

function summarizeDeliverables(
  workspaceId: string,
  workspaceCreatedAt: string,
  rawDeliverables: readonly unknown[],
  validDeliverables: readonly Deliverable[],
  validVersions: readonly DeliverableVersion[],
): DeliverableSummary[] {
  const validById = new Map(validDeliverables.map((item) => [item.id, item]))
  const versionsById = new Map(validVersions.map((item) => [item.id, item]))
  const summaries: DeliverableSummary[] = []
  const seen = new Set<string>()

  for (const raw of rawDeliverables) {
    const rawId =
      typeof raw === 'object' && raw !== null && typeof (raw as { id?: unknown }).id === 'string'
        ? (raw as { id: string }).id
        : null
    const deliverable = rawId ? validById.get(rawId) : undefined
    if (!deliverable) {
      const fallback = fallbackDeliverableSummary(raw, workspaceId, workspaceCreatedAt)
      if (fallback && !seen.has(fallback.id)) {
        seen.add(fallback.id)
        summaries.push(fallback)
      }
      continue
    }
    if (seen.has(deliverable.id)) continue
    seen.add(deliverable.id)
    let corrupted = false
    if (deliverable.latestVersionNumber > 0) {
      const latest = deliverable.latestVersionId
        ? versionsById.get(deliverable.latestVersionId)
        : undefined
      if (
        !latest ||
        latest.deliverableId !== deliverable.id ||
        latest.versionNumber !== deliverable.latestVersionNumber ||
        latest.content.kind !== deliverable.kind
      ) {
        corrupted = true
      }
    }
    summaries.push({
      id: deliverable.id,
      workspaceId: deliverable.workspaceId,
      title: deliverable.title,
      kind: deliverable.kind,
      origin: deliverable.origin,
      latestVersionId: deliverable.latestVersionId,
      latestVersionNumber: deliverable.latestVersionNumber,
      createdAt: deliverable.createdAt,
      updatedAt: deliverable.updatedAt,
      revision: deliverable.revision,
      corrupted,
    })
  }
  return summaries.sort((a, b) => {
    const byCreated = Date.parse(a.createdAt) - Date.parse(b.createdAt)
    if (byCreated !== 0) return byCreated
    return a.id.localeCompare(b.id)
  })
}

export function readWorkspaceData(
  workspaceId: string,
  options: DemoReadOptions = {},
): WorkspaceReadResult {
  const empty = {
    corrupted: [] as CorruptedItemMarker[],
    conversationSummaries: [] as ConversationSummary[],
    deliverableSummaries: [] as DeliverableSummary[],
  }
  const result = readWorkspaceStore(workspaceId, WorkspaceAggregateSchema, options)
  if (result.status === 'missing') {
    return {
      status: 'missing',
      resetNeeded: result.resetNeeded,
      data: null,
      backupKey: null,
      ...empty,
    }
  }
  if (result.status === 'reset_needed') {
    return {
      status: 'reset_needed',
      resetNeeded: true,
      data: null,
      backupKey: result.backupKey,
      ...empty,
    }
  }

  const aggregate: WorkspaceAggregate = result.envelope.data
  const workspaceParsed = CaseWorkspaceSchema.safeParse(aggregate.workspace)
  if (!workspaceParsed.success || workspaceParsed.data.id !== workspaceId) {
    return {
      status: 'reset_needed',
      resetNeeded: true,
      data: null,
      backupKey: null,
      ...empty,
    }
  }
  const conversations = validateItemList(
    aggregate.conversations,
    ConversationSchema,
    'conversation',
  )
  const messages = validateItemList(aggregate.messages, ConversationMessageSchema, 'message')
  const deliverables = validateItemList(aggregate.deliverables, DeliverableSchema, 'deliverable')
  const versions = validateItemList(
    aggregate.versions,
    DeliverableVersionSchema,
    'deliverableVersion',
  )
  const data: WorkspaceData = {
    workspace: workspaceParsed.data,
    conversations: conversations.items,
    messages: messages.items,
    deliverables: deliverables.items,
    versions: versions.items,
  }
  return {
    status: 'ok',
    resetNeeded: false,
    data,
    backupKey: null,
    corrupted: [
      ...conversations.corrupted,
      ...messages.corrupted,
      ...deliverables.corrupted,
      ...versions.corrupted,
    ],
    conversationSummaries: summarizeConversations(workspaceId, data.conversations, data.messages),
    deliverableSummaries: summarizeDeliverables(
      workspaceId,
      workspaceParsed.data.createdAt,
      aggregate.deliverables,
      data.deliverables,
      data.versions,
    ),
  }
}

export function writeWorkspaceData(
  workspaceId: string,
  data: WorkspaceData,
  options: DemoWriteOptions = {},
): void {
  writeWorkspaceStore(workspaceId, data, options)
}
