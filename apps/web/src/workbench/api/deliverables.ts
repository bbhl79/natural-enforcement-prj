// 成果与版本演示端点（#206、#208 / SPEC §4、§5、§9）：
// - GET/POST /api/workbench/workspaces/:workspaceId/deliverables（列表 / 新建 0 版空白成果）
// - GET/PATCH/DELETE /api/workbench/deliverables/:deliverableId（读取 / 改标题 / 删除手动空白成果）
// - GET/POST /api/workbench/deliverables/:deliverableId/versions（版本列表 / 保存版本）
// - GET/DELETE /api/workbench/deliverables/:deliverableId/versions/:versionId（单版本读取 / 删除非最新历史版本）
// - POST /api/workbench/deliverables/:deliverableId/versions/:versionId/restore（追加式恢复旧版本）
// 权限与工作区一致：不可见 404；可见但非当前承办人或已结案只读 403（写操作）。
// 当前正文恒等于最新已保存版本；新版本号取历史最大值 + 1（删除后不复用）；
// baseVersionId 落后返回 409 VERSION_CONFLICT（附最新版本标识/版本号），保留版本数达 50 返回 409 DELIVERABLE_LIMIT_REACHED。
import {
  CreateDeliverableRequestSchema,
  DeleteDeliverableRequestSchema,
  DeleteDeliverableVersionRequestSchema,
  DeliverableDeletedSchema,
  DeliverableDetailSchema,
  DeliverableSchema,
  DeliverableSummaryListSchema,
  DeliverableVersionDeletedSchema,
  DeliverableVersionListSchema,
  DeliverableVersionSchema,
  RenameDeliverableRequestSchema,
  RestoreDeliverableVersionRequestSchema,
  SaveDeliverableVersionRequestSchema,
  WORKBENCH_ERROR_CODES,
  type CaseRecord,
  type ClueAccessMode,
  type ClueRecord,
  type Deliverable,
  type DeliverableDetail,
  type DeliverableSummary,
  type DeliverableVersion,
  type DemoActor,
} from '@ne/contracts'
import { resolveCaseAccess, resolveClueAccess } from '../access.js'
import {
  deliverableContentEquals,
  deliverableVersionLimitIssue,
  deliverableVersionsOf,
  nextDeliverableVersionNumber,
} from '../deliverable-store.js'
import { readRecordsStore, type WorkbenchRecordsData } from '../records-store.js'
import { readWorkspaceData, writeWorkspaceData, type WorkspaceData } from '../workspace-store.js'
import {
  decodeSegment,
  generateUuid,
  invalidJsonResponse,
  jsonResponse,
  notFoundResponse,
  readJsonBody,
  validationErrorResponse,
  workbenchError,
  zodValidationResponse,
  type WorkbenchApiContext,
} from './http.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PERMISSION_PRIORITY_MESSAGE = '你已不是当前承办人或记录已只读'

/** 成果写入口被拒：被转派走/只读/已结案统一给出权限优先提示（#215）。 */
function writeForbiddenResponse(): Response {
  return workbenchError(403, WORKBENCH_ERROR_CODES.FORBIDDEN, PERMISSION_PRIORITY_MESSAGE)
}

function readRecords(ctx: WorkbenchApiContext): WorkbenchRecordsData {
  return readRecordsStore({ storage: ctx.storage, now: ctx.now }).data
}

interface WorkspaceAccessContext {
  readonly workspaceId: string
  readonly data: WorkspaceData
  readonly deliverableSummaries: DeliverableSummary[]
  readonly accessMode: ClueAccessMode
  readonly editable: boolean
}

function workspaceContext(
  records: WorkbenchRecordsData,
  workspaceId: string,
): { clue: ClueRecord; caseRecord: CaseRecord | null } | null {
  if (!UUID_PATTERN.test(workspaceId)) return null
  const clue = records.clues.find((item) => item.workspaceId === workspaceId)
  if (!clue) return null
  const caseRecord =
    (clue.caseId ? records.cases.find((item) => item.id === clue.caseId) : undefined) ??
    records.cases.find((item) => item.workspaceId === workspaceId) ??
    null
  return { clue, caseRecord }
}

function canViewWorkspaceRecord(actor: DemoActor, assigneeId: string | null): boolean {
  return actor.demoRole === 'supervisor' || (assigneeId !== null && assigneeId === actor.id)
}

