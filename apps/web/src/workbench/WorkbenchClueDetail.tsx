// 线索详情页（#202 / SPEC §2、§3、§6、§10）：
// - `/workbench/clues/:clueId`：unassigned/assigned 显示详情与可用操作；
//   verifying/closed/converted 先呈现只读详情骨架（后续票补工作区/结案/转案入口）；
// - 无权限或不存在统一「无权访问或记录不存在」+「返回工作台」，不泄露标题或状态；
// - 文档标题「<编号> <标题> · 系统全称」，无权空态不泄露标题；路由切换聚焦页面 h1；
// - 「返回工作台」不使用 history.back()：有列表上下文则 pushState 回原地址（含 query）。
import { useEffect, useId, useRef, useState } from 'react'
import { Button } from 'antd'
import {
  CLUE_CLOSE_DISPOSITION_LABELS,
  CLUE_CLOSE_REASON_LABELS,
  CLUE_SOURCE_LABELS,
  DEMO_ROLE_LABELS,
  WORKBENCH_ERROR_CODES,
  workbenchStatusLabel,
  workbenchWorkspacePath,
  type ClueDetail,
} from '@ne/contracts'
import {
  useAcceptWorkbenchClueMutation,
  useGetWorkbenchActorQuery,
  useGetWorkbenchClueQuery,
  useGetWorkbenchSupervisionsQuery,
  useLazyGetWorkbenchCaseQuery,
} from '../api.js'
import { failureOfError, failureText, type Failure } from '../session/failure.js'
import { formatLocalTime } from '../lib/format.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { PageHeader } from '../ui/PageHeader.js'
import { StatusTag } from '../ui/StatusTag.js'
import { SYSTEM_NAME } from '../ui/system-name.js'
import { ACCEPT_DISABLED_REASON, resolveClueAccess } from './access.js'
import { resolveDemoActor } from './actor.js'
import { WORKBENCH_STATE_CONFLICT_TEXT, workbenchStatusTone } from './workbench-ui.js'
import { resolveWorkbenchBackPath, writeRecentViewedRecord } from './list-context.js'
import { navigatePush } from './navigation.js'
import { WORKBENCH_SEED_ACTOR_LIST } from './seeds.js'
import {
  AssignClueModal,
  CloseClueModal,
  ReturnToUnassignedModal,
  SupervisionModal,
  type AssignClueModalTarget,
  type CloseClueModalTarget,
  type ReturnToUnassignedModalTarget,
  type SupervisionModalTarget,
} from './WorkbenchDialogs.js'
import { SupervisionHistoryList } from './SupervisionHistory.js'



function isNoAccessFailure(failure: Failure | null): boolean {
  if (failure === null) return false
  return (
    failure.status === 403 ||
    failure.status === 404 ||
    failure.code === WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN
  )
}

function assigneeNameOf(assigneeId: string | null): string | null {
  if (assigneeId === null) return null
  return WORKBENCH_SEED_ACTOR_LIST.find((actor) => actor.id === assigneeId)?.displayName ?? null
}

function closeReasonText(reason: ClueDetail['closeReason']): string {
  if (reason === null) return '—'
  const label = CLUE_CLOSE_REASON_LABELS[reason.kind]
  const note = reason.note?.trim() ?? ''
  return note.length > 0 ? `${label}：${note}` : label
}

function closeDispositionText(disposition: ClueDetail['closeDisposition']): string {
  if (disposition === null) return '—'
  const label = CLUE_CLOSE_DISPOSITION_LABELS[disposition.kind]
  const detail = disposition.detail?.trim() ?? ''
  return detail.length > 0 ? `${label}：${detail}` : label
}

export interface WorkbenchClueDetailProps {
  clueId: string
}

