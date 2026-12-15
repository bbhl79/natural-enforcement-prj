// 工作台记录列表（#199 基础版）：
// - 数据来自 RTK Query 的演示端点（GET /api/workbench/actor + /api/workbench/records）；
// - 主管/办案人员按角色显示对应空态；加载只替换表格区并保留页头、工具栏与表头；
// - 失败显示 ErrorNotice「列表加载失败」+「重试」，筛选条件（query props）保持不变；
// - 行目标唯一由 workspaceId 是否为空决定（workbenchRecordTargetPath）；
// - 标题是真实 <a href>（可新标签打开/键盘聚焦），行内按钮阻止冒泡且独立可聚焦；
// - 每个非空单元格带 data-label，窄屏表头收起后由样式生成列名。
// 筛选/搜索/分页控件与身份切换器装配由后续票（#200/#198/#202）接入。
import type { ReactNode, Ref } from 'react'
import { Button } from 'antd'
import {
  workbenchRecordTargetPath,
  workbenchStatusLabel,
  type DemoActor,
  type WorkbenchRecordSummary,
  type WorkbenchRecordsQueryParams,
} from '@ne/contracts'
import { useGetWorkbenchActorQuery, useGetWorkbenchRecordsQuery } from '../api.js'
import { formatLocalTime } from '../lib/format.js'
import { EmptyState } from '../ui/EmptyState.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { PageHeader } from '../ui/PageHeader.js'
import { StatusTag, type StatusTone } from '../ui/StatusTag.js'

const COLUMNS = [
  { key: 'recordNo', label: '编号' },
  { key: 'title', label: '标题' },
  { key: 'categoryStatus', label: '类别与状态' },
  { key: 'source', label: '线索来源/违法类型' },
  { key: 'assignee', label: '承办人' },
  { key: 'supervision', label: '督办' },
  { key: 'updatedAt', label: '更新时间' },
  { key: 'actions', label: '操作' },
] as const

const SUPERVISOR_EMPTY_TEXT = '暂无线索，可点击右上角『模拟接收线索』开始演示'
const HANDLER_EMPTY_TEXT = '暂无分配给您的线索或案件'
const FILTERED_EMPTY_TEXT = '未找到符合条件的记录'

export interface WorkbenchListProps {
  /** 列表查询参数（#200 负责与 URL query 双向同步后传入） */
  query?: WorkbenchRecordsQueryParams
  /** 工具栏筛选控件占位（#200 接入；加载/失败时保持挂载） */
  toolbarSlot?: ReactNode
  /** 页头右侧额外操作 */
  headerExtra?: ReactNode
  /** 页面 h1 引用（路由层在切换/刷新后移焦） */
  headingRef?: Ref<HTMLHeadingElement>
  /** 导航切换：父级可传入路由跳转；缺省 pushState + popstate */
  onNavigate?: (path: string) => void
  /** 主管「模拟接收线索」入口（#202 接入弹窗） */
  onSimulateReceive?: () => void
  /** 筛选空态「清除筛选」（#200 接入） */
  onClearFilters?: () => void
  /** 行内操作区（#202 扩展分派/转派/督办/结案；缺省只提供「查看」） */
  rowActions?: (record: WorkbenchRecordSummary) => ReactNode
}

