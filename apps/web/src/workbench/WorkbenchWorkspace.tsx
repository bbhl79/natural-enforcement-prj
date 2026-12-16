// 办案工作页三栏骨架（#203 / SPEC §2、§3、§7、§8、§10）：
// - `/workbench/workspaces/:workspaceId` 与 `.../bots/:botId`；
// - 缺省/非法 botId 按「用户 + 工作区」记忆否则目录第一个回退，并用 replaceState 补全；
// - 左栏切换 Bot/工作区用 pushState，popstate 恢复地址；桌面左栏切换不移焦点；
// - 三栏：左栏 Bot+工作区列表、中栏当前 (workspaceId, botId) 对话占位、右栏默认关闭；
// - 无权/不存在统一「无权访问或记录不存在」+「返回工作台」，不泄露标题、不自动重定向；
// - 文档标题与路由切换聚焦 h1；只读/已结案状态按 accessMode 呈现提示。
import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Button, ConfigProvider, Dropdown } from 'antd'
import {
  workbenchCluePath,
  workbenchStatusLabel,
  workbenchWorkspaceBotPath,
  workbenchWorkspacePath,
  type BotId,
  type CaseStatus,
  type ClueStatus,
  type ConversationGenerationStatus,
  type Deliverable,
  type DeliverablePanelState,
  type DeliverableSummary,
  type DemoActor,
} from '@ne/contracts'
import {
  useGetWorkbenchActorQuery,
  useGetWorkbenchRecordsQuery,
  useGetWorkbenchSupervisionsQuery,
  useGetWorkbenchWorkspaceQuery,
  useLazyGetWorkbenchCaseQuery,
} from '../api.js'
import { failureOfError, failureText } from '../session/failure.js'
import { PageHeader } from '../ui/PageHeader.js'
import { StatusTag } from '../ui/StatusTag.js'
import { SYSTEM_NAME } from '../ui/system-name.js'
import { resolveCaseAccess, resolveClueAccess } from './access.js'
import { resolveDemoActor } from './actor.js'
import { subscribeConversationChanges } from './conversation-runtime.js'
import type { BotDeliverableLinkageEvent } from './bot-deliverable-linkage.js'
import { DEFAULT_WORKBENCH_BOT_ID, WORKBENCH_BOT_CATALOG, findWorkbenchBot, isWorkbenchBotId, resolveDefaultWorkbenchBotId } from './bot-catalog.js'
import { readWorkspaceConversationDrafts } from './conversation-drafts.js'
import {
  DEMO_DATA_RESET_EVENT,
  DEMO_PERSONAL_DATA_CLEARED_EVENT,
  type DemoPersonalDataClearedDetail,
} from './demo-governance.js'
import { readUserUnreadMap, subscribeUnreadChanges } from './conversation-unread.js'
import { resolveWorkbenchBackPath, writeRecentViewedRecord } from './list-context.js'
import { subscribeWorkbenchStorageChanges } from './multi-tab-sync.js'
import {
  consumeLeftRailNavigation,
  navigatePush,
  navigateWorkspaceLeftRail,
  replaceCanonicalPath,
} from './navigation.js'
import {
  readDeliverablePanelState,
  writeDeliverablePanelState,
  writeLastSelectedBot,
} from './user-prefs.js'
import { WorkspaceConversationPanel } from './workspace/WorkspaceConversationPanel.js'
import { WorkspaceDeliverablesPanel } from './workspace/WorkspaceDeliverablesPanel.js'
import { WorkspaceDrawer } from './workspace/WorkspaceDrawer.js'
import { UnsavedDraftsLeaveModal } from './workspace/UnsavedDraftsLeaveModal.js'
import { useUnsavedDeliverableDraftsGuard } from './workspace/use-unsaved-deliverable-drafts-guard.js'
import {
  WorkspaceLeftRail,
  type WorkspaceRailEntry,
} from './workspace/WorkspaceLeftRail.js'
import { useWorkbenchBreakpoint } from './responsive.js'
import { useTextReveal } from './workspace/text-reveal.js'
import {
  AssignClueModal,
  CloseClueModal,
  ConvertToCaseModal,
  SupervisionModal,
  type AssignClueModalTarget,
  type CloseClueModalTarget,
  type ConvertClueToCaseModalTarget,
  type SupervisionModalTarget,
} from './WorkbenchDialogs.js'
import { SupervisionHistoryList } from './SupervisionHistory.js'
import { WORKBENCH_STATE_CONFLICT_TEXT, workbenchStatusTone } from './workbench-ui.js'

export interface WorkbenchWorkspaceProps {
  readonly workspaceId: string
  readonly botId: string | null
  /** 左栏折叠瞬态状态（由路由层持有，SPA 内跨路由保持；刷新重置） */
  readonly railCollapsed?: boolean
  readonly onToggleRailCollapsed?: () => void
}

function readonlyHintOf(
  status: ClueStatus | CaseStatus,
  accessMode: 'editable' | 'readonly',
): string | null {
  if (accessMode !== 'readonly') return null
  if (status === 'closed') return '已结案，对话内容只读'
  return '仅当前承办人可对话，当前为只读模式'
}

