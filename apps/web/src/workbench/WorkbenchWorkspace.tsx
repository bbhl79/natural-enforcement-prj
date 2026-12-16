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
import { StatusTag, type StatusTone } from '../ui/StatusTag.js'
import { SYSTEM_NAME } from '../ui/system-name.js'
import { resolveCaseAccess, resolveClueAccess } from './access.js'
import { resolveDemoActor } from './actor.js'
import { subscribeConversationChanges } from './conversation-runtime.js'
import type { BotDeliverableLinkageEvent } from './bot-deliverable-linkage.js'
import { DEFAULT_WORKBENCH_BOT_ID, WORKBENCH_BOT_CATALOG, findWorkbenchBot, isWorkbenchBotId, resolveDefaultWorkbenchBotId } from './bot-catalog.js'
import { readWorkspaceConversationDrafts } from './conversation-drafts.js'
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
import { UnsavedDraftsLeaveModal } from './workspace/UnsavedDraftsLeaveModal.js'
import { useUnsavedDeliverableDraftsGuard } from './workspace/use-unsaved-deliverable-drafts-guard.js'
import {
  WorkspaceLeftRail,
  type WorkspaceRailEntry,
} from './workspace/WorkspaceLeftRail.js'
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

export interface WorkbenchWorkspaceProps {
  readonly workspaceId: string
  readonly botId: string | null
}

function statusTone(status: string): StatusTone {
  switch (status) {
    case 'closed':
      return 'success'
    case 'unassigned':
      return 'warning'
    case 'converted':
      return 'neutral'
    default:
      return 'brand'
  }
}

function readonlyHintOf(status: string, accessMode: 'editable' | 'readonly'): string | null {
  if (accessMode !== 'readonly') return null
  if (status === 'closed') return '已结案，对话内容只读'
  return '仅当前承办人可对话，当前为只读模式'
}

const WORKSPACE_STATE_CONFLICT_TEXT = '记录状态已变更，请刷新后重试'

