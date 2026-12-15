// 受理线索、工作区三栏骨架与案件详情演示端点（#203 / SPEC §3、§4、§5、§8）：
// - POST /api/workbench/clues/:clueId/accept：仅当前承办人可受理，assigned → verifying，
//   1:1 创建唯一工作区、3 个 Bot 空对话、「核查材料」v1（origin=seed）；重复/并发 409；
// - GET /api/workbench/workspaces/:workspaceId：返回三栏骨架与当前入口 accessMode；
// - GET /api/workbench/cases/:caseId：案件详情 + 来源线索摘要 + workspaceId + accessMode；
// - 可见性：主管全部可见；办案人员仅本人承办；被转派走原承办人 404；不泄露存在性；
// - accessMode 只描述当前入口权限：当前承办人且未结案 editable，非承办主管或已结案 readonly。
import {
  AcceptClueRequestSchema,
  BotCatalogSchema,
  CaseDetailSchema,
  CaseWorkspaceSchema,
  ClueRecordSchema,
  WORKBENCH_ERROR_CODES,
  WorkspaceDetailSchema,
  type CaseRecord,
  type CaseWorkspace,
  type ClueRecord,
  type Conversation,
  type Deliverable,
  type DeliverableVersion,
  type DemoActor,
  type SourceClueSummary,
  type WorkspaceDetail,
} from '@ne/contracts'
import { canViewClue, resolveCaseAccess, resolveClueAccess } from '../access.js'
import { readRecordsStore, writeRecordsStore, type WorkbenchRecordsData } from '../records-store.js'
import {
  WORKBENCH_SEED_BOTS,
  buildInitialVerificationMaterialMarkdown,
} from '../seeds.js'
import { readWorkspaceData, writeWorkspaceData, type WorkspaceData } from '../workspace-store.js'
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

function readRecords(ctx: WorkbenchApiContext): WorkbenchRecordsData {
  return readRecordsStore({ storage: ctx.storage, now: ctx.now }).data
}

function writeRecords(ctx: WorkbenchApiContext, data: WorkbenchRecordsData): void {
  writeRecordsStore(data, { storage: ctx.storage, now: ctx.now })
}

function findClueById(data: WorkbenchRecordsData, clueId: string): ClueRecord | undefined {
  if (!UUID_PATTERN.test(clueId)) return undefined
  return data.clues.find((clue) => clue.id === clueId)
}

function findCaseById(data: WorkbenchRecordsData, caseId: string): CaseRecord | undefined {
  if (!UUID_PATTERN.test(caseId)) return undefined
  return data.cases.find((item) => item.id === caseId)
}

function summarizeClue(clue: ClueRecord): SourceClueSummary {
  return {
    id: clue.id,
    clueNo: clue.clueNo,
    title: clue.title,
    status: clue.status,
    source: clue.source,
    assigneeId: clue.assigneeId,
    workspaceId: clue.workspaceId,
    caseId: clue.caseId,
  }
}

function canViewWorkspaceRecord(actor: DemoActor, assigneeId: string | null): boolean {
  return actor.demoRole === 'supervisor' || (assigneeId !== null && assigneeId === actor.id)
}

function buildAcceptedWorkspaceData(input: {
  workspaceId: string
  clue: ClueRecord
  actor: DemoActor
  now: string
}): WorkspaceData {
  const { workspaceId, clue, actor, now } = input
  const workspace: CaseWorkspace = CaseWorkspaceSchema.parse({
    id: workspaceId,
    originClueId: clue.id,
    caseId: null,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  })
  const conversations: Conversation[] = [...WORKBENCH_SEED_BOTS]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((bot) => ({
      id: generateUuid(),
      workspaceId,
      botId: bot.id,
      createdAt: now,
      updatedAt: now,
    }))
  const deliverableId = generateUuid()
  const versionId = generateUuid()
  const deliverable: Deliverable = {
    id: deliverableId,
    workspaceId,
    title: '核查材料',
    kind: 'markdown',
    origin: 'seed',
    latestVersionId: versionId,
    latestVersionNumber: 1,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  }
  const version: DeliverableVersion = {
    id: versionId,
    deliverableId,
    workspaceId,
    versionNumber: 1,
    note: '初始核查材料',
    content: {
      kind: 'markdown',
      markdown: buildInitialVerificationMaterialMarkdown(clue),
    },
    savedBy: {
      id: actor.id,
      displayName: actor.displayName,
      kind: 'user',
    },
    createdAt: now,
  }
  return {
    workspace,
    conversations,
    messages: [],
    deliverables: [deliverable],
    versions: [version],
  }
}

