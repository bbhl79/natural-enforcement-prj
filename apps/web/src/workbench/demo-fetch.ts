// 工作台本地演示 fetch（#199 / 规格 §3、§4、§6）：
// - 只接管 /api/workbench/* 请求，其余（/auth/*、/api/admin/*、/health 等）原样透传给真实 fetch；
// - 鉴权在 HTTP 边界检查 Authorization: Bearer 令牌（为空直接 401，不要求读内存态）；
// - 身份来自 sessionStorage 演示 actor 键（缺省/非法回退主管，忽略客户端身份参数）；
// - GET /api/workbench/actor 与 GET /api/workbench/records：按角色投影、过滤、稳定排序、偏移分页；
//   非法/越权 query 逐项静默回退，绝不扩大可见范围；响应与请求查询都过同一套 zod 契约。
import {
  CLUE_SOURCE_LABELS,
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
  DemoActorSchema,
  PAGE_SIZE_OPTIONS,
  WorkbenchRecordSummaryPageSchema,
  type ClueRecord,
  type DemoActor,
  type SupervisionRecord,
  type WorkbenchConversationExceptionSwitch,
  type WorkbenchQuickFilter,
  type WorkbenchRecordSummary,
  type WorkbenchStatusFilter,
  type WorkbenchView,
} from '@ne/contracts'
import type { RefreshOutcome } from '../session/refresh.js'
import { resolveDemoActor } from './actor.js'
import { handleClueCloseApiRequest } from './api/close.js'
import { handleClueApiRequest } from './api/clues.js'
import { handleConversationApiRequest } from './api/conversations.js'
import { handleConvertToCaseApiRequest } from './api/convert-to-case.js'
import { handleDeliverableApiRequest } from './api/deliverables.js'
import { handleReassignSupervisionApiRequest } from './api/reassign-supervision.js'
import { handleWorkspaceApiRequest } from './api/workspaces.js'
import { bootstrapWorkbenchDemoStorage } from './bootstrap.js'
import {
  createConversationRuntime,
  type ConversationRuntime,
} from './conversation-runtime.js'
import { readRecordsStore, type WorkbenchRecordsData } from './records-store.js'
import { createWorkbenchSessionGuard } from './session-guard.js'
import {
  DemoStorageError,
  resolveLocalStorage,
  resolveSessionStorage,
} from './storage.js'

export interface WorkbenchDemoFetchOptions {
  /** 非 /api/workbench/* 请求与真实认证边界的底层真实 fetch（测试注入 spy；缺省全局 fetch） */
  realFetch?: typeof fetch
  localStorage?: Storage
  sessionStorage?: Storage
  /** 备份时间戳/种子时间覆盖；测试可注入固定值 */
  now?: () => string
  /** 会话守卫的访问令牌来源覆盖（缺省读页内存 accessToken()） */
  getAccessToken?: () => string | null
  /** 会话守卫的静默刷新实现覆盖（缺省 browser-refresh refreshAccess） */
  refreshAccess?: (fetchImpl: typeof fetch) => Promise<RefreshOutcome>
  /** 对话无头运行时的一次性异常开关（确定性失败注入；不新增产品调试面板） */
  conversationExceptionSwitches?: readonly WorkbenchConversationExceptionSwitch[]
}

const WORKBENCH_PATH_PREFIX = '/api/workbench'
const WORKS_STATUS_FILTERS: readonly WorkbenchStatusFilter[] = [
  'unassigned',
  'assigned',
  'verifying',
  'in_progress',
  'closed',
]
const WORKS_QUICK_FILTERS: readonly WorkbenchQuickFilter[] = [
  'unassigned',
  'assigned',
  'verifying',
  'mine',
]
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function baseOrigin(): string {
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
  ) {
    return window.location.origin
  }
  return 'http://localhost'
}

function requestUrl(input: RequestInfo | URL): URL {
  if (typeof input === 'string') return new URL(input, baseOrigin())
  if (input instanceof URL) return new URL(input.href)
  return new URL(input.url, baseOrigin())
}

function isWorkbenchPath(pathname: string): boolean {
  return pathname === WORKBENCH_PATH_PREFIX || pathname.startsWith(`${WORKBENCH_PATH_PREFIX}/`)
}

function requestHeaders(input: RequestInfo | URL, init?: RequestInit): Headers {
  if (init?.headers !== undefined) return new Headers(init.headers)
  if (typeof Request !== 'undefined' && input instanceof Request) return new Headers(input.headers)
  return new Headers()
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  const method = init?.method ?? (typeof Request !== 'undefined' && input instanceof Request ? input.method : 'GET')
  return method.toUpperCase()
}

