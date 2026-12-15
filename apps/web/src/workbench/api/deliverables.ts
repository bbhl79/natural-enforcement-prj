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
  DELIVERABLE_VERSION_LIMIT,
  DELIVERABLE_VERSION_LIMIT_MESSAGE,
  DeleteDeliverableRequestSchema,
  DeleteDeliverableVersionRequestSchema,
  DeliverableDeletedSchema,
  DeliverableDetailSchema,
  DeliverableSchema,
  DeliverableSummaryListSchema,
  DeliverableVersionDeletedSchema,
  DeliverableVersionListSchema,
  DeliverableVersionSavedBySchema,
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
  blankDeliverableContent,
  deliverableContentEquals,
} from '../deliverable-store.js'
import { readRecordsStore, type WorkbenchRecordsData } from '../records-store.js'
import {
  bumpCorruptedDeliverableRevision,
  corruptedDeliverableSummaryOf,
  corruptedVersionInfosFor,
  rawDeliverableId,
  readWorkspaceData,
  removeCorruptedDeliverable,
  removeCorruptedVersion,
  writeWorkspaceData,
  type CorruptedVersionInfo,
  type WorkspaceData,
} from '../workspace-store.js'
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
  /** 成果元数据本身通过契约校验时存在；元数据损坏时为 null。 */
  readonly deliverable: Deliverable | null
  /** 读模型摘要（损坏成果为归一化占位，标记 corrupted:true）。 */
  readonly summary: DeliverableSummary
  /** 成果元数据是否损坏（原始条目未通过 DeliverableSchema）。 */
  readonly corruptedMetadata: boolean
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

function rawRecordOf(raw: unknown): Record<string, unknown> | null {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null
}

function findCorruptedDeliverableSummary(
  data: WorkspaceData,
  deliverableId: string,
): DeliverableSummary | null {
  for (const item of data.corruptedDeliverables ?? []) {
    if (rawDeliverableId(item.raw) !== deliverableId) continue
    const summary = corruptedDeliverableSummaryOf(
      item.raw,
      data.workspace.id,
      data.workspace.createdAt,
    )
    if (summary !== null && summary.id === deliverableId) return summary
  }
  return null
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
    if (deliverable) {
      const summary = access.deliverableSummaries.find((item) => item.id === deliverable.id) ?? {
        id: deliverable.id,
        workspaceId: deliverable.workspaceId,
        title: deliverable.title,
        kind: deliverable.kind,
        origin: deliverable.origin,
        latestVersionId: deliverable.latestVersionId,
        latestVersionNumber: deliverable.latestVersionNumber,
        createdAt: deliverable.createdAt,
        updatedAt: deliverable.updatedAt,
        revision: deliverable.revision,
        corrupted: false,
      }
      return {
        workspaceId,
        data: access.data,
        accessMode: access.accessMode,
        editable: access.editable,
        deliverable,
        summary,
        corruptedMetadata: false,
      }
    }
    const corruptedSummary = findCorruptedDeliverableSummary(access.data, deliverableId)
    if (corruptedSummary !== null) {
      return {
        workspaceId,
        data: access.data,
        accessMode: access.accessMode,
        editable: access.editable,
        deliverable: null,
        summary: corruptedSummary,
        corruptedMetadata: true,
      }
    }
  }
  return null
}

function retainedVersionCountOf(found: DeliverableContext): number {
  const { summary, data } = found
  const healthyCount = data.versions.filter(
    (version) => version.deliverableId === summary.id,
  ).length
  const corruptedCount = corruptedVersionInfosFor(
    data,
    summary.id,
    summary.latestVersionId,
  ).length
  return healthyCount + corruptedCount
}

