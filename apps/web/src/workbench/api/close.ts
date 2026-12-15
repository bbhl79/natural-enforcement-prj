// 线索结案演示端点（#211 / SPEC §3、§4、§6）：
// - POST /api/workbench/clues/:clueId/close：仅主管，状态 unassigned / assigned / verifying；
//   请求体 `{ reason, disposition, expectedRevision }` 严格按契约校验（其他理由必填 1–500 说明、
//   转其他处理渠道必填 ≤500 说明、并入选填 ≤500 说明），失败返回 400 ValidationErrorSchema；
// - 写入 closeReason / closeDisposition / closedAt / closedBy，状态 → closed，revision 递增；
//   保留原承办人与 workspaceId，结案时承办人保留只读访问；状态冲突/过期 revision 返回 409 不覆盖；
// - 已结案/已转案不可再结案；无案件结案端点；其余动作端点按状态拒绝由各自处理器保证。
import {
  CloseClueRequestSchema,
  ClueRecordSchema,
  type ClueCloseDisposition,
  type ClueCloseReason,
  type ClueRecord,
} from '@ne/contracts'
import { canViewClue, resolveClueAccess } from '../access.js'
import { readRecordsStore, writeRecordsStore, type WorkbenchRecordsData } from '../records-store.js'
import {
  decodeSegment,
  forbiddenResponse,
  invalidJsonResponse,
  jsonResponse,
  notFoundResponse,
  readJsonBody,
  stateConflictResponse,
  zodValidationResponse,
  type WorkbenchApiContext,
} from './http.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CLUES_PREFIX = '/api/workbench/clues/'

function readRecords(ctx: WorkbenchApiContext): WorkbenchRecordsData {
  return readRecordsStore({ storage: ctx.storage, now: ctx.now }).data
}

function writeRecords(ctx: WorkbenchApiContext, data: WorkbenchRecordsData): void {
  writeRecordsStore(data, { storage: ctx.storage, now: ctx.now })
}

function findClue(data: WorkbenchRecordsData, clueId: string): ClueRecord | undefined {
  if (!UUID_PATTERN.test(clueId)) return undefined
  return data.clues.find((clue) => clue.id === clueId)
}

function normalizeReason(reason: ClueCloseReason): ClueCloseReason {
  return {
    kind: reason.kind,
    note: reason.note === null ? null : reason.note.trim(),
  }
}

function normalizeDisposition(disposition: ClueCloseDisposition): ClueCloseDisposition {
  return {
    kind: disposition.kind,
    detail: disposition.detail === null ? null : disposition.detail.trim(),
  }
}

async function closeClueResponse(ctx: WorkbenchApiContext, clueId: string): Promise<Response> {
  const initial = readRecords(ctx)
  const initialClue = findClue(initial, clueId)
  if (!initialClue || !canViewClue(ctx.actor, initialClue)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = CloseClueRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读：状态/可见性/revision 复核，冲突返回 409 不覆盖最新状态。
  const data = readRecords(ctx)
  const clue = findClue(data, clueId)
  if (!clue || !canViewClue(ctx.actor, clue)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()
  if (!resolveClueAccess(ctx.actor, clue).actions.closeClue.enabled) {
    return stateConflictResponse(clue)
  }
  if (clue.revision !== body.expectedRevision) return stateConflictResponse(clue)

  const updated: ClueRecord = {
    ...clue,
    status: 'closed',
    closeReason: normalizeReason(body.reason),
    closeDisposition: normalizeDisposition(body.disposition),
    closedAt: ctx.now,
    closedBy: ctx.actor.id,
    revision: clue.revision + 1,
    updatedAt: ctx.now,
  }
  const validated = ClueRecordSchema.parse(updated)
  writeRecords(ctx, {
    ...data,
    clues: data.clues.map((item) => (item.id === clue.id ? validated : item)),
  })
  return jsonResponse(validated, 200)
}

export async function handleClueCloseApiRequest(
  ctx: WorkbenchApiContext,
): Promise<Response | null> {
  const pathname = ctx.url.pathname
  if (!pathname.startsWith(CLUES_PREFIX)) return null
  const rest = pathname.slice(CLUES_PREFIX.length)
  const segments = rest.split('/')
  if (segments.length !== 2 || !segments[0] || segments[1] !== 'close') return null
  if (ctx.method !== 'POST') return null
  const clueId = decodeSegment(segments[0])
  if (clueId === null) return notFoundResponse()
  return closeClueResponse(ctx, clueId)
}