function bearerToken(headers: Headers): string | null {
  const raw = headers.get('authorization')
  if (!raw) return null
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim())
  if (!match) return null
  const token = (match[1] ?? '').trim()
  return token.length > 0 ? token : null
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function errorResponse(status: number, message: string, code?: string): Response {
  const error = status === 401 ? 'Unauthorized' : status === 404 ? 'Not Found' : 'Error'
  return jsonResponse(
    {
      statusCode: status,
      error,
      message,
      ...(code ? { code } : {}),
    },
    status,
  )
}

function parseView(raw: string | null): WorkbenchView {
  return raw === 'active' || raw === 'closed' || raw === 'all' ? raw : 'active'
}

function parseQuick(raw: string | null, actor: DemoActor): WorkbenchQuickFilter | null {
  if (raw === null || !(WORKS_QUICK_FILTERS as readonly string[]).includes(raw)) return null
  const quick = raw as WorkbenchQuickFilter
  if (actor.demoRole === 'supervisor') return quick
  // 办案人员只提供「待受理」「我在办的」；其余值视为越权/非法参数，静默忽略。
  return quick === 'assigned' || quick === 'mine' ? quick : null
}

function parseStatus(raw: string | null): WorkbenchStatusFilter | null {
  if (raw === null || !(WORKS_STATUS_FILTERS as readonly string[]).includes(raw)) return null
  return raw as WorkbenchStatusFilter
}

function parseAssignee(raw: string | null, actor: DemoActor): string | null {
  if (actor.demoRole !== 'supervisor') return null
  if (raw === null || !UUID_PATTERN.test(raw)) return null
  return raw
}

function parseSearch(raw: string | null): string | null {
  if (raw === null || raw.length > 200) return null
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed.toLowerCase() : null
}

function parsePage(raw: string | null): number {
  if (raw === null) return DEFAULT_PAGE
  const value = Number(raw)
  return Number.isInteger(value) && value >= 1 ? value : DEFAULT_PAGE
}

function parsePageSize(raw: string | null): number {
  if (raw === null) return DEFAULT_PAGE_SIZE
  const value = Number(raw)
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(value) ? value : DEFAULT_PAGE_SIZE
}

interface WorkbenchRow {
  readonly summary: WorkbenchRecordSummary
  readonly assigneeId: string | null
  readonly searchText: string
}

function latestSupervisionAt(
  supervisions: readonly SupervisionRecord[],
  targetType: 'clue' | 'case',
  targetId: string,
): string | null {
  let latest: string | null = null
  for (const item of supervisions) {
    if (item.targetType !== targetType || item.targetId !== targetId) continue
    if (latest === null || Date.parse(item.createdAt) > Date.parse(latest)) {
      latest = item.createdAt
    }
  }
  return latest
}

function laterTimestamp(a: string | null, b: string | null): string | null {
  if (a === null) return b
  if (b === null) return a
  return Date.parse(b) > Date.parse(a) ? b : a
}

function displaySourceLabel(illegalType: string | null, source: ClueRecord['source']): string {
  return illegalType !== null && illegalType.trim().length > 0 ? illegalType : CLUE_SOURCE_LABELS[source]
}