function latestHealthyVersionOf(found: DeliverableContext): DeliverableVersion | null {
  const { summary, data } = found
  if (summary.latestVersionNumber <= 0 || summary.latestVersionId === null) return null
  const latest =
    data.versions.find(
      (version) =>
        version.id === summary.latestVersionId &&
        version.deliverableId === summary.id &&
        version.versionNumber === summary.latestVersionNumber,
    ) ?? null
  if (latest === null || latest.content.kind !== summary.kind) return null
  return latest
}

function nextVersionNumberFor(found: DeliverableContext): number {
  const { summary, data } = found
  let max = Math.max(0, summary.latestVersionNumber)
  for (const version of data.versions) {
    if (version.deliverableId !== summary.id) continue
    if (version.versionNumber > max) max = version.versionNumber
  }
  for (const info of corruptedVersionInfosFor(data, summary.id, summary.latestVersionId)) {
    if (info.versionNumber !== null && info.versionNumber > max) max = info.versionNumber
  }
  return max + 1
}

function buildDeliverableDetail(found: DeliverableContext): DeliverableDetail {
  const { summary } = found
  const latestVersion = latestHealthyVersionOf(found)
  const corrupted =
    found.corruptedMetadata ||
    (summary.latestVersionNumber > 0 && latestVersion === null)
  return DeliverableDetailSchema.parse({
    id: summary.id,
    workspaceId: summary.workspaceId,
    title: summary.title,
    kind: summary.kind,
    origin: summary.origin,
    latestVersionId: summary.latestVersionId,
    latestVersionNumber: summary.latestVersionNumber,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    revision: summary.revision,
    latestVersion: corrupted ? null : latestVersion,
    versionCount: retainedVersionCountOf(found),
    corrupted,
  })
}

const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/

function corruptedVersionPlaceholder(
  found: DeliverableContext,
  input: {
    readonly id: string
    readonly versionNumber: number
    readonly savedByRaw?: unknown
    readonly createdAtRaw?: unknown
  },
): DeliverableVersion {
  const savedByParsed = DeliverableVersionSavedBySchema.safeParse(input.savedByRaw)
  const savedBy = savedByParsed.success
    ? savedByParsed.data
    : { id: 'corrupted-version', displayName: '数据已损坏', kind: 'user' as const }
  const createdAt =
    typeof input.createdAtRaw === 'string' && ISO_PATTERN.test(input.createdAtRaw)
      ? input.createdAtRaw
      : found.data.workspace.createdAt
  return DeliverableVersionSchema.parse({
    id: input.id,
    deliverableId: found.summary.id,
    workspaceId: found.workspaceId,
    versionNumber: input.versionNumber,
    note: null,
    content: blankDeliverableContent(found.summary.kind),
    savedBy,
    createdAt,
    corrupted: true,
  })
}

/** 版本列表读模型：健康版本照常返回；损坏条目仅返回标记 + 空白占位，不携带损坏正文。 */
function buildVersionEntries(found: DeliverableContext): DeliverableVersion[] {
  const { summary, data } = found
  const healthy = data.versions.filter((version) => version.deliverableId === summary.id)
  const usedNumbers = new Set<number>()
  let fallbackNumber = Math.max(1, summary.latestVersionNumber)
  for (const version of healthy) {
    if (version.versionNumber > fallbackNumber) fallbackNumber = version.versionNumber
  }
  const entries: DeliverableVersion[] = []
  for (const version of healthy) {
    if (version.content.kind !== summary.kind) {
      entries.push(
        corruptedVersionPlaceholder(found, {
          id: version.id,
          versionNumber: version.versionNumber,
          savedByRaw: version.savedBy,
          createdAtRaw: version.createdAt,
        }),
      )
    } else {
      entries.push(version)
    }
    usedNumbers.add(version.versionNumber)
  }
  for (const info of corruptedVersionInfosFor(data, summary.id, summary.latestVersionId)) {
    let versionNumber = info.versionNumber
    if (versionNumber === null || usedNumbers.has(versionNumber)) {
      fallbackNumber += 1
      while (usedNumbers.has(fallbackNumber)) fallbackNumber += 1
      versionNumber = fallbackNumber
    }
    usedNumbers.add(versionNumber)
    const record = rawRecordOf(info.raw)
    entries.push(
      corruptedVersionPlaceholder(found, {
        id: info.id,
        versionNumber,
        savedByRaw: record?.['savedBy'],
        createdAtRaw: record?.['createdAt'],
      }),
    )
  }
  return entries.sort((a, b) => a.versionNumber - b.versionNumber)
}

