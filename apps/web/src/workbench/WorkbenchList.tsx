// 工作台记录列表（#199 基础 + #200 筛选/搜索/分页/URL 同步）：
// - 数据来自 RTK Query 的演示端点（GET /api/workbench/actor + /api/workbench/records）；
// - 列表状态 view/quick/status/assignee/q/page/pageSize 与 URL query 双向同步：
//   默认值省略、筛选/搜索/翻页用 replaceState（不堆历史）、行点击用 pushState；
//   非法/越权 query 按角色静默回退，sessionStorage 按 userId 记录回退后的实际列表地址；
// - 主管：视图 Tab、4 个快捷筛选、状态下拉、承办人下拉、搜索、分页；
//   办案人员：视图 Tab、待受理/我在办的、状态下拉、搜索、分页，不出现也不请求承办人目录；
// - 加载只替换表格区并保留页头、工具栏与表头；失败显示 ErrorNotice「列表加载失败」+「重试」；
// - 当前页因状态变更空出时自动回退；页码为 1 则空态；
// - 行目标唯一由 workspaceId 是否为空决定；标题是真实 <a href>；行内按钮阻止冒泡；
// - 最近查看行在当前结果页时以 aria-current="true" 标识；筛选 replaceState 不移动焦点/不改标题。
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { Button, Input, Pagination, Select, Tabs } from 'antd'
import {
  WORKBENCH_ROUTES,
  workbenchRecordTargetPath,
  workbenchStatusLabel,
  type DemoActor,
  type PageSize,
  type WorkbenchQuickFilter,
  type WorkbenchRecordSummary,
  type WorkbenchRecordsQueryParams,
  type WorkbenchStatusFilter,
  type WorkbenchView,
} from '@ne/contracts'
import {
  useGetWorkbenchActorQuery,
  useGetWorkbenchRecordsQuery,
  useLazyGetWorkbenchCaseQuery,
  useLazyGetWorkbenchClueQuery,
} from '../api.js'
import { formatLocalTime } from '../lib/format.js'
import { EmptyState } from '../ui/EmptyState.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { PageHeader } from '../ui/PageHeader.js'
import { StatusTag } from '../ui/StatusTag.js'
import {
  hasActiveListFilters,
  normalizeWorkbenchListState,
  parseWorkbenchListQuery,
  toRecordsApiParams,
  workbenchListPath,
  workbenchQuickFilterOptions,
  WORKBENCH_STATUS_FILTER_OPTIONS,
  WORKBENCH_VIEW_OPTIONS,
  type WorkbenchListQueryState,
} from './list-query.js'
import { resolveDemoActor } from './actor.js'
import { WORKBENCH_STATE_CONFLICT_TEXT, workbenchStatusTone } from './workbench-ui.js'
import { resolveWorkbenchSummaryAccess } from './access.js'
import {
  readRecentViewedRecord,
  writeRecentViewedRecord,
  writeWorkbenchListContext,
  type RecentViewedRecord,
} from './list-context.js'
import { WORKBENCH_SEED_ACTOR_LIST } from './seeds.js'
import { failureOfError, failureText } from '../session/failure.js'
import {
  AssignClueModal,
  CloseClueModal,
  SimulateReceiveClueModal,
  SupervisionModal,
  type AssignClueModalTarget,
  type CloseClueModalTarget,
  type SupervisionModalTarget,
} from './WorkbenchDialogs.js'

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

const SEARCH_MAX_LENGTH = 200
const SEARCH_TOO_LONG_TEXT = '搜索关键字不能超过 200 字，请缩短后再搜索。'

type RowActionKind = 'assign' | 'reassign' | 'supervise' | 'close'

function rowActionKey(record: WorkbenchRecordSummary, action: RowActionKind): string {
  return `${record.recordType}:${record.id}:${action}`
}

const SUPERVISOR_EMPTY_TEXT = '暂无线索，可点击『模拟接收线索』开始演示'
const HANDLER_EMPTY_TEXT = '暂无分配给您的线索或案件'
const FILTERED_EMPTY_TEXT = '未找到符合条件的记录'

const ASSIGNEE_OPTIONS = WORKBENCH_SEED_ACTOR_LIST.map((actor) => ({
  value: actor.id,
  label: actor.displayName,
}))

