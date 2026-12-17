// 单份成果的预览 / 编辑 / 草稿 / 保存 / 版本历史视图（#206、#207、#208 / SPEC §9）：
// - 可编辑用户默认预览，点「编辑」进入编辑：Markdown 为等宽纯文本编辑，表格为固定列字段组编辑；
// - 编辑/预览切换保留内存草稿；编辑自动暂存草稿（按用户 + 工作区 + 成果）；
// - 显式保存版本成功后更新正文、追加 vN 并清空草稿；当前正文恒等于最新已保存版本；
// - 版本列表显示版本号/说明/保存人显示名/保存时间；点击历史版本进入只读快照预览（不做 diff），
//   快照只存组件内存（不写 URL/记忆），刷新回最新正文预览；
// - 仅当前承办人可编辑状态可追加式恢复旧版本（生成新版本并标「恢复自 vN」；存在未保存草稿时先二次确认）与删除非最新历史版本（二次确认）；
// - 清理本地演示数据需二次确认并明确清除范围；
// - 仅手动新建且从未保存过版本的空白成果可整份删除（二次确认）；已有版本不提供整份删除入口；
// - 每成果最多保留 50 个版本：达上限时保存/恢复阻止并提示导出或删除旧版本；
// - 支持下载当前正文或任一历史版本（.md / .csv）；只读场景不渲染写入口但可预览与下载；
// - 只读场景不加载/不删除遗留草稿，仅展示已保存版本。
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Button } from 'antd'
import {
  DELIVERABLE_KIND_LABELS,
  DELIVERABLE_TITLE_MAX,
  DELIVERABLE_VERSION_LIMIT,
  DELIVERABLE_VERSION_LIMIT_MESSAGE,
  DELIVERABLE_VERSION_NOTE_MAX,
  WORKBENCH_ERROR_CODES,
  validateDeliverableContent,
  type Deliverable,
  type DeliverableContent,
  type DeliverableDetail,
  type DeliverableDraft,
  type DeliverableSummary,
  type DeliverableVersion,
} from '@ne/contracts'
import {
  useGetWorkbenchDeliverableQuery,
  useGetWorkbenchDeliverableVersionsQuery,
  useRestoreWorkbenchDeliverableVersionMutation,
  useSaveWorkbenchDeliverableVersionMutation,
} from '../../api.js'
import { formatLocalTime } from '../../lib/format.js'
import { useAppDispatch } from '../../store.js'
import { failureOfError, failureText, type Failure } from '../../session/failure.js'
import {
  DEMO_DATA_RESET_EVENT,
  DEMO_PERSONAL_DATA_CLEARED_EVENT,
  clearWorkbenchDeliverableDemoCache,
  type DemoPersonalDataClearedDetail,
} from '../demo-governance.js'
import {
  downloadDeliverableEditingContent,
  downloadDeliverableVersion,
} from '../deliverable-download.js'
import {
  PERMISSION_PRIORITY_MESSAGE,
  buildConflictSaveNote,
  formatExternalVersionUpdateNotice,
} from '../deliverable-conflict.js'
import { subscribeWorkbenchStorageChanges } from '../multi-tab-sync.js'
import { invalidateDeliverableAccessCaches } from '../workbench-storage-sync.js'
import { readWorkspaceData } from '../workspace-store.js'
import {
  deleteDeliverableDraft,
  readDeliverableDraftState,
  writeDeliverableDraft,
} from '../deliverable-drafts.js'
import {
  blankDeliverableContent,
  deliverableContentEquals,
  savedDeliverableContent,
} from '../deliverable-store.js'
import {
  ClearDemoCacheConfirmModal,
  DeleteDeliverableModal,
  DeleteDeliverableVersionModal,
  RenameDeliverableModal,
  RestoreVersionConfirmModal,
  VersionConflictModal,
} from './DeliverableDialogs.js'
import { MarkdownPreview } from './MarkdownPreview.js'
import {
  VerificationPointsEditor,
  VerificationPointsPreview,
} from './VerificationPointsTable.js'

export const DELIVERABLE_DRAFT_CORRUPTED_MESSAGE =
  '未保存草稿已损坏，已回退到最新已保存版本'
export const DELIVERABLE_DRAFT_SAVE_WARNING = '草稿暂存失败，刷新页面将丢失当前修改'
export const DELIVERABLE_SAVE_STORAGE_ERROR =
  '保存失败：浏览器本地存储不可用或空间不足'
export const DELIVERABLE_RESET_BLANK_LABEL = '重置为空白模板'
export const DELIVERABLE_EXPORT_EDITING_LABEL = '导出当前编辑内容'
export const DELIVERABLE_CLEAR_CACHE_LABEL = '清理本地演示成果缓存'
export const DELIVERABLE_CACHE_CLEARED_STATUS = '已清理本地演示成果缓存'

function isDemoStorageFailure(caught: unknown): boolean {
  if (typeof caught === 'string') {
    return caught.includes('DemoStorageError') || caught.includes('本地演示存储')
  }
  if (typeof caught !== 'object' || caught === null) return false
  if (caught instanceof Error && caught.name === 'DemoStorageError') return true
  const record = caught as { error?: unknown; message?: unknown }
  for (const value of [record.error, record.message]) {
    if (
      typeof value === 'string' &&
      (value.includes('DemoStorageError') || value.includes('本地演示存储'))
    ) {
      return true
    }
  }
  return false
}

export interface DeliverableViewProps {
  readonly workspaceId: string
  readonly userId: string
  readonly deliverableId: string
  readonly editable: boolean
  readonly initialEdit: boolean
  /** 右栏内嵌态/抽屉始终使用逐行卡片或字段组展示核查要点表。 */
  readonly forceTableCards?: boolean
  /** Bot 联动产生的新版本 id：触发详情/版本刷新；存在草稿时保留草稿与编辑基准（#209）。 */
  readonly botLinkageVersionId?: string | null
  readonly onDraftPresenceChange: (deliverableId: string, hasDraft: boolean) => void
  readonly onSummaryUpdated: (summary: DeliverableSummary) => void
  readonly onDeliverableDeleted?: (deliverableId: string) => void
  /** 权限优先拒绝写入时通知工作区呈现提示并切换无权/只读视图（#215）。 */
  readonly onPermissionRejected?: (message: string) => void
}

function summaryFromDetail(detail: DeliverableDetail): DeliverableSummary {
  return {
    id: detail.id,
    workspaceId: detail.workspaceId,
    title: detail.title,
    kind: detail.kind,
    origin: detail.origin,
    latestVersionId: detail.latestVersionId,
    latestVersionNumber: detail.latestVersionNumber,
    createdAt: detail.createdAt,
    updatedAt: detail.updatedAt,
    revision: detail.revision,
    corrupted: detail.corrupted,
  }
}

function isVersionTargetMissingFailure(failure: Failure): boolean {
  return failure.status === 404 && (failure.message?.includes('目标版本') ?? false)
}

/** 权限优先判定：403 只读，或 404 无权/不存在（排除单版本目标缺失）。 */
function isPermissionPriorityFailure(failure: Failure): boolean {
  if (failure.status === 403) return true
  if (failure.status !== 404) return false
  if (failure.code !== WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN) return false
  return !isVersionTargetMissingFailure(failure)
}