function defaultNavigate(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

function navigateTo(path: string, onNavigate?: (path: string) => void): void {
  if (onNavigate) {
    onNavigate(path)
    return
  }
  defaultNavigate(path)
}

function statusTone(status: WorkbenchRecordSummary['status']): StatusTone {
  switch (status) {
    case 'unassigned':
      return 'warning'
    case 'closed':
      return 'success'
    case 'converted':
      return 'neutral'
    default:
      return 'brand'
  }
}

function categoryLabel(recordType: WorkbenchRecordSummary['recordType']): string {
  return recordType === 'case' ? '案件' : '线索'
}

function RecordRow({
  record,
  onNavigate,
  rowActions,
}: {
  record: WorkbenchRecordSummary
  onNavigate?: (path: string) => void
  rowActions?: (record: WorkbenchRecordSummary) => ReactNode
}) {
  const target = workbenchRecordTargetPath(record)
  const openRecord = () => navigateTo(target, onNavigate)

  return (
    <div
      className="ne-table__row ne-workbench__row"
      role="row"
      data-testid={`workbench-row-${record.recordNo}`}
      data-record-id={record.id}
      data-record-type={record.recordType}
      onClick={openRecord}
    >
      <div className="ne-table__primary" data-label="编号" role="cell">
        {record.recordNo}
      </div>
      <div className="ne-workbench__title" data-label="标题" role="cell">
        <a
          className="ne-workbench__title-link"
          href={target}
          title={record.title}
          onClick={(event) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            ) {
              return
            }
            event.preventDefault()
            event.stopPropagation()
            openRecord()
          }}
        >
          {record.title}
        </a>
      </div>
      <div className="ne-workbench__category" data-label="类别与状态" role="cell">
        <span className="ne-workbench__category-label">{categoryLabel(record.recordType)}</span>
        <StatusTag tone={statusTone(record.status)}>{workbenchStatusLabel(record.status)}</StatusTag>
      </div>
      <div className="ne-workbench__source" data-label="线索来源/违法类型" role="cell">
        {record.sourceLabel}
      </div>
      <div className="ne-workbench__assignee" data-label="承办人" role="cell">
        {record.assignee?.displayName ?? '—'}
      </div>
      <div className="ne-workbench__supervision" data-label="督办" role="cell">
        {formatLocalTime(record.latestSupervisionAt)}
      </div>
      <div className="ne-workbench__updated" data-label="更新时间" role="cell">
        {formatLocalTime(record.updatedAt)}
      </div>
      <div
        className="ne-workbench__actions"
        data-label="操作"
        role="cell"
        onClick={(event) => event.stopPropagation()}
      >
        {rowActions ? (
          rowActions(record)
        ) : (
          <Button
            size="small"
            autoInsertSpace={false}
            className="ne-workbench__action"
            aria-label={`查看 ${record.recordNo} ${record.title}`}
            onClick={(event) => {
              event.stopPropagation()
              openRecord()
            }}
          >
            查看
          </Button>
        )}
      </div>
    </div>
  )
}

function StateRow({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <div className="ne-table__row ne-workbench__state-row" role="row" data-testid={testId}>
      <div className="ne-workbench__state" data-label="状态" role="cell">
        {children}
      </div>
    </div>
  )
}

function WorkbenchListShell({
  actor,
  toolbarSlot,
  headerExtra,
  headingRef,
  onSimulateReceive,
  children,
}: {
  actor: DemoActor | null
  toolbarSlot?: ReactNode
  headerExtra?: ReactNode
  headingRef?: Ref<HTMLHeadingElement>
  onSimulateReceive?: () => void
  children: ReactNode
}) {
  const showSimulateReceive = actor?.demoRole === 'supervisor'
  return (
    <div className="ne-workbench" data-testid="workbench-list" data-actor-role={actor?.demoRole ?? 'unknown'}>
      <PageHeader
        title="线索与案件工作台"
        titleRef={headingRef}
        titleTabIndex={-1}
        titleTestId="workbench-title"
        description="按角色查看线索与案件记录，进入对应线索详情或办案工作区。"
        extra={
          <>
            {headerExtra}
            {showSimulateReceive ? (
              <Button type="primary" onClick={() => onSimulateReceive?.()}>
                模拟接收线索
              </Button>
            ) : null}
          </>
        }
      />
      <section className="ne-card ne-workbench__card">
        <div className="ne-card__body ne-workbench__body">
          <div className="ne-toolbar ne-workbench__toolbar" data-testid="workbench-toolbar">
            {toolbarSlot}
          </div>
          <div className="ne-table ne-table--workbench" role="table" aria-label="线索与案件列表">
            <div className="ne-table__head" role="row">
              {COLUMNS.map((column) => (
                <div key={column.key} role="columnheader">
                  {column.label}
                </div>
              ))}
            </div>
            {children}
          </div>
        </div>
      </section>
    </div>
  )
}