export interface WorkbenchListProps {
  /** 组件测试/受控初始化用：缺省从当前 URL query 解析并双向同步 */
  query?: WorkbenchRecordsQueryParams
  /** 工具栏额外内容（团队元素；加载/失败时保持挂载） */
  toolbarSlot?: ReactNode
  /** 页头右侧额外操作 */
  headerExtra?: ReactNode
  /** 页面 h1 引用（路由层在切换/刷新后移焦） */
  headingRef?: Ref<HTMLHeadingElement>
  /** 导航切换：父级可传入路由跳转；缺省 pushState + popstate */
  onNavigate?: (path: string) => void
  /** 主管「模拟接收线索」入口（传入时覆盖内置弹窗；缺省打开内置弹窗） */
  onSimulateReceive?: (trigger?: HTMLElement | null) => void
  /** 「清除筛选」回调（工具栏与筛选空态共用；内部同时清除 URL 筛选） */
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


function categoryLabel(recordType: WorkbenchRecordSummary['recordType']): string {
  return recordType === 'case' ? '案件' : '线索'
}

function isRecentViewedRow(
  record: WorkbenchRecordSummary,
  recent: RecentViewedRecord | null,
): boolean {
  if (recent === null) return false
  if (record.recordType === recent.recordType && record.id === recent.id) return true
  // 已转案线索不占行：溯源返回时若对应案件仍在当前结果页，高亮同一工作区的案件行。
  return recent.workspaceId !== null && record.workspaceId === recent.workspaceId
}

function RecordRow({
  record,
  isCurrent,
  onNavigate,
  onRecordOpened,
  rowActions,
}: {
  record: WorkbenchRecordSummary
  isCurrent: boolean
  onNavigate?: (path: string) => void
  onRecordOpened?: (record: WorkbenchRecordSummary) => void
  rowActions?: (record: WorkbenchRecordSummary) => ReactNode
}) {
  const target = workbenchRecordTargetPath(record)
  const openRecord = () => {
    onRecordOpened?.(record)
    navigateTo(target, onNavigate)
  }

  return (
    <div
      className={
        isCurrent
          ? 'ne-table__row ne-workbench__row ne-workbench__row--current'
          : 'ne-table__row ne-workbench__row'
      }
      role="row"
      aria-current={isCurrent ? 'true' : undefined}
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
            if (event.defaultPrevented) return
            if (
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            ) {
              onRecordOpened?.(record)
              event.stopPropagation()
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
        <StatusTag tone={workbenchStatusTone(record.status)}>{workbenchStatusLabel(record.status)}</StatusTag>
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
  footer,
  busy = false,
  feedback,
  children,
}: {
  actor: DemoActor | null
  toolbarSlot?: ReactNode
  headerExtra?: ReactNode
  headingRef?: Ref<HTMLHeadingElement>
  onSimulateReceive?: (trigger?: HTMLElement | null) => void
  footer?: ReactNode
  busy?: boolean
  feedback?: ReactNode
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
              <Button
                type="primary"
                onClick={(event) => onSimulateReceive?.(event.currentTarget)}
              >
                模拟接收线索
              </Button>
            ) : null}
          </>
        }
      />
      <section className="ne-card ne-workbench__card">
        <div className="ne-card__body ne-workbench__body">
          {feedback}
          <div className="ne-toolbar ne-workbench__toolbar" data-testid="workbench-toolbar">
            {toolbarSlot}
          </div>
          <div
            className="ne-table ne-table--workbench"
            role="table"
            aria-label="线索与案件列表"
            aria-busy={busy ? 'true' : undefined}
          >
            <div className="ne-table__head" role="row">
              {COLUMNS.map((column) => (
                <div key={column.key} role="columnheader">
                  {column.label}
                </div>
              ))}
            </div>
            {children}
          </div>
          {footer}
        </div>
      </section>
    </div>
  )
}

interface WorkbenchListToolbarProps {
  actor: DemoActor
  queryState: WorkbenchListQueryState
  searchDraft: string
  searchError: string | null
  onSearchDraftChange: (value: string) => void
  onSearchSubmit: () => void
  onClearSearch: () => void
  onUpdateFilters: (
    patch: Partial<Pick<WorkbenchListQueryState, 'view' | 'quick' | 'status' | 'assignee' | 'q'>>,
  ) => void
  showClearFilters: boolean
  onClearFilters: () => void
  extra?: ReactNode
}

