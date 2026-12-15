// 独立对话演示端点（#204 / SPEC §3、§4、§8）：
// - GET  /workspaces/:workspaceId/bots/:botId/messages：游标分页（时间正序，最近 20 条，nextCursor/hasMore）；
// - POST /workspaces/:workspaceId/bots/:botId/messages：即时落盘用户消息 + streaming 助手占位，
//   触发无头运行时按确定性脚本切片推进；同一对话 streaming 时 409，不同 Bot 可并行；
// - POST /messages/:messageId/stop：停止当前 streaming 回复并保留已输出部分；
// - POST /messages/:messageId/retry：仅最新一条 stopped/failed 助手回复原位完整重新生成；
// - 权限：可见性同工作区（主管全见、办案人员仅本人承办、被转派走 404）；
//   非承办主管/只读可见但不可写（403 FORBIDDEN）；已结案写操作 409 STATE_CONFLICT。
import {
  ConversationMessagePageSchema,
  ConversationMessageSchema,
  ConversationMessagesQuerySchema,
  SendConversationMessageRequestSchema,
  SendConversationMessageResponseSchema,
  WORKBENCH_CONVERSATION_AUTOSTOP_AFTER_CHUNKS,
  WORKBENCH_CONVERSATION_FAILURE_AFTER_CHUNKS,
  WORKBENCH_CONVERSATION_TRIGGERS,
  WORKBENCH_ERROR_CODES,
  resolveWorkbenchConversationScript,
  type BotId,
  type CaseRecord,
  type ClueRecord,
  type Conversation,
} from '@ne/contracts'
import { resolveCaseAccess, resolveClueAccess } from '../access.js'
import {
  conversationMessages,
  conversationSummaryForBot,
  findConversationByBot,
  isRetryableAssistantMessage,
  locateConversationMessage,
  nextConversationMessageTimestamps,
  paginateConversationMessages,
  withUpdatedConversation,
  withUpdatedMessage,
  writeConversationWorkspace,
} from '../conversation-store.js'
import {
  publishConversationChange,
  type ConversationRuntime,
} from '../conversation-runtime.js'
import { readRecordsStore, type WorkbenchRecordsData } from '../records-store.js'
import { readWorkspaceData, type WorkspaceData } from '../workspace-store.js'
import {
  decodeSegment,
  forbiddenResponse,
  invalidJsonResponse,
  jsonResponse,
  notFoundResponse,
  readJsonBody,
  stateConflictResponse,
  validationErrorResponse,
  workbenchError,
  zodValidationResponse,
  type WorkbenchApiContext,
} from './http.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WORKSPACES_PREFIX = '/api/workbench/workspaces/'
const MESSAGES_PREFIX = '/api/workbench/messages/'

interface MessagesTarget {
  readonly workspaceId: string
  readonly botId: string
}

interface MessageActionTarget {
  readonly messageId: string
  readonly action: 'stop' | 'retry'
}

interface WorkspaceAccess {
  readonly editable: boolean
  readonly closed: boolean
  readonly status: string
  readonly revision: number
}

type AccessEvaluation =
  | { readonly kind: 'not_found' }
  | ({ readonly kind: 'visible' } & WorkspaceAccess)

function parseMessagesTarget(pathname: string): MessagesTarget | null {
  if (!pathname.startsWith(WORKSPACES_PREFIX)) return null
  const rest = pathname.slice(WORKSPACES_PREFIX.length)
  const segments = rest.split('/')
  if (segments.length !== 4 || segments[1] !== 'bots' || segments[3] !== 'messages') {
    return null
  }
  const workspaceId = decodeSegment(segments[0] ?? '')
  const botId = decodeSegment(segments[2] ?? '')
  if (workspaceId === null || workspaceId.length === 0) return null
  if (botId === null || botId.length === 0) return null
  return { workspaceId, botId }
}

function parseMessageActionTarget(pathname: string): MessageActionTarget | null {
  if (!pathname.startsWith(MESSAGES_PREFIX)) return null
  const rest = pathname.slice(MESSAGES_PREFIX.length)
  const segments = rest.split('/')
  if (segments.length !== 2) return null
  const action = segments[1]
  if (action !== 'stop' && action !== 'retry') return null
  const messageId = decodeSegment(segments[0] ?? '')
  if (messageId === null || messageId.length === 0) return null
  return { messageId, action }
}

function readRecords(ctx: WorkbenchApiContext): WorkbenchRecordsData {
  return readRecordsStore({ storage: ctx.storage, now: ctx.now }).data
}