export function WorkbenchClueDetail({ clueId }: WorkbenchClueDetailProps) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  const acceptReasonId = useId()
  const actorQuery = useGetWorkbenchActorQuery()
  const clueQuery = useGetWorkbenchClueQuery(clueId, { refetchOnMountOrArgChange: true })
  const [acceptClue, { isLoading: accepting }] = useAcceptWorkbenchClueMutation()
  const [getWorkbenchCase, { isFetching: loadingCase }] = useLazyGetWorkbenchCaseQuery()
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)
  const [assignOpen, setAssignOpen] = useState(false)
  const [returnOpen, setReturnOpen] = useState(false)
  const [reassignOpen, setReassignOpen] = useState(false)
  const [superviseOpen, setSuperviseOpen] = useState(false)
  const [closeOpen, setCloseOpen] = useState(false)
  const activeActionRef = useRef<'assign' | 'return' | 'reassign' | 'supervise' | 'close' | null>(
    null,
  )
  const pendingRefocusRef = useRef(false)
  const assignTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const returnTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const reassignTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const superviseTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const closeTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const lastActorIdRef = useRef<string | null>(null)

  // 路由切换（clueId 变化或挂载）后聚焦页面 h1。
  useEffect(() => {
    headingRef.current?.focus()
  }, [clueId])

  // 切换线索或演示身份时清空上一页/上一身份的反馈与弹窗状态。
  useEffect(() => {
    setFeedback(null)
    setAssignOpen(false)
    setReturnOpen(false)
    setReassignOpen(false)
    setSuperviseOpen(false)
    setCloseOpen(false)
  }, [clueId])

  useEffect(() => {
    if (!actorQuery.data) return
    if (lastActorIdRef.current !== null && lastActorIdRef.current !== actorQuery.data.id) {
      setFeedback(null)
      setAssignOpen(false)
      setReturnOpen(false)
      setReassignOpen(false)
      setSuperviseOpen(false)
      setCloseOpen(false)
      activeActionRef.current = null
      pendingRefocusRef.current = false
    }
    lastActorIdRef.current = actorQuery.data.id
  }, [actorQuery.data])

  const actorFailure = actorQuery.isError ? failureOfError(actorQuery.error) : null
  const clueFailure = clueQuery.isError ? failureOfError(clueQuery.error) : null
  const noAccess = Boolean(
    isNoAccessFailure(clueFailure) ||
      isNoAccessFailure(actorFailure) ||
      (actorQuery.data &&
        clueQuery.data &&
        !resolveClueAccess(actorQuery.data, clueQuery.data).canView),
  )
  const primaryFailure = clueFailure ?? actorFailure
  // 非 403/404 的查询错误绝不并入无权空态；等待重试/重取完成后再决定展示失败还是内容。
  const loadFailed = Boolean(
    !noAccess &&
      primaryFailure !== null &&
      !actorQuery.isFetching &&
      !clueQuery.isFetching,
  )
  const loading =
    !noAccess &&
    !loadFailed &&
    (!actorQuery.data || !clueQuery.data || actorQuery.isFetching || clueQuery.isFetching)
  const clue = !noAccess && !loadFailed && !loading ? (clueQuery.data ?? null) : null
  const actor = actorQuery.data ?? null
  const supervisionsQuery = useGetWorkbenchSupervisionsQuery(
    { targetType: 'clue', targetId: clue?.id ?? clueId },
    { skip: noAccess || loadFailed || loading || clue === null },
  )

  const headingTitle = noAccess ? '无权访问或记录不存在' : clue ? clue.title : '线索详情'
  const headingDescription = clue && !noAccess ? `线索编号：${clue.clueNo}` : undefined
  const demoActorForHint =
    actorQuery.data !== undefined || actorQuery.isFetching ? resolveDemoActor() : null
  const noAccessHint =
    demoActorForHint !== null
      ? `当前演示身份「${demoActorForHint.displayName}（${DEMO_ROLE_LABELS[demoActorForHint.demoRole]}）」无权访问或记录不存在，可切换演示身份或返回工作台。`
      : '请确认记录编号是否正确，或联系主管确认访问权限后重试。'

  const retryLoad = (): void => {
    if (actorQuery.isError) void actorQuery.refetch()
    if (clueQuery.isError) void clueQuery.refetch()
  }

  useEffect(() => {
    if (noAccess) {
      document.title = `无权访问或记录不存在 · ${SYSTEM_NAME}`
    } else if (clue) {
      document.title = `${clue.clueNo} ${clue.title} · ${SYSTEM_NAME}`
    } else {
      document.title = `线索详情 · ${SYSTEM_NAME}`
    }
  }, [noAccess, clue])

  // 记录最近查看：已转案线索不占列表行，返回工作台时按同一 workspaceId 高亮对应案件行。
  useEffect(() => {
    if (!actor || !clue || noAccess) return
    writeRecentViewedRecord(actor.id, {
      recordType: 'clue',
      id: clue.id,
      workspaceId: clue.workspaceId,
    })
  }, [actor, clue, noAccess])

  const decision = clue && actor ? resolveClueAccess(actor, clue) : null
  const showAssign = Boolean(decision?.actions.assign.visible && decision.actions.assign.enabled)
  const showReturn = Boolean(
    decision?.actions.returnToUnassigned.visible && decision.actions.returnToUnassigned.enabled,
  )
  const showAccept = Boolean(decision?.actions.accept.visible && decision.actions.accept.enabled)
  const showAcceptDisabled = Boolean(
    decision?.actions.accept.visible && !decision.actions.accept.enabled,
  )
  const acceptReason = decision?.actions.accept.disabledReason ?? ACCEPT_DISABLED_REASON
  const showReassign = Boolean(decision?.actions.reassign.visible && decision.actions.reassign.enabled)
  const showSupervise = Boolean(decision?.actions.supervise.visible && decision.actions.supervise.enabled)
  const showClose = Boolean(
    decision?.actions.closeClue.visible &&
      decision.actions.closeClue.enabled &&
      clue &&
      (clue.status === 'unassigned' || clue.status === 'assigned'),
  )
  const showEnterWorkspace = Boolean(
    clue &&
      decision?.workspace.canView &&
      clue.status === 'verifying' &&
      clue.workspaceId !== null,
  )
  const showViewWorkspace = Boolean(
    clue &&
      decision?.workspace.canView &&
      clue.status === 'closed' &&
      clue.workspaceId !== null,
  )
  const showViewCase = Boolean(
    clue && decision?.canView && clue.status === 'converted' && clue.caseId !== null,
  )
  const showActions = Boolean(
    clue &&
      (showAssign ||
        showReassign ||
        showSupervise ||
        showClose ||
        showAccept ||
        showAcceptDisabled ||
        showEnterWorkspace ||
        showViewWorkspace ||
        showViewCase ||
        showReturn),
  )

  const handleAccept = async (): Promise<void> => {
    if (!clue || accepting) return
    setFeedback(null)
    try {
      const updated = await acceptClue({
        clueId: clue.id,
        body: { expectedRevision: clue.revision },
      }).unwrap()
      if (updated.workspaceId) {
        navigatePush(workbenchWorkspacePath(updated.workspaceId))
      }
    } catch (caught) {
      const failure = failureOfError(caught)
      if (failure.status === 409) {
        setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
        void clueQuery.refetch()
      } else {
        setFeedback({ tone: 'error', text: failureText(failure) })
      }
    }
  }

  const handleViewCase = async (): Promise<void> => {
    if (!clue || clue.caseId === null || loadingCase) return
    setFeedback(null)
    try {
      const caseDetail = await getWorkbenchCase(clue.caseId).unwrap()
      navigatePush(workbenchWorkspacePath(caseDetail.workspaceId))
    } catch (caught) {
      setFeedback({ tone: 'error', text: failureText(failureOfError(caught)) })
    }
  }

  // 详情重取期间按钮会暂时卸载；重取完成后把焦点归还到对应触发按钮。
  useEffect(() => {
    if (!pendingRefocusRef.current) return
    if (loading || clue === null) return
    pendingRefocusRef.current = false
    const action = activeActionRef.current
    const target =
      action === 'assign'
        ? assignTriggerRef.current
        : action === 'return'
          ? returnTriggerRef.current
          : action === 'reassign'
            ? reassignTriggerRef.current
            : action === 'supervise'
              ? superviseTriggerRef.current
              : action === 'close'
                ? closeTriggerRef.current
                : null
    if (target && target.isConnected) target.focus()
    else headingRef.current?.focus()
  }, [loading, clue])

  const returnFocusToTrigger = (): void => {
    const action = activeActionRef.current
    const target =
      action === 'assign'
        ? assignTriggerRef.current
        : action === 'return'
          ? returnTriggerRef.current
          : action === 'reassign'
            ? reassignTriggerRef.current
            : action === 'supervise'
              ? superviseTriggerRef.current
              : action === 'close'
                ? closeTriggerRef.current
                : null
    if (target && target.isConnected) {
      target.focus()
      return
    }
    if (loading) {
      pendingRefocusRef.current = true
      return
    }
    headingRef.current?.focus()
  }

  const handleBack = () => {
    // 不使用 history.back()：有记录时 pushState 回已记录列表地址（含 query），否则回 /workbench。
    const target = resolveWorkbenchBackPath(resolveDemoActor().id)
    window.history.pushState(null, '', target)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  const openAssign = () => {
    activeActionRef.current = 'assign'
    pendingRefocusRef.current = false
    setFeedback(null)
    setAssignOpen(true)
  }

  const openReturn = () => {
    activeActionRef.current = 'return'
    pendingRefocusRef.current = false
    setFeedback(null)
    setReturnOpen(true)
  }

  const openReassign = () => {
    activeActionRef.current = 'reassign'
    pendingRefocusRef.current = false
    setFeedback(null)
    setReassignOpen(true)
  }

  const openSupervise = () => {
    activeActionRef.current = 'supervise'
    pendingRefocusRef.current = false
    setFeedback(null)
    setSuperviseOpen(true)
  }

  const openClose = () => {
    activeActionRef.current = 'close'
    pendingRefocusRef.current = false
    setFeedback(null)
    setCloseOpen(true)
  }

  const assignTarget: AssignClueModalTarget | null = clue
    ? {
        targetType: 'clue',
        id: clue.id,
        clueNo: clue.clueNo,
        title: clue.title,
        revision: clue.revision,
        currentAssigneeId: clue.assigneeId,
      }
    : null
  const superviseTarget: SupervisionModalTarget | null = clue
    ? {
        targetType: 'clue',
        targetId: clue.id,
        recordNo: clue.clueNo,
        title: clue.title,
        revision: clue.revision,
      }
    : null
  const returnTarget: ReturnToUnassignedModalTarget | null = clue
    ? {
        id: clue.id,
        clueNo: clue.clueNo,
        title: clue.title,
        revision: clue.revision,
      }
    : null
  const closeTarget: CloseClueModalTarget | null = clue
    ? {
        id: clue.id,
        clueNo: clue.clueNo,
        title: clue.title,
        revision: clue.revision,
        hasWorkspace: clue.workspaceId !== null,
      }
    : null

  const feedbackNode = feedback ? (
    <div
      className={
        feedback.tone === 'error'
          ? 'ne-workbench__feedback ne-workbench__feedback--error'
          : 'ne-workbench__feedback'
      }
      role={feedback.tone === 'error' ? 'alert' : 'status'}
      data-testid="workbench-clue-feedback"
    >
      {feedback.text}
    </div>
  ) : null

  const assigneeName = clue ? assigneeNameOf(clue.assigneeId) : null

  return (
    <>
      <section
        className="ne-workbench ne-workbench__detail-page"
        data-testid="workbench-clue-detail"
      >
        <PageHeader
          title={headingTitle}
          description={headingDescription}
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
        {feedbackNode}
        {noAccess ? (
          <div className="ne-card ne-workbench__detail-card">
            <div className="ne-card__body">
              <p className="ne-workbench__forbidden-hint" data-testid="workbench-no-access-hint">
                {noAccessHint}
              </p>
            </div>
          </div>
        ) : loadFailed ? (
          <div className="ne-card ne-workbench__detail-card">
            <div className="ne-card__body ne-workbench__error-card">
              <ErrorNotice testId="workbench-clue-load-error">线索加载失败</ErrorNotice>
              <p
                className="ne-workbench__forbidden-hint"
                role="alert"
                data-testid="workbench-clue-load-error-text"
              >
                {primaryFailure !== null ? failureText(primaryFailure) : '线索加载失败，请稍后重试。'}
              </p>
              <Button htmlType="button" autoInsertSpace={false} onClick={retryLoad}>
                重试
              </Button>
            </div>
          </div>
        ) : loading || clue === null ? (
          <div className="ne-card ne-workbench__detail-card">
            <div className="ne-card__body">
              <span role="status" aria-live="polite" data-testid="workbench-clue-loading">
                加载中…
              </span>
            </div>
          </div>
        ) : (
          <div className="ne-stack">
            {showActions ? (
              <section className="ne-card ne-workbench__detail-actions" aria-label="可用操作">
                <div className="ne-card__body ne-workbench__action-row">
                  {showAssign ? (
                    <Button
                      ref={assignTriggerRef}
                      type="primary"
                      htmlType="button"
                      autoInsertSpace={false}
                      onClick={openAssign}
                    >
                      分派
                    </Button>
                  ) : null}
                  {showReassign ? (
                    <Button
                      ref={reassignTriggerRef}
                      htmlType="button"
                      autoInsertSpace={false}
                      onClick={openReassign}
                    >
                      转派
                    </Button>
                  ) : null}
                  {showSupervise ? (
                    <Button
                      ref={superviseTriggerRef}
                      htmlType="button"
                      autoInsertSpace={false}
                      onClick={openSupervise}
                    >
                      督办
                    </Button>
                  ) : null}
                  {showAccept ? (
                    <Button
                      type="primary"
                      htmlType="button"
                      autoInsertSpace={false}
                      loading={accepting}
                      onClick={() => void handleAccept()}
                    >
                      受理
                    </Button>
                  ) : null}
                  {showEnterWorkspace && clue?.workspaceId ? (
                    <Button
                      type="primary"
                      htmlType="button"
                      autoInsertSpace={false}
                      onClick={() => navigatePush(workbenchWorkspacePath(clue.workspaceId as string))}
                    >
                      进入工作区
                    </Button>
                  ) : null}
                  {showViewWorkspace && clue?.workspaceId ? (
                    <Button
                      htmlType="button"
                      autoInsertSpace={false}
                      onClick={() => navigatePush(workbenchWorkspacePath(clue.workspaceId as string))}
                    >
                      查看工作区
                    </Button>
                  ) : null}
                  {showViewCase ? (
                    <Button
                      htmlType="button"
                      autoInsertSpace={false}
                      loading={loadingCase}
                      onClick={() => void handleViewCase()}
                    >
                      查看案件
                    </Button>
                  ) : null}
                  {showAcceptDisabled ? (
                    <span className="ne-workbench__accept-wrap">
                      <Button
                        htmlType="button"
                        autoInsertSpace={false}
                        className="ne-workbench__accept-disabled"
                        aria-disabled="true"
                        aria-describedby={acceptReasonId}
                        onClick={(event) => event.preventDefault()}
                      >
                        受理
                      </Button>
                      <span id={acceptReasonId} className="ne-workbench__hint">
                        {acceptReason}
                      </span>
                    </span>
                  ) : null}
                  {showReturn ? (
                    <Button
                      ref={returnTriggerRef}
                      danger
                      htmlType="button"
                      autoInsertSpace={false}
                      onClick={openReturn}
                    >
                      退回未分派
                    </Button>
                  ) : null}
                  {showClose ? (
                    <Button
                      ref={closeTriggerRef}
                      danger
                      htmlType="button"
                      autoInsertSpace={false}
                      onClick={openClose}
                    >
                      结案
                    </Button>
                  ) : null}
                </div>
              </section>
            ) : null}
            <section
              className="ne-card ne-workbench__detail-card"
              aria-label="线索详情"
            >
              <div className="ne-card__body">
                <dl className="ne-workbench__detail-grid">
                  <div>
                    <dt>编号</dt>
                    <dd>{clue.clueNo}</dd>
                  </div>
                  <div>
                    <dt>状态</dt>
                    <dd>
                      <StatusTag tone={workbenchStatusTone(clue.status)}>
                        {workbenchStatusLabel(clue.status)}
                      </StatusTag>
                    </dd>
                  </div>
                  <div>
                    <dt>线索来源</dt>
                    <dd>{CLUE_SOURCE_LABELS[clue.source]}</dd>
                  </div>
                  <div>
                    <dt>来源说明</dt>
                    <dd>{clue.sourceDetail ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>违法类型</dt>
                    <dd>{clue.illegalType ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>涉及区域</dt>
                    <dd>{clue.region ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>承办人</dt>
                    <dd>{assigneeName ?? '—'}</dd>
                  </div>
                  <div>
                    <dt>接收时间</dt>
                    <dd>{formatLocalTime(clue.receivedAt)}</dd>
                  </div>
                  <div>
                    <dt>更新时间</dt>
                    <dd>{formatLocalTime(clue.updatedAt)}</dd>
                  </div>
                  {clue.status === 'closed' ? (
                    <>
                      <div>
                        <dt>结案理由</dt>
                        <dd>{closeReasonText(clue.closeReason)}</dd>
                      </div>
                      <div>
                        <dt>结案去向</dt>
                        <dd>{closeDispositionText(clue.closeDisposition)}</dd>
                      </div>
                      <div>
                        <dt>结案人</dt>
                        <dd>{assigneeNameOf(clue.closedBy) ?? '—'}</dd>
                      </div>
                      <div>
                        <dt>结案时间</dt>
                        <dd>{formatLocalTime(clue.closedAt)}</dd>
                      </div>
                    </>
                  ) : null}
                </dl>
                <section className="ne-workbench__detail-description" aria-label="简要描述">
                  <h2>简要描述</h2>
                  <p>{clue.description}</p>
                </section>
              </div>
            </section>
            <section
              className="ne-card ne-workbench__supervision-card"
              aria-label="督办记录"
            >
              <div className="ne-card__body">
                <h3 className="ne-workbench__supervision-title">督办记录</h3>
                <SupervisionHistoryList
                  records={supervisionsQuery.data ?? []}
                  loading={supervisionsQuery.isFetching && supervisionsQuery.data === undefined}
                  error={supervisionsQuery.isError}
                  onRetry={() => void supervisionsQuery.refetch()}
                />
              </div>
            </section>
          </div>
        )}
      </section>
      <AssignClueModal
        open={assignOpen}
        clue={assignTarget}
        onCancel={() => {
          setAssignOpen(false)
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={(_updated, assignee) => {
          setAssignOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: `已分派给 ${assignee.displayName}` })
        }}
        onConflict={() => {
          setAssignOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void clueQuery.refetch()
        }}
      />
      <AssignClueModal
        open={reassignOpen}
        clue={assignTarget}
        mode="reassign"
        onCancel={() => {
          setReassignOpen(false)
          pendingRefocusRef.current = false
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={(_updated, assignee) => {
          setReassignOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: `已转派给 ${assignee.displayName}` })
        }}
        onConflict={() => {
          setReassignOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void clueQuery.refetch()
        }}
      />
      <SupervisionModal
        open={superviseOpen}
        target={superviseTarget}
        onCancel={() => {
          setSuperviseOpen(false)
          pendingRefocusRef.current = false
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={() => {
          setSuperviseOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: '已记录督办要求' })
        }}
        onConflict={() => {
          setSuperviseOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void clueQuery.refetch()
          void supervisionsQuery.refetch()
        }}
      />
      <ReturnToUnassignedModal
        open={returnOpen}
        clue={returnTarget}
        onCancel={() => {
          setReturnOpen(false)
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={() => {
          setReturnOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: '已退回未分派' })
        }}
        onConflict={() => {
          setReturnOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void clueQuery.refetch()
        }}
      />
      <CloseClueModal
        open={closeOpen && closeTarget !== null}
        clue={closeTarget}
        onCancel={() => {
          setCloseOpen(false)
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={() => {
          setCloseOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: '线索已结案' })
        }}
        onConflict={() => {
          setCloseOpen(false)
          pendingRefocusRef.current = true
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void clueQuery.refetch()
        }}
      />
    </>
  )
}

export default WorkbenchClueDetail
