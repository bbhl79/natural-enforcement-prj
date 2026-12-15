// 单份成果的预览 / 编辑 / 草稿 / 保存视图（#206 / SPEC §9）：
// - 可编辑用户默认预览，点「编辑」进入等宽纯文本编辑；编辑/预览切换保留内存草稿；
// - 编辑自动暂存草稿（按用户 + 工作区 + 成果）；显式保存版本成功后更新正文、追加 vN 并清空草稿；
// - 只读场景不加载/不删除遗留草稿，仅展示已保存版本，不渲染编辑/保存/重命名入口；
// - 零改动 / 正文空白 / 版本上限 / 标题或说明非法时「保存版本」置灰并显示可见原因。
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from 'antd'
import {
  DELIVERABLE_KIND_LABELS,
  DELIVERABLE_TITLE_MAX,
  DELIVERABLE_VERSION_LIMIT,
  DELIVERABLE_VERSION_NOTE_MAX,
  validateDeliverableContent,
  type Deliverable,
  type DeliverableContent,
  type DeliverableDetail,
  type DeliverableDraft,
  type DeliverableSummary,
  type DeliverableTableContent,
} from '@ne/contracts'
import {
  useGetWorkbenchDeliverableQuery,
  useSaveWorkbenchDeliverableVersionMutation,
} from '../../api.js'
import { formatLocalTime } from '../../lib/format.js'
import { failureOfError, failureText } from '../../session/failure.js'
import {
  deleteDeliverableDraft,
  readDeliverableDraft,
  writeDeliverableDraft,
} from '../deliverable-drafts.js'
import { deliverableContentEquals, savedDeliverableContent } from '../deliverable-store.js'
import { RenameDeliverableModal } from './DeliverableDialogs.js'
import { MarkdownPreview } from './MarkdownPreview.js'