function workspaceContext(
  data: WorkbenchRecordsData,
  workspaceId: string,
): { clue: ClueRecord; caseRecord: CaseRecord | null } | null {
  if (!UUID_PATTERN.test(workspaceId)) return null
  const clue = data.clues.find((item) => item.workspaceId === workspaceId)
  if (!clue) return null
  const caseRecord =
    (clue.caseId ? data.cases.find((item) => item.id === clue.caseId) : undefined) ??
    data.cases.find((item) => item.workspaceId === workspaceId) ??
    null
  return { clue, caseRecord }
}

function canViewRecord(ctx: WorkbenchApiContext, assigneeId: string | null): boolean {
  return (
    ctx.actor.demoRole === 'supervisor' ||
    (assigneeId !== null && assigneeId === ctx.actor.id)
  )
}

function evaluateWorkspaceAccess(
  ctx: WorkbenchApiContext,
  workspaceId: string,
): AccessEvaluation {
  const data = readRecords(ctx)
  const context = workspaceContext(data, workspaceId)
  if (!context) return { kind: 'not_found' }
  const { clue, caseRecord } = context
  const recordAssigneeId = caseRecord ? caseRecord.assigneeId : clue.assigneeId
  if (!canViewRecord(ctx, recordAssigneeId)) return { kind: 'not_found' }
  const decision = caseRecord
    ? resolveCaseAccess(ctx.actor, {
        status: caseRecord.status,
        assigneeId: caseRecord.assigneeId,
        workspaceId,
      })
    : resolveClueAccess(ctx.actor, {
        status: clue.status,
        assigneeId: clue.assigneeId,
        workspaceId,
      })
  if (!decision.canView || !decision.workspace.canView) return { kind: 'not_found' }
  const record = caseRecord ?? clue
  return {
    kind: 'visible',
    editable: decision.accessMode === 'editable',
    closed: record.status === 'closed',
    status: record.status,
    revision: record.revision,
  }
}

function denyWrite(access: AccessEvaluation): Response | null {
  if (access.kind === 'not_found') return notFoundResponse()
  if (access.editable) return null
  if (access.closed) {
    return stateConflictResponse(
      { revision: access.revision, status: access.status },
      '已结案，对话内容只读',
    )
  }
  return forbiddenResponse()
}

interface ConversationContext {
  readonly access: WorkspaceAccess & { readonly kind: 'visible' }
  readonly data: WorkspaceData
  readonly conversation: Conversation
}

type ConversationContextResult =
  | { readonly kind: 'ok'; readonly context: ConversationContext }
  | { readonly kind: 'error'; readonly response: Response }

function loadConversationContext(
  ctx: WorkbenchApiContext,
  target: MessagesTarget,
): ConversationContextResult {
  const access = evaluateWorkspaceAccess(ctx, target.workspaceId)
  if (access.kind === 'not_found') {
    return { kind: 'error', response: notFoundResponse() }
  }
  const read = readWorkspaceData(target.workspaceId, {
    storage: ctx.storage,
    now: ctx.now,
  })
  if (read.status !== 'ok' || read.data === null) {
    return { kind: 'error', response: notFoundResponse() }
  }
  const conversation = findConversationByBot(read.data, target.botId as BotId)
  if (!conversation || conversation.workspaceId !== target.workspaceId) {
    return { kind: 'error', response: notFoundResponse() }
  }
  return { kind: 'ok', context: { access, data: read.data, conversation } }
}

function queryFromUrl(url: URL): Record<string, string> {
  const raw: Record<string, string> = {}
  const before = url.searchParams.get('before')
  if (before !== null) raw['before'] = before
  const limit = url.searchParams.get('limit')
  if (limit !== null) raw['limit'] = limit
  return raw
}

function getMessagesResponse(ctx: WorkbenchApiContext, target: MessagesTarget): Response {
  const parsedQuery = ConversationMessagesQuerySchema.safeParse(queryFromUrl(ctx.url))
  if (!parsedQuery.success) return zodValidationResponse(parsedQuery.error)
  const loaded = loadConversationContext(ctx, target)
  if (loaded.kind === 'error') return loaded.response
  const { data, conversation } = loaded.context
  const result = paginateConversationMessages(
    conversationMessages(data, conversation.id),
    parsedQuery.data.before,
    parsedQuery.data.limit,
  )
  if (!result.cursorFound) {
    return validationErrorResponse([
      { path: 'before', code: 'custom', message: '分页游标不存在' },
    ])
  }
  return jsonResponse(ConversationMessagePageSchema.parse(result.page), 200)
}

