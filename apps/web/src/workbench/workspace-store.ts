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

/** 损坏条目的原始值及其在原聚合数组中的位置（写回时按原位合并，不改写健康条目顺序）。 */
export interface CorruptedRawItem {
  readonly order: number
  readonly raw: unknown
}

export interface WorkspaceData {
  workspace: CaseWorkspace
  conversations: Conversation[]
  messages: ConversationMessage[]
  deliverables: Deliverable[]
  versions: DeliverableVersion[]
  /** 仅当存在单条损坏时出现的原始条目（不额外落键；写回时按原位置并回聚合数组）。 */
  corruptedDeliverables?: CorruptedRawItem[]
  corruptedVersions?: CorruptedRawItem[]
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

/**
 * 从损坏的成果原始值构造安全摘要（保留可识别的标识/标题/来源/版本提示，标记 corrupted）；
 * 无法识别 UUID id 时返回 null（不可从列表/详情引用）。
 */
export function corruptedDeliverableSummaryOf(
  raw: unknown,
  workspaceId: string,
  workspaceCreatedAt: string,
): DeliverableSummary | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const id = record['id']
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) return null
  const rawTitle = record['title']
  const title =
    typeof rawTitle === 'string' && rawTitle.trim().length > 0
      ? rawTitle.trim().slice(0, 50)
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
    workspaceId,
    title,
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

// 兼容旧内部名
const fallbackDeliverableSummary = corruptedDeliverableSummaryOf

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
  const corruptedDeliverables: CorruptedRawItem[] = deliverables.corrupted.map((marker) => ({
    order: marker.index,
    raw: aggregate.deliverables[marker.index],
  }))
  const corruptedVersions: CorruptedRawItem[] = versions.corrupted.map((marker) => ({
    order: marker.index,
    raw: aggregate.versions[marker.index],
  }))
  const data: WorkspaceData = {
    workspace: workspaceParsed.data,
    conversations: conversations.items,
    messages: messages.items,
    deliverables: deliverables.items,
    versions: versions.items,
    ...(corruptedDeliverables.length > 0 ? { corruptedDeliverables } : {}),
    ...(corruptedVersions.length > 0 ? { corruptedVersions } : {}),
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

function mergeRawItems(
  healthy: readonly unknown[],
  corrupted: readonly CorruptedRawItem[] | undefined,
): unknown[] {
  if (corrupted === undefined || corrupted.length === 0) return [...healthy]
  const merged = [...healthy]
  const ordered = [...corrupted].sort((a, b) => a.order - b.order)
  for (const item of ordered) {
    const at = Math.min(Math.max(0, item.order), merged.length)
    merged.splice(at, 0, item.raw)
  }
  return merged
}

function persistedWorkspaceData(data: WorkspaceData): WorkspaceAggregate {
  return {
    workspace: data.workspace,
    conversations: data.conversations,
    messages: data.messages,
    deliverables: mergeRawItems(data.deliverables, data.corruptedDeliverables),
    versions: mergeRawItems(data.versions, data.corruptedVersions),
  }
}

export function writeWorkspaceData(
  workspaceId: string,
  data: WorkspaceData,
  options: DemoWriteOptions = {},
): void {
  writeWorkspaceStore(workspaceId, persistedWorkspaceData(data), options)
}

// ---------- 损坏条目查询与移除辅助（#214） ----------

function rawRecordOf(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null
}

export function rawDeliverableId(raw: unknown): string | null {
  const record = rawRecordOf(raw)
  if (!record) return null
  const id = record['id']
  return typeof id === 'string' && id.length > 0 ? id : null
}

function corruptedVersionIdOf(item: CorruptedRawItem): string {
  const record = rawRecordOf(item.raw)
  const rawId = record?.['id']
  if (typeof rawId === 'string' && UUID_PATTERN.test(rawId)) return rawId
  return `c0000000-0000-4000-8000-${String(item.order).padStart(12, '0')}`
}

export interface CorruptedVersionInfo {
  readonly raw: unknown
  readonly order: number
  readonly id: string
  readonly versionNumber: number | null
}

/**
 * 归集约定属于某成果的损坏版本原始条目：
 * - 原始 deliverableId 等于成果 id；或原始 id 等于成果当前 latestVersionId（元数据指向的损坏最新版本）。
 * 单条损坏只在读模型降级该条，不影响同键其他成果/版本。
 */
export function corruptedVersionInfosFor(
  data: WorkspaceData,
  deliverableId: string,
  latestVersionId: string | null,
): CorruptedVersionInfo[] {
  const result: CorruptedVersionInfo[] = []
  for (const item of data.corruptedVersions ?? []) {
    const record = rawRecordOf(item.raw)
    if (!record) continue
    const rawId =
      typeof record['id'] === 'string' && UUID_PATTERN.test(record['id']) ? record['id'] : null
    const rawDeliverableId =
      typeof record['deliverableId'] === 'string' ? record['deliverableId'] : null
    const matchesDeliverable = rawDeliverableId === deliverableId
    const matchesLatestId =
      rawId !== null && latestVersionId !== null && rawId === latestVersionId
    if (!matchesDeliverable && !matchesLatestId) continue
    const rawNumber = record['versionNumber']
    const versionNumber =
      typeof rawNumber === 'number' && Number.isInteger(rawNumber) && rawNumber > 0
        ? rawNumber
        : null
    result.push({
      raw: item.raw,
      order: item.order,
      id: corruptedVersionIdOf(item),
      versionNumber,
    })
  }
  return result
}

export function removeCorruptedDeliverable(
  data: WorkspaceData,
  deliverableId: string,
): WorkspaceData {
  const current = data.corruptedDeliverables
  if (current === undefined) return data
  const next = current.filter((item) => rawDeliverableId(item.raw) !== deliverableId)
  if (next.length === current.length) return data
  if (next.length === 0) {
    const cleaned = { ...data }
    delete cleaned.corruptedDeliverables
    return cleaned
  }
  return { ...data, corruptedDeliverables: next }
}

export function removeCorruptedVersion(data: WorkspaceData, versionId: string): WorkspaceData {
  const current = data.corruptedVersions
  if (current === undefined) return data
  const next = current.filter((item) => corruptedVersionIdOf(item) !== versionId)
  if (next.length === current.length) return data
  if (next.length === 0) {
    const cleaned = { ...data }
    delete cleaned.corruptedVersions
    return cleaned
  }
  return { ...data, corruptedVersions: next }
}

/** 更新损坏成果原始条目中的 revision（用于删除其损坏历史版本后保持 revision 递增）。 */
export function bumpCorruptedDeliverableRevision(
  data: WorkspaceData,
  deliverableId: string,
): WorkspaceData {
  const current = data.corruptedDeliverables
  if (current === undefined) return data
  let changed = false
  const next = current.map((item) => {
    if (rawDeliverableId(item.raw) !== deliverableId) return item
    const record = rawRecordOf(item.raw)
    if (!record) return item
    const currentRevision = record['revision']
    const nextRevision =
      typeof currentRevision === 'number' && Number.isInteger(currentRevision) && currentRevision > 0
        ? currentRevision + 1
        : 2
    changed = true
    return { ...item, raw: { ...record, revision: nextRevision } }
  })
  return changed ? { ...data, corruptedDeliverables: next } : data
}