export function WorkbenchWorkspace({ workspaceId, botId }: WorkbenchWorkspaceProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const lastFocusKeyRef = useRef<string | null>(null)
  const deliverablesPanelId = useId()
  const toggleRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const moreButtonRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const convertTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const deliverablesHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const hydratedPanelKeyRef = useRef<string | null>(null)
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

  // 身份切换重取期间不渲染上一身份的工作区内容（新身份就绪后再按可见性重判）。
  const actor: DemoActor | null = actorQuery.isFetching ? null : (actorQuery.data ?? null)
  const rawDetail = workspaceQuery.data
  const detail =
    rawDetail !== undefined && rawDetail.workspaceId === workspaceId ? rawDetail : null
  const noAccess = Boolean(actorQuery.isError || workspaceQuery.isError)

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

  // 未保存成果草稿离开确认（#209）：仅在可编辑工作区且存在当前用户草稿时拦截
  // 左栏切换工作区与页头返回工作台；同一工作区内切换 Bot/成果/关闭右栏不经过此守卫。
  // #211/#212 的确认转案与线索结案可复用同一 requestLeave 入口。
  const draftsGuard = useUnsavedDeliverableDraftsGuard({
    userId: actor?.id ?? null,
    workspaceId,
    enabled: actor !== null && detail !== null && !effectiveNoAccess && accessMode === 'editable',
  })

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
      setPendingHeadingFocus(false)
      setSummaryOverrides({})
      setDeletedDeliverableIds([])
      setBotLinkage(null)
      return
    }
    const key = `${actor.id}:${workspaceId}`
    if (hydratedPanelKeyRef.current === key) return
    hydratedPanelKeyRef.current = key
    const stored = readDeliverablePanelState(actor.id, workspaceId)
    setPanelState(stored ?? { isOpen: false, selectedDeliverableId: null })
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

  const resolvedSelectedId = useMemo(() => {
    if (
      panelState.selectedDeliverableId !== null &&
      effectiveDeliverables.some((item) => item.id === panelState.selectedDeliverableId)
    ) {
      return panelState.selectedDeliverableId
    }
    return effectiveDeliverables[0]?.id ?? null
  }, [panelState.selectedDeliverableId, effectiveDeliverables])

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

  // 由「成果已就绪」或新建成果打开右栏后，焦点移到右栏标题；点开关打开时焦点留在开关。
  useEffect(() => {
    if (!panelState.isOpen || !pendingHeadingFocus) return
    const heading = deliverablesHeadingRef.current
    if (heading === null) return
    heading.focus()
    setPendingHeadingFocus(false)
  }, [panelState.isOpen, pendingHeadingFocus, resolvedSelectedId, effectiveDeliverables])

  // 选中的成果已删除或不存在时，回退到列表第一份（或空态）并同步修正记忆。
  useEffect(() => {
    if (actor === null || detail === null || effectiveNoAccess || !panelState.isOpen) return
    if (panelState.selectedDeliverableId === resolvedSelectedId) return
    const next: DeliverablePanelState = {
      isOpen: true,
      selectedDeliverableId: resolvedSelectedId,
    }
    setPanelState(next)
    writeDeliverablePanelState(actor.id, workspaceId, next)
  }, [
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
  useEffect(() => {
    if (!actor || !detail || effectiveNoAccess) return
    const desired = workbenchWorkspaceBotPath(workspaceId, effectiveBotId)
    replaceCanonicalPath(desired)
    writeLastSelectedBot(actor.id, workspaceId, effectiveBotId)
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

  const handleSelectBot = (nextBotId: BotId) => {
    if (!actor) return
    if (nextBotId === effectiveBotId) return
    writeLastSelectedBot(actor.id, workspaceId, nextBotId)
    navigateWorkspaceLeftRail(workbenchWorkspaceBotPath(workspaceId, nextBotId))
  }

  const handleSelectWorkspace = (targetWorkspaceId: string, trigger?: HTMLElement | null) => {
    if (!actor || targetWorkspaceId === workspaceId) return
    draftsGuard.requestLeave(
      () => {
        const targetBot = resolveDefaultWorkbenchBotId(actor.id, targetWorkspaceId)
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
    if (actor === null || effectiveNoAccess) return
    writeDeliverablePanelState(actor.id, workspaceId, next)
  }

  // 统一打开右栏函数：卡片点击、新建成果与 #216 窄屏右抽屉入口共用同一选中/记忆/焦点语义。
  const openDeliverablePanel = (
    deliverableId: string | null,
    options: { focusHeading?: boolean } = {},
  ): void => {
    if (detail === null || actor === null) return
    const target =
      deliverableId !== null && deliverableId.length > 0
        ? deliverableId
        : (resolvedSelectedId ?? panelState.selectedDeliverableId)
    const next: DeliverablePanelState = { isOpen: true, selectedDeliverableId: target }
    setPanelState(next)
    persistPanelState(next)
    setPendingHeadingFocus(options.focusHeading === true)
  }

  const closeDeliverablesPanel = (): void => {
    const next: DeliverablePanelState = {
      isOpen: false,
      selectedDeliverableId: resolvedSelectedId ?? panelState.selectedDeliverableId,
    }
    setPanelState(next)
    persistPanelState(next)
    setPendingHeadingFocus(false)
    const toggle = toggleRef.current
    if (toggle !== null && toggle.isConnected) toggle.focus()
  }

  const handleToggleDeliverables = (): void => {
    if (detail === null || actor === null) return
    if (panelState.isOpen) {
      closeDeliverablesPanel()
      return
    }
    openDeliverablePanel(null, { focusHeading: false })
  }

  const handleSelectDeliverable = (deliverableId: string): void => {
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

  if (actor === null) {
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
      setWorkspaceFeedback({ tone: 'error', text: WORKSPACE_STATE_CONFLICT_TEXT })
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

  return (
    <div
      className="ne-workbench__workspace-root"
      data-testid="workbench-workspace"
      data-access-mode={detail ? accessMode : undefined}
    >
      <div className="ne-workbench__workspace">
        <WorkspaceLeftRail
          bots={WORKBENCH_BOT_CATALOG}
          activeBotId={effectiveBotId}
          hasSelectedWorkspace={detail !== null}
          currentWorkspaceId={detail ? workspaceId : null}
          workspaces={railWorkspaces}
          unreadTotal={unreadTotalsByWorkspace[workspaceId] ?? 0}
          botStatuses={botStatuses}
          unreadByBot={unreadByBot}
          draftBots={editableWorkspace ? draftBots : {}}
          unreadTotalsByWorkspace={unreadTotalsByWorkspace}
          onSelectBot={handleSelectBot}
          onSelectWorkspace={handleSelectWorkspace}
        />
        <section className="ne-workbench__center" aria-label="对话">
          <header className="ne-workbench__ws-header">
            <div className="ne-workbench__ws-heading">
              <h1
                ref={headingRef}
                tabIndex={-1}
                className="ne-page-head__title ne-workbench__ws-title"
                data-testid="workbench-title"
                title={recordTitle ?? undefined}
              >
                {recordTitle ?? '办案工作页'}
              </h1>
              {detail ? (
                <div className="ne-workbench__ws-meta">
                  <span className="ne-workbench__ws-no">{detail.record.recordNo}</span>
                  <StatusTag tone={statusTone(detail.record.status)}>
                    {workbenchStatusLabel(detail.record.status)}
                  </StatusTag>
                </div>
              ) : null}
              {detail && detail.record.recordType === 'case' ? (
                <a
                  className="ne-workbench__source-link"
                  href={workbenchCluePath(detail.sourceClue.id)}
                  onClick={(event) => handleSourceClueClick(event, detail.sourceClue.id)}
                >
                  来源线索 {detail.sourceClue.clueNo}
                </a>
              ) : null}
            </div>
            <div className="ne-workbench__ws-actions">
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
              <Button
                ref={toggleRef}
                data-testid="workbench-deliverables-toggle"
                htmlType="button"
                autoInsertSpace={false}
                aria-expanded={panelState.isOpen}
                aria-controls={deliverablesPanelId}
                disabled={detail === null}
                onClick={handleToggleDeliverables}
              >
                成果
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
        {panelState.isOpen && detail && actor !== null ? (
          <WorkspaceDeliverablesPanel
            key={`${workspaceId}:${actor.id}`}
            panelId={deliverablesPanelId}
            workspaceId={workspaceId}
            userId={actor.id}
            deliverables={effectiveDeliverables}
            selectedDeliverableId={resolvedSelectedId}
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
        ) : null}
      </div>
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
          setWorkspaceFeedback({ tone: 'error', text: WORKSPACE_STATE_CONFLICT_TEXT })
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
          setWorkspaceFeedback({ tone: 'error', text: WORKSPACE_STATE_CONFLICT_TEXT })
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
          setWorkspaceFeedback({ tone: 'error', text: WORKSPACE_STATE_CONFLICT_TEXT })
          refreshWorkspaceAfterConflict()
        }}
      />
      <UnsavedDraftsLeaveModal {...draftsGuard.modal} />
    </div>
  )
}

export default WorkbenchWorkspace
