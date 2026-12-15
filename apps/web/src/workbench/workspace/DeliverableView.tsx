// 单份成果的预览 / 编辑 / 草稿 / 保存 / 版本历史视图（#206、#207、#208 / SPEC §9）：
// - 可编辑用户默认预览，点「编辑」进入编辑：Markdown 为等宽纯文本编辑，表格为固定列字段组编辑；
// - 编辑/预览切换保留内存草稿；编辑自动暂存草稿（按用户 + 工作区 + 成果）；
// - 显式保存版本成功后更新正文、追加 vN 并清空草稿；当前正文恒等于最新已保存版本；
// - 版本列表显示版本号/说明/保存人显示名/保存时间；点击历史版本进入只读快照预览（不做 diff），
//   快照只存组件内存（不写 URL/记忆），刷新回最新正文预览；
// - 仅当前承办人可编辑状态可追加式恢复旧版本（生成新版本并标「恢复自 vN」）与删除非最新历史版本（二次确认）；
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
import { failureOfError, failureText } from '../../session/failure.js'
import { clearWorkbenchDeliverableDemoCache } from '../demo-governance.js'
import {
  downloadDeliverableEditingContent,
  downloadDeliverableVersion,
} from '../deliverable-download.js'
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
  DeleteDeliverableModal,
  DeleteDeliverableVersionModal,
  RenameDeliverableModal,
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
}: DeliverableViewProps) {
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
  const [resetEditing, setResetEditing] = useState(false)
  const [draftCorruptedNotice, setDraftCorruptedNotice] = useState(false)
  const [draftSaveFailed, setDraftSaveFailed] = useState(false)
  const [recoveryStatus, setRecoveryStatus] = useState<string | null>(null)
  const initializedRef = useRef(false)
  const draftActiveRef = useRef(false)
  const lastLatestVersionIdRef = useRef<string | null | undefined>(undefined)
  const refetchDetailRef = useRef(detailQuery.refetch)
  refetchDetailRef.current = detailQuery.refetch
  const refetchVersionsRef = useRef(versionsQuery.refetch)
  refetchVersionsRef.current = versionsQuery.refetch
  const renameTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const deleteVersionTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const deleteDeliverableTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)

  const queryDetail =
    detailQuery.data !== undefined && detailQuery.data.id === deliverableId
      ? detailQuery.data
      : null

  // 查询数据到达/刷新：保留本地更新的更高 revision，避免乐观更新被过期响应覆盖。
  useEffect(() => {
    if (!queryDetail) return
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
    setResetEditing(false)
    setDraftCorruptedNotice(false)
    setDraftSaveFailed(false)
    setRecoveryStatus(null)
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

  const handleContentChange = (next: DeliverableContent): void => {
    setWorking(next)
    setSavedStatus(null)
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
      try {
        deleteDeliverableDraft(userId, workspaceId, deliverableId)
      } catch {
        // 保存已成功；草稿清理失败不阻断已保存版本展示
      }
      onDraftPresenceChange(deliverableId, false)
      draftActiveRef.current = false
      const nextDetail: DeliverableDetail = {
        ...detailState,
        latestVersionId: version.id,
        latestVersionNumber: version.versionNumber,
        latestVersion: version,
        versionCount: detailState.versionCount + 1,
        revision: detailState.revision + 1,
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
      setSavedStatus(`已保存为 v${version.versionNumber}`)
      onSummaryUpdated(summaryFromDetail(nextDetail))
      void versionsQuery.refetch()
    } catch (caught) {
      if (isDemoStorageFailure(caught)) {
        setSaveError(DELIVERABLE_SAVE_STORAGE_ERROR)
        return
      }
      const failure = failureOfError(caught)
      setSaveError(failure.message ?? failureText(failure))
      // 基准版本冲突：刷新最新版本信息以供用户选择，但保留草稿与编辑基准。
      if (failure.status === 409) {
        void detailQuery.refetch()
        void versionsQuery.refetch()
      }
    }
  }

  const handleRestore = async (version: DeliverableVersion): Promise<void> => {
    if (!editable || detailState === null) return
    if (limitReached || restoreState.isLoading || restoringVersionId !== null) return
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
      setSavedStatus(`已恢复为 v${restored.versionNumber}`)
      onSummaryUpdated(summaryFromDetail(nextDetail))
      void versionsQuery.refetch()
    } catch (caught) {
      const failure = failureOfError(caught)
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
  const versionLabel =
    detailState.latestVersionNumber > 0 ? `v${detailState.latestVersionNumber}` : '0 版'
  const markdownValue =
    working.kind === 'markdown' ? working.markdown : ''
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
        {latestVersion !== null ? (
          <Button
            htmlType="button"
            autoInsertSpace={false}
            data-testid="deliverable-download-current"
            onClick={() => handleDownload(latestVersion)}
          >
            下载当前版本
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
              data-testid="deliverable-clear-demo-cache"
              onClick={handleClearDemoCache}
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
                            onClick={() => void handleRestore(version)}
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
            onConflict={() => {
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
            onConflict={refreshAfterAction}
            onAfterClose={handleDeleteVersionAfterClose}
          />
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
        </>
      ) : null}
    </div>
  )
}