function hasActiveFilters(query: WorkbenchRecordsQueryParams): boolean {
  return Boolean(
    query.q?.trim() || query.quick || query.status || query.assignee,
  )
}

function WorkbenchListForActor({
  actor,
  query = {},
  toolbarSlot,
  headerExtra,
  headingRef,
  onNavigate,
  onSimulateReceive,
  onClearFilters,
  rowActions,
}: WorkbenchListProps & { actor: DemoActor }) {
  // 重新挂载/身份切换后强制刷新；isFetching 期间只显示加载态，不渲染上一身份/上一查询的行。
  const recordsQuery = useGetWorkbenchRecordsQuery(query, { refetchOnMountOrArgChange: true })

  let body: ReactNode
  if (recordsQuery.isFetching) {
    body = (
      <StateRow testId="workbench-list-loading">
        <span role="status" aria-live="polite">
          加载中…
        </span>
      </StateRow>
    )
  } else if (recordsQuery.isError) {
    body = (
      <StateRow testId="workbench-list-error-row">
        <ErrorNotice testId="workbench-list-error">列表加载失败</ErrorNotice>
        <Button autoInsertSpace={false} onClick={() => void recordsQuery.refetch()}>
            重试
          </Button>
      </StateRow>
    )
  } else {
    const items = recordsQuery.data?.items ?? []
    if (items.length === 0) {
      const filtered = hasActiveFilters(query)
      body = (
        <StateRow testId="workbench-list-empty">
          {filtered ? (
            <div className="ne-workbench__empty">
              <EmptyState>{FILTERED_EMPTY_TEXT}</EmptyState>
              {onClearFilters ? <Button onClick={onClearFilters}>清除筛选</Button> : null}
            </div>
          ) : (
            <EmptyState>
              {actor.demoRole === 'supervisor' ? SUPERVISOR_EMPTY_TEXT : HANDLER_EMPTY_TEXT}
            </EmptyState>
          )}
        </StateRow>
      )
    } else {
      body = items.map((record) => (
        <RecordRow
          key={`${record.recordType}:${record.id}`}
          record={record}
          onNavigate={onNavigate}
          rowActions={rowActions}
        />
      ))
    }
  }

  return (
    <WorkbenchListShell
      actor={actor}
      toolbarSlot={toolbarSlot}
      headerExtra={headerExtra}
      headingRef={headingRef}
      onSimulateReceive={onSimulateReceive}
    >
      {body}
    </WorkbenchListShell>
  )
}

export function WorkbenchList(props: WorkbenchListProps) {
  const actorQuery = useGetWorkbenchActorQuery()

  if (actorQuery.data && !actorQuery.isFetching) {
    // key=actor.id：身份变化即重建内部列表查询，新身份数据就绪前不渲染上一身份的行
    return <WorkbenchListForActor key={actorQuery.data.id} actor={actorQuery.data} {...props} />
  }

  return (
    <WorkbenchListShell
      actor={null}
      toolbarSlot={props.toolbarSlot}
      headerExtra={props.headerExtra}
      headingRef={props.headingRef}
      onSimulateReceive={props.onSimulateReceive}
    >
      {actorQuery.isError && !actorQuery.isFetching ? (
        <StateRow testId="workbench-list-error-row">
          <ErrorNotice testId="workbench-list-error">列表加载失败</ErrorNotice>
          <Button autoInsertSpace={false} onClick={() => void actorQuery.refetch()}>
            重试
          </Button>
        </StateRow>
      ) : (
        <StateRow testId="workbench-list-loading">
          <span role="status" aria-live="polite">
            加载中…
          </span>
        </StateRow>
      )}
    </WorkbenchListShell>
  )
}

export default WorkbenchList