async function acceptClueResponse(ctx: WorkbenchApiContext, clueId: string): Promise<Response> {
  const initial = readRecords(ctx)
  const initialClue = findClueById(initial, clueId)
  if (!initialClue || !canViewClue(ctx.actor, initialClue)) return notFoundResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = AcceptClueRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读，按最新状态/承办人/revision 复核；并发受理只允许一个成功，其余 409。
  const data = readRecords(ctx)
  const clue = findClueById(data, clueId)
  if (!clue || !canViewClue(ctx.actor, clue)) return notFoundResponse()
  if (clue.status !== 'assigned') return stateConflictResponse(clue)
  if (clue.assigneeId !== ctx.actor.id) return forbiddenResponse()
  if (clue.revision !== body.expectedRevision) return stateConflictResponse(clue)

  const workspaceId = generateUuid()
  const workspaceData = buildAcceptedWorkspaceData({
    workspaceId,
    clue,
    actor: ctx.actor,
    now: ctx.now,
  })
  writeWorkspaceData(workspaceId, workspaceData, {
    storage: ctx.storage,
    now: ctx.now,
    revision: 1,
  })

  const updated: ClueRecord = {
    ...clue,
    status: 'verifying',
    workspaceId,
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

function workspaceContext(
  data: WorkbenchRecordsData,
  workspaceId: string,
): { clue: ClueRecord; caseRecord: CaseRecord | null } | null {
  if (!UUID_PATTERN.test(workspaceId)) return null
  const clue = data.clues.find((item) => item.workspaceId === workspaceId)
  if (!clue) return null
  const caseRecord =
    (clue.caseId ? data.cases.find((item) => item.id === clue.caseId) : undefined) ??
    data.cases.find((item) => item.workspaceId === workspaceId) ??
    null
  return { clue, caseRecord }
}

function workspaceDetailResponse(ctx: WorkbenchApiContext, workspaceId: string): Response {
  const data = readRecords(ctx)
  const context = workspaceContext(data, workspaceId)
  if (!context) return notFoundResponse()
  const { clue, caseRecord } = context

  const recordAssigneeId = caseRecord ? caseRecord.assigneeId : clue.assigneeId
  if (!canViewWorkspaceRecord(ctx.actor, recordAssigneeId)) return notFoundResponse()

  const decision = caseRecord
    ? resolveCaseAccess(ctx.actor, {
        status: caseRecord.status,
        assigneeId: caseRecord.assigneeId,
        workspaceId,
      })
    : resolveClueAccess(ctx.actor, {
        status: clue.status,
        assigneeId: clue.assigneeId,
        workspaceId,
      })
  if (!decision.canView) return notFoundResponse()

  const read = readWorkspaceData(workspaceId, { storage: ctx.storage, now: ctx.now })
  if (read.status !== 'ok' || read.data === null) {
    return workbenchError(
      404,
      WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      '无权访问或记录不存在',
    )
  }

  const sourceClue = summarizeClue(clue)
  const record = caseRecord
    ? {
        recordType: 'case' as const,
        id: caseRecord.id,
        recordNo: caseRecord.caseNo,
        title: caseRecord.title,
        status: caseRecord.status,
        assigneeId: caseRecord.assigneeId,
        workspaceId,
        sourceClue,
        updatedAt: caseRecord.updatedAt,
        revision: caseRecord.revision,
      }
    : {
        recordType: 'clue' as const,
        id: clue.id,
        recordNo: clue.clueNo,
        title: clue.title,
        status: clue.status,
        assigneeId: clue.assigneeId,
        workspaceId,
        sourceClue,
        updatedAt: clue.updatedAt,
        revision: clue.revision,
      }
  const detail: WorkspaceDetail = {
    workspaceId,
    workspace: read.data.workspace,
    record,
    sourceClue,
    accessMode: decision.accessMode,
    conversations: read.conversationSummaries,
    deliverables: read.deliverableSummaries,
  }
  return jsonResponse(WorkspaceDetailSchema.parse(detail), 200)
}

function caseDetailResponse(ctx: WorkbenchApiContext, caseId: string): Response {
  const data = readRecords(ctx)
  const caseRecord = findCaseById(data, caseId)
  if (!caseRecord) return notFoundResponse()
  if (!canViewWorkspaceRecord(ctx.actor, caseRecord.assigneeId)) return notFoundResponse()

  const clue = data.clues.find((item) => item.id === caseRecord.sourceClueId)
  if (!clue) return notFoundResponse()

  const decision = resolveCaseAccess(ctx.actor, {
    status: caseRecord.status,
    assigneeId: caseRecord.assigneeId,
    workspaceId: caseRecord.workspaceId,
  })
  const detail = {
    ...caseRecord,
    sourceClue: summarizeClue(clue),
    accessMode: decision.accessMode,
  }
  return jsonResponse(CaseDetailSchema.parse(detail), 200)
}

/**
 * 处理 `/api/workbench/bots`、`/clues/:clueId/accept`、`/cases/:caseId`、
 * `/workspaces/:workspaceId` 请求；不属于这些路径返回 null。
 */
export async function handleWorkspaceApiRequest(ctx: WorkbenchApiContext): Promise<Response | null> {
  const pathname = ctx.url.pathname
  if (pathname === '/api/workbench/bots') {
    if (ctx.method !== 'GET') return null
    return jsonResponse(BotCatalogSchema.parse(WORKBENCH_SEED_BOTS), 200)
  }

  if (pathname.startsWith('/api/workbench/clues/')) {
    const rest = pathname.slice('/api/workbench/clues/'.length)
    const segments = rest.split('/')
    if (segments.length === 2 && segments[1] === 'accept') {
      if (ctx.method !== 'POST') return null
      const clueId = decodeSegment(segments[0] ?? '')
      if (clueId === null) return notFoundResponse()
      return acceptClueResponse(ctx, clueId)
    }
    return null
  }

  if (pathname.startsWith('/api/workbench/cases/')) {
    const rest = pathname.slice('/api/workbench/cases/'.length)
    if (rest.length === 0 || rest.includes('/')) return null
    if (ctx.method !== 'GET') return null
    const caseId = decodeSegment(rest)
    if (caseId === null) return notFoundResponse()
    return caseDetailResponse(ctx, caseId)
  }

  if (pathname.startsWith('/api/workbench/workspaces/')) {
    const rest = pathname.slice('/api/workbench/workspaces/'.length)
    if (rest.length === 0 || rest.includes('/')) return null
    if (ctx.method !== 'GET') return null
    const workspaceId = decodeSegment(rest)
    if (workspaceId === null) return notFoundResponse()
    return workspaceDetailResponse(ctx, workspaceId)
  }

  return null
}