async function postMessageResponse(
  ctx: WorkbenchApiContext,
  runtime: ConversationRuntime,
  target: MessagesTarget,
): Promise<Response> {
  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsedBody = SendConversationMessageRequestSchema.safeParse(raw.value)
  if (!parsedBody.success) return zodValidationResponse(parsedBody.error)

  const access = evaluateWorkspaceAccess(ctx, target.workspaceId)
  const denied = denyWrite(access)
  if (denied) return denied
  if (access.kind === 'not_found') return notFoundResponse()

  const read = readWorkspaceData(target.workspaceId, {
    storage: ctx.storage,
    now: ctx.now,
  })
  if (read.status !== 'ok' || read.data === null) return notFoundResponse()
  const data = read.data
  const conversation = findConversationByBot(data, target.botId as BotId)
  if (!conversation || conversation.workspaceId !== target.workspaceId) {
    return notFoundResponse()
  }

  const existingMessages = conversationMessages(data, conversation.id)
  if (
    existingMessages.some(
      (message) => message.role === 'assistant' && message.replyStatus === 'streaming',
    )
  ) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '当前对话正在生成回复，请先停止或等待完成',
    )
  }

  const content = parsedBody.data.content.trim()
  const priorUserCount = existingMessages.filter((message) => message.role === 'user').length
  const script = resolveWorkbenchConversationScript(conversation.botId, content, priorUserCount)
  const failureSwitch = runtime.takeFailureNextReplySwitch()
  const failTriggered = content.includes(WORKBENCH_CONVERSATION_TRIGGERS.fail)
  const autoStopTriggered = content.includes(WORKBENCH_CONVERSATION_TRIGGERS.autoStop)
  const failureAfterChunks =
    failureSwitch || failTriggered ? WORKBENCH_CONVERSATION_FAILURE_AFTER_CHUNKS : null
  const autoStopAfterChunks =
    !failureSwitch && !failTriggered && autoStopTriggered
      ? WORKBENCH_CONVERSATION_AUTOSTOP_AFTER_CHUNKS
      : null

  const timestamps = nextConversationMessageTimestamps(data, ctx.now)
  const userMessage = ConversationMessageSchema.parse({
    id: generateMessageId(),
    conversationId: conversation.id,
    workspaceId: target.workspaceId,
    botId: conversation.botId,
    role: 'user',
    content,
    card: null,
    replyStatus: null,
    createdAt: timestamps.userMessageAt,
    completedAt: null,
  })
  const assistantMessage = ConversationMessageSchema.parse({
    id: generateMessageId(),
    conversationId: conversation.id,
    workspaceId: target.workspaceId,
    botId: conversation.botId,
    role: 'assistant',
    content: '',
    card: null,
    replyStatus: 'streaming',
    createdAt: timestamps.assistantMessageAt,
    completedAt: null,
  })

  let nextData: WorkspaceData = {
    ...data,
    messages: [...data.messages, userMessage, assistantMessage],
  }
  nextData = withUpdatedConversation(nextData, conversation.id, timestamps.assistantMessageAt)
  const written = writeConversationWorkspace(target.workspaceId, nextData, {
    storage: ctx.storage,
    now: timestamps.assistantMessageAt,
  })
  const summary = conversationSummaryForBot(written, target.workspaceId, conversation.botId)
  runtime.startStream({
    storage: ctx.storage,
    userId: ctx.actor.id,
    workspaceId: target.workspaceId,
    botId: conversation.botId,
    conversationId: conversation.id,
    messageId: assistantMessage.id,
    chunks: script.chunks,
    failureAfterChunks,
    autoStopAfterChunks,
    ...(script.deliverable ? { deliverableLinkage: script.deliverable } : {}),
  })
  publishConversationChange({
    workspaceId: target.workspaceId,
    botId: conversation.botId,
    kind: 'sent',
    messages: [userMessage, assistantMessage],
    summary,
  })
  return jsonResponse(
    SendConversationMessageResponseSchema.parse({ userMessage, assistantMessage }),
    201,
  )
}

