// 转派与督办演示端点（#210 / SPEC §3、§4、§6）：
// - POST /clues/:clueId/reassign、POST /cases/:caseId/reassign：仅主管，线索 assigned/verifying、
//   案件 in_progress；更换承办人、不改主状态、revision 递增；过期/状态冲突 409 STATE_CONFLICT 不覆盖；
// - 可见性/权限按 access.ts；原承办人立即失去访问权（404），新承办人立即获得访问权；
// - GET/POST /clues/:clueId/supervisions、GET/POST /cases/:caseId/supervisions：
//   追加要求去空白 1–500 字、记录时间/主管/姓名；更新最近督办时间与 revision，不改主状态；
//   未分派/已转案/已结案不可督办；本人承办不可自我督办；办案人员只读查看历史。
import {
  AppendSupervisionRequestSchema,
  CaseRecordSchema,
  ClueRecordSchema,
  ReassignRequestSchema,
  SupervisionListSchema,
  SupervisionRecordSchema,
  type CaseRecord,
  type ClueRecord,
  type SupervisionTargetType,
} from '@ne/contracts'
import { canViewClue, resolveCaseAccess, resolveClueAccess } from '../access.js'
import { readRecordsStore, writeRecordsStore, type WorkbenchRecordsData } from '../records-store.js'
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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CLUES_PREFIX = '/api/workbench/clues/'
const CASES_PREFIX = '/api/workbench/cases/'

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

function findCase(data: WorkbenchRecordsData, caseId: string): CaseRecord | undefined {
  if (!UUID_PATTERN.test(caseId)) return undefined
  return data.cases.find((item) => item.id === caseId)
}

function canViewCaseRecord(actor: WorkbenchApiContext['actor'], caseRecord: CaseRecord): boolean {
  return resolveCaseAccess(actor, {
    status: caseRecord.status,
    assigneeId: caseRecord.assigneeId,
    workspaceId: caseRecord.workspaceId,
  }).canView
}

function unknownAssigneeResponse(): Response {
  return validationErrorResponse([
    { path: 'assigneeId', code: 'custom', message: '指定的承办人不存在或不可分派' },
  ])
}

function supervisionAllowedStatus(targetType: SupervisionTargetType, status: string): boolean {
  if (targetType === 'clue') return status === 'assigned' || status === 'verifying'
  return status === 'in_progress'
}

// ---------- 转派 ----------

