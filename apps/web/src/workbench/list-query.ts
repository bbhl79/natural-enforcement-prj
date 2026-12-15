// 工作台列表 query 规范化（#200 / 规格 §6）：
// URL query 与 GET /api/workbench/records 请求 query 同名同义：
//   view / quick / status / assignee / q / page / pageSize
// - 默认值（view=active、page=1、pageSize=20）在 URL 中省略；
// - 非法/越权值（办案人员带 assignee 或主管专属 quick、非法 view/quick/status、
//   非法 page/pageSize/q）静默回退默认，不报错、不扩大可见范围；
// - 序列化顺序固定，保证页面 URL、规范地址与 API 请求稳定可比较。
import {
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
  PAGE_SIZE_OPTIONS,
  WORKBENCH_QUICK_FILTERS,
  WORKBENCH_ROUTES,
  WORKBENCH_STATUS_FILTERS,
  WORKBENCH_STATUS_LABELS,
  WORKBENCH_VIEWS,
  type DemoRole,
  type PageSize,
  type WorkbenchQuickFilter,
  type WorkbenchRecordsQueryParams,
  type WorkbenchStatusFilter,
  type WorkbenchView,
} from '@ne/contracts'

export interface WorkbenchListQueryState {
  view: WorkbenchView
  quick: WorkbenchQuickFilter | null
  status: WorkbenchStatusFilter | null
  assignee: string | null
  q: string | null
  page: number
  pageSize: PageSize
}

export interface WorkbenchListQueryInput {
  view?: string | null
  quick?: string | null
  status?: string | null
  assignee?: string | null
  q?: string | null
  page?: number | string | null
  pageSize?: number | string | null
}

export interface WorkbenchListOption<T extends string> {
  readonly value: T
  readonly label: string
}

export const WORKBENCH_VIEW_OPTIONS: readonly WorkbenchListOption<WorkbenchView>[] = [
  { value: 'active', label: '在办' },
  { value: 'closed', label: '已结案' },
  { value: 'all', label: '全部' },
]

export const WORKBENCH_STATUS_FILTER_OPTIONS: readonly WorkbenchListOption<WorkbenchStatusFilter>[] =
  WORKBENCH_STATUS_FILTERS.map((value) => ({
    value,
    label: WORKBENCH_STATUS_LABELS[value],
  }))

const SUPERVISOR_QUICK_OPTIONS: readonly WorkbenchListOption<WorkbenchQuickFilter>[] = [
  { value: 'unassigned', label: '待分派' },
  { value: 'assigned', label: '待受理' },
  { value: 'verifying', label: '核查中' },
  { value: 'mine', label: '我承办的' },
]

const HANDLER_QUICK_OPTIONS: readonly WorkbenchListOption<WorkbenchQuickFilter>[] = [
  { value: 'assigned', label: '待受理' },
  { value: 'mine', label: '我在办的' },
]

