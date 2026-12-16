// 工作台线索详情 / 模拟接收 / 分派 / 退回未分派 / 承办人目录的演示 API 处理（#202）。
// 遵循 SPEC §3/§4：角色可见范围先于记录细节，404 防探测；revision 乐观并发；
// 409 STATE_CONFLICT 不覆盖最新状态；请求体严格 zod 校验并返回 ValidationErrorSchema。
import {
  AssignableUsersSchema,
  AssignClueRequestSchema,
  ClueDetailSchema,
  ClueRecordSchema,
  CreateClueRequestSchema,
  ReturnToUnassignedRequestSchema,
  type ClueRecord,
  type CreateClueRequest,
  type DemoActor,
} from '@ne/contracts'
import { canViewClue, resolveClueAccess } from '../access.js'
import {
  findClueRecord,
  readRecordsStore,
  writeRecordsStore,
  type WorkbenchRecordsData,
} from '../records-store.js'
import {
  decodeSegment,
  forbiddenResponse,
  generateUuid,
  invalidJsonResponse,
  jsonResponse,
  notFoundResponse,
  readJsonBody,
  stateConflictResponse,
  validationErrorResponse,
  zodValidationResponse,
  type WorkbenchApiContext,
} from './http.js'

function readData(ctx: WorkbenchApiContext): WorkbenchRecordsData {
  return readRecordsStore({ storage: ctx.storage, now: ctx.now }).data
}

function writeData(ctx: WorkbenchApiContext, data: WorkbenchRecordsData): void {
  writeRecordsStore(data, { storage: ctx.storage, now: ctx.now })
}