async function reassignClueResponse(ctx: WorkbenchApiContext, clueId: string): Promise<Response> {
  const initial = readRecords(ctx)
  const initialClue = findClue(initial, clueId)
  if (!initialClue || !canViewClue(ctx.actor, initialClue)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = ReassignRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读：按最新状态/revision 复核，过期或状态不允许返回 409 不覆盖。
  const data = readRecords(ctx)
  const clue = findClue(data, clueId)
  if (!clue || !canViewClue(ctx.actor, clue)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()
  if (!resolveClueAccess(ctx.actor, clue).actions.reassign.enabled) {
    return stateConflictResponse(clue)
  }
  if (clue.revision !== body.expectedRevision) return stateConflictResponse(clue)

  const assignee = data.actors.find((actor) => actor.id === body.assigneeId)
  if (!assignee) return unknownAssigneeResponse()

  const updated: ClueRecord = {
    ...clue,
    assigneeId: assignee.id,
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

async function reassignCaseResponse(ctx: WorkbenchApiContext, caseId: string): Promise<Response> {
  const initial = readRecords(ctx)
  const initialCase = findCase(initial, caseId)
  if (!initialCase || !canViewCaseRecord(ctx.actor, initialCase)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = ReassignRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  const data = readRecords(ctx)
  const caseRecord = findCase(data, caseId)
  if (!caseRecord || !canViewCaseRecord(ctx.actor, caseRecord)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()
  const decision = resolveCaseAccess(ctx.actor, {
    status: caseRecord.status,
    assigneeId: caseRecord.assigneeId,
    workspaceId: caseRecord.workspaceId,
  })
  if (!decision.actions.reassign.enabled) return stateConflictResponse(caseRecord)
  if (caseRecord.revision !== body.expectedRevision) return stateConflictResponse(caseRecord)

  const assignee = data.actors.find((actor) => actor.id === body.assigneeId)
  if (!assignee) return unknownAssigneeResponse()

  const updated: CaseRecord = {
    ...caseRecord,
    assigneeId: assignee.id,
    revision: caseRecord.revision + 1,
    updatedAt: ctx.now,
  }
  const validatedCase = CaseRecordSchema.parse(updated)

  // 来源线索（已转案终态）随案件一并交接访问权：原承办人访问线索溯源同样 404。
  const sourceClue = data.clues.find((item) => item.id === caseRecord.sourceClueId)
  const updatedClue: ClueRecord | null = sourceClue
    ? ClueRecordSchema.parse({
        ...sourceClue,
        assigneeId: assignee.id,
        revision: sourceClue.revision + 1,
        updatedAt: ctx.now,
      })
    : null

  writeRecords(ctx, {
    ...data,
    clues: updatedClue
      ? data.clues.map((item) => (item.id === updatedClue.id ? updatedClue : item))
      : data.clues,
    cases: data.cases.map((item) => (item.id === caseRecord.id ? validatedCase : item)),
  })
  return jsonResponse(validatedCase, 200)
}

// ---------- 督办 ----------

type SupervisionTarget =
  | { readonly targetType: 'clue'; readonly record: ClueRecord }
  | { readonly targetType: 'case'; readonly record: CaseRecord }

function findSupervisionTarget(
  data: WorkbenchRecordsData,
  targetType: SupervisionTargetType,
  targetId: string,
): SupervisionTarget | null {
  if (targetType === 'clue') {
    const clue = findClue(data, targetId)
    return clue ? { targetType, record: clue } : null
  }
  const caseRecord = findCase(data, targetId)
  return caseRecord ? { targetType, record: caseRecord } : null
}

function canViewSupervisionTarget(
  actor: WorkbenchApiContext['actor'],
  target: SupervisionTarget,
): boolean {
  if (target.targetType === 'clue') {
    return canViewClue(actor, target.record as ClueRecord)
  }
  return canViewCaseRecord(actor, target.record as CaseRecord)
}

function listSupervisionsResponse(
  ctx: WorkbenchApiContext,
  targetType: SupervisionTargetType,
  targetId: string,
): Response {
  const data = readRecords(ctx)
  const target = findSupervisionTarget(data, targetType, targetId)
  if (!target || !canViewSupervisionTarget(ctx.actor, target)) return notFoundResponse()
  const items = data.supervisions
    .filter((item) => {
      if (item.targetType === targetType && item.targetId === targetId) return true
      // 转案沿用来源线索的督办记录（不复制、不换 ID）：案件读取历史时并入来源线索督办。
      if (targetType === 'case') {
        const caseRecord = target.record as CaseRecord
        return item.targetType === 'clue' && item.targetId === caseRecord.sourceClueId
      }
      return false
    })
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  return jsonResponse(SupervisionListSchema.parse(items), 200)
}

async function appendSupervisionResponse(
  ctx: WorkbenchApiContext,
  targetType: SupervisionTargetType,
  targetId: string,
): Promise<Response> {
  const initial = readRecords(ctx)
  const initialTarget = findSupervisionTarget(initial, targetType, targetId)
  if (!initialTarget || !canViewSupervisionTarget(ctx.actor, initialTarget)) {
    return notFoundResponse()
  }
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = AppendSupervisionRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读：状态/revision 复核，冲突返回 409 不覆盖。
  const data = readRecords(ctx)
  const target = findSupervisionTarget(data, targetType, targetId)
  if (!target || !canViewSupervisionTarget(ctx.actor, target)) return notFoundResponse()
  if (ctx.actor.demoRole !== 'supervisor') return forbiddenResponse()
  // 本人承办的记录不可自我督办
  if (target.record.assigneeId === ctx.actor.id) return forbiddenResponse()
  if (!supervisionAllowedStatus(targetType, target.record.status)) {
    return stateConflictResponse(target.record)
  }
  if (target.record.revision !== body.expectedRevision) {
    return stateConflictResponse(target.record)
  }

  const supervision = SupervisionRecordSchema.parse({
    id: generateUuid(),
    targetType,
    targetId: target.record.id,
    supervisorId: ctx.actor.id,
    supervisorName: ctx.actor.displayName,
    requirement: body.requirement.trim(),
    createdAt: ctx.now,
  })

  let next: WorkbenchRecordsData
  if (target.targetType === 'clue') {
    const clue = target.record as ClueRecord
    const updatedClue = ClueRecordSchema.parse({
      ...clue,
      revision: clue.revision + 1,
      updatedAt: ctx.now,
    })
    next = {
      ...data,
      supervisions: [...data.supervisions, supervision],
      clues: data.clues.map((item) => (item.id === clue.id ? updatedClue : item)),
    }
  } else {
    const caseRecord = target.record as CaseRecord
    const updatedCase = CaseRecordSchema.parse({
      ...caseRecord,
      revision: caseRecord.revision + 1,
      updatedAt: ctx.now,
    })
    next = {
      ...data,
      supervisions: [...data.supervisions, supervision],
      cases: data.cases.map((item) => (item.id === caseRecord.id ? updatedCase : item)),
    }
  }
  writeRecords(ctx, next)
  return jsonResponse(supervision, 201)
}

export async function handleReassignSupervisionApiRequest(
  ctx: WorkbenchApiContext,
): Promise<Response | null> {
  const pathname = ctx.url.pathname
  if (pathname.startsWith(CLUES_PREFIX)) {
    const rest = pathname.slice(CLUES_PREFIX.length)
    const segments = rest.split('/')
    if (segments.length !== 2 || !segments[0]) return null
    if (segments[1] === 'reassign') {
      if (ctx.method !== 'POST') return null
      const clueId = decodeSegment(segments[0])
      if (clueId === null) return notFoundResponse()
      return reassignClueResponse(ctx, clueId)
    }
    if (segments[1] === 'supervisions') {
      const clueId = decodeSegment(segments[0])
      if (clueId === null) return notFoundResponse()
      if (ctx.method === 'GET') return listSupervisionsResponse(ctx, 'clue', clueId)
      if (ctx.method === 'POST') return appendSupervisionResponse(ctx, 'clue', clueId)
      return null
    }
    return null
  }
  if (pathname.startsWith(CASES_PREFIX)) {
    const rest = pathname.slice(CASES_PREFIX.length)
    const segments = rest.split('/')
    if (segments.length !== 2 || !segments[0]) return null
    if (segments[1] === 'reassign') {
      if (ctx.method !== 'POST') return null
      const caseId = decodeSegment(segments[0])
      if (caseId === null) return notFoundResponse()
      return reassignCaseResponse(ctx, caseId)
    }
    if (segments[1] === 'supervisions') {
      const caseId = decodeSegment(segments[0])
      if (caseId === null) return notFoundResponse()
      if (ctx.method === 'GET') return listSupervisionsResponse(ctx, 'case', caseId)
      if (ctx.method === 'POST') return appendSupervisionResponse(ctx, 'case', caseId)
      return null
    }
    return null
  }
  return null
}