function WorkbenchListToolbar({
  actor,
  queryState,
  searchDraft,
  searchError,
  onSearchDraftChange,
  onSearchSubmit,
  onClearSearch,
  onUpdateFilters,
  showClearFilters,
  onClearFilters,
  extra,
}: WorkbenchListToolbarProps) {
  const quickOptions = workbenchQuickFilterOptions(actor.demoRole)
  const isSupervisor = actor.demoRole === 'supervisor'
  const searchErrorId = useId()

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    onSearchSubmit()
  }
  const handleEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    if (event.nativeEvent.isComposing) {
      event.preventDefault()
      return
    }
    event.preventDefault()
    onSearchSubmit()
  }

  return (
    <>
      <div className="ne-workbench__filters">
        <Tabs
          className="ne-workbench__views"
          size="small"
          activeKey={queryState.view}
          onChange={(key) => onUpdateFilters({ view: key as WorkbenchView })}
          items={WORKBENCH_VIEW_OPTIONS.map((option) => ({
            key: option.value,
            label: option.label,
          }))}
        />
        <div className="ne-workbench__quick" role="group" aria-label="快捷筛选">
          {quickOptions.map((option) => {
            const active = queryState.quick === option.value
            return (
              <Button
                key={option.value}
                htmlType="button"
                size="small"
                autoInsertSpace={false}
                type={active ? 'primary' : 'default'}
                aria-pressed={active}
                onClick={() =>
                  onUpdateFilters({ quick: active ? null : (option.value as WorkbenchQuickFilter) })
                }
              >
                {option.label}
              </Button>
            )
          })}
        </div>
        <Select<WorkbenchStatusFilter>
          className="ne-workbench__select"
          aria-label="状态筛选"
          placeholder="状态"
          allowClear
          value={queryState.status ?? undefined}
          options={WORKBENCH_STATUS_FILTER_OPTIONS.map((option) => ({
            value: option.value,
            label: option.label,
          }))}
          onChange={(value) => onUpdateFilters({ status: value ?? null })}
        />
        {isSupervisor ? (
          <Select<string>
            className="ne-workbench__select"
            aria-label="承办人筛选"
            placeholder="承办人"
            allowClear
            value={queryState.assignee ?? undefined}
            options={ASSIGNEE_OPTIONS}
            onChange={(value) => onUpdateFilters({ assignee: value ?? null })}
          />
        ) : null}
        <form
          className="ne-workbench__search"
          role="search"
          aria-label="搜索线索与案件"
          onSubmit={handleSubmit}
        >
          <Input
            className="ne-workbench__search-input"
            type="search"
            aria-label="搜索关键字"
            placeholder="搜索编号、标题、线索来源或违法类型"
            maxLength={SEARCH_MAX_LENGTH}
            aria-invalid={searchError !== null ? true : undefined}
            aria-describedby={searchError !== null ? searchErrorId : undefined}
            value={searchDraft}
            onChange={(event) => onSearchDraftChange(event.target.value)}
            onKeyDown={handleEnter}
          />
          <Button htmlType="submit" autoInsertSpace={false}>
            搜索
          </Button>
          {searchDraft !== '' || queryState.q !== null ? (
            <Button htmlType="button" autoInsertSpace={false} onClick={onClearSearch}>
              清空搜索
            </Button>
          ) : null}
        </form>
        {showClearFilters ? (
          <Button
            className="ne-workbench__clear-filters"
            htmlType="button"
            autoInsertSpace={false}
            data-testid="workbench-clear-filters"
            onClick={onClearFilters}
          >
            清除筛选
          </Button>
        ) : null}
        {searchError !== null ? (
          <p
            id={searchErrorId}
            className="ne-workbench__search-error"
            role="alert"
            data-testid="workbench-search-error"
          >
            {searchError}
          </p>
        ) : null}
      </div>
      {extra}
    </>
  )
}