function resolveWorkspaceAccess(
  records: WorkbenchRecordsData,
  actor: DemoActor,
  workspaceId: string,
  storage: Storage,
  now: string,
): WorkspaceAccessContext | null {
  const context = workspaceContext(records, workspaceId)
  if (!context) return null
  const { clue, caseRecord } = context
  const recordAssigneeId = caseRecord ? caseRecord.assigneeId : clue.assigneeId
  if (!canViewWorkspaceRecord(actor, recordAssigneeId)) return null

  const decision = caseRecord
    ? resolveCaseAccess(actor, {
        status: caseRecord.status,
        assigneeId: caseRecord.assigneeId,
        workspaceId,
      })
    : resolveClueAccess(actor, {
        status: clue.status,
        assigneeId: clue.assigneeId,
        workspaceId,
      })
  if (!decision.canView || !decision.workspace.canView) return null

  const read = readWorkspaceData(workspaceId, { storage, now })
  if (read.status !== 'ok' || read.data === null) return null
  return {
    workspaceId,
    data: read.data,
    deliverableSummaries: read.deliverableSummaries,
    accessMode: decision.accessMode,
    editable: decision.workspace.editable,
  }
}

interface DeliverableContext {
  readonly workspaceId: string
  readonly data: WorkspaceData
  readonly accessMode: ClueAccessMode
  readonly editable: boolean
  readonly deliverable: Deliverable
}

function findDeliverableContext(
  records: WorkbenchRecordsData,
  actor: DemoActor,
  deliverableId: string,
  storage: Storage,
  now: string,
): DeliverableContext | null {
  if (!UUID_PATTERN.test(deliverableId)) return null
  const workspaceIds = new Set<string>()
  for (const clue of records.clues) {
    if (clue.workspaceId !== null) workspaceIds.add(clue.workspaceId)
  }
  for (const item of records.cases) {
    if (item.workspaceId !== null) workspaceIds.add(item.workspaceId)
  }
  for (const workspaceId of workspaceIds) {
    const access = resolveWorkspaceAccess(records, actor, workspaceId, storage, now)
    if (!access) continue
    const deliverable = access.data.deliverables.find((item) => item.id === deliverableId)
    if (!deliverable) continue
    return {
      workspaceId,
      data: access.data,
      accessMode: access.accessMode,
      editable: access.editable,
      deliverable,
    }
  }
  return null
}

function withWorkspaceTouched(data: WorkspaceData, now: string): WorkspaceData {
  return {
    ...data,
    workspace: {
      ...data.workspace,
      updatedAt: now,
      revision: data.workspace.revision + 1,
    },
  }
}

function buildDeliverableDetail(data: WorkspaceData, deliverable: Deliverable): DeliverableDetail {
  const versions = deliverableVersionsOf(deliverable.id, data.versions)
  const versionCount = versions.length
  let corrupted = false
  let latestVersion: DeliverableVersion | null = null
  if (deliverable.latestVersionNumber > 0) {
    const latest =
      deliverable.latestVersionId === null
        ? undefined
        : data.versions.find((version) => version.id === deliverable.latestVersionId)
    if (
      !latest ||
      latest.deliverableId !== deliverable.id ||
      latest.versionNumber !== deliverable.latestVersionNumber ||
      latest.content.kind !== deliverable.kind
    ) {
      corrupted = true
    } else {
      latestVersion = latest
    }
  }
  return DeliverableDetailSchema.parse({
    ...deliverable,
    latestVersion: corrupted ? null : latestVersion,
    versionCount,
    corrupted,
  })
}

function normalizeOptionalNote(note: string | null | undefined): string | null {
  if (note === null || note === undefined) return null
  const trimmed = note.trim()
  return trimmed.length > 0 ? trimmed : null
}

// ---------- 端点处理 ----------

function listDeliverablesResponse(ctx: WorkbenchApiContext, workspaceId: string): Response {
  const records = readRecords(ctx)
  const access = resolveWorkspaceAccess(records, ctx.actor, workspaceId, ctx.storage, ctx.now)
  if (!access) return notFoundResponse()
  return jsonResponse(DeliverableSummaryListSchema.parse(access.deliverableSummaries), 200)
}