export function workbenchQuickFilterOptions(
  role: DemoRole,
): readonly WorkbenchListOption<WorkbenchQuickFilter>[] {
  return role === 'supervisor' ? SUPERVISOR_QUICK_OPTIONS : HANDLER_QUICK_OPTIONS
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function parseEnum<T extends string>(raw: string | null | undefined, values: readonly T[]): T | null {
  if (raw === null || raw === undefined) return null
  return (values as readonly string[]).includes(raw) ? (raw as T) : null
}

function parsePageValue(raw: number | string | null | undefined): number {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_PAGE
  const value = typeof raw === 'number' ? raw : Number(raw)
  return Number.isInteger(value) && value >= 1 ? value : DEFAULT_PAGE
}

function parsePageSizeValue(raw: number | string | null | undefined): PageSize {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_PAGE_SIZE
  const value = typeof raw === 'number' ? raw : Number(raw)
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(value)
    ? (value as PageSize)
    : DEFAULT_PAGE_SIZE
}

/**
 * 按角色规范化列表状态：非法/越权筛选静默回退默认；
 * 办案人员只保留「待受理」(assigned) 与「我在办的」(mine)，始终丢弃 assignee。
 */
export function normalizeWorkbenchListState(
  input: WorkbenchListQueryInput,
  role: DemoRole,
): WorkbenchListQueryState {
  const view = parseEnum(input.view, WORKBENCH_VIEWS) ?? 'active'

  let quick = parseEnum(input.quick, WORKBENCH_QUICK_FILTERS)
  if (quick !== null) {
    if (role !== 'supervisor' && quick !== 'assigned' && quick !== 'mine') {
      quick = null
    }
  }

  const status = parseEnum(input.status, WORKBENCH_STATUS_FILTERS)

  let assignee: string | null = null
  if (
    role === 'supervisor' &&
    typeof input.assignee === 'string' &&
    UUID_PATTERN.test(input.assignee)
  ) {
    assignee = input.assignee
  }

  let q: string | null = null
  if (typeof input.q === 'string' && input.q.length <= 200) {
    const trimmed = input.q.trim()
    if (trimmed.length > 0) q = trimmed
  }

  return {
    view,
    quick,
    status,
    assignee,
    q,
    page: parsePageValue(input.page),
    pageSize: parsePageSizeValue(input.pageSize),
  }
}

/** 从 URL search（可带或不带 `?`）解析并按角色规范化。 */
export function parseWorkbenchListQuery(search: string, role: DemoRole): WorkbenchListQueryState {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  return normalizeWorkbenchListState(
    {
      view: params.get('view'),
      quick: params.get('quick'),
      status: params.get('status'),
      assignee: params.get('assignee'),
      q: params.get('q'),
      page: params.get('page'),
      pageSize: params.get('pageSize'),
    },
    role,
  )
}

/** 规范化列表状态的规范 query（默认值省略；无参数返回空串）。 */
export function buildWorkbenchListSearch(state: WorkbenchListQueryState): string {
  const params = new URLSearchParams()
  if (state.view !== 'active') params.set('view', state.view)
  if (state.quick !== null) params.set('quick', state.quick)
  if (state.status !== null) params.set('status', state.status)
  if (state.assignee !== null) params.set('assignee', state.assignee)
  if (state.q !== null) params.set('q', state.q)
  if (state.page !== DEFAULT_PAGE) params.set('page', String(state.page))
  if (state.pageSize !== DEFAULT_PAGE_SIZE) params.set('pageSize', String(state.pageSize))
  const search = params.toString()
  return search.length > 0 ? `?${search}` : ''
}

/** 列表规范地址（pathname + query）。 */
export function workbenchListPath(state: WorkbenchListQueryState): string {
  return `${WORKBENCH_ROUTES.list}${buildWorkbenchListSearch(state)}`
}

/** 传给 GET /api/workbench/records 的 query：与页面 URL 同名同义（默认值同样省略）。 */
export function toRecordsApiParams(state: WorkbenchListQueryState): WorkbenchRecordsQueryParams {
  const params: WorkbenchRecordsQueryParams = {}
  if (state.view !== 'active') params.view = state.view
  if (state.quick !== null) params.quick = state.quick
  if (state.status !== null) params.status = state.status
  if (state.assignee !== null) params.assignee = state.assignee
  if (state.q !== null) params.q = state.q
  if (state.page !== DEFAULT_PAGE) params.page = state.page
  if (state.pageSize !== DEFAULT_PAGE_SIZE) params.pageSize = state.pageSize
  return params
}

/** 是否存在除 view / page 以外的生效筛选（决定空态文案）。 */
export function hasActiveListFilters(state: WorkbenchListQueryState): boolean {
  return Boolean(state.q || state.quick || state.status || state.assignee)
}

/** 第 1 页状态（筛选/搜索变化时重置页码）。 */
export function withFirstPage(state: WorkbenchListQueryState): WorkbenchListQueryState {
  return state.page === DEFAULT_PAGE ? state : { ...state, page: DEFAULT_PAGE }
}
