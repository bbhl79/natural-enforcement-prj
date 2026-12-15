// 确认转案演示端点（#212 / SPEC §1、§4、§5）：
// - 仅主管、仅 verifying；同一工作区创建唯一 CaseRecord，线索 → converted、案件 → in_progress；
// - 默认沿用原承办人；工作区 ID、对话、消息、成果与历史版本原样沿用，仅回填 CaseWorkspace.caseId；
// - 同一 expectedRevision 重复点击/重试幂等返回 200 既有 CaseRecord，不新建第二套；
// - 过期 expectedRevision 且记录已转案返回 409 STATE_CONFLICT 并附带 caseId；
// - 可见性先于记录细节：办案人员访问未分派/他人记录 404，本人记录写越权 403。
import {
  CaseRecordSchema,
  CaseWorkspaceSchema,
  ClueRecordSchema,
  ConvertClueToCaseRequestSchema,
  WORKBENCH_ERROR_CODES,
  type CaseRecord,
  type ClueRecord,
} from '@ne/contracts'
import { canViewClue } from '../access.js'
import {
  readRecordsStore,
  writeRecordsStore,
  type WorkbenchRecordsData,
} from '../records-store.js'
import { readWorkspaceData, writeWorkspaceData } from '../workspace-store.js'
import {
  decodeSegment,
  forbiddenResponse,
  generateUuid,
  invalidJsonResponse,
  jsonResponse,
  notFoundResponse,
  readJsonBody,
  stateConflictResponse,
  workbenchError,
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

/** 案件标题默认沿用线索标题，去掉常见的「线索」后缀（与种子 E 一致）；不改变线索记录。 */
export function deriveCaseTitle(clueTitle: string): string {
  const trimmed = clueTitle.trim()
  if (trimmed.length > 2 && trimmed.endsWith('线索')) {
    const base = trimmed.slice(0, -2).trim()
    if (base.length > 0) return base
  }
  return trimmed
}

/** 案件编号 `AJ-<年>-<4 位序号>`：按当前年份在现有案件编号上取最大值 + 1，保证唯一。 */
function nextCaseNo(data: WorkbenchRecordsData, now: string): string {
  const year = now.slice(0, 4)
  const prefix = `AJ-${year}-`
  let max = 0
  for (const item of data.cases) {
    if (!item.caseNo.startsWith(prefix)) continue
    const value = Number(item.caseNo.slice(prefix.length))
    if (Number.isInteger(value) && value > max) max = value
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`
}

function existingCaseForClue(
  data: WorkbenchRecordsData,
  clue: ClueRecord,
): CaseRecord | undefined {
  const byId = clue.caseId
    ? data.cases.find((item) => item.id === clue.caseId)
    : undefined
  return byId ?? data.cases.find((item) => item.sourceClueId === clue.id)
}

function convertedConflictResponse(clue: ClueRecord, caseId: string): Response {
  return workbenchError(
    409,
    WORKBENCH_ERROR_CODES.STATE_CONFLICT,
    '记录状态已变更，请刷新后重试',
    {
      revision: clue.revision,
      status: clue.status,
      caseId,
    },
  )
}

async function convertClueToCaseResponse(
  ctx: WorkbenchApiContext,
  clueId: string,
): Promise<Response> {
  const initial = readRecords(ctx)
  const initialClue = findClue(initial, clueId)
  if (!initialClue || !canViewClue(ctx.actor, initialClue)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = ConvertClueToCaseRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读：按最新状态/可见性/revision 复核；并发重复只允许创建一套案件。
  const data = readRecords(ctx)
  const clue = findClue(data, clueId)
  if (!clue || !canViewClue(ctx.actor, clue)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()

  if (clue.status === 'converted' || clue.caseId !== null) {
    const existing = existingCaseForClue(data, clue)
    // 同一 expectedRevision 的重复点击/重试（线索恰好因转案递增 1 且未再变更）：幂等返回既有案件。
    if (existing && clue.revision === body.expectedRevision + 1) {
      return jsonResponse(CaseRecordSchema.parse(existing), 200)
    }
    const caseId = existing?.id ?? clue.caseId
    if (caseId) return convertedConflictResponse(clue, caseId)
    return stateConflictResponse(clue)
  }

  if (clue.status !== 'verifying') return stateConflictResponse(clue)
  if (clue.revision !== body.expectedRevision) return stateConflictResponse(clue)
  if (clue.workspaceId === null) return stateConflictResponse(clue)

  const workspaceRead = readWorkspaceData(clue.workspaceId, {
    storage: ctx.storage,
    now: ctx.now,
  })
  if (workspaceRead.status !== 'ok' || workspaceRead.data === null) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '工作区数据不可用，请重置演示数据后重试',
      { revision: clue.revision, status: clue.status },
    )
  }

  const caseId = generateUuid()
  const caseRecord = CaseRecordSchema.parse({
    id: caseId,
    caseNo: nextCaseNo(data, ctx.now),
    title: deriveCaseTitle(clue.title),
    sourceClueId: clue.id,
    sourceClueNo: clue.clueNo,
    workspaceId: clue.workspaceId,
    status: 'in_progress',
    assigneeId: clue.assigneeId,
    convertedAt: ctx.now,
    convertedBy: ctx.actor.id,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    revision: 1,
  })
  const updatedClue = ClueRecordSchema.parse({
    ...clue,
    status: 'converted',
    caseId,
    revision: clue.revision + 1,
    updatedAt: ctx.now,
  })
  const workspaceData = workspaceRead.data
  const updatedWorkspace = CaseWorkspaceSchema.parse({
    ...workspaceData.workspace,
    caseId,
    updatedAt: ctx.now,
    revision: workspaceData.workspace.revision + 1,
  })

  // 工作区聚合只回填 caseId/revision/updatedAt；对话、消息、成果与历史版本原样沿用，不复制、不换 ID。
  writeWorkspaceData(
    clue.workspaceId,
    { ...workspaceData, workspace: updatedWorkspace },
    { storage: ctx.storage, now: ctx.now },
  )
  writeRecords(ctx, {
    ...data,
    clues: data.clues.map((item) => (item.id === clue.id ? updatedClue : item)),
    cases: [...data.cases, caseRecord],
  })
  return jsonResponse(caseRecord, 200)
}

/**
 * 处理 `POST /api/workbench/clues/:clueId/convert-to-case`；
 * 不属于该路径或方法时返回 null，由外层 dispatcher 继续处理。
 */
export async function handleConvertToCaseApiRequest(
  ctx: WorkbenchApiContext,
): Promise<Response | null> {
  const pathname = ctx.url.pathname
  if (!pathname.startsWith(CLUES_PREFIX)) return null
  const rest = pathname.slice(CLUES_PREFIX.length)
  const segments = rest.split('/')
  if (segments.length !== 2 || segments[1] !== 'convert-to-case' || !segments[0]) return null
  if (ctx.method !== 'POST') return null
  const clueId = decodeSegment(segments[0])
  if (clueId === null) return notFoundResponse()
  return convertClueToCaseResponse(ctx, clueId)
}