async function createDeliverableResponse(
  ctx: WorkbenchApiContext,
  workspaceId: string,
): Promise<Response> {
  const initialRecords = readRecords(ctx)
  const initialAccess = resolveWorkspaceAccess(
    initialRecords,
    ctx.actor,
    workspaceId,
    ctx.storage,
    ctx.now,
  )
  if (!initialAccess) return notFoundResponse()
  if (!initialAccess.editable) return writeForbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = CreateDeliverableRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读，复核权限并避免覆盖最新工作区内容。
  const records = readRecords(ctx)
  const access = resolveWorkspaceAccess(records, ctx.actor, workspaceId, ctx.storage, ctx.now)
  if (!access) return notFoundResponse()
  if (!access.editable) return writeForbiddenResponse()

  const now = ctx.now
  const deliverable = DeliverableSchema.parse({
    id: generateUuid(),
    workspaceId,
    title: body.title.trim(),
    kind: body.kind,
    origin: 'manual',
    latestVersionId: null,
    latestVersionNumber: 0,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  })
  const nextData = withWorkspaceTouched(
    {
      ...access.data,
      deliverables: [...access.data.deliverables, deliverable],
    },
    now,
  )
  writeWorkspaceData(workspaceId, nextData, { storage: ctx.storage, now })
  return jsonResponse(deliverable, 201)
}

function deliverableDetailResponse(ctx: WorkbenchApiContext, deliverableId: string): Response {
  const records = readRecords(ctx)
  const found = findDeliverableContext(records, ctx.actor, deliverableId, ctx.storage, ctx.now)
  if (!found) return notFoundResponse()
  const detail = buildDeliverableDetail(found.data, found.deliverable)
  return jsonResponse(DeliverableDetailSchema.parse(detail), 200)
}

async function renameDeliverableResponse(
  ctx: WorkbenchApiContext,
  deliverableId: string,
): Promise<Response> {
  const initialRecords = readRecords(ctx)
  const initialFound = findDeliverableContext(
    initialRecords,
    ctx.actor,
    deliverableId,
    ctx.storage,
    ctx.now,
  )
  if (!initialFound) return notFoundResponse()
  if (!initialFound.editable) return writeForbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = RenameDeliverableRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读：转派/结案优先于 revision 冲突。
  const records = readRecords(ctx)
  const found = findDeliverableContext(records, ctx.actor, deliverableId, ctx.storage, ctx.now)
  if (!found) return notFoundResponse()
  if (!found.editable) return writeForbiddenResponse()
  const { deliverable } = found
  if (deliverable.revision !== body.expectedRevision) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '记录状态已变更，请刷新后重试',
      { revision: deliverable.revision },
    )
  }

  const updated = DeliverableSchema.parse({
    ...deliverable,
    title: body.title.trim(),
    revision: deliverable.revision + 1,
    updatedAt: ctx.now,
  })
  const nextData = withWorkspaceTouched(
    {
      ...found.data,
      deliverables: found.data.deliverables.map((item) =>
        item.id === updated.id ? updated : item,
      ),
    },
    ctx.now,
  )
  writeWorkspaceData(found.workspaceId, nextData, { storage: ctx.storage, now: ctx.now })
  return jsonResponse(updated, 200)
}

function listVersionsResponse(ctx: WorkbenchApiContext, deliverableId: string): Response {
  const records = readRecords(ctx)
  const found = findDeliverableContext(records, ctx.actor, deliverableId, ctx.storage, ctx.now)
  if (!found) return notFoundResponse()
  const versions = deliverableVersionsOf(deliverableId, found.data.versions)
  return jsonResponse(DeliverableVersionListSchema.parse(versions), 200)
}