function findHealthyVersionOf(
  found: DeliverableContext,
  versionId: string,
): DeliverableVersion | null {
  return (
    found.data.versions.find(
      (version) => version.id === versionId && version.deliverableId === found.summary.id,
    ) ?? null
  )
}

function findCorruptedVersionOf(
  found: DeliverableContext,
  versionId: string,
): CorruptedVersionInfo | null {
  return (
    corruptedVersionInfosFor(
      found.data,
      found.summary.id,
      found.summary.latestVersionId,
    ).find((info) => info.id === versionId) ?? null
  )
}

function replaceDeliverableMetadata(
  found: DeliverableContext,
  next: {
    readonly latestVersionId: string | null
    readonly latestVersionNumber: number
  },
  now: string,
): { readonly data: WorkspaceData; readonly updated: Deliverable } {
  const { summary } = found
  const updated = DeliverableSchema.parse({
    id: summary.id,
    workspaceId: summary.workspaceId,
    title: summary.title,
    kind: summary.kind,
    origin: summary.origin,
    latestVersionId: next.latestVersionId,
    latestVersionNumber: next.latestVersionNumber,
    createdAt: summary.createdAt,
    updatedAt: now,
    revision: summary.revision + 1,
  })
  const baseData = found.corruptedMetadata
    ? removeCorruptedDeliverable(found.data, summary.id)
    : found.data
  const deliverables = found.corruptedMetadata
    ? [...baseData.deliverables, updated]
    : baseData.deliverables.map((item) => (item.id === updated.id ? updated : item))
  return { data: { ...baseData, deliverables }, updated }
}

