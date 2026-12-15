// 演示对话无头运行时（#204 / SPEC §4、§8）：
// - 归属 demo fetch 引擎页面内生命周期，不随 React 组件切换/卸载而停止；
// - 每个 streaming 助手消息持有独立切片定时器，不同 Bot 可并行后台推进；
// - 按导出间隔切片推进确定性脚本，逐切片节流写入工作区并发布订阅事件同步 RTK Query cache；
// - 支持手动停止（保留已输出部分转 stopped）、确定性失败（保留已输出部分转 failed）；
// - 新运行时首个请求把遗留 streaming 一律转 stopped（刷新中断），保留已输出内容；
// - 进入 backToLogin/forgetAccessToken 时经 #201 后台停止钩子停止推进并保留部分内容。
import {
  ConversationMessageSchema,
  WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES,
  WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS,
  type BotDeliverableTemplate,
  type BotId,
  type ConversationMessage,
  type ConversationSummary,
  type WorkbenchConversationExceptionSwitch,
} from '@ne/contracts'
import { registerWorkbenchBackgroundStopHook } from './headless-runtime.js'
import { noteAssistantReplyPersisted } from './conversation-unread.js'
import {
  applyBotDeliverableLinkage,
  botDeliverableLimitSuffix,
  type ApplyBotDeliverableLinkageResult,
  type BotDeliverableLinkageEvent,
} from './bot-deliverable-linkage.js'
import { generateUuid } from './api/http.js'
import {
  conversationSummaryForBot,
  withUpdatedConversation,
  withUpdatedMessage,
  writeConversationWorkspace,
} from './conversation-store.js'
import { DEMO_STORAGE_PREFIX, listStorageKeys } from './storage.js'
import { readWorkspaceData } from './workspace-store.js'

export type ConversationChangeKind =
  | 'sent'
  | 'retried'
  | 'slice'
  | 'completed'
  | 'stopped'
  | 'failed'

export interface ConversationChangeEvent {
  readonly workspaceId: string
  readonly botId: BotId
  readonly kind: ConversationChangeKind
  readonly message?: ConversationMessage
  readonly messages?: readonly ConversationMessage[]
  readonly summary: ConversationSummary | null
  /** Bot 联动成果结果（#209）：生成/更新/50 版上限阻止；供右栏与对话提示。 */
  readonly deliverableLinkage?: BotDeliverableLinkageEvent
}

type ConversationChangeListener = (event: ConversationChangeEvent) => void

const changeListeners = new Set<ConversationChangeListener>()

/** 订阅对话变更事件（发送/重试/切片/完成/停止/失败），供 UI 同步 RTK Query cache。 */
export function subscribeConversationChanges(listener: ConversationChangeListener): () => void {
  changeListeners.add(listener)
  return () => {
    changeListeners.delete(listener)
  }
}

export function publishConversationChange(event: ConversationChangeEvent): void {
  for (const listener of [...changeListeners]) {
    try {
      listener(event)
    } catch {
      // 订阅方异常不应影响其他订阅者或运行时推进。
    }
  }
}

export interface ConversationStreamInput {
  readonly storage: Storage
  /** 触发该回复的演示 userId（未读属于该用户；缺省时不写未读） */
  readonly userId?: string
  readonly workspaceId: string
  readonly botId: BotId
  readonly conversationId: string
  readonly messageId: string
  readonly chunks: readonly string[]
  /** 输出 N 个切片后确定性失败（null 表示不失败） */
  readonly failureAfterChunks: number | null
  /** 输出 N 个切片后确定性停止（null 表示不自动停止） */
  readonly autoStopAfterChunks: number | null
  /** 回复成功完成时确定性生成/更新成果（#209；由对话脚本常量决定） */
  readonly deliverableLinkage?: BotDeliverableTemplate
}