async function saveVersionResponse(
  ctx: WorkbenchApiContext,
  deliverableId: string,
): Promise<Response> {
  const initialRecords = readRecords(ctx)
  const initialFound = findDeliverableContext(
    initialRecords,
    ctx.actor,
    deliverableId,
    ctx.storage,
    ctx.now,
  )
  if (!initialFound) return notFoundResponse()
  if (!initialFound.editable) return writeForbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = SaveDeliverableVersionRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读：权限（转派/结案）优先于版本冲突与 revision 冲突。
  const records = readRecords(ctx)
  const found = findDeliverableContext(records, ctx.actor, deliverableId, ctx.storage, ctx.now)
  if (!found) return notFoundResponse()
  if (!found.editable) return writeForbiddenResponse()
  const { deliverable, data, workspaceId } = found

  if (body.baseVersionId !== deliverable.latestVersionId) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.VERSION_CONFLICT,
      '成果已被更新，请基于最新版本重试',
      {
        latestVersionId: deliverable.latestVersionId,
        latestVersionNumber: deliverable.latestVersionNumber,
      },
    )
  }
  if (deliverable.revision !== body.expectedRevision) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '记录状态已变更，请刷新后重试',
      { revision: deliverable.revision },
    )
  }
  if (body.content.kind !== deliverable.kind) {
    return validationErrorResponse([
      {
        path: 'content.kind',
        code: 'custom',
        message: '成果内容类型与成果类型不一致',
      },
    ])
  }

  const latestVersion =
    deliverable.latestVersionNumber > 0 && deliverable.latestVersionId !== null
      ? data.versions.find(
          (version) =>
            version.id === deliverable.latestVersionId &&
            version.deliverableId === deliverable.id,
        ) ?? null
      : null
  if (deliverable.latestVersionNumber > 0) {
    if (!latestVersion) {
      return workbenchError(
        409,
        WORKBENCH_ERROR_CODES.STATE_CONFLICT,
        '成果数据异常，请刷新后重试',
        { revision: deliverable.revision },
      )
    }
    if (deliverableContentEquals(latestVersion.content, body.content)) {
      return validationErrorResponse([
        {
          path: 'content',
          code: 'custom',
          message: '内容与最新版本一致，无需保存新版本',
        },
      ])
    }
  }

  const limitIssue = deliverableVersionLimitIssue(deliverable.id, data.versions)
  if (limitIssue !== null) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED,
      limitIssue,
    )
  }

  const version = DeliverableVersionSchema.parse({
    id: generateUuid(),
    deliverableId: deliverable.id,
    workspaceId,
    versionNumber: nextDeliverableVersionNumber(deliverable, data.versions),
    note: normalizeOptionalNote(body.note),
    content: body.content,
    savedBy: {
      id: ctx.actor.id,
      displayName: ctx.actor.displayName,
      kind: 'user',
    },
    createdAt: ctx.now,
  })
  const updatedDeliverable = DeliverableSchema.parse({
    ...deliverable,
    latestVersionId: version.id,
    latestVersionNumber: version.versionNumber,
    revision: deliverable.revision + 1,
    updatedAt: ctx.now,
  })
  const nextData = withWorkspaceTouched(
    {
      ...data,
      deliverables: data.deliverables.map((item) =>
        item.id === updatedDeliverable.id ? updatedDeliverable : item,
      ),
      versions: [...data.versions, version],
    },
    ctx.now,
  )
  writeWorkspaceData(workspaceId, nextData, { storage: ctx.storage, now: ctx.now })
  return jsonResponse(version, 201)
}

function versionNotFoundResponse(): Response {
  return workbenchError(
    404,
    WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
    '目标版本不存在或已被删除',
  )
}

function findVersionOf(
  found: DeliverableContext,
  versionId: string,
): DeliverableVersion | null {
  return (
    found.data.versions.find(
      (version) => version.id === versionId && version.deliverableId === found.deliverable.id,
    ) ?? null
  )
}

function getVersionResponse(
  ctx: WorkbenchApiContext,
  deliverableId: string,
  versionId: string,
): Response {
  const records = readRecords(ctx)
  const found = findDeliverableContext(records, ctx.actor, deliverableId, ctx.storage, ctx.now)
  if (!found) return notFoundResponse()
  const version = findVersionOf(found, versionId)
  if (!version) return versionNotFoundResponse()
  return jsonResponse(DeliverableVersionSchema.parse(version), 200)
}