function removeCorruptedVersionsForDeliverable(
  data: WorkspaceData,
  deliverable: Pick<Deliverable, 'id' | 'latestVersionId'>,
): WorkspaceData {
  const current = data.corruptedVersions
  if (current === undefined) return data
  const attributed = new Set(
    corruptedVersionInfosFor(data, deliverable.id, deliverable.latestVersionId).map(
      (info) => info.order,
    ),
  )
  if (attributed.size === 0) return data
  const next = current.filter((item) => !attributed.has(item.order))
  if (next.length === 0) {
    const cleaned = { ...data }
    delete cleaned.corruptedVersions
    return cleaned
  }
  return { ...data, corruptedVersions: next }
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
  const detail = buildDeliverableDetail(found)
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
  if (found.corruptedMetadata || found.deliverable === null) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '本地成果数据已损坏，请重置或删除后重试',
      { revision: found.summary.revision },
    )
  }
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
  const versions = buildVersionEntries(found)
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
  const { summary, workspaceId } = found

  if (body.baseVersionId !== summary.latestVersionId) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.VERSION_CONFLICT,
      '成果已被更新，请基于最新版本重试',
      {
        latestVersionId: summary.latestVersionId,
        latestVersionNumber: summary.latestVersionNumber,
      },
    )
  }
  if (summary.revision !== body.expectedRevision) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '记录状态已变更，请刷新后重试',
      { revision: summary.revision },
    )
  }
  if (body.content.kind !== summary.kind) {
    return validationErrorResponse([
      {
        path: 'content.kind',
        code: 'custom',
        message: '成果内容类型与成果类型不一致',
      },
    ])
  }

  // 最新正文损坏/缺失时允许按「重置为空白模板后重新编辑」追加新版本，不做零改动比较、不改写历史；
  // 最新正文健康时仍校验零改动。
  if (summary.latestVersionNumber > 0) {
    const latestVersion = latestHealthyVersionOf(found)
    if (latestVersion === null) {
      // 历史损坏最新版本保留原位，追加新版本（受 50 版上限约束）。
    } else if (deliverableContentEquals(latestVersion.content, body.content)) {
      return validationErrorResponse([
        {
          path: 'content',
          code: 'custom',
          message: '内容与最新版本一致，无需保存新版本',
        },
      ])
    }
  }

  if (retainedVersionCountOf(found) >= DELIVERABLE_VERSION_LIMIT) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED,
      DELIVERABLE_VERSION_LIMIT_MESSAGE,
    )
  }

  const version = DeliverableVersionSchema.parse({
    id: generateUuid(),
    deliverableId: summary.id,
    workspaceId,
    versionNumber: nextVersionNumberFor(found),
    note: normalizeOptionalNote(body.note),
    content: body.content,
    savedBy: {
      id: ctx.actor.id,
      displayName: ctx.actor.displayName,
      kind: 'user',
    },
    createdAt: ctx.now,
  })
  const replaced = replaceDeliverableMetadata(
    found,
    { latestVersionId: version.id, latestVersionNumber: version.versionNumber },
    ctx.now,
  )
  const nextData = withWorkspaceTouched(
    {
      ...replaced.data,
      versions: [...replaced.data.versions, version],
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

function corruptedVersionResponse(message: string, revision: number): Response {
  return workbenchError(
    409,
    WORKBENCH_ERROR_CODES.STATE_CONFLICT,
    message,
    { revision },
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
  const version = findHealthyVersionOf(found, versionId)
  if (version) {
    if (version.content.kind !== found.summary.kind) {
      return corruptedVersionResponse('版本数据已损坏，无法预览或下载', found.summary.revision)
    }
    return jsonResponse(DeliverableVersionSchema.parse(version), 200)
  }
  const corrupted = findCorruptedVersionOf(found, versionId)
  if (corrupted) {
    return corruptedVersionResponse('版本数据已损坏，无法预览或下载', found.summary.revision)
  }
  return versionNotFoundResponse()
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
  const { summary, data, workspaceId } = found
  const healthyTarget = findHealthyVersionOf(found, versionId)
  const corruptedTarget = healthyTarget === null ? findCorruptedVersionOf(found, versionId) : null
  if (healthyTarget === null && corruptedTarget === null) return versionNotFoundResponse()

  const targetIsLatest = healthyTarget
    ? healthyTarget.id === summary.latestVersionId ||
      healthyTarget.versionNumber === summary.latestVersionNumber
    : versionId === summary.latestVersionId ||
      (corruptedTarget !== null &&
        corruptedTarget.versionNumber !== null &&
        corruptedTarget.versionNumber === summary.latestVersionNumber)
  if (targetIsLatest) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '最新版本不可单独删除',
      { revision: summary.revision },
    )
  }
  if (summary.revision !== body.expectedRevision) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '记录状态已变更，请刷新后重试',
      { revision: summary.revision },
    )
  }

  const baseData =
    corruptedTarget !== null
      ? removeCorruptedVersion(data, corruptedTarget.id)
      : {
          ...data,
          versions: data.versions.filter(
            (version) =>
              !(version.id === healthyTarget!.id && version.deliverableId === summary.id),
          ),
        }
  const mergedData: WorkspaceData = found.corruptedMetadata
    ? bumpCorruptedDeliverableRevision(baseData, summary.id)
    : {
        ...baseData,
        deliverables: baseData.deliverables.map((item) =>
          item.id === summary.id
            ? DeliverableSchema.parse({
                ...item,
                revision: item.revision + 1,
                updatedAt: ctx.now,
              })
            : item,
        ),
      }
  const nextData = withWorkspaceTouched(mergedData, ctx.now)
  writeWorkspaceData(workspaceId, nextData, { storage: ctx.storage, now: ctx.now })
  return jsonResponse(
    DeliverableVersionDeletedSchema.parse({
      id: healthyTarget?.id ?? corruptedTarget!.id,
      deliverableId: summary.id,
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
  const { summary, workspaceId } = found
  const target = findHealthyVersionOf(found, versionId)
  if (target === null) {
    if (findCorruptedVersionOf(found, versionId)) {
      return corruptedVersionResponse('版本数据已损坏，无法恢复', summary.revision)
    }
    return versionNotFoundResponse()
  }
  if (
    target.id === summary.latestVersionId ||
    target.versionNumber === summary.latestVersionNumber
  ) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '已是当前最新版本，无需恢复',
      { revision: summary.revision },
    )
  }
  if (target.content.kind !== summary.kind) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '成果数据异常，请刷新后重试',
      { revision: summary.revision },
    )
  }
  if (summary.revision !== body.expectedRevision) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '记录状态已变更，请刷新后重试',
      { revision: summary.revision },
    )
  }
  if (retainedVersionCountOf(found) >= DELIVERABLE_VERSION_LIMIT) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED,
      DELIVERABLE_VERSION_LIMIT_MESSAGE,
    )
  }

  const version = DeliverableVersionSchema.parse({
    id: generateUuid(),
    deliverableId: summary.id,
    workspaceId,
    versionNumber: nextVersionNumberFor(found),
    note: `恢复自 v${target.versionNumber}`,
    content: target.content,
    savedBy: {
      id: ctx.actor.id,
      displayName: ctx.actor.displayName,
      kind: 'user',
    },
    createdAt: ctx.now,
  })
  const replaced = replaceDeliverableMetadata(
    found,
    { latestVersionId: version.id, latestVersionNumber: version.versionNumber },
    ctx.now,
  )
  const nextData = withWorkspaceTouched(
    {
      ...replaced.data,
      versions: [...replaced.data.versions, version],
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
  const { summary, data, workspaceId } = found
  const retainedCount = retainedVersionCountOf(found)
  let rawHasVersion = false
  if (found.corruptedMetadata) {
    const rawItem = (data.corruptedDeliverables ?? []).find(
      (item) => rawDeliverableId(item.raw) === summary.id,
    )
    const record = rawRecordOf(rawItem?.raw)
    if (record) {
      const latestRawNumber = record['latestVersionNumber']
      const latestRawId = record['latestVersionId']
      rawHasVersion =
        (typeof latestRawNumber === 'number' && latestRawNumber > 0) ||
        (typeof latestRawId === 'string' && latestRawId.length > 0)
    }
  }
  if (
    summary.origin !== 'manual' ||
    summary.latestVersionNumber > 0 ||
    summary.latestVersionId !== null ||
    retainedCount > 0 ||
    rawHasVersion
  ) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.DELIVERABLE_NOT_EMPTY,
      '仅可删除手动新建且从未保存过版本的空白成果',
    )
  }
  if (summary.revision !== body.expectedRevision) {
    return workbenchError(
      409,
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      '记录状态已变更，请刷新后重试',
      { revision: summary.revision },
    )
  }

  const baseData = found.corruptedMetadata
    ? removeCorruptedDeliverable(data, summary.id)
    : {
        ...data,
        deliverables: data.deliverables.filter((item) => item.id !== summary.id),
        versions: data.versions.filter((version) => version.deliverableId !== summary.id),
      }
  const cleanedData = removeCorruptedVersionsForDeliverable(baseData, {
    id: summary.id,
    latestVersionId: summary.latestVersionId,
  })
  const nextData = withWorkspaceTouched(cleanedData, ctx.now)
  writeWorkspaceData(workspaceId, nextData, { storage: ctx.storage, now: ctx.now })
  return jsonResponse(DeliverableDeletedSchema.parse({ id: summary.id, removed: true }), 200)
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
