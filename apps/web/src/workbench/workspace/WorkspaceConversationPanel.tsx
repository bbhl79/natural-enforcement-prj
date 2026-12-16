// 办案工作页中栏独立对话（#204 基础， #205 长历史/草稿/未读/滚动恢复）：
// - 每个 (workspaceId, botId) 独立对话：初始最近 20 条、时间正序、空对话建议提问；
// - 向上翻页：滚动到顶或点击顶部「加载更早消息」以 before 游标取更早 20 条，加载期间顶部 loading，
//   完成后保持视口锚点与键盘焦点；无更早显示「没有更早的消息了」；只读也可加载；
// - 对话草稿按「用户 + 工作区 + Bot」自动暂存（localStorage :drafts），发送成功后清空，只读不加载；
// - 未读按「用户 + 工作区 + Bot」持久化（localStorage :unread）：Bot 回复完成/失败落盘时用户未在底部才计；
//   切回有未读优先定位首条未读并显示「新消息」分割线；无未读恢复离开时滚动位置（sessionStorage :scroll:<userId>）；
//   首次进入无记录定位到底部；视口不在底部悬浮「有新消息，回到底部」，不打断阅读位置、不抢焦点；
// - streaming 时输入可编辑、发送按钮替换为「停止」、不可再发送/排队；
// - 停止保留已输出部分并标注「已停止生成」，确定性失败显示「回复生成失败」+「重试」；
//   重试仅对最新一条 stopped/failed 助手回复原位重新生成；
// - 只读场景保留历史浏览、未读定位与加载更早，隐藏输入/发送/停止/重试/建议提问并显示只读提示条；
// - 发送/停止/重试失败与失权提示在输入区附近以可见 role="alert" 显示，下一次操作/成功/切换 Bot 时清除；
// - 流式不逐字 aria-live、不抢焦点；仅完成/停止/失败与操作结果播报一次；
// - prefers-reduced-motion 下保留静态「生成中」标记并关闭动效。
import {
  Fragment,
  useCallback,
  useEffect,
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
  WORKBENCH_ERROR_CODES,
  type BotDefinition,
  type BotId,
  type ConversationMessage,
} from '@ne/contracts'
import {
  neApi,
  useGetWorkbenchMessagesQuery,
  useLazyGetWorkbenchMessagesQuery,
  useRetryWorkbenchMessageMutation,
  useSendWorkbenchMessageMutation,
  useStopWorkbenchMessageMutation,
} from '../../api.js'
import { useAppDispatch, type AppDispatch } from '../../store.js'
import { failureOfError, failureText } from '../../session/failure.js'
import { PERMISSION_PRIORITY_MESSAGE } from '../deliverable-conflict.js'
import { subscribeWorkbenchStorageChanges } from '../multi-tab-sync.js'
import { invalidateDeliverableAccessCaches } from '../workbench-storage-sync.js'
import {
  compareConversationMessages,
  findRetryableAssistantMessageId,
} from '../conversation-store.js'
import { subscribeConversationChanges } from '../conversation-runtime.js'
import {
  deleteConversationDraft,
  readConversationDraft,
  writeConversationDraft,
} from '../conversation-drafts.js'
import {
  readConversationScrollPosition,
  writeConversationScrollPosition,
} from '../conversation-scroll.js'
import {
  DEMO_DATA_RESET_EVENT,
  DEMO_PERSONAL_DATA_CLEARED_EVENT,
  type DemoPersonalDataClearedDetail,
} from '../demo-governance.js'
import {
  clearConversationReadingState,
  clearUnread,
  readUnreadEntry,
  setConversationReadingState,
  subscribeUnreadChanges,
  type ConversationUnreadEntry,
} from '../conversation-unread.js'

export interface WorkspaceConversationPanelProps {
  readonly workspaceId: string
  readonly bot: BotDefinition
  /** 当前演示 userId：个人草稿、未读、滚动位置均按该用户隔离 */
  readonly userId: string
  /** 只读提示文案；可编辑场景为 null */
  readonly readonlyText: string | null
  readonly loading?: boolean
  /** 「成果已就绪」卡片联动入口（#206 预留；卡片由 #209 接入）：打开右栏并选中对应成果。 */
  readonly onOpenDeliverableReady?: (deliverableId: string) => void
  /** 通知父级当前 Bot 是否存在未发送对话草稿（左栏「草稿」标识） */
  readonly onDraftPresenceChange?: (botId: BotId, hasDraft: boolean) => void
}