async function deleteVersionResponse(
  ctx: WorkbenchApiContext,
  deliverableId: string,
  versionId: string,
): Promise<Response> {
  const initialRecords = readRecords(ctx)
  const initialFound = findDeliverableContext(
    initialRecords,
    ctx.actor,
    deliverableId,
    ctx.storage,
    ctx.now,
  )
  if (!initialFound) return notFoundResponse()
  if (!initialFound.editable) return writeForbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = DeleteDeliverableVersionRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读：转派/结案优先于版本状态与 revision 冲突。
  const records = readRecords(ctx)
  const found = findDeliverableContext(records, ctx.actor, deliverableId, ctx.storage, ctx.now)
  if (!found) return notFoundResponse()
  if (!found.editable) return writeForbiddenResponse()
  const { deliverable, data, workspaceId } = found
  const target = findVersionOf(found, versionId)
  if (!target) return versionNotFoundResponse()
  if (
    target.id === deliverable.latestVersionId ||
    target.versionNumber === deliverable.latestVersionNumber
  ) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '最新版本不可单独删除',
      { revision: deliverable.revision },
    )
  }
  if (deliverable.revision !== body.expectedRevision) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '记录状态已变更，请刷新后重试',
      { revision: deliverable.revision },
    )
  }

  const updatedDeliverable = DeliverableSchema.parse({
    ...deliverable,
    revision: deliverable.revision + 1,
    updatedAt: ctx.now,
  })
  const nextData = withWorkspaceTouched(
    {
      ...data,
      deliverables: data.deliverables.map((item) =>
        item.id === updatedDeliverable.id ? updatedDeliverable : item,
      ),
      versions: data.versions.filter(
        (version) => !(version.id === target.id && version.deliverableId === deliverable.id),
      ),
    },
    ctx.now,
  )
  writeWorkspaceData(workspaceId, nextData, { storage: ctx.storage, now: ctx.now })
  return jsonResponse(
    DeliverableVersionDeletedSchema.parse({
      id: target.id,
      deliverableId: deliverable.id,
      removed: true,
    }),
    200,
  )
}

async function restoreVersionResponse(
  ctx: WorkbenchApiContext,
  deliverableId: string,
  versionId: string,
): Promise<Response> {
  const initialRecords = readRecords(ctx)
  const initialFound = findDeliverableContext(
    initialRecords,
    ctx.actor,
    deliverableId,
    ctx.storage,
    ctx.now,
  )
  if (!initialFound) return notFoundResponse()
  if (!initialFound.editable) return writeForbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = RestoreDeliverableVersionRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读：权限（转派/结案）优先于版本状态、revision 与上限检查。
  const records = readRecords(ctx)
  const found = findDeliverableContext(records, ctx.actor, deliverableId, ctx.storage, ctx.now)
  if (!found) return notFoundResponse()
  if (!found.editable) return writeForbiddenResponse()
  const { deliverable, data, workspaceId } = found
  const target = findVersionOf(found, versionId)
  if (!target) return versionNotFoundResponse()
  if (
    target.id === deliverable.latestVersionId ||
    target.versionNumber === deliverable.latestVersionNumber
  ) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '已是当前最新版本，无需恢复',
      { revision: deliverable.revision },
    )
  }
  if (target.content.kind !== deliverable.kind) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '成果数据异常，请刷新后重试',
      { revision: deliverable.revision },
    )
  }
  if (deliverable.revision !== body.expectedRevision) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '记录状态已变更，请刷新后重试',
      { revision: deliverable.revision },
    )
  }
  const limitIssue = deliverableVersionLimitIssue(deliverable.id, data.versions)
  if (limitIssue !== null) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED,
      limitIssue,
    )
  }

  const version = DeliverableVersionSchema.parse({
    id: generateUuid(),
    deliverableId: deliverable.id,
    workspaceId,
    versionNumber: nextDeliverableVersionNumber(deliverable, data.versions),
    note: `恢复自 v${target.versionNumber}`,
    content: target.content,
    savedBy: {
      id: ctx.actor.id,
      displayName: ctx.actor.displayName,
      kind: 'user',
    },
    createdAt: ctx.now,
  })
  const updatedDeliverable = DeliverableSchema.parse({
    ...deliverable,
    latestVersionId: version.id,
    latestVersionNumber: version.versionNumber,
    revision: deliverable.revision + 1,
    updatedAt: ctx.now,
  })
  const nextData = withWorkspaceTouched(
    {
      ...data,
      deliverables: data.deliverables.map((item) =>
        item.id === updatedDeliverable.id ? updatedDeliverable : item,
      ),
      versions: [...data.versions, version],
    },
    ctx.now,
  )
  writeWorkspaceData(workspaceId, nextData, { storage: ctx.storage, now: ctx.now })
  return jsonResponse(DeliverableVersionSchema.parse(version), 200)
}