function generateMessageId(): string {
  const cryptoApi = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID()
  const hex = (length: number) =>
    Array.from({ length }, () => Math.floor(Math.random() * 16).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`
}

function stopMessageResponse(
  ctx: WorkbenchApiContext,
  runtime: ConversationRuntime,
  messageId: string,
): Response {
  const located = locateConversationMessage(ctx.storage, messageId)
  if (!located) return notFoundResponse()
  const access = evaluateWorkspaceAccess(ctx, located.workspaceId)
  const denied = denyWrite(access)
  if (denied) return denied
  const read = readWorkspaceData(located.workspaceId, {
    storage: ctx.storage,
    now: ctx.now,
  })
  if (read.status !== 'ok' || read.data === null) return notFoundResponse()
  const message = read.data.messages.find((item) => item.id === messageId)
  if (!message) return notFoundResponse()
  if (message.role !== 'assistant' || message.replyStatus !== 'streaming') {
    return workbenchError(409, WORKBENCH_ERROR_CODES.STATE_CONFLICT, '当前消息不在生成中')
  }
  if (runtime.hasActiveStream(messageId)) {
    const stopped = runtime.stopStream(messageId)
    if (stopped) return jsonResponse(ConversationMessageSchema.parse(stopped), 200)
  }
  const now = ctx.now
  const stopped = ConversationMessageSchema.parse({
    ...message,
    replyStatus: 'stopped',
    completedAt: message.completedAt ?? now,
  })
  let data = withUpdatedMessage(read.data, stopped)
  data = withUpdatedConversation(data, message.conversationId, now)
  const written = writeConversationWorkspace(located.workspaceId, data, {
    storage: ctx.storage,
    now,
  })
  publishConversationChange({
    workspaceId: located.workspaceId,
    botId: message.botId,
    kind: 'stopped',
    message: stopped,
    summary: conversationSummaryForBot(written, located.workspaceId, message.botId),
  })
  return jsonResponse(stopped, 200)
}

function retryMessageResponse(
  ctx: WorkbenchApiContext,
  runtime: ConversationRuntime,
  messageId: string,
): Response {
  const located = locateConversationMessage(ctx.storage, messageId)
  if (!located) return notFoundResponse()
  const workspaceId = located.workspaceId
  const access = evaluateWorkspaceAccess(ctx, workspaceId)
  const denied = denyWrite(access)
  if (denied) return denied
  const read = readWorkspaceData(workspaceId, { storage: ctx.storage, now: ctx.now })
  if (read.status !== 'ok' || read.data === null) return notFoundResponse()
  const data = read.data
  const message = data.messages.find((item) => item.id === messageId)
  if (!message) return notFoundResponse()
  const conversation = data.conversations.find((item) => item.id === message.conversationId)
  if (!conversation) return notFoundResponse()

  const sorted = conversationMessages(data, conversation.id)
  if (!isRetryableAssistantMessage(sorted, messageId)) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '仅最新一条已停止或失败的回复可重试',
    )
  }
  const assistantIndex = sorted.findIndex((item) => item.id === messageId)
  const precedingUsers = sorted
    .slice(0, assistantIndex)
    .filter((item) => item.role === 'user')
  const precedingUser = precedingUsers[precedingUsers.length - 1]
  if (!precedingUser) {
    return workbenchError(409, WORKBENCH_ERROR_CODES.STATE_CONFLICT, '缺少可重试的用户消息')
  }
  const script = resolveWorkbenchConversationScript(
    conversation.botId,
    precedingUser.content,
    precedingUsers.length - 1,
  )
  const now = ctx.now
  const streamingMessage = ConversationMessageSchema.parse({
    ...message,
    content: '',
    card: null,
    replyStatus: 'streaming',
    completedAt: null,
  })
  let nextData = withUpdatedMessage(data, streamingMessage)
  nextData = withUpdatedConversation(nextData, conversation.id, now)
  const written = writeConversationWorkspace(workspaceId, nextData, {
    storage: ctx.storage,
    now,
  })
  runtime.startStream({
    storage: ctx.storage,
    userId: ctx.actor.id,
    workspaceId,
    botId: conversation.botId,
    conversationId: conversation.id,
    messageId,
    chunks: script.chunks,
    failureAfterChunks: null,
    autoStopAfterChunks: null,
    ...(script.deliverable ? { deliverableLinkage: script.deliverable } : {}),
  })
  publishConversationChange({
    workspaceId,
    botId: conversation.botId,
    kind: 'retried',
    message: streamingMessage,
    summary: conversationSummaryForBot(written, workspaceId, conversation.botId),
  })
  return jsonResponse(streamingMessage, 200)
}

/**
 * 处理 `/api/workbench/workspaces/:workspaceId/bots/:botId/messages`（GET/POST）与
 * `/api/workbench/messages/:messageId/{stop,retry}`（POST）；不属于这些路径返回 null。
 */
export async function handleConversationApiRequest(
  ctx: WorkbenchApiContext,
  runtime: ConversationRuntime,
): Promise<Response | null> {
  const pathname = ctx.url.pathname
  const messagesTarget = parseMessagesTarget(pathname)
  if (messagesTarget) {
    if (ctx.method === 'GET') return getMessagesResponse(ctx, messagesTarget)
    if (ctx.method === 'POST') return postMessageResponse(ctx, runtime, messagesTarget)
    return null
  }
  const actionTarget = parseMessageActionTarget(pathname)
  if (actionTarget) {
    if (ctx.method !== 'POST') return null
    if (actionTarget.action === 'stop') {
      return stopMessageResponse(ctx, runtime, actionTarget.messageId)
    }
    return retryMessageResponse(ctx, runtime, actionTarget.messageId)
  }
  return null
}