const EMPTY_MESSAGES: readonly ConversationMessage[] = []
const LOAD_EARLIER_TOP_THRESHOLD = 16
const BOTTOM_THRESHOLD_PX = 8

interface Announcement {
  readonly tone: 'status' | 'alert'
  readonly text: string
}

interface OlderMessagesState {
  readonly key: string
  readonly loaded: boolean
  readonly items: readonly ConversationMessage[]
  readonly nextCursor: string | null
  readonly hasMore: boolean
  readonly loading: boolean
  readonly error: boolean
}

function emptyOlderState(key: string): OlderMessagesState {
  return {
    key,
    loaded: false,
    items: EMPTY_MESSAGES,
    nextCursor: null,
    hasMore: false,
    loading: false,
    error: false,
  }
}

interface ScrollAnchor {
  readonly key: string
  readonly scrollHeight: number
  readonly scrollTop: number
  readonly focus: HTMLElement | null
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

function safeReadDraftContent(userId: string, workspaceId: string, botId: BotId): string {
  try {
    return readConversationDraft(userId, workspaceId, botId)?.content ?? ''
  } catch {
    return ''
  }
}

function safeReadUnreadEntry(
  userId: string,
  workspaceId: string,
  botId: BotId,
): ConversationUnreadEntry | null {
  try {
    return readUnreadEntry(userId, workspaceId, botId)
  } catch {
    return null
  }
}

function maxScrollTopOf(element: HTMLElement): number {
  return Math.max(0, element.scrollHeight - element.clientHeight)
}

function isElementAtBottom(element: HTMLElement): boolean {
  return element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_THRESHOLD_PX
}

/** 元素相对滚动容器内容顶部的纵向偏移（真实浏览器用 rect 计算，jsdom/替身回退 offsetTop）。 */
function verticalOffsetWithin(container: HTMLElement, element: HTMLElement): number {
  if (
    typeof element.getBoundingClientRect === 'function' &&
    typeof container.getBoundingClientRect === 'function'
  ) {
    const elementRect = element.getBoundingClientRect()
    const containerRect = container.getBoundingClientRect()
    if (
      elementRect.top !== 0 ||
      elementRect.bottom !== 0 ||
      containerRect.top !== 0 ||
      containerRect.bottom !== 0
    ) {
      return Math.max(0, elementRect.top - containerRect.top + container.scrollTop)
    }
  }
  return Math.max(0, element.offsetTop)
}

export function WorkspaceConversationPanel({
  workspaceId,
  bot,
  userId,
  readonlyText,
  onOpenDeliverableReady,
  onDraftPresenceChange,
}: WorkspaceConversationPanelProps) {
  const dispatch = useAppDispatch()
  const inputId = useId()
  const editable = readonlyText === null
  const conversationKey = `${workspaceId}:${bot.id}`
  const viewKey = `${userId}:${workspaceId}:${bot.id}`
  const messageQueryArgs = useMemo(
    () => ({ workspaceId, botId: bot.id, limit: DEFAULT_CURSOR_LIMIT }),
    [workspaceId, bot.id],
  )
  const messagesQuery = useGetWorkbenchMessagesQuery(messageQueryArgs, {
    refetchOnMountOrArgChange: true,
  })
  const messagesRefetchRef = useRef(messagesQuery.refetch)
  messagesRefetchRef.current = messagesQuery.refetch
  const [loadEarlierPage] = useLazyGetWorkbenchMessagesQuery()
  const [sendMessage, sendState] = useSendWorkbenchMessageMutation()
  const [stopMessage, stopState] = useStopWorkbenchMessageMutation()
  const [retryMessage, retryState] = useRetryWorkbenchMessageMutation()

  const [draft, setDraft] = useState('')
  const draftRef = useRef(draft)
  draftRef.current = draft
  const [announcement, setAnnouncement] = useState<Announcement | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [linkageNotice, setLinkageNotice] = useState<string | null>(null)
  const composingRef = useRef(false)
  const onDraftPresenceChangeRef = useRef(onDraftPresenceChange)
  onDraftPresenceChangeRef.current = onDraftPresenceChange
  const loadedDraftKeyRef = useRef<string | null>(null)

  const [olderState, setOlderState] = useState<OlderMessagesState>(() =>
    emptyOlderState(conversationKey),
  )
  const messagesRef = useRef<HTMLDivElement>(null)
  const loadingOlderRef = useRef(false)
  const loadingOlderKeyRef = useRef<string | null>(null)
  const scrollAnchorRef = useRef<ScrollAnchor | null>(null)

  const [atBottom, setAtBottom] = useState(true)
  const atBottomRef = useRef(true)
  const [unread, setUnread] = useState<ConversationUnreadEntry | null>(null)
  const unreadRef = useRef<ConversationUnreadEntry | null>(null)
  const [dividerId, setDividerId] = useState<string | null>(null)
  const dividerIdRef = useRef<string | null>(null)
  const keepDividerRef = useRef(false)
  const restoreDoneKeyRef = useRef<string | null>(null)
  const scrollReadyKeyRef = useRef<string | null>(null)
  const lastScrollTopRef = useRef(0)

  // ---------- 对话草稿：按用户 + 工作区 + Bot 自动暂存/恢复 ----------

  useEffect(() => {
    const key = `${userId}:${workspaceId}:${bot.id}:${editable ? 'edit' : 'readonly'}`
    if (loadedDraftKeyRef.current === key) return
    loadedDraftKeyRef.current = key
    if (!editable) {
      // 只读场景不加载遗留草稿进入输入，也不改写/删除草稿。
      setDraft('')
      onDraftPresenceChangeRef.current?.(bot.id, false)
      return
    }
    const content = safeReadDraftContent(userId, workspaceId, bot.id)
    setDraft(content)
    onDraftPresenceChangeRef.current?.(bot.id, content.trim().length > 0)
  }, [userId, workspaceId, bot.id, editable])

  const persistDraft = useCallback(
    (value: string): void => {
      if (!editable) return
      if (value.trim().length === 0) {
        try {
          deleteConversationDraft(userId, workspaceId, bot.id)
        } catch {
          // 草稿存储降级不阻断输入
        }
        onDraftPresenceChangeRef.current?.(bot.id, false)
        return
      }
      try {
        writeConversationDraft(userId, {
          workspaceId,
          botId: bot.id,
          content: value,
          updatedAt: new Date().toISOString(),
        })
      } catch {
        // 草稿存储降级不阻断输入
      }
      onDraftPresenceChangeRef.current?.(bot.id, true)
    },
    [editable, userId, workspaceId, bot.id],
  )

  const handleDraftChange = (value: string): void => {
    setDraft(value)
    persistDraft(value)
  }

  // ---------- 向上游标分页 ----------

  // 切换 Bot/工作区：丢弃上一对话的向上翻页状态与在途分页锚点。
  useEffect(() => {
    loadingOlderRef.current = false
    loadingOlderKeyRef.current = null
    scrollAnchorRef.current = null
    setOlderState(emptyOlderState(conversationKey))
  }, [conversationKey])

  const rawMessages = messagesQuery.data?.items
  const hasForeignData = Boolean(
    rawMessages?.some(
      (message) => message.workspaceId !== workspaceId || message.botId !== bot.id,
    ),
  )
  const baseMessages = useMemo(
    () => (rawMessages && !hasForeignData ? rawMessages : EMPTY_MESSAGES),
    [rawMessages, hasForeignData],
  )
  const activeOlder =
    olderState.key === conversationKey ? olderState : emptyOlderState(conversationKey)
  const messages = useMemo(() => {
    if (baseMessages.length === 0 && activeOlder.items.length === 0) return EMPTY_MESSAGES
    const merged = new Map<string, ConversationMessage>()
    for (const message of activeOlder.items) merged.set(message.id, message)
    for (const message of baseMessages) merged.set(message.id, message)
    return [...merged.values()].sort(compareConversationMessages)
  }, [baseMessages, activeOlder.items])
  const loading = messagesQuery.isLoading || (messagesQuery.isFetching && hasForeignData)
  const baseHasMore =
    rawMessages !== undefined && !hasForeignData ? messagesQuery.data?.hasMore === true : false
  const baseNextCursor =
    rawMessages !== undefined && !hasForeignData
      ? (messagesQuery.data?.nextCursor ?? null)
      : null
  const hasMoreEarlier = activeOlder.loaded ? activeOlder.hasMore : baseHasMore
  const earlierCursor = activeOlder.loaded ? activeOlder.nextCursor : baseNextCursor
  const loadingEarlier = activeOlder.loading
  const historyExhausted =
    !loading && !messagesQuery.isError && messages.length > 0 && !hasMoreEarlier

  const loadEarlier = useCallback(async (): Promise<void> => {
    const key = conversationKey
    if (loadingOlderRef.current && loadingOlderKeyRef.current === key) return
    if (!hasMoreEarlier || earlierCursor === null) return
    const container = messagesRef.current
    const focused = typeof document !== 'undefined' ? document.activeElement : null
    scrollAnchorRef.current = {
      key,
      scrollHeight: container?.scrollHeight ?? 0,
      scrollTop: container?.scrollTop ?? 0,
      focus: focused instanceof HTMLElement ? focused : null,
    }
    loadingOlderRef.current = true
    loadingOlderKeyRef.current = key
    setOlderState((previous) => {
      const base = previous.key === key ? previous : emptyOlderState(key)
      return { ...base, loading: true, error: false }
    })
    try {
      const page = await loadEarlierPage({
        workspaceId,
        botId: bot.id,
        before: earlierCursor,
        limit: DEFAULT_CURSOR_LIMIT,
      }).unwrap()
      if (loadingOlderKeyRef.current === key) loadingOlderRef.current = false
      const pageItems = page.items.filter(
        (message) => message.workspaceId === workspaceId && message.botId === bot.id,
      )
      setOlderState((previous) => {
        if (previous.key !== key) return previous
        const merged = new Map<string, ConversationMessage>()
        for (const message of previous.loaded ? previous.items : []) {
          merged.set(message.id, message)
        }
        for (const message of pageItems) merged.set(message.id, message)
        return {
          key,
          loaded: true,
          items: [...merged.values()].sort(compareConversationMessages),
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
          loading: false,
          error: false,
        }
      })
    } catch {
      if (loadingOlderKeyRef.current === key) loadingOlderRef.current = false
      setOlderState((previous) =>
        previous.key === key ? { ...previous, loading: false, error: true } : previous,
      )
    }
  }, [conversationKey, workspaceId, bot.id, hasMoreEarlier, earlierCursor, loadEarlierPage])

  // 加载更早消息完成后：按新增内容高度差还原 scrollTop，并保持原键盘焦点不跳动。
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current
    if (!anchor) return
    if (anchor.key !== conversationKey) {
      scrollAnchorRef.current = null
      return
    }
    if (activeOlder.loading) return
    scrollAnchorRef.current = null
    const container = messagesRef.current
    if (container) {
      const delta = container.scrollHeight - anchor.scrollHeight
      if (delta !== 0) {
        container.scrollTop = anchor.scrollTop + delta
        lastScrollTopRef.current = container.scrollTop
      }
    }
    const focus = anchor.focus
    if (focus !== null && focus.isConnected && document.activeElement !== focus) {
      focus.focus()
    }
  }, [
    activeOlder.loading,
    activeOlder.items.length,
    activeOlder.error,
    activeOlder.key,
    conversationKey,
  ])

  // ---------- 阅读状态注册、未读与滚动位置 ----------

  const updateAtBottom = useCallback(
    (value: boolean): void => {
      atBottomRef.current = value
      setConversationReadingState(userId, workspaceId, bot.id, value)
      setAtBottom(value)
    },
    [userId, workspaceId, bot.id],
  )

  // 切换用户/Bot/工作区：复位个人阅读态，注册新的阅读状态；离开时保存滚动位置并注销阅读状态。
  // 使用 useLayoutEffect 且声明在初始定位之前：保证首次挂载/切换时先复位再定位，避免被动 effect 覆盖定位结果。
  useLayoutEffect(() => {
    const key = `${userId}:${workspaceId}:${bot.id}`
    restoreDoneKeyRef.current = null
    scrollReadyKeyRef.current = null
    lastScrollTopRef.current = 0
    dividerIdRef.current = null
    keepDividerRef.current = false
    setDividerId(null)
    atBottomRef.current = true
    setAtBottom(true)
    setConversationReadingState(userId, workspaceId, bot.id, true)
    const entry = safeReadUnreadEntry(userId, workspaceId, bot.id)
    unreadRef.current = entry
    setUnread(entry)
    return () => {
      clearConversationReadingState(userId, workspaceId, bot.id)
      if (scrollReadyKeyRef.current === key) {
        writeConversationScrollPosition(userId, workspaceId, bot.id, lastScrollTopRef.current)
      }
    }
  }, [userId, workspaceId, bot.id])

  useEffect(() => {
    return subscribeUnreadChanges((event) => {
      if (event.userId !== userId || event.workspaceId !== workspaceId || event.botId !== bot.id) {
        return
      }
      const entry = safeReadUnreadEntry(userId, workspaceId, bot.id)
      unreadRef.current = entry
      setUnread(entry)
      if (entry === null && dividerIdRef.current !== null && !keepDividerRef.current) {
        dividerIdRef.current = null
        setDividerId(null)
      }
    })
  }, [userId, workspaceId, bot.id])

  // 产品「清除我的草稿与界面偏好」/「重置演示数据」后同步复位已挂载视图的内存状态：
  // 清空当前对话内存草稿（避免后续输入把旧草稿写回已清空的存储）、未读与滚动记忆；
  // 离开时清理检查不命中，下次进入按无记录定位到底部。
  useEffect(() => {
    const forgetScrollMemory = (): void => {
      scrollReadyKeyRef.current = null
      lastScrollTopRef.current = 0
    }
    const clearLocalUnread = (): void => {
      unreadRef.current = null
      setUnread(null)
      keepDividerRef.current = false
      if (dividerIdRef.current !== null) {
        dividerIdRef.current = null
        setDividerId(null)
      }
    }
    const clearLocalDraft = (): void => {
      loadedDraftKeyRef.current = null
      draftRef.current = ''
      setDraft('')
      onDraftPresenceChangeRef.current?.(bot.id, false)
    }
    const handlePersonalCleared = (event: Event): void => {
      const detail = (event as CustomEvent<DemoPersonalDataClearedDetail | undefined>).detail
      if (detail?.userId !== userId) return
      forgetScrollMemory()
      clearLocalDraft()
      clearLocalUnread()
    }
    const handleReset = (): void => {
      forgetScrollMemory()
      clearLocalDraft()
      clearLocalUnread()
      loadingOlderRef.current = false
      loadingOlderKeyRef.current = null
      scrollAnchorRef.current = null
      setOlderState(emptyOlderState(conversationKey))
      void messagesRefetchRef.current()
    }
    window.addEventListener(DEMO_PERSONAL_DATA_CLEARED_EVENT, handlePersonalCleared)
    window.addEventListener(DEMO_DATA_RESET_EVENT, handleReset)
    return () => {
      window.removeEventListener(DEMO_PERSONAL_DATA_CLEARED_EVENT, handlePersonalCleared)
      window.removeEventListener(DEMO_DATA_RESET_EVENT, handleReset)
    }
  }, [userId, bot.id, conversationKey])

  const clearUnreadIfPresent = useCallback((): void => {
    if (unreadRef.current === null && dividerIdRef.current === null) return
    try {
      clearUnread(userId, workspaceId, bot.id)
    } catch {
      // 未读清理失败不阻断阅读
    }
    unreadRef.current = null
    setUnread(null)
    keepDividerRef.current = false
    if (dividerIdRef.current !== null) {
      dividerIdRef.current = null
      setDividerId(null)
    }
  }, [userId, workspaceId, bot.id])

  const scrollToBottom = useCallback((): void => {
    const container = messagesRef.current
    if (container) {
      container.scrollTop = maxScrollTopOf(container)
      lastScrollTopRef.current = container.scrollTop
    }
    updateAtBottom(true)
    if (scrollReadyKeyRef.current === viewKey && container) {
      writeConversationScrollPosition(userId, workspaceId, bot.id, container.scrollTop)
    }
  }, [updateAtBottom, viewKey, userId, workspaceId, bot.id])

  // 初始定位：有未读优先定位首条未读分割线（分割线缺失且还有更早时继续取页）；
  // 无未读恢复离开时滚动位置；首次进入无记录定位到底部。
  useLayoutEffect(() => {
    if (restoreDoneKeyRef.current === viewKey) return
    if (loading || messagesQuery.isFetching || messagesQuery.isError) return
    if (messages.length === 0) {
      restoreDoneKeyRef.current = viewKey
      scrollReadyKeyRef.current = viewKey
      updateAtBottom(true)
      return
    }
    const container = messagesRef.current
    if (!container) return
    const entry = safeReadUnreadEntry(userId, workspaceId, bot.id)
    unreadRef.current = entry
    setUnread(entry)
    if (entry !== null && entry.count > 0) {
      const targetId = entry.firstUnreadMessageId
      const found = targetId !== null && messages.some((message) => message.id === targetId)
      if (!found && targetId !== null) {
        if (hasMoreEarlier) {
          if (!loadingEarlier) void loadEarlier()
          return
        }
      }
      if (found && targetId !== null) {
        if (dividerIdRef.current !== targetId) {
          dividerIdRef.current = targetId
          setDividerId(targetId)
          return
        }
        const divider = container.querySelector(
          '[data-testid="workbench-unread-divider"]',
        ) as HTMLElement | null
        const targetTop = divider ? verticalOffsetWithin(container, divider) : 0
        container.scrollTop = targetTop
        lastScrollTopRef.current = container.scrollTop
        restoreDoneKeyRef.current = viewKey
        scrollReadyKeyRef.current = viewKey
        const atBottomNow = isElementAtBottom(container)
        updateAtBottom(atBottomNow)
        // 进入对话且视口已处于底部（短对话/内容未溢出）时清除自己的未读；
        // 本次停留仍保留分割线，直到离开或下次滚动到底部。jsdom 无布局（scrollHeight=0）不误判。
        if (atBottomNow && container.scrollHeight > 0 && dividerIdRef.current !== null) {
          keepDividerRef.current = true
          try {
            clearUnread(userId, workspaceId, bot.id)
          } catch {
            // 清理失败保留本地展示
          }
          keepDividerRef.current = false
          unreadRef.current = null
          setUnread(null)
        }
        return
      }
    }
    if (dividerIdRef.current !== null) {
      dividerIdRef.current = null
      setDividerId(null)
    }
    const saved = readConversationScrollPosition(userId, workspaceId, bot.id)
    if (saved !== null) {
      const target =
        container.scrollHeight > 0
          ? Math.min(saved, maxScrollTopOf(container))
          : saved
      container.scrollTop = target
    } else {
      container.scrollTop = maxScrollTopOf(container)
    }
    lastScrollTopRef.current = container.scrollTop
    restoreDoneKeyRef.current = viewKey
    scrollReadyKeyRef.current = viewKey
    updateAtBottom(isElementAtBottom(container))
  }, [
    viewKey,
    userId,
    workspaceId,
    bot.id,
    loading,
    messagesQuery.isFetching,
    messagesQuery.isError,
    messages,
    dividerId,
    hasMoreEarlier,
    loadingEarlier,
    loadEarlier,
    updateAtBottom,
  ])

  const lastMessage = messages[messages.length - 1]
  const lastMessageSignature = lastMessage
    ? `${lastMessage.id}:${lastMessage.content.length}:${lastMessage.replyStatus ?? ''}`
    : ''

  // 停留在底部时：新消息/流式切片追加后保持贴底；离开底部时不自动滚动（不打断阅读位置）。
  useLayoutEffect(() => {
    if (restoreDoneKeyRef.current !== viewKey) return
    if (!atBottomRef.current) return
    if (dividerIdRef.current !== null) return
    const container = messagesRef.current
    if (!container) return
    const target = maxScrollTopOf(container)
    if (container.scrollTop !== target) {
      container.scrollTop = target
      lastScrollTopRef.current = container.scrollTop
    }
  }, [viewKey, lastMessageSignature])

  const handleMessagesScroll = (): void => {
    const container = messagesRef.current
    if (!container) return
    lastScrollTopRef.current = container.scrollTop
    const atBottomNow = isElementAtBottom(container)
    updateAtBottom(atBottomNow)
    if (scrollReadyKeyRef.current === viewKey) {
      writeConversationScrollPosition(userId, workspaceId, bot.id, container.scrollTop)
    }
    if (atBottomNow && restoreDoneKeyRef.current === viewKey) {
      clearUnreadIfPresent()
    }
    if (container.scrollTop <= LOAD_EARLIER_TOP_THRESHOLD && hasMoreEarlier && !loadingEarlier) {
      void loadEarlier()
    }
  }

  const handleJumpToBottom = (): void => {
    scrollToBottom()
    clearUnreadIfPresent()
  }

  // ---------- 流式状态、发送、停止、重试 ----------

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

  const reportActionError = (error: unknown): void => {
    const failure = failureOfError(error)
    const permissionLost =
      failure.status === 403 ||
      (failure.status === 404 &&
        failure.code === WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN)
    if (permissionLost) {
      setActionError(PERMISSION_PRIORITY_MESSAGE)
      invalidateDeliverableAccessCaches(dispatch, workspaceId)
      return
    }
    setActionError(failureText(failure))
  }

  // 多标签同步（#215）：其他标签更新对话草稿/未读时按规则刷新或提示，不静默覆盖本地输入。
  useEffect(() => {
    if (!editable) return
    return subscribeWorkbenchStorageChanges((change) => {
      const descriptor = change.descriptor
      if (descriptor.kind === 'user-drafts' && descriptor.userId === userId) {
        const stored = safeReadDraftContent(userId, workspaceId, bot.id)
        const current = draftRef.current
        if (stored === current) {
          if (stored.trim().length > 0) {
            onDraftPresenceChangeRef.current?.(bot.id, true)
          }
          return
        }
        if (current.trim().length === 0) {
          draftRef.current = stored
          setDraft(stored)
          onDraftPresenceChangeRef.current?.(bot.id, stored.trim().length > 0)
          return
        }
        setAnnouncement({
          tone: 'status',
          text: '对话草稿已在其他标签页更新，当前输入已保留',
        })
        return
      }
      if (
        (descriptor.kind === 'user-unread' && descriptor.userId === userId) ||
        descriptor.kind === 'meta'
      ) {
        const entry = safeReadUnreadEntry(userId, workspaceId, bot.id)
        unreadRef.current = entry
        setUnread(entry)
        if (entry === null && dividerIdRef.current !== null && !keepDividerRef.current) {
          dividerIdRef.current = null
          setDividerId(null)
        }
      }
    })
  }, [editable, userId, workspaceId, bot.id])

  // 订阅无头运行时变更事件：同步 RTK Query cache（当前对话消息与工作区摘要），
  // 并且只在完成/停止/失败/操作结果时播报一次（切片不播报）。
  useLayoutEffect(() => {
    // 切换 Bot/工作区后不保留上一对话的播报文案、可见错误与 Bot 联动提示。
    setAnnouncement(null)
    setActionError(null)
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
          setActionError(null)
          setLinkageNotice(null)
          announce('status', '消息已发送')
          break
        case 'retried':
          setActionError(null)
          setLinkageNotice(null)
          announce('status', '已开始重新生成')
          break
        case 'completed':
          setActionError(null)
          setLinkageNotice(event.deliverableLinkage?.message ?? null)
          announce(
            'status',
            event.deliverableLinkage
              ? `回复已完成；${event.deliverableLinkage.message}`
              : '回复已完成',
          )
          break
        case 'stopped':
          setActionError(null)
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
    setActionError(null)
    try {
      const result = await sendMessage({
        workspaceId,
        botId: bot.id,
        body: { content },
      }).unwrap()
      patchMessagesCache(dispatch, messageQueryArgs, {
        messages: [result.userMessage, result.assistantMessage],
      })
      // 发送成功后清空该键草稿与输入；建议提问发送同样清空当前对话草稿。
      try {
        deleteConversationDraft(userId, workspaceId, bot.id)
      } catch {
        // 草稿清理失败不阻断发送结果
      }
      onDraftPresenceChangeRef.current?.(bot.id, false)
      draftRef.current = ''
      setDraft('')
      scrollToBottom()
      clearUnreadIfPresent()
      setActionError(null)
    } catch (error) {
      reportActionError(error)
    }
  }

  const handleStop = async (): Promise<void> => {
    if (!streamingAssistant || !editable || stopState.isLoading) return
    setActionError(null)
    try {
      const result = await stopMessage(streamingAssistant.id).unwrap()
      patchMessagesCache(dispatch, messageQueryArgs, { message: result })
      setActionError(null)
    } catch (error) {
      reportActionError(error)
    }
  }

  const handleRetry = async (messageId: string): Promise<void> => {
    if (!editable || retryableMessageId !== messageId || retryState.isLoading) return
    setActionError(null)
    try {
      const result = await retryMessage(messageId).unwrap()
      patchMessagesCache(dispatch, messageQueryArgs, { message: result })
      setActionError(null)
    } catch (error) {
      reportActionError(error)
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
  const showJumpToBottom =
    !atBottom && !showEmpty && !loading && !messagesQuery.isError && messages.length > 0

  return (
    <div
      className="ne-workbench__conversation"
      data-testid="workbench-conversation"
      data-generation-status={isGenerating ? 'streaming' : 'idle'}
      data-at-bottom={atBottom ? 'true' : 'false'}
      data-unread-count={unread?.count ?? 0}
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

      <div
        className="ne-workbench__messages"
        ref={messagesRef}
        aria-busy={loading || loadingEarlier}
        onScroll={handleMessagesScroll}
      >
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
          <>
            {messages.length > 0 ? (
              <div className="ne-workbench__history-top">
                <button
                  type="button"
                  className="ne-workbench__load-earlier"
                  data-testid="workbench-load-earlier"
                  aria-busy={loadingEarlier || undefined}
                  aria-disabled={!hasMoreEarlier || loadingEarlier ? 'true' : undefined}
                  onClick={() => {
                    if (loadingEarlier || !hasMoreEarlier) return
                    void loadEarlier()
                  }}
                >
                  {loadingEarlier
                    ? '正在加载更早消息…'
                    : historyExhausted
                      ? '没有更早的消息了'
                      : '加载更早消息'}
                </button>
                {activeOlder.error ? (
                  <p className="ne-workbench__history-error" role="alert">
                    加载更早消息失败，请重试。
                  </p>
                ) : null}
              </div>
            ) : null}
            {messages.map((message) => {
              const canRetry =
                editable && message.role === 'assistant' && retryableMessageId === message.id
              const showDivider = dividerId !== null && message.id === dividerId
              const card = message.card
              return (
                <Fragment key={message.id}>
                  {showDivider ? (
                    <div
                      className="ne-workbench__unread-divider"
                      role="separator"
                      aria-label="新消息"
                      data-testid="workbench-unread-divider"
                    >
                      <span>新消息</span>
                    </div>
                  ) : null}
                  <article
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
                        <span className="ne-workbench__streaming-dot" aria-hidden="true" />
                        生成中
                      </div>
                    ) : null}
                    {message.role === 'assistant' && message.replyStatus === 'stopped' ? (
                      <div className="ne-workbench__message-status" data-status="stopped">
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
                </Fragment>
              )
            })}
          </>
        )}
      </div>

      {showJumpToBottom ? (
        <button
          type="button"
          className="ne-workbench__scroll-bottom"
          data-testid="workbench-scroll-bottom"
          onClick={handleJumpToBottom}
        >
          有新消息，回到底部
        </button>
      ) : null}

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
        <div className="ne-workbench__readonly" role="note" data-testid="workbench-readonly-notice">
          {readonlyText}
        </div>
      ) : null}

      {actionError !== null ? (
        <p
          className="ne-workbench__conversation-action-error"
          role="alert"
          data-testid="workbench-conversation-action-error"
        >
          {actionError}
        </p>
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
            onChange={(event) => handleDraftChange(event.target.value)}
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