export interface CreateConversationRuntimeOptions {
  /** 可注入时钟；缺省当前时间（假定时器下随 Date 推进） */
  now?: () => string
  /** 一次性异常开关（测试/演示确定性注入） */
  conversationExceptionSwitches?: readonly WorkbenchConversationExceptionSwitch[]
}

export interface ConversationRuntime {
  /** 每个运行时实例仅执行一次：刷新后遗留 streaming 助手消息转为 stopped 并保留内容。 */
  reconcileStreamingMessages(storage: Storage): void
  /** 为指定助手消息启动确定性切片流式推进（若同一消息已有旧流则先静默取消旧流）。 */
  startStream(input: ConversationStreamInput): void
  /** 停止当前运行中的流并保留已输出内容；无活动流返回 null。 */
  stopStream(messageId: string): ConversationMessage | null
  hasActiveStream(messageId: string): boolean
  /** 取出并消费「下一条回复失败」开关（一次性）。 */
  takeFailureNextReplySwitch(): boolean
}

const WORKSPACE_KEY_PREFIX = `${DEMO_STORAGE_PREFIX}workspace:`

interface ActiveStream {
  readonly input: ConversationStreamInput
  index: number
  content: string
  timer: ReturnType<typeof setTimeout> | null
  unregisterStop: (() => void) | null
  finished: boolean
  cleanupGlobal: (() => void) | null
}

/** 跨运行时按 messageId 登记活动流：重试/刷新对同一消息启动新流时静默取消旧流。 */
const activeStreamByMessage = new Map<string, { cancelSilently: () => void }>()