async function deleteDeliverableResponse(
  ctx: WorkbenchApiContext,
  deliverableId: string,
): Promise<Response> {
  const initialRecords = readRecords(ctx)
  const initialFound = findDeliverableContext(
    initialRecords,
    ctx.actor,
    deliverableId,
    ctx.storage,
    ctx.now,
  )
  if (!initialFound) return notFoundResponse()
  if (!initialFound.editable) return writeForbiddenResponse()

  const raw = await readJsonBody(ctx.input, ctx.init)
  if (!raw.ok) return invalidJsonResponse()
  const parsed = DeleteDeliverableRequestSchema.safeParse(raw.value)
  if (!parsed.success) return zodValidationResponse(parsed.error)
  const body = parsed.data

  // 写前重读：权限优先；单条损坏/非手动/已有版本的成果不允许整份删除。
  const records = readRecords(ctx)
  const found = findDeliverableContext(records, ctx.actor, deliverableId, ctx.storage, ctx.now)
  if (!found) return notFoundResponse()
  if (!found.editable) return writeForbiddenResponse()
  const { deliverable, data, workspaceId } = found
  const retainedCount = deliverableVersionsOf(deliverable.id, data.versions).length
  if (
    deliverable.origin !== 'manual' ||
    deliverable.latestVersionNumber > 0 ||
    deliverable.latestVersionId !== null ||
    retainedCount > 0
  ) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.DELIVERABLE_NOT_EMPTY,
      '仅可删除手动新建且从未保存过版本的空白成果',
    )
  }
  if (deliverable.revision !== body.expectedRevision) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '记录状态已变更，请刷新后重试',
      { revision: deliverable.revision },
    )
  }

  const nextData = withWorkspaceTouched(
    {
      ...data,
      deliverables: data.deliverables.filter((item) => item.id !== deliverable.id),
      versions: data.versions.filter((version) => version.deliverableId !== deliverable.id),
    },
    ctx.now,
  )
  writeWorkspaceData(workspaceId, nextData, { storage: ctx.storage, now: ctx.now })
  return jsonResponse(DeliverableDeletedSchema.parse({ id: deliverable.id, removed: true }), 200)
}

/**
 * 处理 /api/workbench/workspaces/:workspaceId/deliverables 与 /api/workbench/deliverables/*
 * 请求；不属于这些路径返回 null，由外层 dispatcher 继续处理。
 */
export async function handleDeliverableApiRequest(
  ctx: WorkbenchApiContext,
): Promise<Response | null> {
  const pathname = ctx.url.pathname

  if (pathname.startsWith('/api/workbench/workspaces/')) {
    const rest = pathname.slice('/api/workbench/workspaces/'.length)
    const segments = rest.split('/')
    if (segments.length !== 2 || segments[1] !== 'deliverables') return null
    const workspaceId = decodeSegment(segments[0] ?? '')
    if (workspaceId === null) return notFoundResponse()
    if (ctx.method === 'GET') return listDeliverablesResponse(ctx, workspaceId)
    if (ctx.method === 'POST') return createDeliverableResponse(ctx, workspaceId)
    return null
  }

  const prefix = '/api/workbench/deliverables/'
  if (!pathname.startsWith(prefix)) return null
  const rest = pathname.slice(prefix.length)
  if (rest.length === 0) return null
  const segments = rest.split('/')
  const deliverableId = decodeSegment(segments[0] ?? '')
  if (deliverableId === null) return notFoundResponse()

  if (segments.length === 1) {
    if (ctx.method === 'GET') return deliverableDetailResponse(ctx, deliverableId)
    if (ctx.method === 'PATCH') return renameDeliverableResponse(ctx, deliverableId)
    if (ctx.method === 'DELETE') return deleteDeliverableResponse(ctx, deliverableId)
    return null
  }

  if (segments.length === 2 && segments[1] === 'versions') {
    if (ctx.method === 'GET') return listVersionsResponse(ctx, deliverableId)
    if (ctx.method === 'POST') return saveVersionResponse(ctx, deliverableId)
    return null
  }

  if (segments.length === 3 && segments[1] === 'versions') {
    const versionId = decodeSegment(segments[2] ?? '')
    if (versionId === null) return notFoundResponse()
    if (ctx.method === 'GET') return getVersionResponse(ctx, deliverableId, versionId)
    if (ctx.method === 'DELETE') return deleteVersionResponse(ctx, deliverableId, versionId)
    return null
  }

  if (segments.length === 4 && segments[1] === 'versions' && segments[3] === 'restore') {
    const versionId = decodeSegment(segments[2] ?? '')
    if (versionId === null) return notFoundResponse()
    if (ctx.method === 'POST') return restoreVersionResponse(ctx, deliverableId, versionId)
    return null
  }

  return null
}