function buildRows(data: WorkbenchRecordsData): WorkbenchRow[] {
  const actorMap = new Map(data.actors.map((actor) => [actor.id, actor]))
  const clueMap = new Map(data.clues.map((clue) => [clue.id, clue]))
  const rows: WorkbenchRow[] = []

  for (const clue of data.clues) {
    // 已转案线索在列表三个视图中均不占行
    if (clue.status === 'converted') continue
    const assignee = clue.assigneeId ? actorMap.get(clue.assigneeId) : undefined
    const sourceLabel = displaySourceLabel(clue.illegalType, clue.source)
    rows.push({
      summary: {
        recordType: 'clue',
        id: clue.id,
        recordNo: clue.clueNo,
        title: clue.title,
        status: clue.status,
        sourceLabel,
        illegalType: clue.illegalType,
        assignee: assignee ? { id: assignee.id, displayName: assignee.displayName } : null,
        latestSupervisionAt: latestSupervisionAt(data.supervisions, 'clue', clue.id),
        workspaceId: clue.workspaceId,
        receivedAt: clue.receivedAt,
        updatedAt: clue.updatedAt,
      },
      assigneeId: clue.assigneeId,
      searchText: [clue.clueNo, clue.title, clue.illegalType ?? '', CLUE_SOURCE_LABELS[clue.source]]
        .join('\n')
        .toLowerCase(),
    })
  }

  for (const item of data.cases) {
    const sourceClue = clueMap.get(item.sourceClueId)
    const assignee = item.assigneeId ? actorMap.get(item.assigneeId) : undefined
    const illegalType = sourceClue?.illegalType ?? null
    const sourceLabel = sourceClue
      ? displaySourceLabel(sourceClue.illegalType, sourceClue.source)
      : '未知来源'
    rows.push({
      summary: {
        recordType: 'case',
        id: item.id,
        recordNo: item.caseNo,
        title: item.title,
        status: item.status,
        sourceLabel,
        illegalType,
        assignee: assignee ? { id: assignee.id, displayName: assignee.displayName } : null,
        // 转案沿用来源线索的督办记录：最新督办时间取案件与来源线索督办中较晚者。
        latestSupervisionAt: laterTimestamp(
          latestSupervisionAt(data.supervisions, 'case', item.id),
          latestSupervisionAt(data.supervisions, 'clue', item.sourceClueId),
        ),
        workspaceId: item.workspaceId,
        // 案件行由同一工作区的来源线索行切换而来，接收时间沿用来源线索；缺失时回退案件创建时间
        receivedAt: sourceClue?.receivedAt ?? item.createdAt,
        updatedAt: item.updatedAt,
      },
      assigneeId: item.assigneeId,
      searchText: [
        item.caseNo,
        item.title,
        illegalType ?? '',
        sourceClue ? CLUE_SOURCE_LABELS[sourceClue.source] : '',
      ]
        .join('\n')
        .toLowerCase(),
    })
  }
  return rows
}

function isActiveStatus(status: WorkbenchRecordSummary['status']): boolean {
  return status === 'unassigned' || status === 'assigned' || status === 'verifying' || status === 'in_progress'
}

function compareRows(a: WorkbenchRow, b: WorkbenchRow): number {
  const byUpdated = Date.parse(b.summary.updatedAt) - Date.parse(a.summary.updatedAt)
  if (byUpdated !== 0) return byUpdated
  const byReceived = Date.parse(b.summary.receivedAt) - Date.parse(a.summary.receivedAt)
  if (byReceived !== 0) return byReceived
  return a.summary.recordNo.localeCompare(b.summary.recordNo)
}

function recordsResponse(
  data: WorkbenchRecordsData,
  actor: DemoActor,
  url: URL,
): Response {
  const params = url.searchParams
  const view = parseView(params.get('view'))
  const quick = parseQuick(params.get('quick'), actor)
  const status = parseStatus(params.get('status'))
  const assignee = parseAssignee(params.get('assignee'), actor)
  const search = parseSearch(params.get('q'))
  const page = parsePage(params.get('page'))
  const pageSize = parsePageSize(params.get('pageSize'))

  // 角色可见范围先于一切过滤：主管全部；办案人员仅本人承办（含期间已结案），未分派仅主管可见。
  const scoped = buildRows(data).filter(
    (row) => actor.demoRole === 'supervisor' || row.assigneeId === actor.id,
  )

  const filtered = scoped.filter((row) => {
    const summary = row.summary
    if (view === 'active' && !isActiveStatus(summary.status)) return false
    if (view === 'closed' && summary.status !== 'closed') return false
    if (quick !== null) {
      if (quick === 'unassigned' && summary.status !== 'unassigned') return false
      if (quick === 'assigned' && summary.status !== 'assigned') return false
      if (quick === 'verifying' && summary.status !== 'verifying') return false
      if (quick === 'mine') {
        if (actor.demoRole === 'supervisor') {
          if (row.assigneeId !== actor.id) return false
        } else if (summary.status !== 'verifying' && summary.status !== 'in_progress') {
          return false
        }
      }
    }
    if (status !== null && summary.status !== status) return false
    if (assignee !== null && row.assigneeId !== assignee) return false
    if (search !== null && !row.searchText.includes(search)) return false
    return true
  })

  const sorted = [...filtered].sort(compareRows)
  const total = sorted.length
  const start = (page - 1) * pageSize
  const items = sorted.slice(start, start + pageSize).map((row) => row.summary)
  const payload = WorkbenchRecordSummaryPageSchema.parse({ items, total, page, pageSize })
  return jsonResponse(payload, 200)
}