export interface DeliverableViewProps {
  readonly workspaceId: string
  readonly userId: string
  readonly deliverableId: string
  readonly editable: boolean
  readonly initialEdit: boolean
  readonly onDraftPresenceChange: (deliverableId: string, hasDraft: boolean) => void
  readonly onSummaryUpdated: (summary: DeliverableSummary) => void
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

function TableContentPreview({ content }: { readonly content: DeliverableTableContent }) {
  if (content.rows.length === 0) {
    return <p className="ne-workbench__placeholder">暂无核查要点</p>
  }
  return (
    <ol className="ne-deliverable-table-cards">
      {content.rows.map((row, index) => (
        <li key={row.id} className="ne-deliverable-table-card">
          <div className="ne-deliverable-table-card__row">
            <span className="ne-deliverable-table-card__label">序号</span>
            <span data-label="序号">{index + 1}</span>
          </div>
          <div className="ne-deliverable-table-card__row">
            <span className="ne-deliverable-table-card__label">核查事项</span>
            <span data-label="核查事项">{row.item}</span>
          </div>
          <div className="ne-deliverable-table-card__row">
            <span className="ne-deliverable-table-card__label">核查情况</span>
            <span data-label="核查情况">{row.finding}</span>
          </div>
          <div className="ne-deliverable-table-card__row">
            <span className="ne-deliverable-table-card__label">备注</span>
            <span data-label="备注">{row.remark}</span>
          </div>
        </li>
      ))}
    </ol>
  )
}

export function DeliverableView({
  workspaceId,
  userId,
  deliverableId,
  editable,
  initialEdit,
  onDraftPresenceChange,
  onSummaryUpdated,
}: DeliverableViewProps) {
  const editorId = useId()
  const noteId = useId()
  const saveReasonId = useId()
  const detailQuery = useGetWorkbenchDeliverableQuery(deliverableId, {
    refetchOnMountOrArgChange: true,
  })
  const [saveVersion, { isLoading: saving }] = useSaveWorkbenchDeliverableVersionMutation()
  const [detailState, setDetailState] = useState<DeliverableDetail | null>(null)
  const [working, setWorking] = useState<DeliverableContent | null>(null)
  const [mode, setMode] = useState<'preview' | 'edit'>(initialEdit ? 'edit' : 'preview')
  const [note, setNote] = useState('')
  const [saveError, setSaveError] = useState<string | null>(null)
  const [savedStatus, setSavedStatus] = useState<string | null>(null)
  const [renameOpen, setRenameOpen] = useState(false)
  const initializedRef = useRef(false)
  const renameTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)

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
  useEffect(() => {
    if (!detailState || initializedRef.current) return
    initializedRef.current = true
    const saved = savedDeliverableContent(detailState)
    if (detailState.corrupted) {
      setWorking(saved)
      return
    }
    if (!editable) {
      setWorking(saved)
      return
    }
    let draft: DeliverableDraft | null
    try {
      draft = readDeliverableDraft(userId, workspaceId, deliverableId)
    } catch {
      draft = null
    }
    if (
      draft !== null &&
      draft.content.kind === detailState.kind &&
      !deliverableContentEquals(draft.content, saved)
    ) {
      setWorking(draft.content)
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
    } else if (unchanged) {
      saveDisabledReason = '内容与最新版本一致，无需保存'
    } else if (note.length > DELIVERABLE_VERSION_NOTE_MAX) {
      saveDisabledReason = `版本说明不能超过 ${DELIVERABLE_VERSION_NOTE_MAX} 字`
    } else if (detailState.versionCount >= DELIVERABLE_VERSION_LIMIT) {
      saveDisabledReason = '已达到 50 个版本上限，请先导出或删除旧版本'
    }
  }

  const handleContentChange = (next: DeliverableContent): void => {
    setWorking(next)
    setSavedStatus(null)
    if (!editable || detailState === null) return
    const saved = savedDeliverableContent(detailState)
    if (deliverableContentEquals(next, saved)) {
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
      baseVersionId: detailState.latestVersionId,
      baseVersionNumber: detailState.latestVersionNumber,
      content: next,
      updatedAt: new Date().toISOString(),
    }
    try {
      writeDeliverableDraft(userId, draft)
    } catch {
      // 存储失败保留内存编辑（#214 接警示与恢复出口）；不影响继续输入。
    }
    onDraftPresenceChange(deliverableId, true)
  }

  const handleSave = async (): Promise<void> => {
    if (detailState === null || working === null) return
    if (saveDisabledReason !== null || saving) return
    setSaveError(null)
    setSavedStatus(null)
    try {
      const version = await saveVersion({
        deliverableId,
        body: {
          baseVersionId: detailState.latestVersionId,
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
      const nextDetail: DeliverableDetail = {
        ...detailState,
        latestVersionId: version.id,
        latestVersionNumber: version.versionNumber,
        latestVersion: version,
        versionCount: detailState.versionCount + 1,
        revision: detailState.revision + 1,
        updatedAt: version.createdAt,
      }
      setDetailState(nextDetail)
      setWorking(version.content)
      setNote('')
      setSavedStatus(`已保存为 v${version.versionNumber}`)
      onSummaryUpdated(summaryFromDetail(nextDetail))
    } catch (caught) {
      const failure = failureOfError(caught)
      setSaveError(failure.message ?? failureText(failure))
    }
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

  if (detailState.corrupted) {
    return (
      <div className="ne-deliverable-corrupted" role="alert" data-testid="deliverable-corrupted">
        本地成果数据已损坏
      </div>
    )
  }

  const versionLabel =
    detailState.latestVersionNumber > 0 ? `v${detailState.latestVersionNumber}` : '0 版'
  const editableMarkdown = editable && detailState.kind === 'markdown'
  const markdownValue =
    working.kind === 'markdown' ? working.markdown : ''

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

      {editable ? (
        <div className="ne-deliverable-actions">
          {mode === 'preview' && editableMarkdown ? (
            <Button
              htmlType="button"
              autoInsertSpace={false}
              data-testid="deliverable-edit-button"
              onClick={() => {
                setSavedStatus(null)
                setMode('edit')
              }}
            >
              编辑
            </Button>
          ) : null}
          {mode === 'edit' && editableMarkdown ? (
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
          {mode === 'edit' && editableMarkdown ? (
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
        </div>
      ) : null}

      {saveDisabledReason !== null && mode === 'edit' && editableMarkdown ? (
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
      {savedStatus !== null ? (
        <p className="ne-deliverable-saved" role="status" data-testid="deliverable-saved">
          {savedStatus}
        </p>
      ) : null}

      {mode === 'edit' && editableMarkdown ? (
        <div className="ne-deliverable-editor">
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
          <div className="ne-deliverable-note">
            <label className="ne-deliverable-note__label" htmlFor={noteId}>
              版本说明（可选，最多 {DELIVERABLE_VERSION_NOTE_MAX} 字）
            </label>
            <input
              id={noteId}
              type="text"
              className="ne-deliverable-note__input"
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
            <TableContentPreview content={working} />
          )}
        </div>
      )}

      {editable ? (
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
      ) : null}
    </div>
  )
}
