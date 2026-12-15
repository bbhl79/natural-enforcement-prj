// 办案工作页中栏独立对话（#204 / SPEC §7、§8、§10）：
// - 每个 (workspaceId, botId) 独立对话：初始最近 20 条、时间正序、空对话建议提问；
// - 发送即时落盘用户消息 + streaming 助手占位；切片由 demo fetch 无头运行时推进，
//   经订阅事件同步 RTK Query cache（数据始终经 demo fetch / RTK Query）；
// - streaming 时输入可编辑、发送按钮替换为「停止」、不可再发送/排队；
// - 停止保留已输出部分并标注「已停止生成」，确定性失败显示「回复生成失败」+「重试」；
//   重试仅对最新一条 stopped/failed 助手回复原位重新生成；
// - 只读场景保留历史浏览，隐藏输入/发送/停止/重试/建议提问并显示只读提示条；
// - 流式不逐字 aria-live、不抢焦点；仅完成/停止/失败与操作结果播报一次；
// - prefers-reduced-motion 下保留静态「生成中」标记并关闭动效。
import {
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react'
import { Button } from 'antd'
import {
  DEFAULT_CURSOR_LIMIT,
  type BotDefinition,
  type ConversationMessage,
} from '@ne/contracts'
import {
  neApi,
  useGetWorkbenchMessagesQuery,
  useRetryWorkbenchMessageMutation,
  useSendWorkbenchMessageMutation,
  useStopWorkbenchMessageMutation,
} from '../../api.js'
import { useAppDispatch, type AppDispatch } from '../../store.js'
import { failureOfError, failureText } from '../../session/failure.js'
import {
  compareConversationMessages,
  findRetryableAssistantMessageId,
} from '../conversation-store.js'
import { subscribeConversationChanges } from '../conversation-runtime.js'

export interface WorkspaceConversationPanelProps {
  readonly workspaceId: string
  readonly bot: BotDefinition
  /** 只读提示文案；可编辑场景为 null */
  readonly readonlyText: string | null
  readonly loading?: boolean
  /** 「成果已就绪」卡片联动入口（#206 预留；卡片由 #209 接入）：打开右栏并选中对应成果。 */
  readonly onOpenDeliverableReady?: (deliverableId: string) => void
}

const EMPTY_MESSAGES: readonly ConversationMessage[] = []

interface Announcement {
  readonly tone: 'status' | 'alert'
  readonly text: string
}

interface MessageCacheArgs {
  readonly workspaceId: string
  readonly botId: BotDefinition['id']
  readonly limit: number
}

function patchMessagesCache(
  dispatch: AppDispatch,
  args: MessageCacheArgs,
  payload: {
    readonly messages?: readonly ConversationMessage[]
    readonly message?: ConversationMessage
  },
): void {
  dispatch(
    neApi.util.updateQueryData('getWorkbenchMessages', args, (page) => {
      const upsert = (message: ConversationMessage): void => {
        const index = page.items.findIndex((item) => item.id === message.id)
        if (index >= 0) {
          page.items[index] = message
        } else {
          page.items.push(message)
          page.items.sort(compareConversationMessages)
        }
      }
      if (payload.messages) {
        for (const message of payload.messages) upsert(message)
      }
      if (payload.message) upsert(payload.message)
    }),
  )
}

export function WorkspaceConversationPanel({
  workspaceId,
  bot,
  readonlyText,
  onOpenDeliverableReady,
}: WorkspaceConversationPanelProps) {
  const dispatch = useAppDispatch()
  const inputId = useId()
  const editable = readonlyText === null
  const messageQueryArgs = useMemo(
    () => ({ workspaceId, botId: bot.id, limit: DEFAULT_CURSOR_LIMIT }),
    [workspaceId, bot.id],
  )
  const messagesQuery = useGetWorkbenchMessagesQuery(messageQueryArgs, {
    refetchOnMountOrArgChange: true,
  })
  const [sendMessage, sendState] = useSendWorkbenchMessageMutation()
  const [stopMessage, stopState] = useStopWorkbenchMessageMutation()
  const [retryMessage, retryState] = useRetryWorkbenchMessageMutation()

  const [draft, setDraft] = useState('')
  const [announcement, setAnnouncement] = useState<Announcement | null>(null)
  const [linkageNotice, setLinkageNotice] = useState<string | null>(null)
  const composingRef = useRef(false)

  const rawMessages = messagesQuery.data?.items
  const hasForeignData = Boolean(
    rawMessages?.some(
      (message) => message.workspaceId !== workspaceId || message.botId !== bot.id,
    ),
  )
  const messages = useMemo(
    () =>
      rawMessages && !hasForeignData
        ? rawMessages
        : EMPTY_MESSAGES,
    [rawMessages, hasForeignData],
  )
  const loading = messagesQuery.isLoading || (messagesQuery.isFetching && hasForeignData)

  const streamingAssistant = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]!
      if (message.role === 'assistant' && message.replyStatus === 'streaming') {
        return message
      }
    }
    return null
  }, [messages])
  const isGenerating = streamingAssistant !== null
  const retryableMessageId = useMemo(
    () => findRetryableAssistantMessageId(messages),
    [messages],
  )

  const announce = (tone: Announcement['tone'], text: string): void => {
    setAnnouncement({ tone, text })
  }

  // 订阅无头运行时变更事件：同步 RTK Query cache（当前对话消息与工作区摘要），
  // 并且只在完成/停止/失败/操作结果时播报一次（切片不播报）。
  useLayoutEffect(() => {
    // 切换 Bot/工作区后不保留上一对话的播报文案与 Bot 联动提示。
    setAnnouncement(null)
    setLinkageNotice(null)
    return subscribeConversationChanges((event) => {
      if (event.workspaceId !== workspaceId) return
      if (event.summary) {
        const summary = event.summary
        dispatch(
          neApi.util.updateQueryData('getWorkbenchWorkspace', workspaceId, (draftData) => {
            const index = draftData.conversations.findIndex(
              (item) => item.botId === summary.botId,
            )
            if (index >= 0) draftData.conversations[index] = summary
            else draftData.conversations.push(summary)
          }),
        )
      }
      if (event.botId === bot.id) {
        patchMessagesCache(dispatch, messageQueryArgs, {
          messages: event.messages,
          message: event.message,
        })
      }
      const linkageSummary = event.deliverableLinkage?.summary
      if (linkageSummary) {
        dispatch(
          neApi.util.updateQueryData('getWorkbenchWorkspace', workspaceId, (draftData) => {
            const index = draftData.deliverables.findIndex(
              (item) => item.id === linkageSummary.id,
            )
            if (index >= 0) draftData.deliverables[index] = linkageSummary
            else draftData.deliverables.push(linkageSummary)
            draftData.deliverables.sort((a, b) => {
              const byCreated = Date.parse(a.createdAt) - Date.parse(b.createdAt)
              if (byCreated !== 0) return byCreated
              return a.id.localeCompare(b.id)
            })
          }),
        )
      }
      if (event.botId !== bot.id) return
      switch (event.kind) {
        case 'sent':
          setLinkageNotice(null)
          announce('status', '消息已发送')
          break
        case 'retried':
          setLinkageNotice(null)
          announce('status', '已开始重新生成')
          break
        case 'completed':
          setLinkageNotice(event.deliverableLinkage?.message ?? null)
          announce(
            'status',
            event.deliverableLinkage
              ? `回复已完成；${event.deliverableLinkage.message}`
              : '回复已完成',
          )
          break
        case 'stopped':
          setLinkageNotice(null)
          announce('status', '已停止生成')
          break
        case 'failed':
          setLinkageNotice(null)
          announce('alert', '回复生成失败')
          break
        case 'slice':
          break
      }
    })
  }, [workspaceId, bot.id, dispatch, messageQueryArgs])

  const handleSend = async (contentOverride?: string): Promise<void> => {
    if (!editable || isGenerating || sendState.isLoading) return
    const raw = contentOverride ?? draft
    const content = raw.trim()
    if (content.length === 0) return
    try {
      const result = await sendMessage({
        workspaceId,
        botId: bot.id,
        body: { content },
      }).unwrap()
      patchMessagesCache(dispatch, messageQueryArgs, {
        messages: [result.userMessage, result.assistantMessage],
      })
      if (contentOverride === undefined) setDraft('')
    } catch (error) {
      announce('alert', failureText(failureOfError(error)))
    }
  }

  const handleStop = async (): Promise<void> => {
    if (!streamingAssistant || !editable || stopState.isLoading) return
    try {
      const result = await stopMessage(streamingAssistant.id).unwrap()
      patchMessagesCache(dispatch, messageQueryArgs, { message: result })
    } catch (error) {
      announce('alert', failureText(failureOfError(error)))
    }
  }

  const handleRetry = async (messageId: string): Promise<void> => {
    if (!editable || retryableMessageId !== messageId || retryState.isLoading) return
    try {
      const result = await retryMessage(messageId).unwrap()
      patchMessagesCache(dispatch, messageQueryArgs, { message: result })
    } catch (error) {
      announce('alert', failureText(failureOfError(error)))
    }
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter') return
    if (event.shiftKey) return
    const native = event.nativeEvent as globalThis.KeyboardEvent & { keyCode?: number }
    if (native.isComposing || composingRef.current || native.keyCode === 229) return
    // 组合态以外的 Enter 一律作为发送替代键；streaming 时不发送也不排队。
    event.preventDefault()
    if (isGenerating) return
    void handleSend()
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    if (isGenerating) return
    void handleSend()
  }

  const showEmpty = !loading && !messagesQuery.isError && messages.length === 0

  return (
    <div
      className="ne-workbench__conversation"
      data-testid="workbench-conversation"
      data-generation-status={isGenerating ? 'streaming' : 'idle'}
    >
      <header className="ne-workbench__conversation-head">
        <h2 className="ne-workbench__conversation-title">{bot.name}</h2>
        <p className="ne-workbench__conversation-intro">{bot.intro}</p>
      </header>
      {linkageNotice ? (
        <p
          className="ne-workbench__bot-linkage"
          data-testid="conversation-bot-linkage-notice"
        >
          {linkageNotice}
        </p>
      ) : null}

      <div className="ne-workbench__messages" aria-busy={loading}>
        {loading ? (
          <p className="ne-workbench__placeholder" role="status">
            正在加载对话…
          </p>
        ) : messagesQuery.isError ? (
          <p className="ne-workbench__conversation-error" role="alert">
            对话加载失败，请刷新后重试。
          </p>
        ) : showEmpty ? (
          <div
            className="ne-workbench__conversation-empty"
            data-testid="workbench-conversation-empty"
          >
            <p className="ne-workbench__placeholder">暂无对话消息。</p>
            {editable ? (
              <section aria-label="建议提问" className="ne-workbench__suggestions">
                {bot.suggestedPrompts.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    className="ne-workbench__suggestion"
                    disabled={sendState.isLoading || isGenerating}
                    onClick={() => void handleSend(prompt)}
                  >
                    {prompt}
                  </button>
                ))}
              </section>
            ) : null}
          </div>
        ) : (
          messages.map((message) => {
            const canRetry =
              editable && message.role === 'assistant' && retryableMessageId === message.id
            const card = message.card
            return (
              <article
                key={message.id}
                className={`ne-workbench__message ne-workbench__message--${message.role}`}
                data-message-id={message.id}
                data-role={message.role}
                data-reply-status={message.replyStatus ?? undefined}
              >
                <div className="ne-workbench__message-meta">
                  {message.role === 'user' ? '我' : bot.name}
                </div>
                <div className="ne-workbench__message-content">{message.content}</div>
                {card ? (
                  <button
                    type="button"
                    className="ne-workbench__deliverable-card"
                    data-testid={`workbench-deliverable-card-${card.deliverableId}`}
                    onClick={() => onOpenDeliverableReady?.(card.deliverableId)}
                  >
                    <span className="ne-workbench__deliverable-card-label">成果已就绪</span>
                    <span className="ne-workbench__deliverable-card-title">
                      {card.deliverableTitle}
                    </span>
                    <span className="ne-workbench__deliverable-card-version">
                      v{card.versionNumber}
                    </span>
                  </button>
                ) : null}
                {message.role === 'assistant' && message.replyStatus === 'streaming' ? (
                  <div
                    className="ne-workbench__message-status"
                    data-status="streaming"
                    data-testid="workbench-message-streaming"
                  >
                    <span className="ne-workbench__streaming-dot" aria-hidden="true" />生成中
                  </div>
                ) : null}
                {message.role === 'assistant' && message.replyStatus === 'stopped' ? (
                  <div
                    className="ne-workbench__message-status"
                    data-status="stopped"
                  >
                    <span>已停止生成</span>
                    {canRetry ? (
                      <Button
                        size="small"
                        htmlType="button"
                        autoInsertSpace={false}
                        disabled={retryState.isLoading}
                        onClick={() => void handleRetry(message.id)}
                      >
                        重试
                      </Button>
                    ) : null}
                  </div>
                ) : null}
                {message.role === 'assistant' && message.replyStatus === 'failed' ? (
                  <div
                    className="ne-workbench__message-status ne-workbench__message-status--failed"
                    data-status="failed"
                  >
                    <span>回复生成失败</span>
                    {canRetry ? (
                      <Button
                        size="small"
                        htmlType="button"
                        autoInsertSpace={false}
                        disabled={retryState.isLoading}
                        onClick={() => void handleRetry(message.id)}
                      >
                        重试
                      </Button>
                    ) : null}
                  </div>
                ) : null}
              </article>
            )
          })
        )}
      </div>

      {announcement ? (
        <div
          className="ne-workbench__sr-only"
          role={announcement.tone === 'alert' ? 'alert' : 'status'}
          aria-live={announcement.tone === 'alert' ? 'assertive' : 'polite'}
          data-testid="workbench-conversation-announcement"
        >
          {announcement.text}
        </div>
      ) : null}

      {readonlyText ? (
        <div
          className="ne-workbench__readonly"
          role="note"
          data-testid="workbench-readonly-notice"
        >
          {readonlyText}
        </div>
      ) : null}

      {editable ? (
        <form className="ne-workbench__composer" onSubmit={handleSubmit}>
          <label className="ne-workbench__sr-only" htmlFor={inputId}>
            输入消息
          </label>
          <textarea
            id={inputId}
            className="ne-workbench__composer-input"
            data-testid="workbench-conversation-input"
            aria-label="输入消息"
            value={draft}
            rows={2}
            placeholder={`向${bot.name}提问…`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={() => {
              composingRef.current = false
            }}
          />
          {isGenerating ? (
            <Button
              htmlType="button"
              autoInsertSpace={false}
              disabled={stopState.isLoading}
              onClick={() => void handleStop()}
            >
              停止
            </Button>
          ) : (
            <Button
              htmlType="submit"
              autoInsertSpace={false}
              disabled={sendState.isLoading || draft.trim().length === 0}
            >
              发送
            </Button>
          )}
        </form>
      ) : null}
    </div>
  )
}