export function WorkbenchWorkspace({
  workspaceId,
  botId,
  railCollapsed: controlledRailCollapsed,
  onToggleRailCollapsed,
}: WorkbenchWorkspaceProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const titleReveal = useTextReveal()
  const lastFocusKeyRef = useRef<string | null>(null)
  const deliverablesPanelId = useId()
  const toggleRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const moreButtonRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const convertTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const deliverablesHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const hydratedPanelKeyRef = useRef<string | null>(null)
  const lastPersistedBotKeyRef = useRef<string | null>(null)
  const actorSwitchingRef = useRef(false)
  const { isNarrow, isMobile } = useWorkbenchBreakpoint()
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false)
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false)
  // 左栏折叠为瞬态界面状态（默认展开、刷新恢复展开、不写存储键）；跨工作区/Bot 与断点保留。
  const [internalRailCollapsed, setInternalRailCollapsed] = useState(false)
  const railCollapsed = controlledRailCollapsed ?? internalRailCollapsed
  const toggleRailCollapsed =
    onToggleRailCollapsed ??
    (() => setInternalRailCollapsed((current) => !current))
  const [drawerSelectedDeliverableId, setDrawerSelectedDeliverableId] = useState<string | null>(
    null,
  )
  const leftDrawerId = useId()
  const leftDrawerTitleId = useId()
  const leftDrawerTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const leftDrawerRef = useRef<HTMLDivElement | null>(null)
  const rightDrawerRef = useRef<HTMLDivElement | null>(null)
  const leftDrawerHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const pendingDrawerFocusRef = useRef<'left-trigger' | 'right-trigger' | 'heading' | null>(null)
  const lastBreakpointKeyRef = useRef(`${isNarrow}:${isMobile}`)
  const leftDrawerFocusedRef = useRef(false)
  const rightDrawerFocusedRef = useRef(false)
  const actorQuery = useGetWorkbenchActorQuery()
  const workspaceQuery = useGetWorkbenchWorkspaceQuery(workspaceId, {
    refetchOnMountOrArgChange: true,
  })
  const [getWorkbenchCase] = useLazyGetWorkbenchCaseQuery()
  const recordsQuery = useGetWorkbenchRecordsQuery(
    { view: 'all', pageSize: 50 },
    { refetchOnMountOrArgChange: true },
  )
  const [panelState, setPanelState] = useState<DeliverablePanelState>({
    isOpen: false,
    selectedDeliverableId: null,
  })
  const [pendingHeadingFocus, setPendingHeadingFocus] = useState(false)
  const [summaryOverrides, setSummaryOverrides] = useState<Record<string, DeliverableSummary>>({})
  const [deletedDeliverableIds, setDeletedDeliverableIds] = useState<readonly string[]>([])
  const [reassignOpen, setReassignOpen] = useState(false)
  const [superviseOpen, setSuperviseOpen] = useState(false)
  const [convertOpen, setConvertOpen] = useState(false)
  const [closeOpen, setCloseOpen] = useState(false)
  const [workspaceFeedback, setWorkspaceFeedback] = useState<{
    tone: 'success' | 'error'
    text: string
  } | null>(null)
  const carryFeedbackRef = useRef<{ tone: 'success' | 'error'; text: string } | null>(null)
  const [botLinkage, setBotLinkage] = useState<BotDeliverableLinkageEvent | null>(null)

  // 身份切换重取期间不渲染上一身份的工作区/左栏内容：须等待 actor、workspace、records
  // 都完成新身份重取后再按新身份重判可见性（WB-STORE-05）。
  const actorFetching = actorQuery.isFetching
  if (actorFetching) actorSwitchingRef.current = true
  const actor: DemoActor | null = actorFetching ? null : (actorQuery.data ?? null)
  const actorSwitching = actor !== null && actorSwitchingRef.current
  const waitingForActorData = Boolean(
    actorSwitching &&
      (workspaceQuery.isFetching ||
        recordsQuery.isFetching ||
        (workspaceQuery.data === undefined && !workspaceQuery.isError) ||
        (recordsQuery.data === undefined && !recordsQuery.isError)),
  )
  if (actorSwitching && !waitingForActorData) actorSwitchingRef.current = false
  const rawDetail = workspaceQuery.data
  const detail =
    !waitingForActorData &&
    rawDetail !== undefined &&
    rawDetail.workspaceId === workspaceId
      ? rawDetail
      : null
  const noAccess = Boolean(
    (!actorFetching && actorQuery.isError) ||
      (!actorFetching &&
        !waitingForActorData &&
        !workspaceQuery.isFetching &&
        workspaceQuery.isError),
  )

  const accessDecision = useMemo(() => {
    if (!actor || !detail) return null
    const record = detail.record
    return record.recordType === 'case'
      ? resolveCaseAccess(actor, {
          status: record.status as CaseStatus,
          assigneeId: record.assigneeId,
          workspaceId,
          accessMode: detail.accessMode,
        })
      : resolveClueAccess(actor, {
          status: record.status as ClueStatus,
          assigneeId: record.assigneeId,
          workspaceId,
          accessMode: detail.accessMode,
        })
  }, [actor, detail, workspaceId])

  const botStatuses = useMemo(() => {
    const statuses: Partial<Record<BotId, ConversationGenerationStatus>> = {}
    for (const conversation of detail?.conversations ?? []) {
      statuses[conversation.botId] = conversation.generationStatus
    }
    return statuses
  }, [detail])

  const effectiveNoAccess = Boolean(
    noAccess ||
      (actor !== null &&
        detail !== null &&
        accessDecision !== null &&
        (!accessDecision.canView || !accessDecision.workspace.canView)),
  )
  const accessMode = accessDecision?.accessMode ?? detail?.accessMode ?? 'readonly'
  const actorIdValue = actor?.id ?? null
  const detailReady = detail !== null
  const editableWorkspace = detailReady && !effectiveNoAccess && accessMode === 'editable'
  const showWorkspaceReassign = Boolean(
    accessDecision?.actions.reassign.visible && accessDecision.actions.reassign.enabled,
  )
  const showWorkspaceSupervise = Boolean(
    accessDecision?.actions.supervise.visible && accessDecision.actions.supervise.enabled,
  )
  const workspaceConvertTarget: ConvertClueToCaseModalTarget | null =
    detail && detail.record.recordType === 'clue' && detail.record.status === 'verifying'
      ? {
          id: detail.record.id,
          clueNo: detail.record.recordNo,
          title: detail.record.title,
          revision: detail.record.revision,
        }
      : null
  const showWorkspaceConvert = Boolean(
    accessDecision?.actions.convertToCase.visible &&
      accessDecision.actions.convertToCase.enabled &&
      workspaceConvertTarget !== null,
  )
  const showWorkspaceCloseClue = Boolean(
    accessDecision?.actions.closeClue.visible &&
      accessDecision.actions.closeClue.enabled &&
      detail?.record.recordType === 'clue',
  )
  const supervisionsQuery = useGetWorkbenchSupervisionsQuery(
    {
      targetType: detail?.record.recordType ?? 'clue',
      targetId: detail?.record.id ?? '',
    },
    { skip: detail === null || effectiveNoAccess },
  )
  const workspaceRefetchRef = useRef(workspaceQuery.refetch)
  workspaceRefetchRef.current = workspaceQuery.refetch
  const recordsRefetchRef = useRef(recordsQuery.refetch)
  recordsRefetchRef.current = recordsQuery.refetch
  const supervisionsRefetchRef = useRef(supervisionsQuery.refetch)
  supervisionsRefetchRef.current = supervisionsQuery.refetch

  // 产品重置/个人清理派发同页事件（不触发 storage 事件）：复位本地 override 与个人派生状态，
  // 重置时清空 summary override / 删除标记并重取种子数据（避免已打开工作区仍显示旧数据）。
  const skipNextPanelPersistRef = useRef(false)
  useEffect(() => {
    const resetPersonalDerivedState = (): void => {
      setDraftBots({})
      setUnreadByBot({})
      setUnreadTotalsByWorkspace({})
    }
    const handleReset = (): void => {
      resetPersonalDerivedState()
      setSummaryOverrides({})
      setDeletedDeliverableIds([])
      setBotLinkage(null)
      setWorkspaceFeedback(null)
      setReassignOpen(false)
      setSuperviseOpen(false)
      setConvertOpen(false)
      setCloseOpen(false)
      // 保留右栏开合（让已打开视图就地切回种子数据），清空陈旧选中并跳过自动回退回写，
      // 避免重置后的首次回退把已清除的界面偏好又写回存储。
      setPanelState((previous) => ({ ...previous, selectedDeliverableId: null }))
      setDrawerSelectedDeliverableId(null)
      skipNextPanelPersistRef.current = true
      void workspaceRefetchRef.current()
      void recordsRefetchRef.current()
      void supervisionsRefetchRef.current()
    }
    const handlePersonalCleared = (event: Event): void => {
      const cleared = (event as CustomEvent<DemoPersonalDataClearedDetail | undefined>).detail
      if (cleared?.userId !== actorIdValue) return
      resetPersonalDerivedState()
    }
    window.addEventListener(DEMO_DATA_RESET_EVENT, handleReset)
    window.addEventListener(DEMO_PERSONAL_DATA_CLEARED_EVENT, handlePersonalCleared)
    return () => {
      window.removeEventListener(DEMO_DATA_RESET_EVENT, handleReset)
      window.removeEventListener(DEMO_PERSONAL_DATA_CLEARED_EVENT, handlePersonalCleared)
    }
  }, [actorIdValue])

  // 切换工作区或演示身份时清空上一工作区的弹窗与反馈状态。
  useEffect(() => {
    setReassignOpen(false)
    setSuperviseOpen(false)
    setConvertOpen(false)
    setCloseOpen(false)
    const carried = carryFeedbackRef.current
    carryFeedbackRef.current = null
    setWorkspaceFeedback(carried)
  }, [workspaceId, actorIdValue])

  // 左栏状态：当前工作区各 Bot 草稿标识（只读不读取/不展示遗留草稿）。
  const [draftBots, setDraftBots] = useState<Partial<Record<BotId, boolean>>>({})
  useEffect(() => {
    if (actorIdValue === null || !detailReady || !editableWorkspace) {
      setDraftBots({})
      return
    }
    const refresh = (): void => {
      const drafts = readWorkspaceConversationDrafts(actorIdValue, workspaceId)
      const next: Partial<Record<BotId, boolean>> = {}
      for (const [draftBotId, draft] of Object.entries(drafts)) {
        if (draft && draft.content.trim().length > 0) next[draftBotId as BotId] = true
      }
      setDraftBots(next)
    }
    refresh()
    return subscribeWorkbenchStorageChanges((change) => {
      const descriptor = change.descriptor
      if (
        (descriptor.kind === 'user-drafts' && descriptor.userId === actorIdValue) ||
        descriptor.kind === 'meta'
      ) {
        refresh()
      }
    })
  }, [actorIdValue, workspaceId, editableWorkspace, detailReady])

  const handleConversationDraftPresence = useCallback(
    (draftBotId: BotId, hasDraft: boolean): void => {
      setDraftBots((previous) => {
        const current = previous[draftBotId] === true
        if (current === hasDraft) return previous
        const next = { ...previous }
        if (hasDraft) next[draftBotId] = true
        else delete next[draftBotId]
        return next
      })
    },
    [],
  )

  // 个人未读：按 userId 读取并订阅未读变化，供左栏 Bot 条数与工作区聚合使用。
  const [unreadByBot, setUnreadByBot] = useState<Partial<Record<BotId, number>>>({})
  const [unreadTotalsByWorkspace, setUnreadTotalsByWorkspace] = useState<Record<string, number>>({})
  useEffect(() => {
    if (actorIdValue === null || !detailReady || effectiveNoAccess) {
      setUnreadByBot({})
      setUnreadTotalsByWorkspace({})
      return
    }
    const refresh = (): void => {
      const map = readUserUnreadMap(actorIdValue)
      const totals: Record<string, number> = {}
      const botCounts: Partial<Record<BotId, number>> = {}
      for (const entry of Object.values(map)) {
        totals[entry.workspaceId] = (totals[entry.workspaceId] ?? 0) + entry.count
        if (entry.workspaceId === workspaceId) {
          botCounts[entry.botId] = (botCounts[entry.botId] ?? 0) + entry.count
        }
      }
      setUnreadTotalsByWorkspace(totals)
      setUnreadByBot(botCounts)
    }
    refresh()
    const unsubscribeUnread = subscribeUnreadChanges((event) => {
      if (event.userId !== actorIdValue) return
      refresh()
    })
    const unsubscribeStorage = subscribeWorkbenchStorageChanges((change) => {
      const descriptor = change.descriptor
      if (descriptor.kind === 'meta') {
        refresh()
        return
      }
      if (descriptor.kind === 'user-unread' && descriptor.userId === actorIdValue) refresh()
    })
    return () => {
      unsubscribeUnread()
      unsubscribeStorage()
    }
  }, [actorIdValue, workspaceId, detailReady, effectiveNoAccess])

  const requestedBot = botId !== null && isWorkbenchBotId(botId) ? botId : null
  const fallbackBotId: BotId = actor
    ? resolveDefaultWorkbenchBotId(actor.id, workspaceId)
    : DEFAULT_WORKBENCH_BOT_ID
  const effectiveBotId: BotId = requestedBot ?? fallbackBotId
  const activeBot = findWorkbenchBot(effectiveBotId) ?? WORKBENCH_BOT_CATALOG[0]!

  // 身份重取期间不把上一身份记录的标题写入文档标题。
  const visibleDetail = actor !== null ? detail : null
  const recordNo = visibleDetail?.record.recordNo ?? null
  const recordTitle = visibleDetail?.record.title ?? null
  const viewReady = effectiveNoAccess || (actor !== null && detail !== null)

  // 右栏开合与选中成果按「用户 + 工作区」记忆：身份/工作区变化时复位并按当前键恢复；
  // 仅桌面内嵌态变更写入记忆（刷新恢复；不入 URL、不触发 pushState）。
  useEffect(() => {
    if (actor === null || detail === null || effectiveNoAccess) {
      hydratedPanelKeyRef.current = null
      setPanelState({ isOpen: false, selectedDeliverableId: null })
      setDrawerSelectedDeliverableId(null)
      setLeftDrawerOpen(false)
      setRightDrawerOpen(false)
      pendingDrawerFocusRef.current = null
      setPendingHeadingFocus(false)
      setSummaryOverrides({})
      setDeletedDeliverableIds([])
      setBotLinkage(null)
      return
    }
    const key = `${actor.id}:${workspaceId}`
    if (hydratedPanelKeyRef.current === key) return
    hydratedPanelKeyRef.current = key
    skipNextPanelPersistRef.current = false
    const stored = readDeliverablePanelState(actor.id, workspaceId)
    setPanelState(stored ?? { isOpen: false, selectedDeliverableId: null })
    setDrawerSelectedDeliverableId(stored?.selectedDeliverableId ?? null)
    setLeftDrawerOpen(false)
    setRightDrawerOpen(false)
    pendingDrawerFocusRef.current = null
    setPendingHeadingFocus(false)
    setSummaryOverrides({})
    setDeletedDeliverableIds([])
    setBotLinkage(null)
  }, [actor, detail, effectiveNoAccess, workspaceId])

  // 多标签同步（#215）：其他标签更新当前用户界面偏好时刷新右栏开合/选中；重置时清理本地临时态。
  useEffect(() => {
    if (actorIdValue === null) return
    return subscribeWorkbenchStorageChanges((change) => {
      const descriptor = change.descriptor
      if (descriptor.kind === 'user-prefs' && descriptor.userId === actorIdValue) {
        if (hydratedPanelKeyRef.current !== `${actorIdValue}:${workspaceId}`) return
        const stored = readDeliverablePanelState(actorIdValue, workspaceId)
        setPanelState(stored ?? { isOpen: false, selectedDeliverableId: null })
        return
      }
      if (descriptor.kind === 'meta') {
        setSummaryOverrides({})
        setDeletedDeliverableIds([])
        setBotLinkage(null)
        setWorkspaceFeedback(null)
      }
    })
  }, [actorIdValue, workspaceId])

  // 跨断点自动关闭已开抽屉：仅当焦点位于被关闭的抽屉内时，归还对应顶部触发入口。
  useEffect(() => {
    const key = `${isNarrow}:${isMobile}`
    if (lastBreakpointKeyRef.current === key) return
    lastBreakpointKeyRef.current = key
    if (leftDrawerOpen) {
      const focusInside = leftDrawerFocusedRef.current
      setLeftDrawerOpen(false)
      if (focusInside) {
        pendingDrawerFocusRef.current = isNarrow ? 'left-trigger' : 'heading'
      }
    }
    if (rightDrawerOpen) {
      const focusInside = rightDrawerFocusedRef.current
      setRightDrawerOpen(false)
      if (focusInside) pendingDrawerFocusRef.current = 'right-trigger'
    }
    if (isNarrow) {
      // 进入窄屏后右栏内嵌不可见，抽屉默认关闭（桌面记忆保持不动）。
      setLeftDrawerOpen(false)
      setRightDrawerOpen(false)
    }
  }, [isNarrow, isMobile, leftDrawerOpen, rightDrawerOpen])

  // 记录焦点是否位于抽屉内：DOM 卸载前捕获，供跨断点关闭时判断是否归还触发入口。
  useEffect(() => {
    if (!leftDrawerOpen) {
      leftDrawerFocusedRef.current = false
      return undefined
    }
    const isInside = (): boolean =>
      leftDrawerRef.current?.contains(document.activeElement) ?? false
    leftDrawerFocusedRef.current = isInside()
    const handleFocusIn = (): void => {
      leftDrawerFocusedRef.current = isInside()
    }
    document.addEventListener('focusin', handleFocusIn)
    return () => document.removeEventListener('focusin', handleFocusIn)
  }, [leftDrawerOpen])

  useEffect(() => {
    if (!rightDrawerOpen) {
      rightDrawerFocusedRef.current = false
      return undefined
    }
    const isInside = (): boolean =>
      rightDrawerRef.current?.contains(document.activeElement) ?? false
    rightDrawerFocusedRef.current = isInside()
    const handleFocusIn = (): void => {
      rightDrawerFocusedRef.current = isInside()
    }
    document.addEventListener('focusin', handleFocusIn)
    return () => document.removeEventListener('focusin', handleFocusIn)
  }, [rightDrawerOpen])

  const anyDrawerOpen = leftDrawerOpen || rightDrawerOpen

  // 抽屉关闭后等 inert 移除再归还焦点，避免浏览器忽略 inert 子树外/内的 focus()。
  useEffect(() => {
    if (anyDrawerOpen) return
    const target = pendingDrawerFocusRef.current
    if (target === null) return
    pendingDrawerFocusRef.current = null
    if (target === 'left-trigger') {
      const trigger = leftDrawerTriggerRef.current
      if (trigger !== null && trigger.isConnected) {
        trigger.focus()
        return
      }
    } else if (target === 'right-trigger') {
      const toggle = toggleRef.current
      if (toggle !== null && toggle.isConnected) {
        toggle.focus()
        return
      }
    }
    headingRef.current?.focus()
  }, [anyDrawerOpen])

  // 抽屉打开时背景 inert：工作区主体在 JSX 上设置，外壳顶栏与跳过链接在此同步。
  useEffect(() => {
    if (!anyDrawerOpen) return
    const targets = [
      document.querySelector<HTMLElement>('.ne-shell__header'),
      document.querySelector<HTMLElement>('.ne-skip-link'),
    ].filter((item): item is HTMLElement => item !== null)
    for (const target of targets) {
      target.setAttribute('inert', '')
      target.setAttribute('aria-hidden', 'true')
    }
    return () => {
      for (const target of targets) {
        target.removeAttribute('inert')
        target.removeAttribute('aria-hidden')
      }
    }
  }, [anyDrawerOpen])

  const effectiveDeliverables = useMemo<DeliverableSummary[]>(() => {
    const source = detail?.deliverables ?? []
    const deleted = new Set(deletedDeliverableIds)
    const merged: DeliverableSummary[] = []
    const seen = new Set<string>()
    for (const item of source) {
      if (deleted.has(item.id)) continue
      const override = summaryOverrides[item.id]
      merged.push(
        override !== undefined && override.revision >= item.revision ? override : item,
      )
      seen.add(item.id)
    }
    for (const override of Object.values(summaryOverrides)) {
      if (!seen.has(override.id) && !deleted.has(override.id)) merged.push(override)
    }
    return merged
  }, [detail?.deliverables, summaryOverrides, deletedDeliverableIds])

  // 离开确认列出受影响成果标题（M11）：随工作区详情与本地成果摘要实时更新。
  const deliverableTitles = useMemo<Record<string, string>>(() => {
    const titles: Record<string, string> = {}
    for (const item of effectiveDeliverables) titles[item.id] = item.title
    return titles
  }, [effectiveDeliverables])

  // 未保存成果草稿离开确认（#209）：仅在可编辑工作区且存在当前用户草稿时拦截
  // 左栏切换工作区与页头返回工作台；同一工作区内切换 Bot/成果/关闭右栏不经过此守卫。
  // #211/#212 的确认转案与线索结案可复用同一 requestLeave 入口。
  const draftsGuard = useUnsavedDeliverableDraftsGuard({
    userId: actor?.id ?? null,
    workspaceId,
    enabled: actor !== null && detail !== null && !effectiveNoAccess && accessMode === 'editable',
    deliverableTitles,
  })

  // 桌面内嵌右栏按「用户 + 工作区」记忆；窄屏抽屉选中成果为临时状态，不写回桌面记忆。
  const resolvedSelectedId = useMemo(() => {
    if (
      panelState.selectedDeliverableId !== null &&
      effectiveDeliverables.some((item) => item.id === panelState.selectedDeliverableId)
    ) {
      return panelState.selectedDeliverableId
    }
    return effectiveDeliverables[0]?.id ?? null
  }, [panelState.selectedDeliverableId, effectiveDeliverables])

  const drawerResolvedSelectedId = useMemo(() => {
    if (
      drawerSelectedDeliverableId !== null &&
      effectiveDeliverables.some((item) => item.id === drawerSelectedDeliverableId)
    ) {
      return drawerSelectedDeliverableId
    }
    return effectiveDeliverables[0]?.id ?? null
  }, [drawerSelectedDeliverableId, effectiveDeliverables])

  const panelVisible =
    detail !== null &&
    actor !== null &&
    (isNarrow ? rightDrawerOpen : panelState.isOpen)
  const panelSelectedId = isNarrow ? drawerResolvedSelectedId : resolvedSelectedId

  // Bot 联动成果（#209）：订阅无头运行时完成事件，保存最新联动提示并合并成果摘要；
  // 卡片点击与右栏开合仍走统一的 handleOpenDeliverableReady（#216 窄屏抽屉复用同一入口）。
  useEffect(() => {
    if (actor === null || detail === null || effectiveNoAccess) return
    return subscribeConversationChanges((event) => {
      if (event.workspaceId !== workspaceId) return
      const linkage = event.deliverableLinkage
      if (!linkage) return
      setBotLinkage(linkage)
      if (linkage.summary) {
        const summary = linkage.summary
        setSummaryOverrides((previous) => {
          const current = previous[summary.id]
          if (current !== undefined && current.revision > summary.revision) return previous
          return { ...previous, [summary.id]: summary }
        })
      }
    })
  }, [actor, detail, effectiveNoAccess, workspaceId])

  // 由「成果已就绪」或新建成果打开右栏后，焦点移到右栏标题；桌面点开关打开时焦点留在开关。
  useEffect(() => {
    if (!panelVisible || !pendingHeadingFocus) return
    const heading = deliverablesHeadingRef.current
    if (heading === null) return
    heading.focus()
    setPendingHeadingFocus(false)
  }, [panelVisible, pendingHeadingFocus, panelSelectedId, effectiveDeliverables])

  // 桌面内嵌右栏选中的成果已删除或不存在时，回退到列表第一份（或空态）并同步修正记忆。
  // 窄屏抽屉为临时态，回退只影响当前展示，不改写桌面记忆。
  useEffect(() => {
    if (isNarrow) return
    if (actor === null || detail === null || effectiveNoAccess || !panelState.isOpen) return
    if (panelState.selectedDeliverableId === resolvedSelectedId) return
    if (skipNextPanelPersistRef.current) {
      skipNextPanelPersistRef.current = false
      setPanelState({
        isOpen: true,
        selectedDeliverableId: resolvedSelectedId,
      })
      return
    }
    const next: DeliverablePanelState = {
      isOpen: true,
      selectedDeliverableId: resolvedSelectedId,
    }
    setPanelState(next)
    writeDeliverablePanelState(actor.id, workspaceId, next)
  }, [
    isNarrow,
    actor,
    detail,
    effectiveNoAccess,
    panelState.isOpen,
    panelState.selectedDeliverableId,
    resolvedSelectedId,
    workspaceId,
  ])

  // 文档标题：使用 SYSTEM_NAME；无权/不存在不泄露标题。
  useEffect(() => {
    if (effectiveNoAccess) {
      document.title = `无权访问或记录不存在 · ${SYSTEM_NAME}`
      return
    }
    if (recordNo !== null && recordTitle !== null) {
      document.title = `${recordNo} ${recordTitle} · 办案工作页 · ${SYSTEM_NAME}`
      return
    }
    document.title = `办案工作页 · ${SYSTEM_NAME}`
  }, [effectiveNoAccess, recordNo, recordTitle])

  // 路由切换聚焦 h1；桌面左栏切换（pushState）跳过，保持所点按钮焦点。
  useEffect(() => {
    if (!viewReady) return
    const key = `${workspaceId}:${botId ?? ''}:${effectiveNoAccess ? 'none' : 'ready'}`
    if (lastFocusKeyRef.current === key) return
    lastFocusKeyRef.current = key
    if (consumeLeftRailNavigation()) return
    headingRef.current?.focus()
  }, [workspaceId, botId, viewReady, effectiveNoAccess])

  // 缺省/非法 botId：补全为默认 Bot 并用 replaceState 修正 URL；同时记住用户+工作区选中 Bot。
  // 同一「用户+工作区+Bot」只写一次偏好：清除个人偏好后的详情重取不把旧偏好写回。
  useEffect(() => {
    if (!actor || !detail || effectiveNoAccess) return
    const desired = workbenchWorkspaceBotPath(workspaceId, effectiveBotId)
    replaceCanonicalPath(desired)
    const botPrefKey = `${actor.id}:${workspaceId}:${effectiveBotId}`
    if (lastPersistedBotKeyRef.current !== botPrefKey) {
      lastPersistedBotKeyRef.current = botPrefKey
      writeLastSelectedBot(actor.id, workspaceId, effectiveBotId)
    }
    // 返回工作台时高亮当前工作区对应记录行。
    writeRecentViewedRecord(actor.id, {
      recordType: detail.record.recordType,
      id: detail.record.id,
      workspaceId,
    })
  }, [actor, detail, effectiveNoAccess, workspaceId, effectiveBotId])

  const railWorkspaces = useMemo<WorkspaceRailEntry[]>(() => {
    const entries: WorkspaceRailEntry[] = []
    const seen = new Set<string>()
    for (const item of recordsQuery.data?.items ?? []) {
      if (item.workspaceId === null || seen.has(item.workspaceId)) continue
      seen.add(item.workspaceId)
      entries.push({
        workspaceId: item.workspaceId,
        recordNo: item.recordNo,
        title: item.title,
      })
    }
    if (detail && !seen.has(workspaceId)) {
      entries.unshift({
        workspaceId,
        recordNo: detail.record.recordNo,
        title: detail.record.title,
      })
    }
    return entries
  }, [recordsQuery.data, detail, workspaceId])

  const handleBack = (event?: MouseEvent<HTMLElement>) => {
    const userId = actor?.id ?? resolveDemoActor().id
    draftsGuard.requestLeave(
      () => navigatePush(resolveWorkbenchBackPath(userId)),
      { returnFocusTo: event?.currentTarget ?? null },
    )
  }

  const returnConvertFocus = (): void => {
    const trigger = convertTriggerRef.current
    if (trigger && trigger.isConnected) {
      trigger.focus()
      return
    }
    const more = moreButtonRef.current
    if (more && more.isConnected) {
      more.focus()
      return
    }
    headingRef.current?.focus()
  }

  // 确认转案：存在未保存成果草稿时先走 #209 三选一离开确认（保留/放弃/取消，Esc 取消）。
  const handleOpenConvert = (event?: MouseEvent<HTMLElement>): void => {
    const target = event?.currentTarget ?? convertTriggerRef.current
    if (target !== null && target !== undefined) {
      convertTriggerRef.current = target as HTMLButtonElement | HTMLAnchorElement
    }
    const trigger = target ?? null
    setWorkspaceFeedback(null)
    draftsGuard.requestLeave(
      () => {
        setConvertOpen(true)
      },
      { returnFocusTo: trigger },
    )
  }

  const openLeftDrawer = (): void => {
    pendingDrawerFocusRef.current = null
    setRightDrawerOpen(false)
    setLeftDrawerOpen(true)
  }

  const closeLeftDrawer = (): void => {
    pendingDrawerFocusRef.current = 'left-trigger'
    setLeftDrawerOpen(false)
  }

  const handleSelectBot = (nextBotId: BotId) => {
    if (!actor) return
    if (nextBotId === effectiveBotId) {
      if (isNarrow && leftDrawerOpen) {
        pendingDrawerFocusRef.current = 'heading'
        setLeftDrawerOpen(false)
      }
      return
    }
    writeLastSelectedBot(actor.id, workspaceId, nextBotId)
    if (isNarrow) {
      // 窄屏抽屉选择后关闭并导航，焦点移入中栏页头标题；桌面左栏保持按钮焦点。
      if (leftDrawerOpen) {
        pendingDrawerFocusRef.current = 'heading'
        setLeftDrawerOpen(false)
      }
      navigatePush(workbenchWorkspaceBotPath(workspaceId, nextBotId))
      return
    }
    navigateWorkspaceLeftRail(workbenchWorkspaceBotPath(workspaceId, nextBotId))
  }

  const handleSelectWorkspace = (targetWorkspaceId: string, trigger?: HTMLElement | null) => {
    if (!actor || targetWorkspaceId === workspaceId) {
      if (isNarrow && leftDrawerOpen) {
        pendingDrawerFocusRef.current = 'heading'
        setLeftDrawerOpen(false)
      }
      return
    }
    draftsGuard.requestLeave(
      () => {
        const targetBot = resolveDefaultWorkbenchBotId(actor.id, targetWorkspaceId)
        if (isNarrow) {
          if (leftDrawerOpen) {
            pendingDrawerFocusRef.current = 'heading'
            setLeftDrawerOpen(false)
          }
          navigatePush(workbenchWorkspaceBotPath(targetWorkspaceId, targetBot))
          return
        }
        navigateWorkspaceLeftRail(workbenchWorkspaceBotPath(targetWorkspaceId, targetBot))
      },
      { returnFocusTo: trigger ?? null },
    )
  }

  const handleSourceClueClick = (event: MouseEvent<HTMLAnchorElement>, clueId: string) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    event.preventDefault()
    navigatePush(workbenchCluePath(clueId))
  }

  const persistPanelState = (next: DeliverablePanelState): void => {
    skipNextPanelPersistRef.current = false
    if (actor === null || effectiveNoAccess) return
    writeDeliverablePanelState(actor.id, workspaceId, next)
  }

  // 窄屏抽屉开合是临时状态，不改写桌面内嵌开合记忆；但选中成果属于「用户 + 工作区」记忆，
  // 卡片/新建/切换成果时只更新 selectedDeliverableId，保留既有 isOpen。
  const persistSelectedDeliverableMemory = (selectedDeliverableId: string): void => {
    if (actor === null || effectiveNoAccess) return
    const next: DeliverablePanelState = {
      isOpen: panelState.isOpen,
      selectedDeliverableId,
    }
    setPanelState(next)
    persistPanelState(next)
  }

  // 统一打开右栏函数：卡片点击、新建成果与 #216 窄屏右抽屉入口共用同一选中/焦点语义；
  // 窄屏仅更新选中记忆，不改写桌面内嵌开合记忆。
  const openDeliverablePanel = (
    deliverableId: string | null,
    options: { focusHeading?: boolean } = {},
  ): void => {
    if (detail === null || actor === null) return
    const fallbackSelected = isNarrow ? drawerResolvedSelectedId : resolvedSelectedId
    const target =
      deliverableId !== null && deliverableId.length > 0
        ? deliverableId
        : (fallbackSelected ?? panelState.selectedDeliverableId)
    if (isNarrow) {
      pendingDrawerFocusRef.current = null
      setLeftDrawerOpen(false)
      setDrawerSelectedDeliverableId(target)
      if (target !== null) persistSelectedDeliverableMemory(target)
      setRightDrawerOpen(true)
      setPendingHeadingFocus(options.focusHeading === true)
      return
    }
    const next: DeliverablePanelState = { isOpen: true, selectedDeliverableId: target }
    setPanelState(next)
    persistPanelState(next)
    setPendingHeadingFocus(options.focusHeading === true)
  }

  const closeDeliverablesPanel = (): void => {
    setPendingHeadingFocus(false)
    if (isNarrow) {
      pendingDrawerFocusRef.current = 'right-trigger'
      setRightDrawerOpen(false)
      return
    }
    const next: DeliverablePanelState = {
      isOpen: false,
      selectedDeliverableId: resolvedSelectedId ?? panelState.selectedDeliverableId,
    }
    setPanelState(next)
    persistPanelState(next)
    const toggle = toggleRef.current
    if (toggle !== null && toggle.isConnected) toggle.focus()
  }

  const handleToggleDeliverables = (): void => {
    if (detail === null || actor === null) return
    if (isNarrow) {
      if (rightDrawerOpen) {
        closeDeliverablesPanel()
        return
      }
      openDeliverablePanel(null, { focusHeading: true })
      return
    }
    if (panelState.isOpen) {
      closeDeliverablesPanel()
      return
    }
    openDeliverablePanel(null, { focusHeading: false })
  }

  const handleSelectDeliverable = (deliverableId: string): void => {
    if (isNarrow) {
      setDrawerSelectedDeliverableId(deliverableId)
      persistSelectedDeliverableMemory(deliverableId)
      return
    }
    openDeliverablePanel(deliverableId, { focusHeading: false })
  }

  const handleDeliverableCreated = (created: Deliverable): void => {
    const summary: DeliverableSummary = {
      id: created.id,
      workspaceId: created.workspaceId,
      title: created.title,
      kind: created.kind,
      origin: created.origin,
      latestVersionId: created.latestVersionId,
      latestVersionNumber: created.latestVersionNumber,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      revision: created.revision,
      corrupted: false,
    }
    setSummaryOverrides((previous) => ({ ...previous, [created.id]: summary }))
    openDeliverablePanel(created.id, { focusHeading: true })
  }

  const handleSummaryUpdated = (summary: DeliverableSummary): void => {
    setSummaryOverrides((previous) => {
      const current = previous[summary.id]
      if (current !== undefined && current.revision > summary.revision) return previous
      return { ...previous, [summary.id]: summary }
    })
  }

  const handleDeliverableDeleted = (deliverableId: string): void => {
    setDeletedDeliverableIds((previous) =>
      previous.includes(deliverableId) ? previous : [...previous, deliverableId],
    )
    setSummaryOverrides((previous) => {
      if (!(deliverableId in previous)) return previous
      const next = { ...previous }
      delete next[deliverableId]
      return next
    })
  }

  const handleOpenDeliverableReady = (deliverableId: string): void => {
    // 桌面内嵌与 #216 窄屏右抽屉都调用同一打开函数，保证选中记忆与焦点一致。
    openDeliverablePanel(deliverableId, { focusHeading: true })
  }

  const handlePermissionRejected = useCallback((message: string): void => {
    setWorkspaceFeedback({ tone: 'error', text: message })
  }, [])

  if (effectiveNoAccess) {
    return (
      <section
        className="ne-workbench ne-workbench__workspace-noaccess"
        data-testid="workbench-workspace"
      >
        <PageHeader
          title="无权访问或记录不存在"
          description="请确认工作区地址是否正确，或联系主管确认访问权限后重试。"
          titleRef={headingRef}
          titleTabIndex={-1}
          titleTestId="workbench-title"
          extra={
            <Button
              data-testid="back-to-workbench"
              htmlType="button"
              autoInsertSpace={false}
              onClick={handleBack}
            >
              返回工作台
            </Button>
          }
        />
        {workspaceFeedback ? (
          <p
            className="ne-workbench__feedback ne-workbench__feedback--error"
            role="alert"
            data-testid="workbench-workspace-feedback"
          >
            {workspaceFeedback.text}
          </p>
        ) : null}
      </section>
    )
  }

  if (actor === null || waitingForActorData) {
    return (
      <section
        className="ne-workbench ne-workbench__workspace-loading"
        data-testid="workbench-workspace"
      >
        <PageHeader
          title="办案工作页"
          description="正在加载工作区…"
          titleRef={headingRef}
          titleTabIndex={-1}
          titleTestId="workbench-title"
          extra={
            <Button
              data-testid="back-to-workbench"
              htmlType="button"
              autoInsertSpace={false}
              onClick={handleBack}
            >
              返回工作台
            </Button>
          }
        />
        <span role="status" aria-live="polite" data-testid="workbench-workspace-loading">
          加载中…
        </span>
      </section>
    )
  }

  const readonlyText = detail ? readonlyHintOf(detail.record.status, accessMode) : null

  const workspaceReassignTarget: AssignClueModalTarget | null = detail
    ? {
        targetType: detail.record.recordType,
        id: detail.record.id,
        clueNo: detail.record.recordNo,
        title: detail.record.title,
        revision: detail.record.revision,
        currentAssigneeId: detail.record.assigneeId,
      }
    : null
  const workspaceSuperviseTarget: SupervisionModalTarget | null = detail
    ? {
        targetType: detail.record.recordType,
        targetId: detail.record.id,
        recordNo: detail.record.recordNo,
        title: detail.record.title,
        revision: detail.record.revision,
      }
    : null
  const workspaceCloseTarget: CloseClueModalTarget | null =
    detail && detail.record.recordType === 'clue'
      ? {
          id: detail.record.id,
          clueNo: detail.record.recordNo,
          title: detail.record.title,
          revision: detail.record.revision,
          hasWorkspace: detail.record.workspaceId !== null,
        }
      : null

  const moreMenuItems: Array<{ key: string; label: string }> = []
  if (showWorkspaceReassign) moreMenuItems.push({ key: 'reassign', label: '转派' })
  if (showWorkspaceCloseClue) moreMenuItems.push({ key: 'close', label: '结案' })
  if (showWorkspaceSupervise) moreMenuItems.push({ key: 'supervise', label: '督办' })

  const returnWorkspaceFocus = (): void => {
    const trigger = moreButtonRef.current
    if (trigger && trigger.isConnected) {
      trigger.focus()
      return
    }
    headingRef.current?.focus()
  }

  const handleMoreMenuClick = (info: { key: string }): void => {
    if (info.key === 'reassign') {
      setWorkspaceFeedback(null)
      setReassignOpen(true)
      return
    }
    if (info.key === 'supervise') {
      setWorkspaceFeedback(null)
      setSuperviseOpen(true)
      return
    }
    if (info.key === 'close') {
      setWorkspaceFeedback(null)
      draftsGuard.requestLeave(() => setCloseOpen(true), {
        returnFocusTo: moreButtonRef.current,
      })
    }
  }

  const refreshWorkspaceAfterConflict = (): void => {
    void workspaceQuery.refetch()
    void recordsQuery.refetch()
    void supervisionsQuery.refetch()
  }

  const handleConvertSuccess = (): void => {
    setConvertOpen(false)
    setWorkspaceFeedback({ tone: 'success', text: '已转案' })
    void workspaceQuery.refetch()
    void recordsQuery.refetch()
    void supervisionsQuery.refetch()
  }

  const handleConvertConflict = async (caseId: string | null): Promise<void> => {
    setConvertOpen(false)
    if (caseId === null) {
      setWorkspaceFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
      refreshWorkspaceAfterConflict()
      return
    }
    // 记录已被转案：经案件端点解析 workspaceId 再切换至案件工作区视图。
    setWorkspaceFeedback({ tone: 'success', text: '已转案' })
    try {
      const caseDetail = await getWorkbenchCase(caseId).unwrap()
      void workspaceQuery.refetch()
      void recordsQuery.refetch()
      void supervisionsQuery.refetch()
      if (caseDetail.workspaceId !== workspaceId) {
        carryFeedbackRef.current = { tone: 'success', text: '已转案' }
      }
      navigatePush(workbenchWorkspacePath(caseDetail.workspaceId))
    } catch (caught) {
      setWorkspaceFeedback({ tone: 'error', text: failureText(failureOfError(caught)) })
    }
  }

  const workspaceFeedbackNode = workspaceFeedback ? (
    <div
      className={
        workspaceFeedback.tone === 'error'
          ? 'ne-workbench__feedback ne-workbench__feedback--error'
          : 'ne-workbench__feedback'
      }
      role={workspaceFeedback.tone === 'error' ? 'alert' : 'status'}
      data-testid="workbench-workspace-feedback"
    >
      {workspaceFeedback.text}
    </div>
  ) : null

  const leftRailProps = {
    bots: WORKBENCH_BOT_CATALOG,
    activeBotId: effectiveBotId,
    hasSelectedWorkspace: detail !== null,
    currentWorkspaceId: detail ? workspaceId : null,
    workspaces: railWorkspaces,
    unreadTotal: unreadTotalsByWorkspace[workspaceId] ?? 0,
    botStatuses,
    unreadByBot,
    draftBots: editableWorkspace ? draftBots : {},
    unreadTotalsByWorkspace,
    onSelectBot: handleSelectBot,
    onSelectWorkspace: handleSelectWorkspace,
  }

  const sourceClueLink =
    detail && detail.record.recordType === 'case' ? (
      <a
        className="ne-workbench__source-link"
        href={workbenchCluePath(detail.sourceClue.id)}
        onClick={(event) => handleSourceClueClick(event, detail.sourceClue.id)}
      >
        来源线索 {detail.sourceClue.clueNo}
      </a>
    ) : null

  const deliverablesPanelElement = (key: string) =>
    detail !== null && actor !== null ? (
      <WorkspaceDeliverablesPanel
        key={key}
        panelId={deliverablesPanelId}
        workspaceId={workspaceId}
        userId={actor.id}
        deliverables={effectiveDeliverables}
        selectedDeliverableId={panelSelectedId}
        editable={accessMode === 'editable'}
        botLinkage={botLinkage}
        headingRef={deliverablesHeadingRef}
        onSelectDeliverable={handleSelectDeliverable}
        onDeliverableCreated={handleDeliverableCreated}
        onSummaryUpdated={handleSummaryUpdated}
        onDeliverableDeleted={handleDeliverableDeleted}
        onPermissionRejected={handlePermissionRejected}
        onClose={closeDeliverablesPanel}
      />
    ) : null

  return (
    <div
      className="ne-workbench ne-workbench__workspace-root"
      data-testid="workbench-workspace"
      data-access-mode={detail ? accessMode : undefined}
    >
      <div
        className="ne-workbench__workspace"
        inert={anyDrawerOpen}
        aria-hidden={anyDrawerOpen ? true : undefined}
      >
        {!isNarrow ? (
          <WorkspaceLeftRail
            {...leftRailProps}
            collapsed={railCollapsed}
            onToggleCollapsed={toggleRailCollapsed}
          />
        ) : null}
        <section className="ne-workbench__center" aria-label="对话">
          <header className="ne-workbench__ws-header">
            <div className="ne-workbench__ws-heading">
              <div className="ne-workbench__ws-title-wrap">
                <h1
                  ref={headingRef}
                  tabIndex={-1}
                  className="ne-page-head__title ne-workbench__ws-title"
                  data-testid="workbench-title"
                  title={recordTitle ?? undefined}
                  onClick={titleReveal.show}
                  onFocus={titleReveal.onFocus}
                  onBlur={titleReveal.onBlur}
                >
                  {recordTitle ?? '办案工作页'}
                </h1>
                {titleReveal.revealed ? (
                  <span
                    className="ne-truncated__full"
                    role="tooltip"
                    data-testid="workbench-title-full"
                  >
                    {recordTitle ?? '办案工作页'}
                  </span>
                ) : null}
              </div>
              {detail ? (
                <div className="ne-workbench__ws-meta">
                  <span className="ne-workbench__ws-no">{detail.record.recordNo}</span>
                  <StatusTag tone={workbenchStatusTone(detail.record.status)}>
                    {workbenchStatusLabel(detail.record.status)}
                  </StatusTag>
                </div>
              ) : null}
              {!isNarrow ? sourceClueLink : null}
            </div>
            <div className="ne-workbench__ws-actions">
              {isNarrow ? sourceClueLink : null}
              {showWorkspaceConvert ? (
                <Button
                  ref={convertTriggerRef}
                  type="primary"
                  data-testid="workbench-convert-to-case"
                  htmlType="button"
                  autoInsertSpace={false}
                  onClick={(event) => handleOpenConvert(event)}
                >
                  确认转案
                </Button>
              ) : null}
              <Button
                data-testid="back-to-workbench"
                htmlType="button"
                autoInsertSpace={false}
                onClick={handleBack}
              >
                返回工作台
              </Button>
              {isNarrow ? (
                <Button
                  ref={leftDrawerTriggerRef}
                  data-testid="workbench-left-drawer-trigger"
                  htmlType="button"
                  autoInsertSpace={false}
                  aria-expanded={leftDrawerOpen}
                  aria-controls={leftDrawerId}
                  onClick={openLeftDrawer}
                >
                  工作区 / Bot
                </Button>
              ) : null}
              <Button
                ref={toggleRef}
                data-testid="workbench-deliverables-toggle"
                htmlType="button"
                autoInsertSpace={false}
                aria-expanded={panelVisible}
                aria-controls={deliverablesPanelId}
                disabled={detail === null}
                onClick={handleToggleDeliverables}
              >
                {isNarrow ? `成果（${effectiveDeliverables.length}）` : '成果'}
              </Button>
              {moreMenuItems.length > 0 ? (
                <ConfigProvider theme={{ token: { motion: false } }}>
                  <Dropdown
                    trigger={['click']}
                    menu={{ items: moreMenuItems, onClick: handleMoreMenuClick }}
                  >
                    <Button
                      ref={moreButtonRef}
                      data-testid="workbench-workspace-more"
                      htmlType="button"
                      autoInsertSpace={false}
                    >
                      更多
                    </Button>
                  </Dropdown>
                </ConfigProvider>
              ) : null}
            </div>
          </header>
          {workspaceFeedbackNode}
          {detail ? (
            <section className="ne-workbench__ws-supervision" aria-label="督办记录">
              <h3 className="ne-workbench__ws-supervision-title">督办记录</h3>
              <SupervisionHistoryList
                records={supervisionsQuery.data ?? []}
                loading={supervisionsQuery.isFetching && supervisionsQuery.data === undefined}
                error={supervisionsQuery.isError}
                onRetry={() => void supervisionsQuery.refetch()}
              />
            </section>
          ) : null}
          {detail ? (
            <WorkspaceConversationPanel
              workspaceId={workspaceId}
              bot={activeBot}
              userId={actor.id}
              readonlyText={readonlyText}
              onOpenDeliverableReady={handleOpenDeliverableReady}
              onDraftPresenceChange={handleConversationDraftPresence}
            />
          ) : (
            <div className="ne-workbench__conversation" data-testid="workbench-conversation">
              <h2 className="ne-workbench__conversation-title">{activeBot.name}</h2>
              <p className="ne-workbench__placeholder" role="status">
                正在加载工作区…
              </p>
            </div>
          )}
        </section>
        {!isNarrow && panelVisible && actor !== null
          ? deliverablesPanelElement(`${workspaceId}:${actor.id}`)
          : null}
      </div>
      {isNarrow && leftDrawerOpen ? (
        <WorkspaceDrawer
          side="left"
          testId="workbench-left-drawer"
          drawerId={leftDrawerId}
          title="工作区与 Bot"
          titleId={leftDrawerTitleId}
          titleRef={leftDrawerHeadingRef}
          initialFocusRef={leftDrawerHeadingRef}
          drawerRef={leftDrawerRef}
          onClose={closeLeftDrawer}
        >
          <WorkspaceLeftRail {...leftRailProps} collapsed={false} />
        </WorkspaceDrawer>
      ) : null}
      {isNarrow && panelVisible && actor !== null ? (
        <WorkspaceDrawer
          side="right"
          testId="workbench-right-drawer"
          labelledBy={`${deliverablesPanelId}-title`}
          initialFocusRef={deliverablesHeadingRef}
          drawerRef={rightDrawerRef}
          onClose={closeDeliverablesPanel}
        >
          {deliverablesPanelElement(`${workspaceId}:${actor.id}:drawer`)}
        </WorkspaceDrawer>
      ) : null}
      <ConvertToCaseModal
        open={convertOpen && workspaceConvertTarget !== null}
        clue={workspaceConvertTarget}
        onCancel={() => {
          setConvertOpen(false)
          returnConvertFocus()
        }}
        onAfterClose={returnConvertFocus}
        onSuccess={handleConvertSuccess}
        onConflict={(caseId) => {
          void handleConvertConflict(caseId)
        }}
      />
      <AssignClueModal
        open={reassignOpen && workspaceReassignTarget !== null}
        clue={workspaceReassignTarget}
        mode="reassign"
        onCancel={() => {
          setReassignOpen(false)
          returnWorkspaceFocus()
        }}
        onAfterClose={returnWorkspaceFocus}
        onSuccess={(_record, assignee) => {
          setReassignOpen(false)
          returnWorkspaceFocus()
          setWorkspaceFeedback({ tone: 'success', text: `已转派给 ${assignee.displayName}` })
        }}
        onConflict={() => {
          setReassignOpen(false)
          returnWorkspaceFocus()
          setWorkspaceFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          refreshWorkspaceAfterConflict()
        }}
      />
      <SupervisionModal
        open={superviseOpen && workspaceSuperviseTarget !== null}
        target={workspaceSuperviseTarget}
        onCancel={() => {
          setSuperviseOpen(false)
          returnWorkspaceFocus()
        }}
        onAfterClose={returnWorkspaceFocus}
        onSuccess={() => {
          setSuperviseOpen(false)
          returnWorkspaceFocus()
          setWorkspaceFeedback({ tone: 'success', text: '已记录督办要求' })
        }}
        onConflict={() => {
          setSuperviseOpen(false)
          returnWorkspaceFocus()
          setWorkspaceFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          refreshWorkspaceAfterConflict()
        }}
      />
      <CloseClueModal
        open={closeOpen && workspaceCloseTarget !== null}
        clue={workspaceCloseTarget}
        onCancel={() => {
          setCloseOpen(false)
          returnWorkspaceFocus()
        }}
        onAfterClose={returnWorkspaceFocus}
        onSuccess={() => {
          setCloseOpen(false)
          returnWorkspaceFocus()
          setWorkspaceFeedback({ tone: 'success', text: '线索已结案' })
          refreshWorkspaceAfterConflict()
        }}
        onConflict={() => {
          setCloseOpen(false)
          returnWorkspaceFocus()
          setWorkspaceFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          refreshWorkspaceAfterConflict()
        }}
      />
      <UnsavedDraftsLeaveModal {...draftsGuard.modal} />
    </div>
  )
}

export default WorkbenchWorkspace