/**
 * 创建演示 fetch：只拦截 `/api/workbench/*`，其余请求原样交给 realFetch。
 * 外层再经会话守卫（#201）：真实 `/auth/me` 确认、401 刷新失败回登录兜底。
 * 显式装配于 main.tsx（setApiFetch），不做任何环境/开关自动探测。
 */
export function createWorkbenchDemoFetch(options: WorkbenchDemoFetchOptions = {}): typeof fetch {
  const realFetch: typeof fetch =
    options.realFetch ??
    ((input, init) => {
      if (typeof globalThis.fetch !== 'function') {
        return Promise.reject(new Error('真实 fetch 不可用'))
      }
      return globalThis.fetch(input, init)
    })

  const runtime = createConversationRuntime({
    now: options.now,
    conversationExceptionSwitches: options.conversationExceptionSwitches,
  })
  const demoFetch = createWorkbenchDemoHandler(options, realFetch, runtime)
  return createWorkbenchSessionGuard({
    demoFetch,
    realFetch,
    getAccessToken: options.getAccessToken,
    refreshAccess: options.refreshAccess,
  })
}

function createWorkbenchDemoHandler(
  options: WorkbenchDemoFetchOptions,
  realFetch: typeof fetch,
  runtime: ConversationRuntime,
): typeof fetch {
  return async function workbenchDemoFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    let url: URL
    try {
      url = requestUrl(input)
    } catch {
      return realFetch(input, init)
    }
    if (!isWorkbenchPath(url.pathname)) return realFetch(input, init)

    // HTTP 边界鉴权：只认 Authorization: Bearer；为空/缺失直接 401，不返回演示数据。
    if (bearerToken(requestHeaders(input, init)) === null) {
      return errorResponse(401, '未认证或访问令牌为空')
    }

    let local: Storage
    let session: Storage
    try {
      local = options.localStorage ?? resolveLocalStorage()
      session = options.sessionStorage ?? resolveSessionStorage()
    } catch (error) {
      // 存储不可用不伪装成 HTTP 500：抛出结构化 DemoStorageError 交给 UI 兜底。
      if (error instanceof DemoStorageError) throw error
      throw new DemoStorageError('unavailable', '本地演示存储不可用', { cause: error })
    }

    const actor = resolveDemoActor(session)
    const method = requestMethod(input, init)

    // 首次工作台请求初始化种子（仅 meta 缺失时写；已初始化/损坏不覆盖）。
    try {
      bootstrapWorkbenchDemoStorage({ storage: local, now: options.now?.() })
    } catch (error) {
      if (error instanceof DemoStorageError) throw error
      throw new DemoStorageError('unavailable', '演示数据初始化失败', { cause: error })
    }

    // 刷新中断收口：新页面内无头运行时首次请求时把遗留 streaming 助手消息转为 stopped。
    runtime.reconcileStreamingMessages(local)

    if (method === 'GET' && url.pathname === '/api/workbench/actor') {
      return jsonResponse(DemoActorSchema.parse(actor), 200)
    }

    if (method === 'GET' && url.pathname === '/api/workbench/records') {
      const read = readRecordsStore({ storage: local, now: options.now?.() })
      return recordsResponse(read.data, actor, url)
    }

    const apiContext = {
      url,
      method,
      actor,
      storage: local,
      now: options.now ? options.now() : new Date().toISOString(),
      input,
      init,
    }
    const conversationResponse = await handleConversationApiRequest(apiContext, runtime)
    if (conversationResponse !== null) return conversationResponse

    const reassignSupervisionResponse = await handleReassignSupervisionApiRequest(apiContext)
    if (reassignSupervisionResponse !== null) return reassignSupervisionResponse

    const convertToCaseResponse = await handleConvertToCaseApiRequest(apiContext)
    if (convertToCaseResponse !== null) return convertToCaseResponse

    const workspaceResponse = await handleWorkspaceApiRequest(apiContext)
    if (workspaceResponse !== null) return workspaceResponse

    const deliverableResponse = await handleDeliverableApiRequest(apiContext)
    if (deliverableResponse !== null) return deliverableResponse

    const clueCloseResponse = await handleClueCloseApiRequest(apiContext)
    if (clueCloseResponse !== null) return clueCloseResponse

    const clueResponse = await handleClueApiRequest(apiContext)
    if (clueResponse !== null) return clueResponse

    return errorResponse(404, '工作台接口不存在')
  }
}