function WorkbenchListForActor({
  actor,
  query: initialQuery,
  toolbarSlot,
  headerExtra,
  headingRef,
  onNavigate,
  onSimulateReceive,
  onClearFilters,
  rowActions,
}: WorkbenchListProps & { actor: DemoActor }) {
  const [queryState, setQueryState] = useState<WorkbenchListQueryState>(() =>
    initialQuery
      ? normalizeWorkbenchListState(initialQuery, actor.demoRole)
      : parseWorkbenchListQuery(window.location.search, actor.demoRole),
  )
  const [searchDraft, setSearchDraft] = useState(() => queryState.q ?? '')
  const [searchError, setSearchError] = useState<string | null>(null)
  const [recentViewed, setRecentViewed] = useState<RecentViewedRecord | null>(() =>
    readRecentViewedRecord(actor.id),
  )
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null,
  )
  const pendingRowActionsRef = useRef<Set<string>>(new Set())
  const [pendingRowActions, setPendingRowActions] = useState<ReadonlySet<string>>(() => new Set())
  const [simulateOpen, setSimulateOpen] = useState(false)
  const [assignTarget, setAssignTarget] = useState<AssignClueModalTarget | null>(null)
  const [reassignTarget, setReassignTarget] = useState<AssignClueModalTarget | null>(null)
  const [superviseTarget, setSuperviseTarget] = useState<SupervisionModalTarget | null>(null)
  const [closeTarget, setCloseTarget] = useState<CloseClueModalTarget | null>(null)
  const modalTriggerRef = useRef<HTMLElement | null>(null)
  const [triggerClueDetail] = useLazyGetWorkbenchClueQuery()
  const [triggerCaseDetail] = useLazyGetWorkbenchCaseQuery()

  const canonicalPath = useMemo(() => workbenchListPath(queryState), [queryState])
  const apiParams = useMemo(() => toRecordsApiParams(queryState), [queryState])

  const commitQuery = useCallback(
    (nextInput: WorkbenchListQueryState) => {
      const next = normalizeWorkbenchListState(nextInput, actor.demoRole)
      setQueryState(next)
      const path = workbenchListPath(next)
      if (window.location.pathname === WORKBENCH_ROUTES.list) {
        if (`${window.location.pathname}${window.location.search}` !== path) {
          window.history.replaceState(null, '', path)
        }
      }
      if (resolveDemoActor().id === actor.id) {
        writeWorkbenchListContext(actor.id, path)
      }
    },
    [actor.id, actor.demoRole],
  )

  const resolveSearchDraft = useCallback(():
    | { ok: true; q: string | null }
    | { ok: false } => {
    const trimmed = searchDraft.trim()
    if (trimmed.length > SEARCH_MAX_LENGTH) {
      setSearchError(SEARCH_TOO_LONG_TEXT)
      return { ok: false }
    }
    setSearchError(null)
    return { ok: true, q: trimmed.length > 0 ? trimmed : null }
  }, [searchDraft])

  const handleSearchDraftChange = useCallback((value: string) => {
    setSearchDraft(value)
    setSearchError(value.trim().length > SEARCH_MAX_LENGTH ? SEARCH_TOO_LONG_TEXT : null)
  }, [])

  const updateFilters = useCallback(
    (
      patch: Partial<Pick<WorkbenchListQueryState, 'view' | 'quick' | 'status' | 'assignee' | 'q'>>,
    ) => {
      const resolved = resolveSearchDraft()
      if (!resolved.ok) return
      const nextQ = patch.q !== undefined ? patch.q : resolved.q
      setSearchDraft(nextQ ?? '')
      setFeedback(null)
      commitQuery(
        normalizeWorkbenchListState(
          { ...queryState, ...patch, q: nextQ, page: 1 },
          actor.demoRole,
        ),
      )
    },
    [resolveSearchDraft, commitQuery, queryState, actor.demoRole],
  )

  const applySearch = useCallback(() => {
    const resolved = resolveSearchDraft()
    if (!resolved.ok) return
    setSearchDraft(resolved.q ?? '')
    setFeedback(null)
    commitQuery(
      normalizeWorkbenchListState({ ...queryState, q: resolved.q, page: 1 }, actor.demoRole),
    )
  }, [resolveSearchDraft, queryState, commitQuery, actor.demoRole])

  const clearSearch = useCallback(() => {
    setSearchError(null)
    setSearchDraft('')
    setFeedback(null)
    commitQuery(
      normalizeWorkbenchListState({ ...queryState, q: null, page: 1 }, actor.demoRole),
    )
  }, [queryState, commitQuery, actor.demoRole])

  const clearFilters = useCallback(() => {
    setSearchError(null)
    setSearchDraft('')
    setFeedback(null)
    commitQuery(
      normalizeWorkbenchListState(
        { ...queryState, quick: null, status: null, assignee: null, q: null, page: 1 },
        actor.demoRole,
      ),
    )
    onClearFilters?.()
  }, [queryState, commitQuery, actor.demoRole, onClearFilters])

  const handlePaginationChange = useCallback(
    (nextPage: number, nextPageSize?: number) => {
      const resolved = resolveSearchDraft()
      if (!resolved.ok) return
      const pageSize = (nextPageSize ?? queryState.pageSize) as PageSize
      setSearchDraft(resolved.q ?? '')
      setFeedback(null)
      if (resolved.q !== queryState.q) {
        commitQuery(
          normalizeWorkbenchListState(
            { ...queryState, q: resolved.q, page: 1, pageSize },
            actor.demoRole,
          ),
        )
        return
      }
      if (pageSize !== queryState.pageSize) {
        commitQuery(
          normalizeWorkbenchListState({ ...queryState, page: 1, pageSize }, actor.demoRole),
        )
      } else {
        commitQuery(
          normalizeWorkbenchListState({ ...queryState, page: nextPage }, actor.demoRole),
        )
      }
    },
    [resolveSearchDraft, queryState, commitQuery, actor.demoRole],
  )

  const handleRecordOpened = useCallback(
    (record: WorkbenchRecordSummary) => {
      const viewed: RecentViewedRecord = {
        recordType: record.recordType,
        id: record.id,
        workspaceId: record.workspaceId,
      }
      writeRecentViewedRecord(actor.id, viewed)
      setRecentViewed(viewed)
    },
    [actor.id],
  )

  // 首次显示与状态变化时：规范化 URL（replaceState，不堆历史）并记录该用户的列表地址。
  // 身份已切换但旧身份组件尚未卸载时不得回写旧用户上下文。
  useEffect(() => {
    if (resolveDemoActor().id !== actor.id) return
    if (window.location.pathname === WORKBENCH_ROUTES.list) {
      if (`${window.location.pathname}${window.location.search}` !== canonicalPath) {
        window.history.replaceState(null, '', canonicalPath)
      }
    }
    writeWorkbenchListContext(actor.id, canonicalPath)
  }, [actor.id, canonicalPath])

  // 浏览器前进/后退（同一列表组件仍挂载时）或身份切换后恢复 URL query。
  useEffect(() => {
    const handlePopState = () => {
      if (window.location.pathname !== WORKBENCH_ROUTES.list) return
      const next = parseWorkbenchListQuery(window.location.search, actor.demoRole)
      setQueryState(next)
      setSearchError(null)
      setSearchDraft(next.q ?? '')
      setFeedback(null)
      setRecentViewed(readRecentViewedRecord(actor.id))
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [actor.id, actor.demoRole])

  // 重新挂载/身份切换后强制刷新；isFetching 期间只显示加载态，不渲染上一身份/上一查询的行。
  const recordsQuery = useGetWorkbenchRecordsQuery(apiParams, {
    refetchOnMountOrArgChange: true,
  })
  const data = recordsQuery.data
  const pendingPageFallback = Boolean(
    !recordsQuery.isFetching &&
      !recordsQuery.isError &&
      data !== undefined &&
      data.items.length === 0 &&
      queryState.page > 1,
  )

  // 当前页最后一条因状态变更移出当前视图时自动回退（页码为 1 时仍走空态）。
  useEffect(() => {
    if (!pendingPageFallback || data === undefined) return
    const lastPage = Math.max(1, Math.ceil(data.total / queryState.pageSize))
    const nextPage = Math.max(1, Math.min(queryState.page - 1, lastPage))
    if (nextPage !== queryState.page) {
      commitQuery(normalizeWorkbenchListState({ ...queryState, page: nextPage }, actor.demoRole))
    }
  }, [pendingPageFallback, data, queryState, commitQuery, actor.demoRole])

  const beginRowAction = useCallback((key: string): boolean => {
    if (pendingRowActionsRef.current.has(key)) return false
    pendingRowActionsRef.current.add(key)
    setPendingRowActions(new Set(pendingRowActionsRef.current))
    return true
  }, [])

  const endRowAction = useCallback((key: string): void => {
    if (!pendingRowActionsRef.current.delete(key)) return
    setPendingRowActions(new Set(pendingRowActionsRef.current))
  }, [])

  const returnFocusToTrigger = () => {
    const trigger = modalTriggerRef.current
    if (trigger && trigger.isConnected) trigger.focus()
  }

  const handleSimulateClick = (trigger?: HTMLElement | null) => {
    if (onSimulateReceive) {
      onSimulateReceive()
      return
    }
    modalTriggerRef.current =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    setFeedback(null)
    setSimulateOpen(true)
  }

  const openAssignForRecord = async (
    record: WorkbenchRecordSummary,
    trigger: HTMLElement | null,
  ): Promise<void> => {
    const key = rowActionKey(record, 'assign')
    if (!beginRowAction(key)) return
    modalTriggerRef.current = trigger
    setFeedback(null)
    try {
      const detail = await triggerClueDetail(record.id).unwrap()
      if (detail.status !== 'unassigned') {
        setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
        void recordsQuery.refetch()
        return
      }
      setAssignTarget({
        id: detail.id,
        clueNo: detail.clueNo,
        title: detail.title,
        revision: detail.revision,
        currentAssigneeId: detail.assigneeId,
      })
    } catch (caught) {
      const failure = failureOfError(caught)
      if (failure.status === 404 || failure.status === 409) {
        setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
        void recordsQuery.refetch()
      } else {
        setFeedback({ tone: 'error', text: failureText(failure) })
      }
    } finally {
      endRowAction(key)
    }
  }

  const handleDetailActionFailure = (caught: unknown): void => {
    const failure = failureOfError(caught)
    if (failure.status === 404 || failure.status === 409) {
      setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
      void recordsQuery.refetch()
    } else {
      setFeedback({ tone: 'error', text: failureText(failure) })
    }
  }

  const openReassignForRecord = async (
    record: WorkbenchRecordSummary,
    trigger: HTMLElement | null,
  ): Promise<void> => {
    const key = rowActionKey(record, 'reassign')
    if (!beginRowAction(key)) return
    modalTriggerRef.current = trigger
    setFeedback(null)
    try {
      if (record.recordType === 'clue') {
        const detail = await triggerClueDetail(record.id).unwrap()
        if (detail.status !== 'assigned' && detail.status !== 'verifying') {
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void recordsQuery.refetch()
          return
        }
        setReassignTarget({
          targetType: 'clue',
          id: detail.id,
          clueNo: detail.clueNo,
          title: detail.title,
          revision: detail.revision,
          currentAssigneeId: detail.assigneeId,
        })
      } else {
        const detail = await triggerCaseDetail(record.id).unwrap()
        if (detail.status !== 'in_progress') {
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void recordsQuery.refetch()
          return
        }
        setReassignTarget({
          targetType: 'case',
          id: detail.id,
          clueNo: detail.caseNo,
          title: detail.title,
          revision: detail.revision,
          currentAssigneeId: detail.assigneeId,
        })
      }
    } catch (caught) {
      handleDetailActionFailure(caught)
    } finally {
      endRowAction(key)
    }
  }

  const openSuperviseForRecord = async (
    record: WorkbenchRecordSummary,
    trigger: HTMLElement | null,
  ): Promise<void> => {
    const key = rowActionKey(record, 'supervise')
    if (!beginRowAction(key)) return
    modalTriggerRef.current = trigger
    setFeedback(null)
    try {
      if (record.recordType === 'clue') {
        const detail = await triggerClueDetail(record.id).unwrap()
        if (detail.status !== 'assigned' && detail.status !== 'verifying') {
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void recordsQuery.refetch()
          return
        }
        setSuperviseTarget({
          targetType: 'clue',
          targetId: detail.id,
          recordNo: detail.clueNo,
          title: detail.title,
          revision: detail.revision,
        })
      } else {
        const detail = await triggerCaseDetail(record.id).unwrap()
        if (detail.status !== 'in_progress') {
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void recordsQuery.refetch()
          return
        }
        setSuperviseTarget({
          targetType: 'case',
          targetId: detail.id,
          recordNo: detail.caseNo,
          title: detail.title,
          revision: detail.revision,
        })
      }
    } catch (caught) {
      handleDetailActionFailure(caught)
    } finally {
      endRowAction(key)
    }
  }

  const openCloseForRecord = async (
    record: WorkbenchRecordSummary,
    trigger: HTMLElement | null,
  ): Promise<void> => {
    const key = rowActionKey(record, 'close')
    if (!beginRowAction(key)) return
    modalTriggerRef.current = trigger
    setFeedback(null)
    try {
      const detail = await triggerClueDetail(record.id).unwrap()
      if (
        detail.status !== 'unassigned' &&
        detail.status !== 'assigned' &&
        detail.status !== 'verifying'
      ) {
        setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
        void recordsQuery.refetch()
        return
      }
      setCloseTarget({
        id: detail.id,
        clueNo: detail.clueNo,
        title: detail.title,
        revision: detail.revision,
        hasWorkspace: detail.workspaceId !== null,
      })
    } catch (caught) {
      handleDetailActionFailure(caught)
    } finally {
      endRowAction(key)
    }
  }

  const renderDefaultRowActions = (record: WorkbenchRecordSummary): ReactNode => {
    const target = workbenchRecordTargetPath(record)
    const openRecord = () => {
      handleRecordOpened(record)
      navigateTo(target, onNavigate)
    }
    const access = resolveWorkbenchSummaryAccess(actor, record)
    const assignPending = pendingRowActions.has(rowActionKey(record, 'assign'))
    const reassignPending = pendingRowActions.has(rowActionKey(record, 'reassign'))
    const closePending = pendingRowActions.has(rowActionKey(record, 'close'))
    const supervisePending = pendingRowActions.has(rowActionKey(record, 'supervise'))
    return (
      <>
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
        {access.listActions.assign ? (
          <Button
            size="small"
            autoInsertSpace={false}
            className="ne-workbench__action"
            aria-label={`分派 ${record.recordNo} ${record.title}`}
            loading={assignPending}
            disabled={assignPending}
            onClick={(event) => {
              event.stopPropagation()
              const trigger = event.currentTarget
              void openAssignForRecord(record, trigger)
            }}
          >
            分派
          </Button>
        ) : null}
        {access.listActions.reassign ? (
          <Button
            size="small"
            autoInsertSpace={false}
            className="ne-workbench__action"
            aria-label={`转派 ${record.recordNo} ${record.title}`}
            loading={reassignPending}
            disabled={reassignPending}
            onClick={(event) => {
              event.stopPropagation()
              const trigger = event.currentTarget
              void openReassignForRecord(record, trigger)
            }}
          >
            转派
          </Button>
        ) : null}
        {access.listActions.close ? (
          <Button
            size="small"
            autoInsertSpace={false}
            danger
            className="ne-workbench__action"
            aria-label={`结案 ${record.recordNo} ${record.title}`}
            loading={closePending}
            disabled={closePending}
            onClick={(event) => {
              event.stopPropagation()
              const trigger = event.currentTarget
              void openCloseForRecord(record, trigger)
            }}
          >
            结案
          </Button>
        ) : null}
        {access.listActions.supervise ? (
          <Button
            size="small"
            autoInsertSpace={false}
            className="ne-workbench__action"
            aria-label={`督办 ${record.recordNo} ${record.title}`}
            loading={supervisePending}
            disabled={supervisePending}
            onClick={(event) => {
              event.stopPropagation()
              const trigger = event.currentTarget
              void openSuperviseForRecord(record, trigger)
            }}
          >
            督办
          </Button>
        ) : null}
      </>
    )
  }

  const busy = recordsQuery.isFetching || pendingPageFallback
  let body: ReactNode
  if (busy) {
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
    const items = data?.items ?? []
    if (items.length === 0) {
      const filtered = hasActiveListFilters(queryState)
      body = (
        <StateRow testId="workbench-list-empty">
          {filtered ? (
            <div className="ne-workbench__empty">
              <EmptyState>{FILTERED_EMPTY_TEXT}</EmptyState>
              <Button onClick={clearFilters}>清除筛选</Button>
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
          isCurrent={isRecentViewedRow(record, recentViewed)}
          onNavigate={onNavigate}
          onRecordOpened={handleRecordOpened}
          rowActions={rowActions ?? renderDefaultRowActions}
        />
      ))
    }
  }

  const pagination =
    !busy && !recordsQuery.isError && data !== undefined ? (
      <nav className="ne-workbench__pagination" aria-label="列表分页" data-testid="workbench-pagination">
        <Pagination
          current={data.page}
          pageSize={data.pageSize}
          total={data.total}
          pageSizeOptions={[10, 20, 50]}
          showSizeChanger
          showTotal={(total) => `共 ${total} 条`}
          onChange={handlePaginationChange}
        />
      </nav>
    ) : null

  const toolbar = (
    <WorkbenchListToolbar
      actor={actor}
      queryState={queryState}
      searchDraft={searchDraft}
      searchError={searchError}
      onSearchDraftChange={handleSearchDraftChange}
      onSearchSubmit={applySearch}
      onClearSearch={clearSearch}
      onUpdateFilters={updateFilters}
      showClearFilters={hasActiveListFilters(queryState)}
      onClearFilters={clearFilters}
      extra={toolbarSlot}
    />
  )

  const feedbackNode = feedback ? (
    <div
      className={
        feedback.tone === 'error'
          ? 'ne-workbench__feedback ne-workbench__feedback--error ne-workbench__feedback--sticky'
          : 'ne-workbench__feedback ne-workbench__feedback--sticky'
      }
      role={feedback.tone === 'error' ? 'alert' : 'status'}
      data-testid="workbench-feedback"
    >
      {feedback.text}
    </div>
  ) : null

  return (
    <>
      <WorkbenchListShell
        actor={actor}
        toolbarSlot={toolbar}
        headerExtra={headerExtra}
        headingRef={headingRef}
        onSimulateReceive={handleSimulateClick}
        footer={pagination}
        busy={busy}
        feedback={feedbackNode}
      >
        {body}
      </WorkbenchListShell>
      <SimulateReceiveClueModal
        open={simulateOpen}
        onCancel={() => {
          setSimulateOpen(false)
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={() => {
          setSimulateOpen(false)
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: '已模拟接收线索，待分派' })
        }}
        onConflict={() => {
          setSimulateOpen(false)
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void recordsQuery.refetch()
        }}
      />
      <AssignClueModal
        open={assignTarget !== null}
        clue={assignTarget}
        onCancel={() => {
          setAssignTarget(null)
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={(_clue, assignee) => {
          setAssignTarget(null)
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: `已分派给 ${assignee.displayName}` })
        }}
        onConflict={() => {
          setAssignTarget(null)
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void recordsQuery.refetch()
        }}
      />
      <AssignClueModal
        open={reassignTarget !== null}
        clue={reassignTarget}
        mode="reassign"
        onCancel={() => {
          setReassignTarget(null)
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={(_record, assignee) => {
          setReassignTarget(null)
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: `已转派给 ${assignee.displayName}` })
        }}
        onConflict={() => {
          setReassignTarget(null)
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void recordsQuery.refetch()
        }}
      />
      <SupervisionModal
        open={superviseTarget !== null}
        target={superviseTarget}
        onCancel={() => {
          setSuperviseTarget(null)
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={() => {
          setSuperviseTarget(null)
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: '已记录督办要求' })
        }}
        onConflict={() => {
          setSuperviseTarget(null)
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void recordsQuery.refetch()
        }}
      />
      <CloseClueModal
        open={closeTarget !== null}
        clue={closeTarget}
        onCancel={() => {
          setCloseTarget(null)
          returnFocusToTrigger()
        }}
        onAfterClose={returnFocusToTrigger}
        onSuccess={() => {
          setCloseTarget(null)
          returnFocusToTrigger()
          setFeedback({ tone: 'success', text: '线索已结案' })
        }}
        onConflict={() => {
          setCloseTarget(null)
          returnFocusToTrigger()
          setFeedback({ tone: 'error', text: WORKBENCH_STATE_CONFLICT_TEXT })
          void recordsQuery.refetch()
        }}
      />
    </>
  )
}

export function WorkbenchList(props: WorkbenchListProps) {
  const actorQuery = useGetWorkbenchActorQuery()

  // 首次挂载在列表路由即按当前演示 userId 记录规范化后的实际地址（不必等待 actor 请求返回）。
  useEffect(() => {
    if (window.location.pathname !== WORKBENCH_ROUTES.list) return
    const actor = resolveDemoActor()
    const parsed = parseWorkbenchListQuery(window.location.search, actor.demoRole)
    const path = workbenchListPath(parsed)
    if (`${window.location.pathname}${window.location.search}` !== path) {
      window.history.replaceState(null, '', path)
    }
    writeWorkbenchListContext(actor.id, path)
  }, [])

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
      busy={!actorQuery.isError}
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