export function createConversationRuntime(
  options: CreateConversationRuntimeOptions = {},
): ConversationRuntime {
  const activeStreams = new Map<string, ActiveStream>()
  const pendingSwitches = new Set<WorkbenchConversationExceptionSwitch>(
    options.conversationExceptionSwitches ?? [],
  )
  const nowString = (): string =>
    options.now ? options.now() : new Date().toISOString()
  let reconciled = false

  function detach(stream: ActiveStream): void {
    if (stream.timer !== null) {
      clearTimeout(stream.timer)
      stream.timer = null
    }
    if (stream.unregisterStop !== null) {
      const unregister = stream.unregisterStop
      stream.unregisterStop = null
      unregister()
    }
    if (activeStreams.get(stream.input.messageId) === stream) {
      activeStreams.delete(stream.input.messageId)
    }
    if (stream.cleanupGlobal !== null) {
      const cleanup = stream.cleanupGlobal
      stream.cleanupGlobal = null
      cleanup()
    }
  }

  function cancelSilently(stream: ActiveStream): void {
    if (stream.finished) return
    stream.finished = true
    detach(stream)
  }

  function scheduleTick(stream: ActiveStream): void {
    if (stream.finished) return
    stream.timer = setTimeout(() => {
      stream.timer = null
      tick(stream)
    }, WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS)
  }

  function persistTerminal(
    stream: ActiveStream,
    status: 'stopped' | 'failed' | 'completed',
  ): ConversationMessage | null {
    const now = nowString()
    let read
    try {
      read = readWorkspaceData(stream.input.workspaceId, {
        storage: stream.input.storage,
        now,
      })
    } catch {
      return null
    }
    if (read.status !== 'ok' || read.data === null) return null
    const current = read.data.messages.find((item) => item.id === stream.input.messageId)
    if (!current || current.role !== 'assistant') return null
    const content =
      current.content.length >= stream.content.length ? current.content : stream.content
    let linkageResult: ApplyBotDeliverableLinkageResult | null = null
    if (status === 'completed' && stream.input.deliverableLinkage !== undefined) {
      linkageResult = applyBotDeliverableLinkage(read.data, {
        workspaceId: stream.input.workspaceId,
        botId: stream.input.botId,
        linkage: stream.input.deliverableLinkage,
        now,
        generateId: generateUuid,
      })
    }
    const finalContent =
      linkageResult?.event.limitReached === true
        ? content + botDeliverableLimitSuffix(linkageResult.event.message)
        : content
    let updated: ConversationMessage
    try {
      updated = ConversationMessageSchema.parse({
        ...current,
        content: finalContent,
        card: linkageResult?.card ?? null,
        replyStatus: status,
        completedAt: current.completedAt ?? now,
      })
    } catch {
      return null
    }
    try {
      let nextData = withUpdatedMessage(linkageResult?.data ?? read.data, updated)
      nextData = withUpdatedConversation(nextData, stream.input.conversationId, now)
      const written = writeConversationWorkspace(stream.input.workspaceId, nextData, {
        storage: stream.input.storage,
        now,
      })
      if (status === 'completed' || status === 'failed') {
        noteAssistantReplyPersisted({
          userId: stream.input.userId,
          workspaceId: stream.input.workspaceId,
          botId: stream.input.botId,
          messageId: updated.id,
          storage: stream.input.storage,
          now,
        })
      }
      publishConversationChange({
        workspaceId: stream.input.workspaceId,
        botId: stream.input.botId,
        kind: status,
        message: updated,
        summary: conversationSummaryForBot(
          written,
          stream.input.workspaceId,
          stream.input.botId,
        ),
        ...(linkageResult ? { deliverableLinkage: linkageResult.event } : {}),
      })
    } catch {
      return null
    }
    return updated
  }

  function stopActiveStream(stream: ActiveStream): ConversationMessage | null {
    if (stream.finished) return null
    stream.finished = true
    detach(stream)
    return persistTerminal(stream, 'stopped')
  }

  function tick(stream: ActiveStream): void {
    if (stream.finished) return
    const { input } = stream
    const now = nowString()
    let read
    try {
      read = readWorkspaceData(input.workspaceId, { storage: input.storage, now })
    } catch {
      cancelSilently(stream)
      return
    }
    if (read.status !== 'ok' || read.data === null) {
      cancelSilently(stream)
      return
    }
    const current = read.data.messages.find((item) => item.id === input.messageId)
    if (
      !current ||
      current.role !== 'assistant' ||
      current.replyStatus !== 'streaming' ||
      current.content !== stream.content
    ) {
      // 消息已被停止/重试/刷新中断或写入其他流：旧流静默退出，不覆盖存储。
      cancelSilently(stream)
      return
    }
    if (stream.index >= input.chunks.length) {
      stream.finished = true
      detach(stream)
      persistTerminal(stream, 'completed')
      return
    }

    stream.content += input.chunks[stream.index] ?? ''
    stream.index += 1

    let terminal: 'completed' | 'stopped' | 'failed' | null = null
    if (
      input.failureAfterChunks !== null &&
      stream.index >= input.failureAfterChunks
    ) {
      terminal = 'failed'
    } else if (
      input.autoStopAfterChunks !== null &&
      stream.index >= input.autoStopAfterChunks
    ) {
      terminal = 'stopped'
    } else if (stream.index >= input.chunks.length) {
      terminal = 'completed'
    }

    let linkageResult: ApplyBotDeliverableLinkageResult | null = null
    if (
      terminal === 'completed' &&
      input.deliverableLinkage !== undefined
    ) {
      linkageResult = applyBotDeliverableLinkage(read.data, {
        workspaceId: input.workspaceId,
        botId: input.botId,
        linkage: input.deliverableLinkage,
        now,
        generateId: generateUuid,
      })
    }
    const content =
      linkageResult?.event.limitReached === true
        ? stream.content + botDeliverableLimitSuffix(linkageResult.event.message)
        : stream.content

    let updated: ConversationMessage
    try {
      updated = ConversationMessageSchema.parse({
        ...current,
        content,
        card: linkageResult?.card ?? null,
        replyStatus: terminal ?? 'streaming',
        completedAt: terminal ? now : null,
      })
    } catch {
      cancelSilently(stream)
      return
    }

    let written
    try {
      let nextData = withUpdatedMessage(linkageResult?.data ?? read.data, updated)
      if (terminal !== null) {
        nextData = withUpdatedConversation(nextData, input.conversationId, now)
      }
      written = writeConversationWorkspace(input.workspaceId, nextData, {
        storage: input.storage,
        now,
      })
    } catch {
      cancelSilently(stream)
      return
    }

    if (terminal === 'completed' || terminal === 'failed') {
      noteAssistantReplyPersisted({
        userId: input.userId,
        workspaceId: input.workspaceId,
        botId: input.botId,
        messageId: updated.id,
        storage: input.storage,
        now,
      })
    }
    publishConversationChange({
      workspaceId: input.workspaceId,
      botId: input.botId,
      kind: terminal ?? 'slice',
      message: updated,
      summary: conversationSummaryForBot(written, input.workspaceId, input.botId),
      ...(linkageResult ? { deliverableLinkage: linkageResult.event } : {}),
    })

    if (terminal !== null) {
      stream.finished = true
      detach(stream)
      return
    }
    scheduleTick(stream)
  }

  function startStream(input: ConversationStreamInput): void {
    const existing = activeStreamByMessage.get(input.messageId)
    if (existing) existing.cancelSilently()

    const stream: ActiveStream = {
      input,
      index: 0,
      content: '',
      timer: null,
      unregisterStop: null,
      finished: false,
      cleanupGlobal: null,
    }
    const cancel = (): void => cancelSilently(stream)
    const entry = { cancelSilently: cancel }
    activeStreamByMessage.set(input.messageId, entry)
    stream.cleanupGlobal = () => {
      if (activeStreamByMessage.get(input.messageId) === entry) {
        activeStreamByMessage.delete(input.messageId)
      }
    }
    activeStreams.set(input.messageId, stream)
    stream.unregisterStop = registerWorkbenchBackgroundStopHook(() => {
      stopActiveStream(stream)
    })
    scheduleTick(stream)
  }

  function stopStream(messageId: string): ConversationMessage | null {
    const stream = activeStreams.get(messageId)
    if (!stream) return null
    return stopActiveStream(stream)
  }

  function reconcileStreamingMessages(storage: Storage): void {
    if (reconciled) return
    reconciled = true
    let keys: string[]
    try {
      keys = listStorageKeys(storage)
    } catch {
      return
    }
    for (const key of keys) {
      if (!key.startsWith(WORKSPACE_KEY_PREFIX)) continue
      const workspaceId = key.slice(WORKSPACE_KEY_PREFIX.length)
      if (workspaceId.length === 0) continue
      const now = nowString()
      let read
      try {
        read = readWorkspaceData(workspaceId, { storage, now })
      } catch {
        continue
      }
      if (read.status !== 'ok' || read.data === null) continue
      const streaming = read.data.messages.filter(
        (message) => message.role === 'assistant' && message.replyStatus === 'streaming',
      )
      if (streaming.length === 0) continue
      try {
        let data = read.data
        for (const message of streaming) {
          activeStreamByMessage.get(message.id)?.cancelSilently()
          const stopped = ConversationMessageSchema.parse({
            ...message,
            replyStatus: 'stopped',
            completedAt: message.completedAt ?? now,
          })
          data = withUpdatedMessage(data, stopped)
          data = withUpdatedConversation(data, message.conversationId, now)
        }
        writeConversationWorkspace(workspaceId, data, { storage, now })
      } catch {
        // 单个工作区损坏/写入失败不影响其他工作区刷新中断收口。
      }
    }
  }

  return {
    reconcileStreamingMessages,
    startStream,
    stopStream,
    hasActiveStream: (messageId) => activeStreams.has(messageId),
    takeFailureNextReplySwitch: () => {
      if (pendingSwitches.has(WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES.FAIL_NEXT_REPLY)) {
        pendingSwitches.delete(WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES.FAIL_NEXT_REPLY)
        return true
      }
      return false
    },
  }
}
