// 工作台列表 query 解析/规范化（#200）：URL query 与 API query 同名同义、默认值省略、
// 非法/越权参数按角色静默回退，不扩大可见范围。
import { describe, expect, it } from 'vitest'
import {
  buildWorkbenchListSearch,
  hasActiveListFilters,
  normalizeWorkbenchListState,
  parseWorkbenchListQuery,
  toRecordsApiParams,
  workbenchListPath,
  workbenchQuickFilterOptions,
  WORKBENCH_STATUS_FILTER_OPTIONS,
  WORKBENCH_VIEW_OPTIONS,
} from '../src/workbench/list-query.js'

const DEFAULT_STATE = {
  view: 'active',
  quick: null,
  status: null,
  assignee: null,
  q: null,
  page: 1,
  pageSize: 20,
} as const

const HANDLER_ID = 'a0000000-0000-4000-8000-000000000002'
const OTHER_ID = 'b0000000-0000-4000-8000-000000000001'

describe('列表 query 解析与规范化', () => {
  it('缺省 query 回退默认值（在办、第 1 页、每页 20 条、无筛选）', () => {
    expect(parseWorkbenchListQuery('', 'supervisor')).toEqual(DEFAULT_STATE)
    expect(parseWorkbenchListQuery('?', 'handler')).toEqual(DEFAULT_STATE)
  })

  it('解析合法 view / quick / status / assignee / q / page / pageSize', () => {
    const state = parseWorkbenchListQuery(
      `?view=all&quick=verifying&status=in_progress&assignee=${HANDLER_ID}&q=%20%E9%9D%9E%E6%B3%95%20&page=3&pageSize=10`,
      'supervisor',
    )
    expect(state).toEqual({
      view: 'all',
      quick: 'verifying',
      status: 'in_progress',
      assignee: HANDLER_ID,
      q: '非法',
      page: 3,
      pageSize: 10,
    })
    expect(hasActiveListFilters(state)).toBe(true)
  })

  it('非法值静默回退：未知 view/quick/status、converted、非 UUID assignee、非法 page/pageSize/q', () => {
    expect(
      parseWorkbenchListQuery(
        `?view=bogus&quick=bogus&status=converted&assignee=not-uuid&q=${'x'.repeat(201)}&page=0&pageSize=15`,
        'supervisor',
      ),
    ).toEqual(DEFAULT_STATE)
    expect(parseWorkbenchListQuery('?page=abc&pageSize=abc', 'supervisor')).toEqual(DEFAULT_STATE)
    expect(parseWorkbenchListQuery('?q=%20%20', 'supervisor')).toEqual(DEFAULT_STATE)
    expect(
      parseWorkbenchListQuery('?q=foo&page=-2&pageSize=50', 'supervisor'),
    ).toEqual({ ...DEFAULT_STATE, q: 'foo', pageSize: 50 })
  })

  it('办案人员携带 assignee、主管专属 quick 时静默丢弃，保留本人可用的 quick', () => {
    const withBogus = parseWorkbenchListQuery(
      `?assignee=${HANDLER_ID}&quick=unassigned&status=verifying&view=all`,
      'handler',
    )
    expect(withBogus).toEqual({
      ...DEFAULT_STATE,
      view: 'all',
      status: 'verifying',
    })
    expect(parseWorkbenchListQuery('?quick=verifying', 'handler').quick).toBeNull()
    expect(parseWorkbenchListQuery('?quick=assigned', 'handler').quick).toBe('assigned')
    expect(parseWorkbenchListQuery('?quick=mine', 'handler').quick).toBe('mine')
  })

  it('pageSize 只接受 10 / 20 / 50；默认值省略；字面量比较稳定', () => {
    for (const size of [10, 20, 50]) {
      expect(parseWorkbenchListQuery(`?pageSize=${size}`, 'supervisor').pageSize).toBe(size)
    }
    expect(parseWorkbenchListQuery('?pageSize=30', 'supervisor').pageSize).toBe(20)
  })
})

describe('列表 query 序列化与 API query 同名同义', () => {
  it('默认值省略；非默认值按固定顺序输出到 URL 与 API 参数', () => {
    expect(buildWorkbenchListSearch({ ...DEFAULT_STATE, page: 1, pageSize: 20 })).toBe('')
    expect(workbenchListPath({ ...DEFAULT_STATE, page: 1, pageSize: 20 })).toBe('/workbench')
    expect(toRecordsApiParams({ ...DEFAULT_STATE, page: 1, pageSize: 20 })).toEqual({})

    const state = {
      view: 'closed',
      quick: 'assigned',
      status: 'assigned',
      assignee: HANDLER_ID,
      q: '违法 建设',
      page: 2,
      pageSize: 50,
    } as const
    const search = buildWorkbenchListSearch(state)
    expect(search.startsWith('?')).toBe(true)
    expect(workbenchListPath(state)).toBe(`/workbench${search}`)
    const parsedUrl = new URLSearchParams(search.slice(1))
    expect(Object.fromEntries(parsedUrl)).toEqual({
      view: 'closed',
      quick: 'assigned',
      status: 'assigned',
      assignee: HANDLER_ID,
      q: '违法 建设',
      page: '2',
      pageSize: '50',
    })
    expect(toRecordsApiParams(state)).toEqual({
      view: 'closed',
      quick: 'assigned',
      status: 'assigned',
      assignee: HANDLER_ID,
      q: '违法 建设',
      page: 2,
      pageSize: 50,
    })
    expect(parseWorkbenchListQuery(search, 'supervisor')).toEqual(state)
  })

  it('规范化可合并部分更新，并保持角色约束', () => {
    const next = normalizeWorkbenchListState(
      { view: 'all', quick: 'mine', status: undefined, assignee: OTHER_ID, q: '  xs  ', page: 4, pageSize: 10 },
      'handler',
    )
    expect(next).toEqual({
      view: 'all',
      quick: 'mine',
      status: null,
      assignee: null,
      q: 'xs',
      page: 4,
      pageSize: 10,
    })
  })
})

describe('列表筛选选项文案与取值', () => {
  it('视图 Tab 为在办 / 已结案 / 全部；状态下拉仅 5 项且不含已转案', () => {
    expect(WORKBENCH_VIEW_OPTIONS).toEqual([
      { value: 'active', label: '在办' },
      { value: 'closed', label: '已结案' },
      { value: 'all', label: '全部' },
    ])
    expect(WORKBENCH_STATUS_FILTER_OPTIONS).toEqual([
      { value: 'unassigned', label: '未分派' },
      { value: 'assigned', label: '已分派' },
      { value: 'verifying', label: '核查中' },
      { value: 'in_progress', label: '办理中' },
      { value: 'closed', label: '结案' },
    ])
    expect(WORKBENCH_STATUS_FILTER_OPTIONS.some((option) => option.label === '已转案')).toBe(false)
  })

  it('快捷筛选按角色区分：主管四项；办案人员待受理 / 我在办的', () => {
    expect(workbenchQuickFilterOptions('supervisor')).toEqual([
      { value: 'unassigned', label: '待分派' },
      { value: 'assigned', label: '待受理' },
      { value: 'verifying', label: '核查中' },
      { value: 'mine', label: '我承办的' },
    ])
    expect(workbenchQuickFilterOptions('handler')).toEqual([
      { value: 'assigned', label: '待受理' },
      { value: 'mine', label: '我在办的' },
    ])
  })
})