export function DeliverableView({
  workspaceId,
  userId,
  deliverableId,
  editable,
  initialEdit,
  forceTableCards = false,
  botLinkageVersionId = null,
  onDraftPresenceChange,
  onSummaryUpdated,
  onDeliverableDeleted,
  onPermissionRejected,
}: DeliverableViewProps) {
  const dispatch = useAppDispatch()
  const editorId = useId()
  const noteId = useId()
  const saveReasonId = useId()
  const limitReasonId = useId()
  const detailQuery = useGetWorkbenchDeliverableQuery(deliverableId, {
    refetchOnMountOrArgChange: true,
  })
  const versionsQuery = useGetWorkbenchDeliverableVersionsQuery(deliverableId, {
    refetchOnMountOrArgChange: true,
  })
  const [saveVersion, { isLoading: saving }] = useSaveWorkbenchDeliverableVersionMutation()
  const [restoreVersion, restoreState] = useRestoreWorkbenchDeliverableVersionMutation()
  const [detailState, setDetailState] = useState<DeliverableDetail | null>(null)
  const [working, setWorking] = useState<DeliverableContent | null>(null)
  const [editBaseVersionId, setEditBaseVersionId] = useState<string | null>(null)
  const [editBaseVersionNumber, setEditBaseVersionNumber] = useState(0)
  const [mode, setMode] = useState<'preview' | 'edit'>(initialEdit ? 'edit' : 'preview')
  const [note, setNote] = useState('')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [savedStatus, setSavedStatus] = useState<string | null>(null)
  const [renameOpen, setRenameOpen] = useState(false)
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null)
  const [restoringVersionId, setRestoringVersionId] = useState<string | null>(null)
  const [deleteVersionTarget, setDeleteVersionTarget] = useState<DeliverableVersion | null>(null)
  const [deleteDeliverableOpen, setDeleteDeliverableOpen] = useState(false)
  const [versionConflict, setVersionConflict] = useState<{
    readonly baseVersionId: string | null
    readonly baseVersionNumber: number
    readonly latestVersionId: string | null
    readonly latestVersionNumber: number
  } | null>(null)
  const [conflictError, setConflictError] = useState<string | null>(null)
  const [conflictBusy, setConflictBusy] = useState(false)
  const [externalUpdateNotice, setExternalUpdateNotice] = useState<{
    readonly latestVersionNumber: number
    readonly baseVersionNumber: number
  } | null>(null)
  const [dismissedExternalUpdateVersion, setDismissedExternalUpdateVersion] = useState<number | null>(
    null,
  )
  const [viewingLatestDraft, setViewingLatestDraft] = useState(false)
  const [externalDraftNotice, setExternalDraftNotice] = useState<{
    readonly content: DeliverableContent
    readonly baseVersionId: string | null
    readonly baseVersionNumber: number
  } | null>(null)
  const [resetEditing, setResetEditing] = useState(false)
  const [draftCorruptedNotice, setDraftCorruptedNotice] = useState(false)
  const [draftSaveFailed, setDraftSaveFailed] = useState(false)
  const [recoveryStatus, setRecoveryStatus] = useState<string | null>(null)
  const [clearCacheOpen, setClearCacheOpen] = useState(false)
  const [restoreConfirm, setRestoreConfirm] = useState<DeliverableVersion | null>(null)
  const initializedRef = useRef(false)
  const acceptResetDataRef = useRef(false)
  const draftActiveRef = useRef(false)
  const lastLatestVersionIdRef = useRef<string | null | undefined>(undefined)
  const refetchDetailRef = useRef(detailQuery.refetch)
  refetchDetailRef.current = detailQuery.refetch
  const refetchVersionsRef = useRef(versionsQuery.refetch)
  refetchVersionsRef.current = versionsQuery.refetch
  const renameTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const deleteVersionTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const deleteDeliverableTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const clearCacheTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const restoreTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const onDraftPresenceChangeRef = useRef(onDraftPresenceChange)
  onDraftPresenceChangeRef.current = onDraftPresenceChange
  const detailStateRef = useRef<DeliverableDetail | null>(detailState)
  detailStateRef.current = detailState
  const editableRef = useRef(editable)
  editableRef.current = editable
  const workingRef = useRef<DeliverableContent | null>(working)
  workingRef.current = working
  const modeRef = useRef<'preview' | 'edit'>(mode)
  modeRef.current = mode
  const editBaseVersionIdRef = useRef<string | null>(editBaseVersionId)
  editBaseVersionIdRef.current = editBaseVersionId
  const editBaseVersionNumberRef = useRef(editBaseVersionNumber)
  editBaseVersionNumberRef.current = editBaseVersionNumber

  const queryDetail =
    detailQuery.data !== undefined && detailQuery.data.id === deliverableId
      ? detailQuery.data
      : null

  // 查询数据到达/刷新：保留本地更新的更高 revision，避免乐观更新被过期响应覆盖；
  // 产品重置演示数据后 revision 会回到种子值，通过 acceptResetDataRef 接受重置后的数据。
  useEffect(() => {
    if (!queryDetail) return
    if (acceptResetDataRef.current) {
      acceptResetDataRef.current = false
      setDetailState(queryDetail)
      return
    }
    setDetailState((previous) => {
      if (previous === null || previous.id !== queryDetail.id) return queryDetail
      if (queryDetail.revision >= previous.revision) return queryDetail
      return previous
    })
  }, [queryDetail])

  // 首次拿到详情时初始化工作正文（可编辑用户恢复草稿；只读用户只用最新已保存版本）。
  // editBase 记录草稿所基于的版本：Bot 联动更新已保存正文后仍以原基准保存，触发冲突规则。
  useEffect(() => {
    if (!detailState || initializedRef.current) return
    initializedRef.current = true
    const saved = savedDeliverableContent(detailState)
    setEditBaseVersionId(detailState.latestVersionId)
    setEditBaseVersionNumber(detailState.latestVersionNumber)
    lastLatestVersionIdRef.current = detailState.latestVersionId
    draftActiveRef.current = false
    if (detailState.corrupted) {
      setWorking(saved)
      return
    }
    if (!editable) {
      setWorking(saved)
      return
    }
    const draftState = readDeliverableDraftState(userId, workspaceId, deliverableId)
    if (draftState.status === 'corrupted') {
      try {
        deleteDeliverableDraft(userId, workspaceId, deliverableId)
      } catch {
        // 丢弃损坏草稿失败不阻断回退到最新已保存版本
      }
      draftActiveRef.current = false
      setDraftCorruptedNotice(true)
      onDraftPresenceChange(deliverableId, false)
      setWorking(saved)
      return
    }
    const draft: DeliverableDraft | null = draftState.status === 'ok' ? draftState.draft : null
    if (
      draft !== null &&
      draft.content.kind === detailState.kind &&
      !deliverableContentEquals(draft.content, saved)
    ) {
      setWorking(draft.content)
      setEditBaseVersionId(draft.baseVersionId)
      setEditBaseVersionNumber(draft.baseVersionNumber)
      draftActiveRef.current = true
      onDraftPresenceChange(deliverableId, true)
      return
    }
    if (draft !== null) {
      try {
        deleteDeliverableDraft(userId, workspaceId, deliverableId)
      } catch {
        // 草稿损坏/残留清理失败不影响展示已保存版本
      }
    }
    setWorking(saved)
    onDraftPresenceChange(deliverableId, false)
  }, [
    detailState,
    editable,
    userId,
    workspaceId,
    deliverableId,
    onDraftPresenceChange,
  ])

  // 已保存正文被 Bot/其他来源更新到新版本时：
  // - 有未保存草稿 → 保留草稿内容与编辑基准，不覆盖草稿；
  // - 无草稿/只读 → 跟随最新已保存版本刷新工作正文与编辑基准。
  useEffect(() => {
    if (detailState === null) return
    const latest = detailState.latestVersionId
    if (lastLatestVersionIdRef.current === undefined) {
      lastLatestVersionIdRef.current = latest
      return
    }
    if (lastLatestVersionIdRef.current === latest) return
    lastLatestVersionIdRef.current = latest
    if (editable && draftActiveRef.current) return
    setWorking(savedDeliverableContent(detailState))
    setEditBaseVersionId(detailState.latestVersionId)
    setEditBaseVersionNumber(detailState.latestVersionNumber)
  }, [detailState, editable])

  // 只读/失权切换（#215）：关闭编辑相关临时态、不加载遗留草稿，也不删除本地草稿。
  useEffect(() => {
    if (editable || detailState === null) return
    setMode('preview')
    setResetEditing(false)
    setVersionConflict(null)
    setConflictError(null)
    setConflictBusy(false)
    setExternalUpdateNotice(null)
    setDismissedExternalUpdateVersion(null)
    setViewingLatestDraft(false)
    setExternalDraftNotice(null)
    setDeleteVersionTarget(null)
    setDeleteDeliverableOpen(false)
    setRenameOpen(false)
    setClearCacheOpen(false)
    setRestoreConfirm(null)
    draftActiveRef.current = false
    lastLatestVersionIdRef.current = detailState.latestVersionId
    setEditBaseVersionId(detailState.latestVersionId)
    setEditBaseVersionNumber(detailState.latestVersionNumber)
    setWorking(savedDeliverableContent(detailState))
    onDraftPresenceChangeRef.current(deliverableId, false)
  }, [editable, detailState, deliverableId])

  // 多标签同步（#215）：监听工作区/个人草稿键变化，提示其他标签新版本或刷新/提示他页草稿。
  useEffect(() => {
    return subscribeWorkbenchStorageChanges((change) => {
      const currentDetail = detailStateRef.current
      const descriptor = change.descriptor
      if (descriptor.kind === 'workspace' && descriptor.workspaceId === workspaceId) {
        if (!editableRef.current || currentDetail === null) return
        let read
        try {
          read = readWorkspaceData(workspaceId)
        } catch {
          return
        }
        if (read.status !== 'ok' || read.data === null) return
        const next = read.data.deliverables.find((item) => item.id === deliverableId)
        if (!next || next.latestVersionId === currentDetail.latestVersionId) return
        if (
          next.latestVersionNumber > editBaseVersionNumberRef.current &&
          (modeRef.current === 'edit' || draftActiveRef.current)
        ) {
          setExternalUpdateNotice({
            latestVersionNumber: next.latestVersionNumber,
            baseVersionNumber: editBaseVersionNumberRef.current,
          })
        }
        return
      }
      if (descriptor.kind === 'user-drafts' && descriptor.userId === userId) {
        if (!editableRef.current || currentDetail === null) return
        let stored: DeliverableDraft | null
        try {
          const draftState = readDeliverableDraftState(userId, workspaceId, deliverableId)
          if (draftState.status === 'corrupted') {
            try {
              deleteDeliverableDraft(userId, workspaceId, deliverableId)
            } catch {
              // 丢弃损坏草稿失败不阻断回退到最新已保存版本
            }
            draftActiveRef.current = false
            setDraftCorruptedNotice(true)
            onDraftPresenceChangeRef.current(deliverableId, false)
            setWorking(savedDeliverableContent(currentDetail))
            setEditBaseVersionId(currentDetail.latestVersionId)
            setEditBaseVersionNumber(currentDetail.latestVersionNumber)
            return
          }
          stored = draftState.status === 'ok' ? draftState.draft : null
        } catch {
          stored = null
        }
        const workingNow = workingRef.current
        if (stored !== null && stored.content.kind === currentDetail.kind) {
          if (workingNow !== null && deliverableContentEquals(workingNow, stored.content)) {
            const saved = savedDeliverableContent(currentDetail)
            if (!deliverableContentEquals(stored.content, saved) && !draftActiveRef.current) {
              draftActiveRef.current = true
              onDraftPresenceChangeRef.current(deliverableId, true)
            }
            return
          }
          if (draftActiveRef.current) {
            setExternalDraftNotice({
              content: stored.content,
              baseVersionId: stored.baseVersionId,
              baseVersionNumber: stored.baseVersionNumber,
            })
            return
          }
          setWorking(stored.content)
          setEditBaseVersionId(stored.baseVersionId)
          setEditBaseVersionNumber(stored.baseVersionNumber)
          draftActiveRef.current = true
          setSavedStatus(null)
          onDraftPresenceChangeRef.current(deliverableId, true)
          return
        }
        if (stored === null) {
          const saved = savedDeliverableContent(currentDetail)
          if (draftActiveRef.current) {
            if (workingNow !== null && deliverableContentEquals(workingNow, saved)) {
              draftActiveRef.current = false
              onDraftPresenceChangeRef.current(deliverableId, false)
            }
            return
          }
          if (workingNow !== null && !deliverableContentEquals(workingNow, saved)) {
            setWorking(saved)
          }
          onDraftPresenceChangeRef.current(deliverableId, false)
        }
      }
    })
  }, [workspaceId, deliverableId, userId])

  // Bot 联动追加版本后刷新详情与版本列表（查询结果由 queryDetail 效应合并）。
  useEffect(() => {
    if (botLinkageVersionId === null) return
    void refetchDetailRef.current()
    void refetchVersionsRef.current()
  }, [botLinkageVersionId])

  const versions = useMemo(() => {
    const raw = versionsQuery.data
    if (raw === undefined) return [] as DeliverableVersion[]
    return raw.filter((version) => version.deliverableId === deliverableId)
  }, [versionsQuery.data, deliverableId])

  const orderedVersions = useMemo(
    () => [...versions].sort((a, b) => b.versionNumber - a.versionNumber),
    [versions],
  )

  // 切换成果时清除仅属组件内存的快照预览/弹窗/错误状态。
  useEffect(() => {
    setPreviewVersionId(null)
    setActionError(null)
    setRestoringVersionId(null)
    setDeleteVersionTarget(null)
    setDeleteDeliverableOpen(false)
    setVersionConflict(null)
    setConflictError(null)
    setConflictBusy(false)
    setExternalUpdateNotice(null)
    setDismissedExternalUpdateVersion(null)
    setViewingLatestDraft(false)
    setExternalDraftNotice(null)
    setResetEditing(false)
    setDraftCorruptedNotice(false)
    setDraftSaveFailed(false)
    setRecoveryStatus(null)
    setClearCacheOpen(false)
    setRestoreConfirm(null)
  }, [deliverableId])

  const previewVersion =
    previewVersionId === null
      ? null
      : (versions.find(
          (version) => version.id === previewVersionId && version.corrupted !== true,
        ) ?? null)
  const snapshotVersion =
    detailState !== null &&
    previewVersion !== null &&
    previewVersion.id !== detailState.latestVersionId
      ? previewVersion
      : null

  // 目标版本被删除或变为最新版本时退出快照预览并回到最新正文。
  useEffect(() => {
    if (previewVersionId === null) return
    if (!versionsQuery.isSuccess) return
    const available = versions.some(
      (version) =>
        version.corrupted !== true &&
        version.id === previewVersionId &&
        (detailState === null || version.id !== detailState.latestVersionId),
    )
    if (!available) setPreviewVersionId(null)
  }, [previewVersionId, versions, versionsQuery.isSuccess, detailState])

  const savedContent = detailState ? savedDeliverableContent(detailState) : null
  const hasUnsavedDiff =
    editable &&
    detailState !== null &&
    working !== null &&
    savedContent !== null &&
    !deliverableContentEquals(working, savedContent)
  const showUnsaved =
    editable &&
    detailState !== null &&
    (hasUnsavedDiff || detailState.latestVersionNumber === 0)

  const limitReached =
    detailState !== null &&
    (detailState.versionCount >= DELIVERABLE_VERSION_LIMIT ||
      versions.length >= DELIVERABLE_VERSION_LIMIT)
  const conflictLatestVersionNumber =
    versionConflict === null
      ? 0
      : Math.max(versionConflict.latestVersionNumber, detailState?.latestVersionNumber ?? 0)
  const showExternalUpdateNotice =
    editable &&
    !viewingLatestDraft &&
    externalUpdateNotice !== null &&
    dismissedExternalUpdateVersion !== externalUpdateNotice.latestVersionNumber &&
    (mode === 'edit' || hasUnsavedDiff || draftActiveRef.current)

  let saveDisabledReason: string | null = null
  if (detailState === null || working === null) {
    saveDisabledReason = null
  } else if (
    detailState.title.trim().length < 1 ||
    detailState.title.trim().length > DELIVERABLE_TITLE_MAX
  ) {
    saveDisabledReason = `标题去首尾空白后需为 1–${DELIVERABLE_TITLE_MAX} 字`
  } else {
    const contentIssue = validateDeliverableContent(working)
    const unchanged = savedContent !== null && deliverableContentEquals(working, savedContent)
    if (contentIssue !== null) {
      saveDisabledReason = contentIssue
    } else if (note.length > DELIVERABLE_VERSION_NOTE_MAX) {
      saveDisabledReason = `版本说明不能超过 ${DELIVERABLE_VERSION_NOTE_MAX} 字`
    } else if (limitReached) {
      saveDisabledReason = DELIVERABLE_VERSION_LIMIT_MESSAGE
    } else if (unchanged) {
      saveDisabledReason = '内容与最新版本一致，无需保存'
    }
  }

  const refreshAfterAction = (): void => {
    void detailQuery
      .refetch()
      .then((result) => {
        const data = result.data
        if (data !== undefined && data.id === deliverableId) {
          setDetailState((previous) =>
            previous === null || data.revision >= previous.revision ? data : previous,
          )
          onSummaryUpdated(summaryFromDetail(data))
        }
      })
      .catch(() => undefined)
    void versionsQuery.refetch()
  }

  const clearMultiTabState = (): void => {
    setVersionConflict(null)
    setConflictError(null)
    setConflictBusy(false)
    setExternalUpdateNotice(null)
    setDismissedExternalUpdateVersion(null)
    setViewingLatestDraft(false)
    setExternalDraftNotice(null)
  }

  // 产品「清除我的草稿与界面偏好」/「重置演示数据」派发同页事件：复位已挂载视图的
  // 内存草稿与临时状态，避免继续编辑/重渲染把已清空草稿写回；重置后重新拉取种子数据。
  useEffect(() => {
    const resetDraftMemory = (): void => {
      clearMultiTabState()
      draftActiveRef.current = false
      setDraftCorruptedNotice(false)
      setDraftSaveFailed(false)
      setNote('')
      setSaveError(null)
      setActionError(null)
      setSavedStatus(null)
      setPreviewVersionId(null)
      setResetEditing(false)
      const current = detailStateRef.current
      if (!editableRef.current || current === null) {
        onDraftPresenceChangeRef.current(deliverableId, false)
        return
      }
      lastLatestVersionIdRef.current = current.latestVersionId
      setEditBaseVersionId(current.latestVersionId)
      setEditBaseVersionNumber(current.latestVersionNumber)
      setWorking(savedDeliverableContent(current))
      onDraftPresenceChangeRef.current(deliverableId, false)
    }
    const resetForDemoData = (): void => {
      clearMultiTabState()
      resetDraftMemory()
      acceptResetDataRef.current = true
      initializedRef.current = false
      lastLatestVersionIdRef.current = undefined
      setDetailState(null)
      setWorking(null)
      setEditBaseVersionId(null)
      setEditBaseVersionNumber(0)
      setMode('preview')
      setRenameOpen(false)
      setRestoringVersionId(null)
      setDeleteVersionTarget(null)
      setDeleteDeliverableOpen(false)
      setClearCacheOpen(false)
      setRestoreConfirm(null)
      setRecoveryStatus(null)
      void refetchDetailRef.current()
      void refetchVersionsRef.current()
    }
    const handlePersonalCleared = (event: Event): void => {
      const cleared = (event as CustomEvent<DemoPersonalDataClearedDetail | undefined>).detail
      if (cleared?.userId !== userId) return
      resetDraftMemory()
    }
    const handleReset = (): void => {
      resetForDemoData()
    }
    window.addEventListener(DEMO_PERSONAL_DATA_CLEARED_EVENT, handlePersonalCleared)
    window.addEventListener(DEMO_DATA_RESET_EVENT, handleReset)
    return () => {
      window.removeEventListener(DEMO_PERSONAL_DATA_CLEARED_EVENT, handlePersonalCleared)
      window.removeEventListener(DEMO_DATA_RESET_EVENT, handleReset)
    }
  }, [userId, workspaceId, deliverableId])

  const handlePermissionPriority = (failure: Failure, context: 'save' | 'action'): void => {
    void failure
    const message = PERMISSION_PRIORITY_MESSAGE
    clearMultiTabState()
    setDeleteVersionTarget(null)
    setDeleteDeliverableOpen(false)
    setRenameOpen(false)
    setClearCacheOpen(false)
    setRestoreConfirm(null)
    if (context === 'save') setSaveError(message)
    else setActionError(message)
    onPermissionRejected?.(message)
    invalidateDeliverableAccessCaches(dispatch, workspaceId)
    void detailQuery.refetch()
    void versionsQuery.refetch()
  }

  const completeVersionSave = (
    version: DeliverableVersion,
    baseDetail: DeliverableDetail,
    statusText: string,
  ): void => {
    try {
      deleteDeliverableDraft(userId, workspaceId, deliverableId)
    } catch {
      // 保存已成功；草稿清理失败不阻断已保存版本展示
    }
    onDraftPresenceChange(deliverableId, false)
    draftActiveRef.current = false
    const nextDetail: DeliverableDetail = {
      ...baseDetail,
      latestVersionId: version.id,
      latestVersionNumber: version.versionNumber,
      latestVersion: version,
      versionCount: baseDetail.versionCount + 1,
      revision: baseDetail.revision + 1,
      updatedAt: version.createdAt,
      corrupted: false,
    }
    setDetailState(nextDetail)
    setEditBaseVersionId(version.id)
    setEditBaseVersionNumber(version.versionNumber)
    lastLatestVersionIdRef.current = version.id
    setWorking(version.content)
    setNote('')
    setPreviewVersionId(null)
    setResetEditing(false)
    clearMultiTabState()
    setSaveError(null)
    setSavedStatus(statusText)
    onSummaryUpdated(summaryFromDetail(nextDetail))
    void versionsQuery.refetch()
  }

  const handleContentChange = (next: DeliverableContent): void => {
    setWorking(next)
    setSavedStatus(null)
    setExternalDraftNotice(null)
    setDraftCorruptedNotice(false)
    if (!editable || detailState === null) return
    const saved = savedDeliverableContent(detailState)
    if (deliverableContentEquals(next, saved)) {
      draftActiveRef.current = false
      setDraftSaveFailed(false)
      try {
        deleteDeliverableDraft(userId, workspaceId, deliverableId)
      } catch {
        // ignore storage cleanup failure
      }
      onDraftPresenceChange(deliverableId, false)
      return
    }
    const draft: DeliverableDraft = {
      workspaceId,
      deliverableId,
      baseVersionId: editBaseVersionId,
      baseVersionNumber: editBaseVersionNumber,
      content: next,
      updatedAt: new Date().toISOString(),
    }
    draftActiveRef.current = true
    try {
      writeDeliverableDraft(userId, draft)
      setDraftSaveFailed(false)
    } catch {
      // 存储失败保留内存编辑，编辑区顶部常驻警示；不影响继续输入。
      setDraftSaveFailed(true)
    }
    onDraftPresenceChange(deliverableId, true)
  }

  const handleResetToBlank = (): void => {
    if (!editable || detailState === null) return
    setWorking(blankDeliverableContent(detailState.kind))
    setEditBaseVersionId(detailState.latestVersionId)
    setEditBaseVersionNumber(detailState.latestVersionNumber)
    draftActiveRef.current = false
    setResetEditing(true)
    setMode('edit')
    setSaveError(null)
    setActionError(null)
    setSavedStatus(null)
    setPreviewVersionId(null)
    setDraftSaveFailed(false)
    setDraftCorruptedNotice(false)
    setRecoveryStatus(null)
  }

  const handleExportEditing = (): void => {
    if (detailState === null || working === null) return
    downloadDeliverableEditingContent({
      title: detailState.title,
      content: working,
      createdAt: new Date().toISOString(),
    })
  }

  const handleClearDemoCache = (): void => {
    try {
      clearWorkbenchDeliverableDemoCache()
      setDraftSaveFailed(false)
      setSaveError((previous) =>
        previous === DELIVERABLE_SAVE_STORAGE_ERROR ? null : previous,
      )
      setRecoveryStatus(DELIVERABLE_CACHE_CLEARED_STATUS)
    } catch {
      setRecoveryStatus('清理本地演示成果缓存失败')
    }
  }

  const handleClearCacheAfterClose = (): void => {
    const trigger = clearCacheTriggerRef.current
    if (trigger !== null && trigger.isConnected) trigger.focus()
  }

  const handleSave = async (): Promise<void> => {
    if (detailState === null || working === null) return
    if (saveDisabledReason !== null || saving) return
    setSaveError(null)
    setActionError(null)
    setSavedStatus(null)
    try {
      const version = await saveVersion({
        deliverableId,
        body: {
          baseVersionId: editBaseVersionId,
          content: working,
          ...(note.trim().length > 0 ? { note: note.trim() } : {}),
          expectedRevision: detailState.revision,
        },
      }).unwrap()
      completeVersionSave(version, detailState, `已保存为 v${version.versionNumber}`)
    } catch (caught) {
      if (isDemoStorageFailure(caught)) {
        setSaveError(DELIVERABLE_SAVE_STORAGE_ERROR)
        return
      }
      const failure = failureOfError(caught)
      if (isPermissionPriorityFailure(failure)) {
        handlePermissionPriority(failure, 'save')
        return
      }
      setSaveError(failure.message ?? failureText(failure))
      // 基准版本落后：刷新最新版本信息并弹冲突三选一，但保留草稿与编辑基准。
      if (failure.status === 409 && failure.code === WORKBENCH_ERROR_CODES.VERSION_CONFLICT) {
        setVersionConflict({
          baseVersionId: editBaseVersionIdRef.current,
          baseVersionNumber: editBaseVersionNumberRef.current,
          latestVersionId: failure.latestVersionId ?? detailState.latestVersionId,
          latestVersionNumber: failure.latestVersionNumber ?? detailState.latestVersionNumber,
        })
        setConflictError(null)
        setConflictBusy(false)
      }
      if (failure.status === 409) {
        void detailQuery.refetch()
        void versionsQuery.refetch()
      }
    }
  }

  const handleConflictCancel = (): void => {
    if (conflictBusy) return
    setVersionConflict(null)
    setConflictError(null)
    setSaveError(null)
  }

  const handleConflictKeepMine = async (): Promise<void> => {
    if (!editable || detailState === null || working === null || versionConflict === null) return
    if (conflictBusy || limitReached) return
    setConflictBusy(true)
    setConflictError(null)
    setSaveError(null)
    try {
      // 写入前重读本地最新状态（最新版本、版本数与 revision）。
      const [detailResult, versionsResult] = await Promise.all([
        detailQuery.refetch(),
        versionsQuery.refetch(),
      ])
      if (detailResult.isError) {
        const failure = failureOfError(detailResult.error)
        if (isPermissionPriorityFailure(failure)) {
          handlePermissionPriority(failure, 'save')
          return
        }
        setConflictError(failure.message ?? failureText(failure))
        return
      }
      if (versionsResult.isError) {
        const failure = failureOfError(versionsResult.error)
        if (isPermissionPriorityFailure(failure)) {
          handlePermissionPriority(failure, 'save')
          return
        }
        setConflictError(failure.message ?? failureText(failure))
        return
      }
      const latestDetail =
        detailResult.data !== undefined && detailResult.data.id === deliverableId
          ? detailResult.data
          : detailStateRef.current
      if (latestDetail === null) return
      const latestVersions =
        versionsResult.data?.filter((item) => item.deliverableId === deliverableId) ?? versions
      if (
        latestDetail.versionCount >= DELIVERABLE_VERSION_LIMIT ||
        latestVersions.length >= DELIVERABLE_VERSION_LIMIT
      ) {
        setConflictError(DELIVERABLE_VERSION_LIMIT_MESSAGE)
        void detailQuery.refetch()
        void versionsQuery.refetch()
        return
      }
      const noteText = buildConflictSaveNote(note, versionConflict.baseVersionNumber)
      const version = await saveVersion({
        deliverableId,
        body: {
          baseVersionId: latestDetail.latestVersionId,
          content: working,
          note: noteText,
          expectedRevision: latestDetail.revision,
        },
      }).unwrap()
      completeVersionSave(
        version,
        latestDetail,
        `已保存为 v${version.versionNumber}（冲突另存）`,
      )
    } catch (caught) {
      const failure = failureOfError(caught)
      if (isPermissionPriorityFailure(failure)) {
        handlePermissionPriority(failure, 'save')
        return
      }
      if (failure.status === 409 && failure.code === WORKBENCH_ERROR_CODES.VERSION_CONFLICT) {
        setVersionConflict((previous) =>
          previous === null
            ? previous
            : {
                ...previous,
                latestVersionId: failure.latestVersionId ?? previous.latestVersionId,
                latestVersionNumber:
                  failure.latestVersionNumber ?? previous.latestVersionNumber,
              },
        )
        setConflictError(failure.message ?? '成果已被更新，请基于最新版本处理')
        setSaveError(failure.message ?? failureText(failure))
        void detailQuery.refetch()
        void versionsQuery.refetch()
        return
      }
      if (
        failure.status === 409 &&
        failure.code === WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED
      ) {
        setConflictError(failure.message ?? DELIVERABLE_VERSION_LIMIT_MESSAGE)
        setSaveError(failure.message ?? DELIVERABLE_VERSION_LIMIT_MESSAGE)
        void detailQuery.refetch()
        void versionsQuery.refetch()
        return
      }
      setConflictError(failure.message ?? failureText(failure))
      if (failure.status === 409) {
        void detailQuery.refetch()
        void versionsQuery.refetch()
      }
    } finally {
      setConflictBusy(false)
    }
  }

  const handleConflictDiscard = async (): Promise<void> => {
    if (!editable || detailState === null || versionConflict === null || conflictBusy) return
    setConflictBusy(true)
    setConflictError(null)
    try {
      const detailResult = await detailQuery.refetch()
      if (detailResult.isError) {
        const failure = failureOfError(detailResult.error)
        if (isPermissionPriorityFailure(failure)) {
          handlePermissionPriority(failure, 'save')
          return
        }
        setConflictError(failure.message ?? failureText(failure))
        return
      }
      const latestDetail =
        detailResult.data !== undefined && detailResult.data.id === deliverableId
          ? detailResult.data
          : detailStateRef.current
      if (latestDetail === null) return
      try {
        deleteDeliverableDraft(userId, workspaceId, deliverableId)
      } catch {
        // 放弃草稿时清理失败不阻断加载最新版本
      }
      onDraftPresenceChange(deliverableId, false)
      draftActiveRef.current = false
      setDetailState((previous) =>
        previous === null || latestDetail.revision >= previous.revision ? latestDetail : previous,
      )
      setEditBaseVersionId(latestDetail.latestVersionId)
      setEditBaseVersionNumber(latestDetail.latestVersionNumber)
      lastLatestVersionIdRef.current = latestDetail.latestVersionId
      setWorking(savedDeliverableContent(latestDetail))
      setNote('')
      setPreviewVersionId(null)
      setMode('preview')
      clearMultiTabState()
      setSaveError(null)
      setSavedStatus(
        `已加载最新版本 ${latestDetail.latestVersionNumber > 0 ? `v${latestDetail.latestVersionNumber}` : '0 版'}`,
      )
      onSummaryUpdated(summaryFromDetail(latestDetail))
      void versionsQuery.refetch()
    } finally {
      setConflictBusy(false)
    }
  }

  const handleLoadExternalDraft = (): void => {
    if (externalDraftNotice === null || detailState === null) return
    setWorking(externalDraftNotice.content)
    setEditBaseVersionId(externalDraftNotice.baseVersionId)
    setEditBaseVersionNumber(externalDraftNotice.baseVersionNumber)
    draftActiveRef.current = true
    setExternalDraftNotice(null)
    setSavedStatus(null)
    setMode('edit')
    onDraftPresenceChange(deliverableId, true)
  }

  const handleExportDraft = (): void => {
    if (detailState === null || working === null) return
    downloadDeliverableVersion({
      title: detailState.title,
      versionNumber: editBaseVersionNumber,
      createdAt: new Date().toISOString(),
      content: working,
    })
  }

  const handleRestoreRequest = (
    version: DeliverableVersion,
    trigger: HTMLElement,
  ): void => {
    if (!editable || detailState === null) return
    if (limitReached || restoreState.isLoading || restoringVersionId !== null) return
    setActionError(null)
    setSavedStatus(null)
    restoreTriggerRef.current = trigger as HTMLButtonElement | HTMLAnchorElement
    if (hasUnsavedDiff || draftActiveRef.current) {
      setRestoreConfirm(version)
      return
    }
    void handleRestore(version)
  }

  const handleRestoreAfterClose = (): void => {
    const trigger = restoreTriggerRef.current
    if (trigger !== null && trigger.isConnected) trigger.focus()
  }

  const handleRestore = async (version: DeliverableVersion): Promise<void> => {
    if (!editable || detailState === null) return
    if (limitReached || restoreState.isLoading || restoringVersionId !== null) return
    setRestoreConfirm(null)
    setActionError(null)
    setSavedStatus(null)
    setRestoringVersionId(version.id)
    try {
      const restored = await restoreVersion({
        deliverableId,
        versionId: version.id,
        body: { expectedRevision: detailState.revision },
      }).unwrap()
      try {
        deleteDeliverableDraft(userId, workspaceId, deliverableId)
      } catch {
        // 恢复已成功；草稿清理失败不阻断已保存版本展示
      }
      onDraftPresenceChange(deliverableId, false)
      draftActiveRef.current = false
      const nextDetail: DeliverableDetail = {
        ...detailState,
        latestVersionId: restored.id,
        latestVersionNumber: restored.versionNumber,
        latestVersion: restored,
        versionCount: detailState.versionCount + 1,
        revision: detailState.revision + 1,
        updatedAt: restored.createdAt,
      }
      setDetailState(nextDetail)
      setEditBaseVersionId(restored.id)
      setEditBaseVersionNumber(restored.versionNumber)
      lastLatestVersionIdRef.current = restored.id
      setWorking(restored.content)
      setNote('')
      setPreviewVersionId(null)
      setDeleteVersionTarget(null)
      setMode('preview')
      clearMultiTabState()
      setSavedStatus(`已恢复为 v${restored.versionNumber}`)
      onSummaryUpdated(summaryFromDetail(nextDetail))
      void versionsQuery.refetch()
    } catch (caught) {
      const failure = failureOfError(caught)
      if (isPermissionPriorityFailure(failure)) {
        handlePermissionPriority(failure, 'action')
        return
      }
      setActionError(failure.message ?? failureText(failure))
      if (failure.status === 409 || failure.status === 404 || failure.status === 403) {
        refreshAfterAction()
      }
    } finally {
      setRestoringVersionId(null)
    }
  }

  const handleVersionDeleted = (versionId: string): void => {
    if (previewVersionId === versionId) setPreviewVersionId(null)
    setDeleteVersionTarget(null)
    setActionError(null)
    setSavedStatus('已删除历史版本')
    if (detailState !== null) {
      const nextDetail: DeliverableDetail = {
        ...detailState,
        versionCount: Math.max(0, detailState.versionCount - 1),
        revision: detailState.revision + 1,
      }
      setDetailState(nextDetail)
      onSummaryUpdated(summaryFromDetail(nextDetail))
    }
    refreshAfterAction()
  }

  const handleDeliverableDeleted = (): void => {
    setDeleteDeliverableOpen(false)
    setDeleteVersionTarget(null)
    clearMultiTabState()
    try {
      deleteDeliverableDraft(userId, workspaceId, deliverableId)
    } catch {
      // 成果已删除；草稿清理失败不阻断
    }
    onDraftPresenceChange(deliverableId, false)
    onDeliverableDeleted?.(deliverableId)
  }

  const handleDownload = (version: DeliverableVersion): void => {
    if (detailState === null || version.corrupted === true) return
    downloadDeliverableVersion({
      title: detailState.title,
      versionNumber: version.versionNumber,
      createdAt: version.createdAt,
      content: version.content,
    })
  }

  const handleRenamed = (updated: Deliverable): void => {
    setRenameOpen(false)
    if (detailState === null) return
    const nextDetail: DeliverableDetail = {
      ...detailState,
      ...updated,
      latestVersion: detailState.latestVersion,
      versionCount: detailState.versionCount,
      corrupted: detailState.corrupted,
    }
    setDetailState(nextDetail)
    onSummaryUpdated(summaryFromDetail(nextDetail))
  }

  const handleRenameAfterClose = (): void => {
    const trigger = renameTriggerRef.current
    if (trigger !== null && trigger.isConnected) trigger.focus()
  }

  const handleDeleteVersionAfterClose = (): void => {
    const trigger = deleteVersionTriggerRef.current
    if (trigger !== null && trigger.isConnected) trigger.focus()
  }

  const handleDeleteDeliverableAfterClose = (): void => {
    const trigger = deleteDeliverableTriggerRef.current
    if (trigger !== null && trigger.isConnected) trigger.focus()
  }

  if (detailQuery.isError && detailState === null) {
    return (
      <div className="ne-deliverable-loading" role="alert" data-testid="deliverable-error">
        成果加载失败，请刷新后重试。
      </div>
    )
  }

  if (detailState === null || working === null) {
    return (
      <p
        className="ne-workbench__placeholder"
        role="status"
        data-testid="deliverable-loading"
      >
        正在加载成果…
      </p>
    )
  }

  if (detailState.corrupted && !resetEditing) {
    const hasRetainedVersions =
      detailState.versionCount > 0 ||
      detailState.latestVersionNumber > 0 ||
      detailState.latestVersionId !== null
    const canDeleteCorrupted =
      editable &&
      detailState.origin === 'manual' &&
      detailState.latestVersionNumber === 0 &&
      detailState.latestVersionId === null &&
      detailState.versionCount === 0
    const canResetCorrupted = editable && hasRetainedVersions
    return (
      <div className="ne-deliverable-corrupted" role="alert" data-testid="deliverable-corrupted">
        <p className="ne-deliverable-corrupted__text">本地成果数据已损坏</p>
        {editable ? (
          <div className="ne-deliverable-actions">
            {canResetCorrupted ? (
              <Button
                htmlType="button"
                autoInsertSpace={false}
                data-testid="deliverable-reset-button"
                onClick={handleResetToBlank}
              >
                {DELIVERABLE_RESET_BLANK_LABEL}
              </Button>
            ) : null}
            {canDeleteCorrupted ? (
              <Button
                htmlType="button"
                autoInsertSpace={false}
                danger
                data-testid="deliverable-delete-button"
                ref={deleteDeliverableTriggerRef}
                onClick={() => {
                  setActionError(null)
                  setDeleteDeliverableOpen(true)
                }}
              >
                删除成果
              </Button>
            ) : null}
          </div>
        ) : null}
        {canDeleteCorrupted ? (
          <DeleteDeliverableModal
            open={deleteDeliverableOpen}
            deliverableId={deliverableId}
            title={detailState.title}
            expectedRevision={detailState.revision}
            onCancel={() => setDeleteDeliverableOpen(false)}
            onDeleted={handleDeliverableDeleted}
            onConflict={refreshAfterAction}
            onAfterClose={handleDeleteDeliverableAfterClose}
          />
        ) : null}
      </div>
    )
  }

  const latestVersion = detailState.latestVersion
  const downloadableVersion = snapshotVersion ?? latestVersion
  const versionLabel =
    detailState.latestVersionNumber > 0 ? `v${detailState.latestVersionNumber}` : '0 版'
  const markdownValue =
    working.kind === 'markdown' ? working.markdown : ''
  const latestSavedContent = savedDeliverableContent(detailState)
  const canDeleteWholeDeliverable =
    editable &&
    snapshotVersion === null &&
    detailState.origin === 'manual' &&
    detailState.latestVersionNumber === 0 &&
    detailState.latestVersionId === null &&
    detailState.versionCount === 0
  const restoring = restoreState.isLoading || restoringVersionId !== null

  return (
    <div className="ne-deliverable-view" data-testid="deliverable-view">
      <div className="ne-deliverable-head">
        <h3 className="ne-deliverable-title" data-testid="deliverable-title">
          {detailState.title}
        </h3>
        <div className="ne-deliverable-meta">
          <span className="ne-tag">{DELIVERABLE_KIND_LABELS[detailState.kind]}</span>
          <span className="ne-deliverable-version" data-testid="deliverable-version">
            {versionLabel}
          </span>
          <span className="ne-deliverable-updated">{formatLocalTime(detailState.updatedAt)}</span>
          {showUnsaved ? (
            <span className="ne-tag ne-tag--warning" data-testid="deliverable-unsaved">
              未保存
            </span>
          ) : null}
        </div>
      </div>

      {editable && externalDraftNotice !== null ? (
        <div
          className="ne-deliverable-multitab-notice"
          role="status"
          data-testid="deliverable-external-draft-notice"
        >
          <p className="ne-deliverable-multitab-notice__text">
            该成果草稿已在其他标签页更新（基于 v{externalDraftNotice.baseVersionNumber}{' '}
            编辑），当前未保存修改已保留。
          </p>
          <div className="ne-deliverable-multitab-notice__actions">
            <Button
              htmlType="button"
              autoInsertSpace={false}
              size="small"
              onClick={() => setExternalDraftNotice(null)}
            >
              继续使用当前编辑
            </Button>
            <Button
              htmlType="button"
              autoInsertSpace={false}
              size="small"
              data-testid="deliverable-load-external-draft"
              onClick={handleLoadExternalDraft}
            >
              加载其他标签页草稿
            </Button>
          </div>
        </div>
      ) : null}

      {showExternalUpdateNotice && externalUpdateNotice !== null ? (
        <div
          className="ne-deliverable-multitab-notice"
          role="status"
          data-testid="deliverable-external-update-notice"
        >
          <p className="ne-deliverable-multitab-notice__text">
            {formatExternalVersionUpdateNotice(
              externalUpdateNotice.latestVersionNumber,
              externalUpdateNotice.baseVersionNumber,
            )}
          </p>
          <div className="ne-deliverable-multitab-notice__actions">
            <Button
              htmlType="button"
              autoInsertSpace={false}
              size="small"
              data-testid="deliverable-external-continue-edit"
              onClick={() => {
                setDismissedExternalUpdateVersion(externalUpdateNotice.latestVersionNumber)
                setViewingLatestDraft(false)
              }}
            >
              继续编辑
            </Button>
            <Button
              htmlType="button"
              autoInsertSpace={false}
              size="small"
              data-testid="deliverable-external-view-latest"
              onClick={() => {
                setViewingLatestDraft(true)
              }}
            >
              查看新版
            </Button>
          </div>
        </div>
      ) : null}

      {draftCorruptedNotice ? (
        <p
          className="ne-deliverable-draft-corrupted"
          role="status"
          data-testid="deliverable-draft-corrupted"
        >
          {DELIVERABLE_DRAFT_CORRUPTED_MESSAGE}
        </p>
      ) : null}

      <div className="ne-deliverable-actions">
        {downloadableVersion !== null ? (
          <Button
            htmlType="button"
            autoInsertSpace={false}
            data-testid="deliverable-download-current"
            onClick={() => handleDownload(downloadableVersion)}
          >
            {snapshotVersion !== null
              ? `下载 v${snapshotVersion.versionNumber}`
              : '下载当前版本'}
          </Button>
        ) : null}
        {editable && snapshotVersion === null ? (
          <>
            {mode === 'preview' ? (
              <Button
                htmlType="button"
                autoInsertSpace={false}
                data-testid="deliverable-edit-button"
                onClick={() => {
                  setSavedStatus(null)
                  setActionError(null)
                  setMode('edit')
                }}
              >
                编辑
              </Button>
            ) : null}
            {mode === 'edit' ? (
              <Button
                htmlType="button"
                autoInsertSpace={false}
                data-testid="deliverable-preview-button"
                onClick={() => setMode('preview')}
              >
                预览
              </Button>
            ) : null}
            <Button
              htmlType="button"
              autoInsertSpace={false}
              data-testid="deliverable-rename-button"
              ref={renameTriggerRef}
              onClick={() => {
                setSaveError(null)
                setRenameOpen(true)
              }}
            >
              重命名
            </Button>
            {mode === 'edit' ? (
              <>
                <Button
                  htmlType="button"
                  autoInsertSpace={false}
                  data-testid="deliverable-save-button"
                  aria-label="保存版本"
                  disabled={saveDisabledReason !== null}
                  aria-describedby={saveDisabledReason !== null ? saveReasonId : undefined}
                  loading={saving}
                  onClick={() => void handleSave()}
                >
                  保存版本
                </Button>
                <Button
                  htmlType="button"
                  autoInsertSpace={false}
                  data-testid="deliverable-export-draft"
                  onClick={handleExportDraft}
                >
                  导出草稿备份
                </Button>
              </>
            ) : null}
            {canDeleteWholeDeliverable ? (
              <Button
                htmlType="button"
                autoInsertSpace={false}
                danger
                data-testid="deliverable-delete-button"
                ref={deleteDeliverableTriggerRef}
                onClick={() => {
                  setActionError(null)
                  setDeleteDeliverableOpen(true)
                }}
              >
                删除成果
              </Button>
            ) : null}
          </>
        ) : null}
      </div>

      {saveDisabledReason !== null && mode === 'edit' && editable && snapshotVersion === null ? (
        <p
          id={saveReasonId}
          className="ne-deliverable-save-reason"
          role="note"
          data-testid="deliverable-save-reason"
        >
          {saveDisabledReason}
        </p>
      ) : null}

      {saveError !== null ? (
        <p className="ne-workbench__modal-error" role="alert" data-testid="deliverable-save-error">
          {saveError}
        </p>
      ) : null}
      {actionError !== null ? (
        <p
          className="ne-workbench__modal-error"
          role="alert"
          data-testid="deliverable-action-error"
        >
          {actionError}
        </p>
      ) : null}
      {savedStatus !== null ? (
        <p className="ne-deliverable-saved" role="status" data-testid="deliverable-saved">
          {savedStatus}
        </p>
      ) : null}

      {snapshotVersion !== null ? (
        <div className="ne-deliverable-snapshot" data-testid="deliverable-snapshot-preview">
          <div className="ne-deliverable-snapshot__banner">
            <span className="ne-tag ne-tag--brand">只读快照预览</span>
            <span className="ne-deliverable-snapshot__version">
              v{snapshotVersion.versionNumber}
            </span>
            {snapshotVersion.note ? (
              <span className="ne-deliverable-snapshot__note">{snapshotVersion.note}</span>
            ) : null}
            <span className="ne-deliverable-snapshot__saver">
              {snapshotVersion.savedBy.displayName}
            </span>
            <span className="ne-deliverable-snapshot__time">
              {formatLocalTime(snapshotVersion.createdAt)}
            </span>
            <Button
              htmlType="button"
              autoInsertSpace={false}
              data-testid="deliverable-snapshot-back"
              onClick={() => setPreviewVersionId(null)}
            >
              返回最新版本
            </Button>
          </div>
          <div className="ne-deliverable-preview">
            {snapshotVersion.content.kind === 'markdown' ? (
              <MarkdownPreview markdown={snapshotVersion.content.markdown} />
            ) : (
              <VerificationPointsPreview
                content={snapshotVersion.content}
                forceCards={forceTableCards}
              />
            )}
          </div>
        </div>
      ) : viewingLatestDraft && editable ? (
        <div className="ne-deliverable-snapshot" data-testid="deliverable-latest-preview">
          <div className="ne-deliverable-snapshot__banner">
            <span className="ne-tag ne-tag--brand">最新版本</span>
            <span className="ne-deliverable-snapshot__version">
              {detailState.latestVersionNumber > 0
                ? `v${detailState.latestVersionNumber}`
                : '0 版'}
            </span>
            <Button
              htmlType="button"
              autoInsertSpace={false}
              data-testid="deliverable-back-to-edit"
              onClick={() => setViewingLatestDraft(false)}
            >
              返回编辑
            </Button>
          </div>
          <div className="ne-deliverable-preview">
            {latestSavedContent.kind === 'markdown' ? (
              <MarkdownPreview markdown={latestSavedContent.markdown} />
            ) : (
              <VerificationPointsPreview
                content={latestSavedContent}
                forceCards={forceTableCards}
              />
            )}
          </div>
        </div>
      ) : mode === 'edit' && editable ? (
        <div className="ne-deliverable-editor">
          {draftSaveFailed ? (
            <p
              className="ne-deliverable-storage-warning"
              role="alert"
              data-testid="deliverable-draft-save-warning"
            >
              {DELIVERABLE_DRAFT_SAVE_WARNING}
            </p>
          ) : null}
          <div className="ne-deliverable-recovery" data-testid="deliverable-recovery-actions">
            <Button
              htmlType="button"
              autoInsertSpace={false}
              size="small"
              data-testid="deliverable-export-editing"
              onClick={handleExportEditing}
            >
              {DELIVERABLE_EXPORT_EDITING_LABEL}
            </Button>
            <Button
              htmlType="button"
              autoInsertSpace={false}
              size="small"
              ref={clearCacheTriggerRef}
              data-testid="deliverable-clear-demo-cache"
              onClick={() => setClearCacheOpen(true)}
            >
              {DELIVERABLE_CLEAR_CACHE_LABEL}
            </Button>
          </div>
          {recoveryStatus !== null ? (
            <p
              className="ne-deliverable-saved"
              role="status"
              data-testid="deliverable-recovery-status"
            >
              {recoveryStatus}
            </p>
          ) : null}
          {working.kind === 'markdown' ? (
            <>
              <label className="ne-deliverable-editor__label" htmlFor={editorId}>
                Markdown 正文
              </label>
              <textarea
                id={editorId}
                className="ne-deliverable-editor__textarea"
                value={markdownValue}
                spellCheck={false}
                onChange={(event) =>
                  handleContentChange({ kind: 'markdown', markdown: event.target.value })
                }
              />
            </>
          ) : (
            <VerificationPointsEditor
              rows={working.rows}
              onChange={(rows) =>
                handleContentChange({
                  kind: 'table',
                  template: 'verification_points',
                  rows,
                })
              }
            />
          )}
          <div className="ne-deliverable-note">
            <label className="ne-deliverable-note__label" htmlFor={noteId}>
              版本说明（可选，最多 {DELIVERABLE_VERSION_NOTE_MAX} 字）
            </label>
            <input
              id={noteId}
              type="text"
              className="ne-deliverable-note__input"
              maxLength={DELIVERABLE_VERSION_NOTE_MAX}
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
        </div>
      ) : (
        <div className="ne-deliverable-preview" data-testid="deliverable-preview">
          {working.kind === 'markdown' ? (
            <MarkdownPreview markdown={working.markdown} />
          ) : (
            <VerificationPointsPreview content={working} forceCards={forceTableCards} />
          )}
        </div>
      )}

      <section
        className="ne-deliverable-versions"
        aria-label="版本历史"
        data-testid="deliverable-versions"
      >
        <h4 className="ne-deliverable-versions__title">版本历史</h4>
        {editable && limitReached ? (
          <p
            id={limitReasonId}
            className="ne-deliverable-save-reason"
            role="note"
            data-testid="deliverable-limit-reason"
          >
            {DELIVERABLE_VERSION_LIMIT_MESSAGE}
          </p>
        ) : null}
        {versionsQuery.isError && versions.length === 0 ? (
          <p className="ne-workbench__modal-error" role="alert">
            版本列表加载失败，请刷新后重试。
          </p>
        ) : null}
        {orderedVersions.length === 0 ? (
          versionsQuery.isLoading ? (
            <p className="ne-workbench__hint" role="status">
              正在加载版本…
            </p>
          ) : (
            <p className="ne-workbench__hint">暂无已保存版本</p>
          )
        ) : (
          <ul className="ne-deliverable-versions__list" aria-label="版本列表">
            {orderedVersions.map((version) => {
              const isCorrupted = version.corrupted === true
              const isLatest = version.id === detailState.latestVersionId
              const isPreviewing = snapshotVersion?.id === version.id
              return (
                <li
                  key={version.id}
                  className={
                    isCorrupted
                      ? 'ne-deliverable-version-item ne-deliverable-version-item--corrupted'
                      : isPreviewing
                        ? 'ne-deliverable-version-item ne-deliverable-version-item--active'
                        : 'ne-deliverable-version-item'
                  }
                  data-testid={`deliverable-version-row-${version.versionNumber}`}
                  data-version-id={version.id}
                  data-corrupted={isCorrupted ? 'true' : undefined}
                >
                  <button
                    type="button"
                    className={
                      isPreviewing
                        ? 'ne-deliverable-version__select ne-deliverable-version__select--active'
                        : 'ne-deliverable-version__select'
                    }
                    data-testid={`deliverable-version-select-${version.versionNumber}`}
                    aria-current={isPreviewing ? 'true' : undefined}
                    disabled={isCorrupted}
                    onClick={() => {
                      if (isCorrupted) return
                      setActionError(null)
                      setPreviewVersionId(isLatest ? null : version.id)
                    }}
                  >
                    <span className="ne-deliverable-version__number">
                      v{version.versionNumber}
                    </span>
                    {isLatest ? (
                      <span className="ne-tag" data-testid="deliverable-latest-badge">
                        最新
                      </span>
                    ) : null}
                    {isCorrupted ? (
                      <span
                        className="ne-tag ne-tag--warning"
                        data-testid="deliverable-version-corrupted-badge"
                      >
                        已损坏
                      </span>
                    ) : null}
                    <span className="ne-deliverable-version__note">
                      {version.note ?? '—'}
                    </span>
                    <span className="ne-deliverable-version__saver">
                      {version.savedBy.displayName}
                    </span>
                    <span className="ne-deliverable-version__time">
                      {formatLocalTime(version.createdAt)}
                    </span>
                  </button>
                  <div className="ne-deliverable-version__actions">
                    <Button
                      htmlType="button"
                      autoInsertSpace={false}
                      aria-label={`下载 v${version.versionNumber}`}
                      data-testid={`deliverable-version-download-${version.versionNumber}`}
                      disabled={isCorrupted}
                      onClick={() => handleDownload(version)}
                    >
                      下载
                    </Button>
                    {editable && !isLatest ? (
                      isCorrupted ? (
                        <>
                          <Button
                            htmlType="button"
                            autoInsertSpace={false}
                            aria-label={`恢复 v${version.versionNumber}`}
                            data-testid={`deliverable-version-restore-${version.versionNumber}`}
                            disabled
                          >
                            恢复
                          </Button>
                          <Button
                            htmlType="button"
                            autoInsertSpace={false}
                            danger
                            aria-label={`删除 v${version.versionNumber}`}
                            data-testid={`deliverable-version-delete-${version.versionNumber}`}
                            onClick={(event) => {
                              deleteVersionTriggerRef.current = event.currentTarget as HTMLButtonElement | HTMLAnchorElement
                              setActionError(null)
                              setDeleteVersionTarget(version)
                            }}
                          >
                            删除
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            htmlType="button"
                            autoInsertSpace={false}
                            aria-label={`恢复 v${version.versionNumber}`}
                            data-testid={`deliverable-version-restore-${version.versionNumber}`}
                            disabled={limitReached || restoring}
                            aria-describedby={limitReached ? limitReasonId : undefined}
                            loading={restoringVersionId === version.id}
                            onClick={(event) =>
                              handleRestoreRequest(
                                version,
                                event.currentTarget as HTMLElement,
                              )
                            }
                          >
                            恢复
                          </Button>
                          <Button
                            htmlType="button"
                            autoInsertSpace={false}
                            danger
                            aria-label={`删除 v${version.versionNumber}`}
                            data-testid={`deliverable-version-delete-${version.versionNumber}`}
                            onClick={(event) => {
                              deleteVersionTriggerRef.current = event.currentTarget as HTMLButtonElement | HTMLAnchorElement
                              setActionError(null)
                              setDeleteVersionTarget(version)
                            }}
                          >
                            删除
                          </Button>
                        </>
                      )
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {editable ? (
        <>
          <RenameDeliverableModal
            open={renameOpen}
            deliverableId={deliverableId}
            currentTitle={detailState.title}
            expectedRevision={detailState.revision}
            onCancel={() => setRenameOpen(false)}
            onRenamed={handleRenamed}
            onConflict={(failure) => {
              if (isPermissionPriorityFailure(failure)) {
                handlePermissionPriority(failure, 'action')
                return
              }
              void detailQuery.refetch()
            }}
            onAfterClose={handleRenameAfterClose}
          />
          <DeleteDeliverableVersionModal
            open={deleteVersionTarget !== null}
            deliverableId={deliverableId}
            version={deleteVersionTarget}
            expectedRevision={detailState.revision}
            onCancel={() => setDeleteVersionTarget(null)}
            onDeleted={(deleted) => handleVersionDeleted(deleted.id)}
            onConflict={(failure) => {
              if (isPermissionPriorityFailure(failure)) {
                handlePermissionPriority(failure, 'action')
                return
              }
              if (failure.status === 404) {
                setDeleteVersionTarget(null)
                setActionError(
                  isVersionTargetMissingFailure(failure)
                    ? (failure.message ?? '目标版本不存在或已被删除')
                    : (failure.message ?? failureText(failure)),
                )
                refreshAfterAction()
                return
              }
              refreshAfterAction()
            }}
            onAfterClose={handleDeleteVersionAfterClose}
          />
          <DeleteDeliverableModal
            open={deleteDeliverableOpen}
            deliverableId={deliverableId}
            title={detailState.title}
            expectedRevision={detailState.revision}
            onCancel={() => setDeleteDeliverableOpen(false)}
            onDeleted={handleDeliverableDeleted}
            onConflict={(failure) => {
              if (isPermissionPriorityFailure(failure)) {
                handlePermissionPriority(failure, 'action')
                return
              }
              if (failure.status === 404) {
                setDeleteDeliverableOpen(false)
                setActionError(failure.message ?? '成果不存在或已被删除')
                invalidateDeliverableAccessCaches(dispatch, workspaceId)
                refreshAfterAction()
                onDeliverableDeleted?.(deliverableId)
                return
              }
              refreshAfterAction()
            }}
            onAfterClose={handleDeleteDeliverableAfterClose}
          />
          <VersionConflictModal
            open={versionConflict !== null}
            baseVersionNumber={versionConflict?.baseVersionNumber ?? 0}
            latestVersionNumber={conflictLatestVersionNumber}
            limitReached={limitReached}
            saving={conflictBusy}
            error={conflictError}
            onKeepMineAsNew={() => void handleConflictKeepMine()}
            onDiscardAndLoadLatest={() => void handleConflictDiscard()}
            onCancel={handleConflictCancel}
          />
          <ClearDemoCacheConfirmModal
            open={clearCacheOpen}
            onCancel={() => setClearCacheOpen(false)}
            onConfirm={() => {
              setClearCacheOpen(false)
              handleClearDemoCache()
            }}
            onAfterClose={handleClearCacheAfterClose}
          />
          <RestoreVersionConfirmModal
            open={restoreConfirm !== null}
            versionNumber={restoreConfirm?.versionNumber ?? 0}
            onCancel={() => setRestoreConfirm(null)}
            onConfirm={() => {
              const target = restoreConfirm
              setRestoreConfirm(null)
              if (target !== null) void handleRestore(target)
            }}
            onAfterClose={handleRestoreAfterClose}
          />
        </>
      ) : null}
    </div>
  )
}