function nextClueNo(data: WorkbenchRecordsData, now: string): string {
  const year = now.slice(0, 4)
  const prefix = `XS-${year}-`
  let max = 0
  for (const clue of data.clues) {
    if (!clue.clueNo.startsWith(prefix)) continue
    const value = Number(clue.clueNo.slice(prefix.length))
    if (Number.isInteger(value) && value > max) max = value
  }
  return `${prefix}${String(max + 1).padStart(4, '0')}`
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function detailResponse(actor: DemoActor, clue: ClueRecord): Response {
  const accessMode = resolveClueAccess(actor, clue).accessMode
  return jsonResponse(ClueDetailSchema.parse({ ...clue, accessMode }), 200)
}

function assignableUsersResponse(ctx: WorkbenchApiContext): Response {
  if (ctx.actor.demoRole !== 'supervisor') return notFoundResponse()
  const data = readData(ctx)
  return jsonResponse(AssignableUsersSchema.parse(data.actors), 200)
}

async function createClueResponse(ctx: WorkbenchApiContext): Promise<Response> {
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()
  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = CreateClueRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body: CreateClueRequest = parsed.data
  const data = readData(ctx)
  const now = ctx.now
  const created: ClueRecord = {
    id: generateUuid(),
    clueNo: nextClueNo(data, now),
    title: body.title.trim(),
    source: body.source,
    sourceDetail: normalizeOptionalText(body.sourceDetail),
    illegalType: null,
    description: body.description.trim(),
    region: normalizeOptionalText(body.region),
    status: 'unassigned',
    assigneeId: null,
    workspaceId: null,
    caseId: null,
    receivedAt: now,
    updatedAt: now,
    revision: 1,
    closeReason: null,
    closeDisposition: null,
    closedAt: null,
    closedBy: null,
  }
  const validated = ClueRecordSchema.parse(created)
  writeData(ctx, { ...data, clues: [...data.clues, validated] })
  return jsonResponse(validated, 201)
}

async function assignClueResponse(ctx: WorkbenchApiContext, clueId: string): Promise<Response> {
  const initialData = readData(ctx)
  const initialClue = findClueRecord(initialData, clueId)
  if (!initialClue || !canViewClue(ctx.actor, initialClue)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = AssignClueRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读记录集合，按最新 revision/status 复核，避免并发写入覆盖。
  const data = readData(ctx)
  const clue = findClueRecord(data, clueId)
  if (!clue || !canViewClue(ctx.actor, clue)) return notFoundResponse()
  if (clue.status !== 'unassigned') return stateConflictResponse(clue)
  if (clue.revision !== body.expectedRevision) return stateConflictResponse(clue)

  const assignee = data.actors.find((actor) => actor.id === body.assigneeId)
  if (!assignee) {
    return validationErrorResponse([
      { path: 'assigneeId', code: 'custom', message: '指定的承办人不存在或不可分派' },
    ])
  }

  const updated: ClueRecord = {
    ...clue,
    status: 'assigned',
    assigneeId: assignee.id,
    revision: clue.revision + 1,
    updatedAt: ctx.now,
  }
  const validated = ClueRecordSchema.parse(updated)
  writeData(ctx, {
    ...data,
    clues: data.clues.map((item) => (item.id === clue.id ? validated : item)),
  })
  return jsonResponse(validated, 200)
}

async function returnToUnassignedResponse(
  ctx: WorkbenchApiContext,
  clueId: string,
): Promise<Response> {
  const initialData = readData(ctx)
  const initialClue = findClueRecord(initialData, clueId)
  if (!initialClue || !canViewClue(ctx.actor, initialClue)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = ReturnToUnassignedRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读记录集合，按最新 revision/status 复核，避免并发写入覆盖。
  const data = readData(ctx)
  const clue = findClueRecord(data, clueId)
  if (!clue || !canViewClue(ctx.actor, clue)) return notFoundResponse()
  if (clue.status !== 'assigned') return stateConflictResponse(clue)
  if (clue.revision !== body.expectedRevision) return stateConflictResponse(clue)

  const updated: ClueRecord = {
    ...clue,
    status: 'unassigned',
    assigneeId: null,
    revision: clue.revision + 1,
    updatedAt: ctx.now,
  }
  const validated = ClueRecordSchema.parse(updated)
  writeData(ctx, {
    ...data,
    clues: data.clues.map((item) => (item.id === clue.id ? validated : item)),
  })
  return jsonResponse(validated, 200)
}

/**
 * 处理 /api/workbench/assignable-users 与 /api/workbench/clues* 请求；
 * 不属于这些路径返回 null，由外层 dispatcher 继续处理。
 */
export async function handleClueApiRequest(ctx: WorkbenchApiContext): Promise<Response | null> {
  const pathname = ctx.url.pathname
  if (pathname === '/api/workbench/assignable-users') {
    if (ctx.method !== 'GET') return null
    return assignableUsersResponse(ctx)
  }
  if (pathname === '/api/workbench/clues') {
    if (ctx.method !== 'POST') return null
    return createClueResponse(ctx)
  }
  const prefix = '/api/workbench/clues/'
  if (!pathname.startsWith(prefix)) return null
  const rest = pathname.slice(prefix.length)
  if (rest.length === 0) return null
  const segments = rest.split('/')
  const rawClueId = segments[0]
  if (!rawClueId) return null
  if (segments.length === 1) {
    if (ctx.method !== 'GET') return null
    const clueId = decodeSegment(rawClueId)
    if (clueId === null) return notFoundResponse()
    const data = readData(ctx)
    const clue = findClueRecord(data, clueId)
    if (!clue || !canViewClue(ctx.actor, clue)) return notFoundResponse()
    return detailResponse(ctx.actor, clue)
  }
  if (segments.length === 2) {
    const action = segments[1]
    const clueId = decodeSegment(rawClueId)
    if (clueId === null) return notFoundResponse()
    if (action === 'assign') {
      if (ctx.method !== 'POST') return null
      return assignClueResponse(ctx, clueId)
    }
    if (action === 'return-to-unassigned') {
      if (ctx.method !== 'POST') return null
      return returnToUnassignedResponse(ctx, clueId)
    }
  }
  return null
}
