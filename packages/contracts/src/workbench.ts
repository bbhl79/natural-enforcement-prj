// 工作台传输契约（#196 规格 §4）：页面路由 / API 路径 / 实体 DTO / 分页 / 错误码 / Bot 目录。
//
// 约定：
// - 只定义前端演示数据与未来 HTTP 接口共享的传输 DTO 与路由常量，不从 Prisma 模型反推；
// - 所有对象 schema 显式 `.strict()`，类型统一用 `z.infer` 导出；
// - API 前缀统一 `/api/workbench/*`，页面路由 `/workbench*` 与之彻底分离、互不占用。
import { z } from 'zod'
import type { ApiContractEndpoint } from './api-contract.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

// ---------- 页面路由（与 API 前缀彻底分离） ----------

export const WORKBENCH_ROUTES = {
  list: '/workbench',
  clueDetail: '/workbench/clues/:clueId',
  workspace: '/workbench/workspaces/:workspaceId',
  workspaceBot: '/workbench/workspaces/:workspaceId/bots/:botId',
} as const

function encodeSegment(value: string): string {
  return encodeURIComponent(value)
}

/** 线索详情页（未转案线索 / 已转案线索溯源） */
export function workbenchCluePath(clueId: string): string {
  return `/workbench/clues/${encodeSegment(clueId)}`
}

/** 办案工作区页（线索核查中或案件办理中） */
export function workbenchWorkspacePath(workspaceId: string): string {
  return `/workbench/workspaces/${encodeSegment(workspaceId)}`
}

/** 工作区 + 指定 Bot 的独立对话页 */
export function workbenchWorkspaceBotPath(workspaceId: string, botId: string): string {
  return `/workbench/workspaces/${encodeSegment(workspaceId)}/bots/${encodeSegment(botId)}`
}

/**
 * 列表行目标地址的唯一判定规则（WB-ROUTE-08）：
 * workspaceId 非空 → 工作区页；为空 → 线索详情页。
 */
export function workbenchRecordTargetPath(record: {
  readonly id: string
  readonly workspaceId: string | null
}): string {
  return record.workspaceId
    ? workbenchWorkspacePath(record.workspaceId)
    : workbenchCluePath(record.id)
}

// ---------- API 路径（统一 /api/workbench/*） ----------

export const WORKBENCH_API_PREFIX = '/api/workbench'

export const WORKBENCH_API_ROUTES = {
  actor: `${WORKBENCH_API_PREFIX}/actor`,
  assignableUsers: `${WORKBENCH_API_PREFIX}/assignable-users`,
  records: `${WORKBENCH_API_PREFIX}/records`,
  clues: `${WORKBENCH_API_PREFIX}/clues`,
  clue: `${WORKBENCH_API_PREFIX}/clues/:clueId`,
  clueAssign: `${WORKBENCH_API_PREFIX}/clues/:clueId/assign`,
  clueReturnToUnassigned: `${WORKBENCH_API_PREFIX}/clues/:clueId/return-to-unassigned`,
  clueReassign: `${WORKBENCH_API_PREFIX}/clues/:clueId/reassign`,
  clueAccept: `${WORKBENCH_API_PREFIX}/clues/:clueId/accept`,
  clueSupervisions: `${WORKBENCH_API_PREFIX}/clues/:clueId/supervisions`,
  clueConvertToCase: `${WORKBENCH_API_PREFIX}/clues/:clueId/convert-to-case`,
  clueClose: `${WORKBENCH_API_PREFIX}/clues/:clueId/close`,
  cases: `${WORKBENCH_API_PREFIX}/cases`,
  case: `${WORKBENCH_API_PREFIX}/cases/:caseId`,
  caseReassign: `${WORKBENCH_API_PREFIX}/cases/:caseId/reassign`,
  caseSupervisions: `${WORKBENCH_API_PREFIX}/cases/:caseId/supervisions`,
  bots: `${WORKBENCH_API_PREFIX}/bots`,
  workspaces: `${WORKBENCH_API_PREFIX}/workspaces`,
  workspace: `${WORKBENCH_API_PREFIX}/workspaces/:workspaceId`,
  workspaceMessages: `${WORKBENCH_API_PREFIX}/workspaces/:workspaceId/bots/:botId/messages`,
  message: `${WORKBENCH_API_PREFIX}/messages/:messageId`,
  messageStop: `${WORKBENCH_API_PREFIX}/messages/:messageId/stop`,
  messageRetry: `${WORKBENCH_API_PREFIX}/messages/:messageId/retry`,
  workspaceDeliverables: `${WORKBENCH_API_PREFIX}/workspaces/:workspaceId/deliverables`,
  deliverable: `${WORKBENCH_API_PREFIX}/deliverables/:deliverableId`,
  deliverableVersions: `${WORKBENCH_API_PREFIX}/deliverables/:deliverableId/versions`,
  deliverableVersion: `${WORKBENCH_API_PREFIX}/deliverables/:deliverableId/versions/:versionId`,
  deliverableVersionRestore: `${WORKBENCH_API_PREFIX}/deliverables/:deliverableId/versions/:versionId/restore`,
} as const

export function workbenchActorApiPath(): string {
  return WORKBENCH_API_ROUTES.actor
}

export function workbenchAssignableUsersApiPath(): string {
  return WORKBENCH_API_ROUTES.assignableUsers
}

export function workbenchRecordsApiPath(): string {
  return WORKBENCH_API_ROUTES.records
}

export function workbenchCluesApiPath(): string {
  return WORKBENCH_API_ROUTES.clues
}

export function workbenchClueApiPath(clueId: string): string {
  return WORKBENCH_API_ROUTES.clue.replace(':clueId', encodeSegment(clueId))
}

export function workbenchClueAssignApiPath(clueId: string): string {
  return WORKBENCH_API_ROUTES.clueAssign.replace(':clueId', encodeSegment(clueId))
}

export function workbenchClueReturnToUnassignedApiPath(clueId: string): string {
  return WORKBENCH_API_ROUTES.clueReturnToUnassigned.replace(':clueId', encodeSegment(clueId))
}

export function workbenchClueAcceptApiPath(clueId: string): string {
  return WORKBENCH_API_ROUTES.clueAccept.replace(':clueId', encodeSegment(clueId))
}

export function workbenchClueConvertToCaseApiPath(clueId: string): string {
  return WORKBENCH_API_ROUTES.clueConvertToCase.replace(':clueId', encodeSegment(clueId))
}

export function workbenchClueReassignApiPath(clueId: string): string {
  return WORKBENCH_API_ROUTES.clueReassign.replace(':clueId', encodeSegment(clueId))
}

export function workbenchClueCloseApiPath(clueId: string): string {
  return WORKBENCH_API_ROUTES.clueClose.replace(':clueId', encodeSegment(clueId))
}

export function workbenchClueSupervisionsApiPath(clueId: string): string {
  return WORKBENCH_API_ROUTES.clueSupervisions.replace(':clueId', encodeSegment(clueId))
}

export function workbenchCasesApiPath(): string {
  return WORKBENCH_API_ROUTES.cases
}

export function workbenchCaseApiPath(caseId: string): string {
  return WORKBENCH_API_ROUTES.case.replace(':caseId', encodeSegment(caseId))
}

export function workbenchCaseReassignApiPath(caseId: string): string {
  return WORKBENCH_API_ROUTES.caseReassign.replace(':caseId', encodeSegment(caseId))
}

export function workbenchCaseSupervisionsApiPath(caseId: string): string {
  return WORKBENCH_API_ROUTES.caseSupervisions.replace(':caseId', encodeSegment(caseId))
}

export function workbenchBotsApiPath(): string {
  return WORKBENCH_API_ROUTES.bots
}

export function workbenchWorkspaceApiPath(workspaceId: string): string {
  return WORKBENCH_API_ROUTES.workspace.replace(':workspaceId', encodeSegment(workspaceId))
}

export function workbenchWorkspaceMessagesApiPath(workspaceId: string, botId: string): string {
  return WORKBENCH_API_ROUTES.workspaceMessages
    .replace(':workspaceId', encodeSegment(workspaceId))
    .replace(':botId', encodeSegment(botId))
}

export function workbenchMessageStopApiPath(messageId: string): string {
  return WORKBENCH_API_ROUTES.messageStop.replace(':messageId', encodeSegment(messageId))
}

export function workbenchMessageRetryApiPath(messageId: string): string {
  return WORKBENCH_API_ROUTES.messageRetry.replace(':messageId', encodeSegment(messageId))
}

export function workbenchWorkspaceDeliverablesApiPath(workspaceId: string): string {
  return WORKBENCH_API_ROUTES.workspaceDeliverables.replace(':workspaceId', encodeSegment(workspaceId))
}

export function workbenchDeliverableApiPath(deliverableId: string): string {
  return WORKBENCH_API_ROUTES.deliverable.replace(':deliverableId', encodeSegment(deliverableId))
}

export function workbenchDeliverableVersionsApiPath(deliverableId: string): string {
  return WORKBENCH_API_ROUTES.deliverableVersions.replace(':deliverableId', encodeSegment(deliverableId))
}

export function workbenchDeliverableVersionApiPath(deliverableId: string, versionId: string): string {
  return WORKBENCH_API_ROUTES.deliverableVersion
    .replace(':deliverableId', encodeSegment(deliverableId))
    .replace(':versionId', encodeSegment(versionId))
}

export function workbenchDeliverableVersionRestoreApiPath(
  deliverableId: string,
  versionId: string,
): string {
  return WORKBENCH_API_ROUTES.deliverableVersionRestore
    .replace(':deliverableId', encodeSegment(deliverableId))
    .replace(':versionId', encodeSegment(versionId))
}

// ---------- 错误码与错误信封 ----------

export const WORKBENCH_ERROR_CODE_LIST = [
  'NOT_FOUND_OR_FORBIDDEN',
  'FORBIDDEN',
  'STATE_CONFLICT',
  'VERSION_CONFLICT',
  'DELIVERABLE_LIMIT_REACHED',
  'DELIVERABLE_NOT_EMPTY',
] as const

export const WORKBENCH_ERROR_CODES = {
  NOT_FOUND_OR_FORBIDDEN: 'NOT_FOUND_OR_FORBIDDEN',
  FORBIDDEN: 'FORBIDDEN',
  STATE_CONFLICT: 'STATE_CONFLICT',
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  DELIVERABLE_LIMIT_REACHED: 'DELIVERABLE_LIMIT_REACHED',
  DELIVERABLE_NOT_EMPTY: 'DELIVERABLE_NOT_EMPTY',
} as const satisfies Readonly<Record<string, (typeof WORKBENCH_ERROR_CODE_LIST)[number]>>

export type WorkbenchErrorCode = (typeof WORKBENCH_ERROR_CODE_LIST)[number]

export const WorkbenchErrorCodeSchema = z.enum(WORKBENCH_ERROR_CODE_LIST)

/** 工作台错误正文沿用 HttpErrorSchema，仅把 code 收紧到工作台码表；不另造错误信封。 */
export const WorkbenchErrorSchema = HttpErrorSchema.extend({
  code: WorkbenchErrorCodeSchema.optional(),
})

/** 409 STATE_CONFLICT：可附当前 revision / status；转案冲突附 caseId。 */
export const StateConflictErrorSchema = WorkbenchErrorSchema.extend({
  code: z.literal(WORKBENCH_ERROR_CODES.STATE_CONFLICT),
  revision: z.number().int().positive().optional(),
  status: z.string().optional(),
  caseId: z.string().uuid().optional(),
})

/** 409 VERSION_CONFLICT：附最新版本标识/版本号（0 版时标识为 null、版本号为 0）。 */
export const VersionConflictErrorSchema = WorkbenchErrorSchema.extend({
  code: z.literal(WORKBENCH_ERROR_CODES.VERSION_CONFLICT),
  latestVersionId: z.string().uuid().nullable().optional(),
  latestVersionNumber: z.number().int().min(0).optional(),
})

/** 409 DELIVERABLE_LIMIT_REACHED：成果版本数达到 50 版上限。 */
export const DeliverableLimitReachedErrorSchema = WorkbenchErrorSchema.extend({
  code: z.literal(WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED),
})

/** 409 DELIVERABLE_NOT_EMPTY：仅删空成果等受限操作使用。 */
export const DeliverableNotEmptyErrorSchema = WorkbenchErrorSchema.extend({
  code: z.literal(WORKBENCH_ERROR_CODES.DELIVERABLE_NOT_EMPTY),
})

// ---------- 演示身份 ----------

export const DEMO_ROLES = ['supervisor', 'handler'] as const
export const DemoRoleSchema = z.enum(DEMO_ROLES)
export type DemoRole = z.infer<typeof DemoRoleSchema>

export const DEMO_ROLE_LABELS: Readonly<Record<DemoRole, string>> = {
  supervisor: '主管',
  handler: '办案人员',
}

export const DemoActorSchema = z
  .object({
    id: z.string().uuid(),
    displayName: z.string().min(1).max(100),
    demoRole: DemoRoleSchema,
  })
  .strict()
export type DemoActor = z.infer<typeof DemoActorSchema>

// ---------- 线索 / 案件枚举与中文标签 ----------

export const CLUE_STATUSES = ['unassigned', 'assigned', 'verifying', 'converted', 'closed'] as const
export const ClueStatusSchema = z.enum(CLUE_STATUSES)
export type ClueStatus = z.infer<typeof ClueStatusSchema>

export const CLUE_STATUS_LABELS: Readonly<Record<ClueStatus, string>> = {
  unassigned: '未分派',
  assigned: '已分派',
  verifying: '核查中',
  converted: '已转案',
  closed: '结案',
}

export const CASE_STATUSES = ['in_progress', 'closed'] as const
export const CaseStatusSchema = z.enum(CASE_STATUSES)
export type CaseStatus = z.infer<typeof CaseStatusSchema>

export const CASE_STATUS_LABELS: Readonly<Record<CaseStatus, string>> = {
  in_progress: '办理中',
  closed: '结案',
}

/** 状态标签中文全集：未分派 / 已分派 / 核查中 / 已转案 / 办理中 / 结案 */
export const WORKBENCH_STATUS_LABELS: Readonly<Record<ClueStatus | CaseStatus, string>> = {
  ...CLUE_STATUS_LABELS,
  ...CASE_STATUS_LABELS,
}

export function workbenchStatusLabel(status: ClueStatus | CaseStatus): string {
  return WORKBENCH_STATUS_LABELS[status]
}

export const CLUE_SOURCES = ['satellite', 'patrol', 'public_report', 'superior_assigned', 'other'] as const
export const ClueSourceSchema = z.enum(CLUE_SOURCES)
export type ClueSource = z.infer<typeof ClueSourceSchema>

export const CLUE_SOURCE_LABELS: Readonly<Record<ClueSource, string>> = {
  satellite: '卫片执法',
  patrol: '巡查发现',
  public_report: '群众举报',
  superior_assigned: '上级交办',
  other: '其他',
}

// ---------- 结案理由与结案去向 ----------

export const CLUE_CLOSE_REASON_KINDS = ['invalid', 'duplicate', 'other'] as const
export const ClueCloseReasonKindSchema = z.enum(CLUE_CLOSE_REASON_KINDS)
export type ClueCloseReasonKind = z.infer<typeof ClueCloseReasonKindSchema>

export const CLUE_CLOSE_REASON_LABELS: Readonly<Record<ClueCloseReasonKind, string>> = {
  invalid: '无效或不属实',
  duplicate: '重复线索',
  other: '其他',
}

const nonBlankBoundedText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0, { message: '说明不能只包含空白字符' })

/**
 * 结案理由：`{ kind: 'invalid' | 'duplicate' | 'other', note: string | null }`。
 * kind 为 `other` 时 note 必填（1–500 字，非纯空白）。
 */
export const ClueCloseReasonSchema = z
  .object({
    kind: ClueCloseReasonKindSchema,
    note: nonBlankBoundedText(500).nullable(),
  })
  .strict()
  .superRefine((reason, ctx) => {
    if (reason.kind === 'other' && reason.note === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['note'],
        message: '结案理由为「其他」时，补充说明必填（1–500 字）',
      })
    }
  })
export type ClueCloseReason = z.infer<typeof ClueCloseReasonSchema>

export const CLUE_CLOSE_DISPOSITION_KINDS = ['transferred', 'archived', 'merged', 'none'] as const
export const ClueCloseDispositionKindSchema = z.enum(CLUE_CLOSE_DISPOSITION_KINDS)
export type ClueCloseDispositionKind = z.infer<typeof ClueCloseDispositionKindSchema>

export const CLUE_CLOSE_DISPOSITION_LABELS: Readonly<Record<ClueCloseDispositionKind, string>> = {
  transferred: '转其他处理渠道',
  archived: '存档备查',
  merged: '并入其他线索或案件',
  none: '无后续去向',
}

/**
 * 结案去向：`{ kind: 'transferred' | 'archived' | 'merged' | 'none', detail: string | null }`。
 * `transferred` 时 detail 必填（≤500 字）；`merged` 可选目标编号/说明；其余可为空。
 */
export const ClueCloseDispositionSchema = z
  .object({
    kind: ClueCloseDispositionKindSchema,
    detail: nonBlankBoundedText(500).nullable(),
  })
  .strict()
  .superRefine((disposition, ctx) => {
    if (disposition.kind === 'transferred' && disposition.detail === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['detail'],
        message: '转其他处理渠道时，去向说明必填（≤500 字）',
      })
    }
  })
export type ClueCloseDisposition = z.infer<typeof ClueCloseDispositionSchema>

// ---------- 实体 DTO ----------

const uuid = z.string().uuid()
const isoTimestamp = z.string().datetime()
const revision = z.number().int().positive()

/** 完整线索记录（演示存储记录层；接口回退/详情校验用）。 */
export const ClueRecordSchema = z
  .object({
    id: uuid,
    clueNo: z.string().min(1),
    title: z.string().min(1),
    source: ClueSourceSchema,
    sourceDetail: z.string().max(100).nullable(),
    illegalType: z.string().max(50).nullable(),
    description: z.string(),
    region: z.string().nullable(),
    status: ClueStatusSchema,
    assigneeId: uuid.nullable(),
    workspaceId: uuid.nullable(),
    caseId: uuid.nullable(),
    receivedAt: isoTimestamp,
    updatedAt: isoTimestamp,
    revision,
    closeReason: ClueCloseReasonSchema.nullable(),
    closeDisposition: ClueCloseDispositionSchema.nullable(),
    closedAt: isoTimestamp.nullable(),
    closedBy: uuid.nullable(),
  })
  .strict()
export type ClueRecord = z.infer<typeof ClueRecordSchema>

export const CLUE_ACCESS_MODES = ['editable', 'readonly'] as const
export const ClueAccessModeSchema = z.enum(CLUE_ACCESS_MODES)
export type ClueAccessMode = z.infer<typeof ClueAccessModeSchema>

/** 线索详情（GET /api/workbench/clues/:clueId）：完整记录 + 派生 accessMode。 */
export const ClueDetailSchema = ClueRecordSchema.extend({
  accessMode: ClueAccessModeSchema,
}).strict()
export type ClueDetail = z.infer<typeof ClueDetailSchema>

/** 承办人候选目录（仅主管可读）：办案人员与主管自己。 */
export const AssignableUsersSchema = z.array(DemoActorSchema)
export type AssignableUsers = z.infer<typeof AssignableUsersSchema>

const CLUE_TITLE_MAX = 200
const CLUE_DESCRIPTION_MAX = 2000
const CLUE_OPTION_TEXT_MAX = 100

/** 模拟接收线索请求：不含 illegalType，也不携带 expectedRevision。 */
export const CreateClueRequestSchema = z
  .object({
    title: nonBlankBoundedText(CLUE_TITLE_MAX),
    source: ClueSourceSchema,
    description: nonBlankBoundedText(CLUE_DESCRIPTION_MAX),
    region: z.string().max(CLUE_OPTION_TEXT_MAX).nullable().optional(),
    sourceDetail: z.string().max(CLUE_OPTION_TEXT_MAX).nullable().optional(),
  })
  .strict()
export type CreateClueRequest = z.infer<typeof CreateClueRequestSchema>

export const AssignClueRequestSchema = z
  .object({
    assigneeId: uuid,
    expectedRevision: revision,
  })
  .strict()
export type AssignClueRequest = z.infer<typeof AssignClueRequestSchema>

export const ReturnToUnassignedRequestSchema = z
  .object({
    expectedRevision: revision,
  })
  .strict()
export type ReturnToUnassignedRequest = z.infer<typeof ReturnToUnassignedRequestSchema>

/** 线索结案请求：必填理由与去向，按契约执行联动校验；乐观并发携带 expectedRevision。 */
export const CloseClueRequestSchema = z
  .object({
    reason: ClueCloseReasonSchema,
    disposition: ClueCloseDispositionSchema,
    expectedRevision: revision,
  })
  .strict()
export type CloseClueRequest = z.infer<typeof CloseClueRequestSchema>

/** 转派线索/案件请求：更换承办人，不改主状态。 */
export const ReassignRequestSchema = z
  .object({
    assigneeId: uuid,
    expectedRevision: revision,
  })
  .strict()
export type ReassignRequest = z.infer<typeof ReassignRequestSchema>

export const WorkbenchClueParamsSchema = z
  .object({
    clueId: z.string().min(1),
  })
  .strict()
export type WorkbenchClueParams = z.infer<typeof WorkbenchClueParamsSchema>

/** 案件记录（确认转案在同一工作区创建的唯一案件）。 */
export const CaseRecordSchema = z
  .object({
    id: uuid,
    caseNo: z.string().min(1),
    title: z.string().min(1),
    sourceClueId: uuid,
    sourceClueNo: z.string().min(1),
    workspaceId: uuid,
    status: CaseStatusSchema,
    assigneeId: uuid.nullable(),
    convertedAt: isoTimestamp,
    convertedBy: uuid,
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp,
    revision,
  })
  .strict()
export type CaseRecord = z.infer<typeof CaseRecordSchema>

/** 工作区聚合的元数据记录（对话/成果详情由后续契约扩展）。 */
export const CaseWorkspaceSchema = z
  .object({
    id: uuid,
    originClueId: uuid,
    caseId: uuid.nullable(),
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp,
    revision,
  })
  .strict()
export type CaseWorkspace = z.infer<typeof CaseWorkspaceSchema>

// ---------- Bot 标识（供 Bot 目录与对话/消息实体共用） ----------

export const BOT_IDS = ['clue-verification', 'document-drafting', 'regulation-search'] as const
export const BotIdSchema = z.enum(BOT_IDS)
export type BotId = z.infer<typeof BotIdSchema>

/** 线索详情/案件详情/工作区中复用的来源线索摘要。 */
export const SourceClueSummarySchema = z
  .object({
    id: uuid,
    clueNo: z.string().min(1),
    title: z.string().min(1),
    status: ClueStatusSchema,
    source: ClueSourceSchema,
    assigneeId: uuid.nullable(),
    workspaceId: uuid.nullable(),
    caseId: uuid.nullable(),
  })
  .strict()
export type SourceClueSummary = z.infer<typeof SourceClueSummarySchema>

/** 受理线索请求：只接收 expectedRevision。 */
export const AcceptClueRequestSchema = z
  .object({
    expectedRevision: revision,
  })
  .strict()
export type AcceptClueRequest = z.infer<typeof AcceptClueRequestSchema>

/** 受理成功返回更新后的线索记录（status=verifying，携带 workspaceId）。 */
export const AcceptClueResponseSchema = ClueRecordSchema
export type AcceptClueResponse = z.infer<typeof AcceptClueResponseSchema>

export const WorkbenchWorkspaceParamsSchema = z
  .object({
    workspaceId: z.string().min(1),
  })
  .strict()
export type WorkbenchWorkspaceParams = z.infer<typeof WorkbenchWorkspaceParamsSchema>

export const WorkbenchCaseParamsSchema = z
  .object({
    caseId: z.string().min(1),
  })
  .strict()
export type WorkbenchCaseParams = z.infer<typeof WorkbenchCaseParamsSchema>

/** 案件详情（GET /api/workbench/cases/:caseId）：案件记录 + 来源线索摘要 + 案件办理入口 accessMode。 */
export const CaseDetailSchema = CaseRecordSchema.extend({
  sourceClue: SourceClueSummarySchema,
  accessMode: ClueAccessModeSchema,
}).strict()
export type CaseDetail = z.infer<typeof CaseDetailSchema>

/** 确认转案请求：只接收 expectedRevision（幂等重复提交携带同一值）。 */
export const ConvertClueToCaseRequestSchema = z
  .object({
    expectedRevision: revision,
  })
  .strict()
export type ConvertClueToCaseRequest = z.infer<typeof ConvertClueToCaseRequestSchema>

/**
 * 确认转案响应：新创建或幂等命中的既有 `CaseRecord`。
 * 409 STATE_CONFLICT 在记录已转案时附 `caseId`（见 StateConflictErrorSchema）。
 */
export const ConvertClueToCaseResponseSchema = CaseRecordSchema
export type ConvertClueToCaseResponse = z.infer<typeof ConvertClueToCaseResponseSchema>

/** 工作区记录投影：当前工作区对应的线索或案件（含来源线索摘要与 workspaceId）。 */
export const WorkspaceRecordSchema = z
  .discriminatedUnion('recordType', [
    z
      .object({
        recordType: z.literal('clue'),
        id: uuid,
        recordNo: z.string().min(1),
        title: z.string().min(1),
        status: ClueStatusSchema,
        assigneeId: uuid.nullable(),
        workspaceId: uuid,
        sourceClue: SourceClueSummarySchema,
        updatedAt: isoTimestamp,
        revision,
      })
      .strict(),
    z
      .object({
        recordType: z.literal('case'),
        id: uuid,
        recordNo: z.string().min(1),
        title: z.string().min(1),
        status: CaseStatusSchema,
        assigneeId: uuid.nullable(),
        workspaceId: uuid,
        sourceClue: SourceClueSummarySchema,
        updatedAt: isoTimestamp,
        revision,
      })
      .strict(),
  ])
export type WorkspaceRecord = z.infer<typeof WorkspaceRecordSchema>

// ---------- 对话与消息实体（#203 先行契约；#204 实施对话） ----------

export const CONVERSATION_GENERATION_STATUSES = ['idle', 'streaming', 'stopped', 'failed'] as const
export const ConversationGenerationStatusSchema = z.enum(CONVERSATION_GENERATION_STATUSES)
export type ConversationGenerationStatus = z.infer<typeof ConversationGenerationStatusSchema>

export const ConversationSchema = z
  .object({
    id: uuid,
    workspaceId: uuid,
    botId: BotIdSchema,
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp,
  })
  .strict()
export type Conversation = z.infer<typeof ConversationSchema>

export const ConversationMessageCardSchema = z
  .object({
    type: z.literal('deliverable_ready'),
    deliverableId: uuid,
    deliverableTitle: z.string().min(1),
    versionId: uuid,
    versionNumber: z.number().int().positive(),
  })
  .strict()
export type ConversationMessageCard = z.infer<typeof ConversationMessageCardSchema>

export const CONVERSATION_MESSAGE_ROLES = ['user', 'assistant'] as const
export const ConversationMessageRoleSchema = z.enum(CONVERSATION_MESSAGE_ROLES)
export type ConversationMessageRole = z.infer<typeof ConversationMessageRoleSchema>

export const CONVERSATION_REPLY_STATUSES = ['streaming', 'completed', 'stopped', 'failed'] as const
export const ConversationReplyStatusSchema = z.enum(CONVERSATION_REPLY_STATUSES)
export type ConversationReplyStatus = z.infer<typeof ConversationReplyStatusSchema>

export const ConversationMessageSchema = z
  .object({
    id: uuid,
    conversationId: uuid,
    workspaceId: uuid,
    botId: BotIdSchema,
    role: ConversationMessageRoleSchema,
    content: z.string(),
    card: ConversationMessageCardSchema.nullable(),
    replyStatus: ConversationReplyStatusSchema.nullable(),
    createdAt: isoTimestamp,
    completedAt: isoTimestamp.nullable(),
  })
  .strict()
  .superRefine((message, ctx) => {
    if (message.role === 'user' && message.replyStatus !== null) {
      ctx.addIssue({
        code: 'custom',
        path: ['replyStatus'],
        message: '用户消息的 replyStatus 恒为 null',
      })
    }
  })
export type ConversationMessage = z.infer<typeof ConversationMessageSchema>

/** 工作区 GET 返回的对话摘要：含对话级生成状态（最新助手消息 completed 推导为 idle）。 */
export const ConversationSummarySchema = z
  .object({
    id: uuid,
    workspaceId: uuid,
    botId: BotIdSchema,
    generationStatus: ConversationGenerationStatusSchema,
    messageCount: z.number().int().min(0),
    lastMessageAt: isoTimestamp.nullable(),
    updatedAt: isoTimestamp,
  })
  .strict()
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>

/** 未发送对话草稿（#205 / SPEC §1、§5、§8）：仅浏览器本地个人状态，按用户 + 工作区 + Bot 隔离。 */
export const ConversationDraftSchema = z
  .object({
    workspaceId: uuid,
    botId: BotIdSchema,
    content: z.string(),
    updatedAt: isoTimestamp,
  })
  .strict()
export type ConversationDraft = z.infer<typeof ConversationDraftSchema>

// ---------- 对话消息收发 / 分页 / 停止 / 重试请求响应与路径契约（#204） ----------

export const CONVERSATION_MESSAGE_CONTENT_MAX = 2000

/** 发送消息请求：只接收非空 content（1–2000 字，非纯空白），不携带 actor/role。 */
export const SendConversationMessageRequestSchema = z
  .object({
    content: nonBlankBoundedText(CONVERSATION_MESSAGE_CONTENT_MAX),
  })
  .strict()
export type SendConversationMessageRequest = z.infer<typeof SendConversationMessageRequestSchema>

/** 发送消息响应：即时落盘的用户消息 + 创建中的 streaming 助手占位消息。 */
export const SendConversationMessageResponseSchema = z
  .object({
    userMessage: ConversationMessageSchema,
    assistantMessage: ConversationMessageSchema,
  })
  .strict()
export type SendConversationMessageResponse = z.infer<typeof SendConversationMessageResponseSchema>

/** 工作区 + Bot 路径参数（对话消息端点）。 */
export const WorkbenchWorkspaceBotParamsSchema = z
  .object({
    workspaceId: z.string().min(1),
    botId: z.string().min(1),
  })
  .strict()
export type WorkbenchWorkspaceBotParams = z.infer<typeof WorkbenchWorkspaceBotParamsSchema>

/** 消息路径参数（停止 / 重试端点）。 */
export const WorkbenchMessageParamsSchema = z
  .object({
    messageId: z.string().min(1),
  })
  .strict()
export type WorkbenchMessageParams = z.infer<typeof WorkbenchMessageParamsSchema>

/** 停止 / 重试成功均返回原位置的更新后助手消息。 */
export const StopConversationMessageResponseSchema = ConversationMessageSchema
export type StopConversationMessageResponse = z.infer<typeof StopConversationMessageResponseSchema>
export const RetryConversationMessageResponseSchema = ConversationMessageSchema
export type RetryConversationMessageResponse = z.infer<typeof RetryConversationMessageResponseSchema>

// ---------- 确定性演示对话脚本 / 触发词 / 异常开关（#204 / SPEC §4、§8、WB-CONTRACT-04） ----------
//
// 首版不接真实模型：脚本按关键字或轮次确定性选择、按固定切片输出；
// 异常（失败/自动停止）只由导出触发词或异常开关确定性触发，不使用随机失败。

export const WORKBENCH_CONVERSATION_TRIGGERS = {
  /** 用户消息包含该触发词时，助手回复输出首个切片后确定性失败 */
  fail: '模拟生成失败',
  /** 用户消息包含该触发词时，助手回复输出首个切片后确定性停止 */
  autoStop: '模拟中途停止',
} as const
export type WorkbenchConversationTrigger = keyof typeof WORKBENCH_CONVERSATION_TRIGGERS

export const WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES = {
  /** 一次性开关：使下一条助手回复确定性失败（测试/演示注入用，不新增产品调试面板） */
  FAIL_NEXT_REPLY: 'fail_next_reply',
} as const
export type WorkbenchConversationExceptionSwitch =
  (typeof WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES)[keyof typeof WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES]

/** 流式切片定时器与节流存储写入/订阅通知间隔（毫秒；测试用假定时器按此确定性推进）。 */
export const WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS = 120

/** 确定性失败 / 触发停止在输出第 N 个切片后发生（保留已输出部分内容）。 */
export const WORKBENCH_CONVERSATION_FAILURE_AFTER_CHUNKS = 1
export const WORKBENCH_CONVERSATION_AUTOSTOP_AFTER_CHUNKS = 1

// ---------- Bot 联动成果确定性脚本常量（#209 / SPEC §9.1、§9.5） ----------
// 预置脚本命中关键字或轮次时，回复成功完成后确定性生成/更新对应成果并附加「成果已就绪」卡片。
// 不接真实模型：标题、内容、版本说明均为固定常量，测试与种子读取同一份导出常量。

export const WORKBENCH_BOT_DELIVERABLE_NOTES = {
  generate: 'Bot 生成',
  update: 'Bot 更新',
} as const

export const WORKBENCH_BOT_DELIVERABLE_KEYS = {
  verificationPoints: 'verification-points',
  filingForm: 'filing-form',
} as const
export type WorkbenchBotDeliverableKey =
  (typeof WORKBENCH_BOT_DELIVERABLE_KEYS)[keyof typeof WORKBENCH_BOT_DELIVERABLE_KEYS]

/** 预置联动目标的固定标题与内容类型（供脚本、种子与测试共用）。 */
export const WORKBENCH_BOT_DELIVERABLE_TARGETS = {
  verificationPoints: {
    title: '核查要点表',
    kind: 'table',
  },
  filingForm: {
    title: '《立案（不予立案）呈批表》草稿',
    kind: 'markdown',
  },
} as const satisfies Record<string, { readonly title: string; readonly kind: 'markdown' | 'table' }>

export interface BotDeliverableTemplate {
  readonly key: WorkbenchBotDeliverableKey
  readonly title: string
  readonly kind: DeliverableKind
  /** 成果尚不存在时写入的已保存正文（版本说明「Bot 生成」）。 */
  readonly generateContent: DeliverableContent
  /** 成果已存在时写入的已保存正文（版本说明「Bot 更新」）。 */
  readonly updateContent: DeliverableContent
}

/** 预置脚本成果联动模板：表格（核查要点表）与 Markdown（立案呈批表草稿）各一。 */
export const WORKBENCH_BOT_DELIVERABLE_TEMPLATES: Readonly<
  Record<'verificationPoints' | 'filingForm', BotDeliverableTemplate>
> = {
  verificationPoints: {
    key: WORKBENCH_BOT_DELIVERABLE_KEYS.verificationPoints,
    title: WORKBENCH_BOT_DELIVERABLE_TARGETS.verificationPoints.title,
    kind: WORKBENCH_BOT_DELIVERABLE_TARGETS.verificationPoints.kind,
    generateContent: {
      kind: 'table',
      template: 'verification_points',
      rows: [
        {
          id: 'bot-vp-row-1',
          item: '用地审批手续',
          finding: '核对是否取得用地批准文件、供地合同或权属证明',
          remark: '待现场核实',
        },
        {
          id: 'bot-vp-row-2',
          item: '现场占地范围',
          finding: '比对卫片图斑与实测占地范围是否一致',
          remark: '需附坐标定位记录',
        },
        {
          id: 'bot-vp-row-3',
          item: '国土空间规划情况',
          finding: '核实规划用途及是否涉及永久基本农田',
          remark: '',
        },
      ],
    },
    updateContent: {
      kind: 'table',
      template: 'verification_points',
      rows: [
        {
          id: 'bot-vp-row-1',
          item: '用地审批手续',
          finding: '已核对用地批准文件与权属来源，未发现合法审批手续',
          remark: '现场核实',
        },
        {
          id: 'bot-vp-row-2',
          item: '现场占地范围',
          finding: '实测占地范围与卫片图斑基本吻合，已记录坐标',
          remark: '已附坐标定位记录',
        },
        {
          id: 'bot-vp-row-3',
          item: '国土空间规划情况',
          finding: '涉及永久基本农田，需进一步核实占补平衡情况',
          remark: '重点核查',
        },
        {
          id: 'bot-vp-row-4',
          item: '历史遗留问题',
          finding: '核查是否存在历史违法用地补办手续或查处记录',
          remark: '',
        },
      ],
    },
  },
  filingForm: {
    key: WORKBENCH_BOT_DELIVERABLE_KEYS.filingForm,
    title: WORKBENCH_BOT_DELIVERABLE_TARGETS.filingForm.title,
    kind: WORKBENCH_BOT_DELIVERABLE_TARGETS.filingForm.kind,
    generateContent: {
      kind: 'markdown',
      markdown: [
        '# 《立案（不予立案）呈批表》草稿',
        '',
        '## 一、线索来源与违法事实摘要',
        '',
        '根据线索核查情况填写线索来源、违法主体与主要违法事实。',
        '',
        '## 二、立案或不予立案的理由与依据',
        '',
        '对照相关法律法规说明是否符合立案条件，并写明拟处理意见。',
        '',
        '## 三、承办人意见',
        '',
        '（本内容为演示草稿，请承办人核对修改后使用；转案不等于正式立案，审批流程不在演示范围内。）',
      ].join('\n'),
    },
    updateContent: {
      kind: 'markdown',
      markdown: [
        '# 《立案（不予立案）呈批表》草稿',
        '',
        '## 一、线索来源与违法事实摘要',
        '',
        '根据线索核查情况填写线索来源、违法主体与主要违法事实；已补充现场核查经过。',
        '',
        '## 二、立案或不予立案的理由与依据',
        '',
        '对照相关法律法规说明是否符合立案条件，并写明拟处理意见；已补充证据材料清单。',
        '',
        '## 三、承办人意见',
        '',
        '建议依法立案查处，呈报部门负责人审批。',
        '',
        '（本内容为演示草稿，请承办人核对修改后使用；转案不等于正式立案，审批流程不在演示范围内。）',
      ].join('\n'),
    },
  },
}

export interface ConversationScript {
  readonly id: string
  readonly keywords: readonly string[]
  readonly chunks: readonly string[]
  /** 确定性成果联动信号（#209）：回复成功完成后写入已保存正文、追加版本并附加卡片。 */
  readonly deliverable?: BotDeliverableTemplate
}
export type ConversationScriptCatalog = Readonly<
  Record<BotId, readonly ConversationScript[]>
>

export const WORKBENCH_CONVERSATION_SCRIPTS: ConversationScriptCatalog = {
  'clue-verification': [
    {
      id: 'verification-points',
      keywords: ['核查哪些要点', '重点核查', '核查要点'],
      chunks: [
        '建议重点核查以下要点：\n',
        '1. 用地审批手续与权属来源是否齐全；\n',
        '2. 现场实际情况与卫片图斑、历史影像是否一致；\n',
        '3. 是否涉及其他违法行为或历史遗留问题。',
      ],
      deliverable: WORKBENCH_BOT_DELIVERABLE_TEMPLATES.verificationPoints,
    },
    {
      id: 'verification-evidence',
      keywords: ['哪些证据', '现有材料', '材料还缺', '补充证据'],
      chunks: [
        '对照现有材料，建议补充：\n',
        '1. 现场照片与坐标定位记录；\n',
        '2. 用地审批、供地合同或权属证明文件；\n',
        '3. 询问笔录及当事人陈述材料。',
      ],
    },
    {
      id: 'verification-authenticity',
      keywords: ['是否属实', '如何判断', '判断线索'],
      chunks: [
        '判断线索是否属实可围绕三方面：\n',
        '1. 图斑范围与现场占地范围是否吻合；\n',
        '2. 是否存在合法审批手续或豁免情形；\n',
        '3. 证据之间能否相互印证，形成完整链条。',
      ],
    },
  ],
  'document-drafting': [
    {
      id: 'drafting-verification-report',
      keywords: ['核查情况报告', '起草', '核查报告'],
      chunks: [
        '核查情况报告草稿可按以下结构起草：\n',
        '一、线索来源与基本情况；\n',
        '二、核查经过与现场情况；\n',
        '三、核查结论与处理建议。\n',
        '（本内容为演示草稿，请承办人核对修改后使用。）',
      ],
    },
    {
      id: 'drafting-filing-form',
      keywords: ['立案呈批表', '呈批表'],
      chunks: [
        '《立案（不予立案）呈批表》草稿应写清：\n',
        '1. 案件线索来源与违法事实摘要；\n',
        '2. 立案或不予立案的理由与依据；\n',
        '3. 承办人意见与呈报审批意见。\n',
        '转案不等于正式立案，审批流程不在演示范围内。',
      ],
      deliverable: WORKBENCH_BOT_DELIVERABLE_TEMPLATES.filingForm,
    },
    {
      id: 'drafting-conclusion',
      keywords: ['现场核查结论', '归纳', '核查结论'],
      chunks: [
        '归纳现场核查结论时建议：\n',
        '1. 先陈述核实后的客观事实；\n',
        '2. 再对应法律依据说明是否构成违法；\n',
        '3. 最后给出明确的处理建议与理由。',
      ],
    },
  ],
  'regulation-search': [
    {
      id: 'regulation-farmland',
      keywords: ['占用耕地', '耕地', '处罚依据'],
      chunks: [
        '违法占用耕地可参考《土地管理法》及实施条例：\n',
        '1. 未经批准非法占用土地的，责令退还并限期拆除或没收；\n',
        '2. 破坏耕地种植条件的，可处以罚款；\n',
        '3. 涉嫌犯罪的，依法移送追究刑事责任。',
      ],
    },
    {
      id: 'regulation-sand',
      keywords: ['非法采砂', '采砂'],
      chunks: [
        '非法采砂涉及的主要法律法规包括：\n',
        '1. 《矿产资源法》关于无证开采的规定；\n',
        '2. 《河道管理条例》关于河道采砂许可的规定；\n',
        '3. 情节严重时适用《刑法》非法采矿罪条款。',
      ],
    },
    {
      id: 'regulation-temporary-land',
      keywords: ['临时用地', '审批'],
      chunks: [
        '临时用地审批需注意：\n',
        '1. 使用期限一般不超过二年；\n',
        '2. 不得修建永久性建筑物；\n',
        '3. 期限届满后应在一个月内完成土地复垦并交还。',
      ],
    },
  ],
}

/**
 * 确定性选择脚本：用户消息命中任一关键字即取第一条匹配脚本；
 * 否则按该对话此前用户消息轮次（0 起）取模轮换。
 */
export function resolveWorkbenchConversationScript(
  botId: BotId,
  userContent: string,
  priorUserMessageCount: number,
): ConversationScript {
  const scripts = WORKBENCH_CONVERSATION_SCRIPTS[botId]
  const matched = scripts.find((script) =>
    script.keywords.some((keyword) => userContent.includes(keyword)),
  )
  if (matched) return matched
  const count = scripts.length
  const index = ((priorUserMessageCount % count) + count) % count
  return scripts[index] ?? scripts[0]!
}

// ---------- 成果与版本实体（#203 先行契约；#206 实施成果） ----------

export const DELIVERABLE_KINDS = ['markdown', 'table'] as const
export const DeliverableKindSchema = z.enum(DELIVERABLE_KINDS)
export type DeliverableKind = z.infer<typeof DeliverableKindSchema>

export const DELIVERABLE_ORIGINS = ['seed', 'bot', 'manual'] as const
export const DeliverableOriginSchema = z.enum(DELIVERABLE_ORIGINS)
export type DeliverableOrigin = z.infer<typeof DeliverableOriginSchema>

export const DELIVERABLE_TABLE_CELL_MAX = 500
export const DELIVERABLE_TABLE_ROW_MAX = 100
export const DELIVERABLE_TITLE_MAX = 50
export const DELIVERABLE_VERSION_NOTE_MAX = 100
export const DELIVERABLE_VERSION_LIMIT = 50

/** 达到 50 版上限时的统一提示（保存/恢复/Bot 联动/冲突另存共用）。 */
export const DELIVERABLE_VERSION_LIMIT_MESSAGE = `已达到 ${DELIVERABLE_VERSION_LIMIT} 个版本上限，请先导出或删除旧版本`

/** 成果类型中文徽标（文档 / 表格）。 */
export const DELIVERABLE_KIND_LABELS: Readonly<Record<DeliverableKind, string>> = {
  markdown: '文档',
  table: '表格',
}

const tableCellSchema = z.string().max(DELIVERABLE_TABLE_CELL_MAX)

export const DeliverableTableRowSchema = z
  .object({
    id: z.string().min(1).max(64),
    item: tableCellSchema,
    finding: tableCellSchema,
    remark: tableCellSchema,
  })
  .strict()
export type DeliverableTableRow = z.infer<typeof DeliverableTableRowSchema>

export const DeliverableMarkdownContentSchema = z
  .object({
    kind: z.literal('markdown'),
    markdown: z.string(),
  })
  .strict()
export type DeliverableMarkdownContent = z.infer<typeof DeliverableMarkdownContentSchema>

export const DeliverableTableContentSchema = z
  .object({
    kind: z.literal('table'),
    template: z.literal('verification_points'),
    rows: z.array(DeliverableTableRowSchema).max(DELIVERABLE_TABLE_ROW_MAX),
  })
  .strict()
export type DeliverableTableContent = z.infer<typeof DeliverableTableContentSchema>

/** 按 kind 判别的成果内容联合。 */
export const DeliverableContentSchema = z.discriminatedUnion('kind', [
  DeliverableMarkdownContentSchema,
  DeliverableTableContentSchema,
])
export type DeliverableContent = z.infer<typeof DeliverableContentSchema>

export const DeliverableVersionSavedBySchema = z
  .object({
    id: z.string().min(1),
    displayName: z.string().min(1),
    kind: z.enum(['user', 'bot']),
  })
  .strict()
export type DeliverableVersionSavedBy = z.infer<typeof DeliverableVersionSavedBySchema>

export const DeliverableVersionSchema = z
  .object({
    id: uuid,
    deliverableId: uuid,
    workspaceId: uuid,
    versionNumber: z.number().int().positive(),
    note: z.string().max(DELIVERABLE_VERSION_NOTE_MAX).nullable(),
    content: DeliverableContentSchema,
    savedBy: DeliverableVersionSavedBySchema,
    createdAt: isoTimestamp,
    /**
     * 单条历史版本损坏标记（#214）：读模型只在损坏条目上置 true，
     * 健康版本不携带该字段；损坏条目的 content 仅放空白占位，不携带损坏正文。
     */
    corrupted: z.boolean().optional(),
  })
  .strict()
export type DeliverableVersion = z.infer<typeof DeliverableVersionSchema>

const deliverableTitleSchema = z
  .string()
  .min(1)
  .max(DELIVERABLE_TITLE_MAX)
  .refine((value) => value.trim().length > 0, { message: '成果标题不能只包含空白字符' })

/** 新建/重命名输入的标题校验：去首尾空白后 1–50 字（入库前由调用方 trim）。 */
const deliverableTitleInputSchema = z.string().refine(
  (value) => {
    const trimmed = value.trim()
    return trimmed.length >= 1 && trimmed.length <= DELIVERABLE_TITLE_MAX
  },
  { message: `成果标题去首尾空白后需为 1–${DELIVERABLE_TITLE_MAX} 字` },
)

/**
 * 保存前的内容校验：
 * - Markdown 去空白后非空；
 * - 表格 ≥1 行且至少 1 个非序号单元格去空白后非空，单元格 ≤500 字、单表 ≤100 行。
 */
export function validateDeliverableContent(content: DeliverableContent): string | null {
  if (content.kind === 'markdown') {
    return content.markdown.trim().length > 0 ? null : 'Markdown 正文不能为空'
  }
  if (content.rows.length === 0) return '核查要点表至少需要 1 行'
  if (content.rows.length > DELIVERABLE_TABLE_ROW_MAX) {
    return `核查要点表最多 ${DELIVERABLE_TABLE_ROW_MAX} 行`
  }
  const hasOversizedCell = content.rows.some(
    (row) =>
      row.item.length > DELIVERABLE_TABLE_CELL_MAX ||
      row.finding.length > DELIVERABLE_TABLE_CELL_MAX ||
      row.remark.length > DELIVERABLE_TABLE_CELL_MAX,
  )
  if (hasOversizedCell) {
    return `核查要点表单元格不能超过 ${DELIVERABLE_TABLE_CELL_MAX} 字`
  }
  const hasCell = content.rows.some(
    (row) =>
      row.item.trim().length > 0 || row.finding.trim().length > 0 || row.remark.trim().length > 0,
  )
  return hasCell ? null : '核查要点表至少需要 1 个非空单元格'
}

const DeliverableSaveContentSchema = DeliverableContentSchema.superRefine((content, ctx) => {
  const issue = validateDeliverableContent(content)
  if (issue) {
    ctx.addIssue({ code: 'custom', path: [], message: issue })
  }
})

const deliverableBaseSchema = z
  .object({
    id: uuid,
    workspaceId: uuid,
    title: deliverableTitleSchema,
    kind: DeliverableKindSchema,
    origin: DeliverableOriginSchema,
    latestVersionId: uuid.nullable(),
    latestVersionNumber: z.number().int().min(0),
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp,
    revision,
  })
  .strict()

export const DeliverableSchema = deliverableBaseSchema.superRefine((deliverable, ctx) => {
  if (deliverable.latestVersionNumber === 0 && deliverable.latestVersionId !== null) {
    ctx.addIssue({
      code: 'custom',
      path: ['latestVersionId'],
      message: 'latestVersionNumber 为 0 时 latestVersionId 必须为 null',
    })
  }
  if (deliverable.latestVersionNumber > 0 && deliverable.latestVersionId === null) {
    ctx.addIssue({
      code: 'custom',
      path: ['latestVersionId'],
      message: 'latestVersionNumber 大于 0 时 latestVersionId 必填',
    })
  }
})
export type Deliverable = z.infer<typeof DeliverableSchema>

/**
 * 成果详情（GET /api/workbench/deliverables/:deliverableId）：成果元数据 + 最新已保存版本
 * （当前正文恒等于最新版本；损坏成果不携带损坏正文）、保留版本数与 corrupted 标记。
 */
export const DeliverableDetailSchema = deliverableBaseSchema
  .extend({
    latestVersion: DeliverableVersionSchema.nullable(),
    versionCount: z.number().int().min(0),
    corrupted: z.boolean(),
  })
  .strict()
  .superRefine((detail, ctx) => {
    const latest = detail.latestVersion
    if (latest === null) return
    if (
      latest.id !== detail.latestVersionId ||
      latest.deliverableId !== detail.id ||
      latest.versionNumber !== detail.latestVersionNumber ||
      latest.content.kind !== detail.kind
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['latestVersion'],
        message: '最新版本必须与成果的最新版本标识、版本号与内容类型一致',
      })
    }
  })
export type DeliverableDetail = z.infer<typeof DeliverableDetailSchema>

export const CreateDeliverableRequestSchema = z
  .object({
    title: deliverableTitleInputSchema,
    kind: DeliverableKindSchema,
  })
  .strict()
export type CreateDeliverableRequest = z.infer<typeof CreateDeliverableRequestSchema>

export const RenameDeliverableRequestSchema = z
  .object({
    title: deliverableTitleInputSchema,
    expectedRevision: revision,
  })
  .strict()
export type RenameDeliverableRequest = z.infer<typeof RenameDeliverableRequestSchema>

export const SaveDeliverableVersionRequestSchema = z
  .object({
    baseVersionId: uuid.nullable(),
    content: DeliverableSaveContentSchema,
    note: z.string().max(DELIVERABLE_VERSION_NOTE_MAX).nullable().optional(),
    expectedRevision: revision,
  })
  .strict()
export type SaveDeliverableVersionRequest = z.infer<typeof SaveDeliverableVersionRequestSchema>

/** 追加式恢复旧版本：仅携带 expectedRevision，版本说明由服务端自动标注「恢复自 vN」。 */
export const RestoreDeliverableVersionRequestSchema = z
  .object({ expectedRevision: revision })
  .strict()
export type RestoreDeliverableVersionRequest = z.infer<
  typeof RestoreDeliverableVersionRequestSchema
>

/** 删除非最新历史版本请求：携带 expectedRevision 做写前复核。 */
export const DeleteDeliverableVersionRequestSchema = z
  .object({ expectedRevision: revision })
  .strict()
export type DeleteDeliverableVersionRequest = z.infer<
  typeof DeleteDeliverableVersionRequestSchema
>

/** 删除手动新建且从未保存过版本的空白成果请求：携带 expectedRevision 做写前复核。 */
export const DeleteDeliverableRequestSchema = z
  .object({ expectedRevision: revision })
  .strict()
export type DeleteDeliverableRequest = z.infer<typeof DeleteDeliverableRequestSchema>

export const DeliverableVersionDeletedSchema = z
  .object({
    id: uuid,
    deliverableId: uuid,
    removed: z.literal(true),
  })
  .strict()
export type DeliverableVersionDeleted = z.infer<typeof DeliverableVersionDeletedSchema>

export const DeliverableDeletedSchema = z
  .object({
    id: uuid,
    removed: z.literal(true),
  })
  .strict()
export type DeliverableDeleted = z.infer<typeof DeliverableDeletedSchema>

export const WorkbenchDeliverableParamsSchema = z
  .object({
    deliverableId: z.string().min(1),
  })
  .strict()
export type WorkbenchDeliverableParams = z.infer<typeof WorkbenchDeliverableParamsSchema>

export const WorkbenchDeliverableVersionParamsSchema = z
  .object({
    deliverableId: z.string().min(1),
    versionId: z.string().min(1),
  })
  .strict()
export type WorkbenchDeliverableVersionParams = z.infer<typeof WorkbenchDeliverableVersionParamsSchema>

/** 工作区 GET 返回的成果摘要：按创建时间正序；损坏成果仅标记 corrupted，不携带损坏正文。 */
export const DeliverableSummarySchema = z
  .object({
    id: uuid,
    workspaceId: uuid,
    title: z.string(),
    kind: DeliverableKindSchema,
    origin: DeliverableOriginSchema,
    latestVersionId: uuid.nullable(),
    latestVersionNumber: z.number().int().min(0),
    createdAt: isoTimestamp,
    updatedAt: isoTimestamp,
    revision,
    corrupted: z.boolean(),
  })
  .strict()
export type DeliverableSummary = z.infer<typeof DeliverableSummarySchema>

export const DeliverableSummaryListSchema = z.array(DeliverableSummarySchema)
export type DeliverableSummaryList = z.infer<typeof DeliverableSummaryListSchema>

export const DeliverableVersionListSchema = z.array(DeliverableVersionSchema)
export type DeliverableVersionList = z.infer<typeof DeliverableVersionListSchema>

export const DeliverableDraftSchema = z
  .object({
    workspaceId: uuid,
    deliverableId: uuid,
    baseVersionId: uuid.nullable(),
    baseVersionNumber: z.number().int().min(0),
    content: DeliverableContentSchema,
    updatedAt: isoTimestamp,
  })
  .strict()
export type DeliverableDraft = z.infer<typeof DeliverableDraftSchema>

export const DeliverablePanelStateSchema = z
  .object({
    isOpen: z.boolean(),
    selectedDeliverableId: uuid.nullable(),
  })
  .strict()
export type DeliverablePanelState = z.infer<typeof DeliverablePanelStateSchema>

/** 工作区三栏骨架响应（GET /api/workbench/workspaces/:workspaceId）。 */
export const WorkspaceDetailSchema = z
  .object({
    workspaceId: uuid,
    workspace: CaseWorkspaceSchema,
    record: WorkspaceRecordSchema,
    sourceClue: SourceClueSummarySchema,
    accessMode: ClueAccessModeSchema,
    conversations: z.array(ConversationSummarySchema),
    deliverables: z.array(DeliverableSummarySchema),
  })
  .strict()
export type WorkspaceDetail = z.infer<typeof WorkspaceDetailSchema>

export const SupervisionTargetTypeSchema = z.enum(['clue', 'case'])
export type SupervisionTargetType = z.infer<typeof SupervisionTargetTypeSchema>

/** 督办记录：主管对线索或案件提出督办要求。 */
export const SupervisionRecordSchema = z
  .object({
    id: uuid,
    targetType: SupervisionTargetTypeSchema,
    targetId: uuid,
    supervisorId: uuid,
    supervisorName: z.string().min(1),
    requirement: nonBlankBoundedText(500),
    createdAt: isoTimestamp,
  })
  .strict()
export type SupervisionRecord = z.infer<typeof SupervisionRecordSchema>

/** 督办历史列表（按时间正序）。 */
export const SupervisionListSchema = z.array(SupervisionRecordSchema)
export type SupervisionList = z.infer<typeof SupervisionListSchema>

/** 追加督办要求：要求去首尾空白后 1–500 字，携带 expectedRevision；不改主状态。 */
export const AppendSupervisionRequestSchema = z
  .object({
    requirement: z.string().refine(
      (value) => {
        const trimmed = value.trim()
        return trimmed.length >= 1 && trimmed.length <= 500
      },
      { message: '督办要求去首尾空白后需为 1–500 字' },
    ),
    expectedRevision: revision,
  })
  .strict()
export type AppendSupervisionRequest = z.infer<typeof AppendSupervisionRequestSchema>

// ---------- Bot 目录 ----------

/** 固定 3 个 Bot 目录项；每个 Bot 恰有 3 条建议提问。 */
export const BotDefinitionSchema = z
  .object({
    id: BotIdSchema,
    sortOrder: z.number().int().positive(),
    name: z.string().min(1),
    intro: z.string().min(1),
    suggestedPrompts: z.array(z.string().min(1)).length(3),
  })
  .strict()
export type BotDefinition = z.infer<typeof BotDefinitionSchema>

export const BotCatalogSchema = z.array(BotDefinitionSchema)
export type BotCatalog = z.infer<typeof BotCatalogSchema>

// ---------- 列表投影 ----------

export const WorkbenchRecordTypeSchema = z.enum(['clue', 'case'])
export type WorkbenchRecordType = z.infer<typeof WorkbenchRecordTypeSchema>

export const WorkbenchAssigneeSchema = z
  .object({
    id: uuid,
    displayName: z.string().min(1),
  })
  .strict()
export type WorkbenchAssignee = z.infer<typeof WorkbenchAssigneeSchema>

/**
 * 列表行投影（WB-CONTRACT-02）：`sourceLabel` 为展示值（优先 illegalType，为空回退 source 中文名）；
 * `latestSupervisionAt` 无督办时为 null；未转案线索按 workspaceId 是否为空决定行目标。
 */
export const WorkbenchRecordSummarySchema = z
  .object({
    recordType: WorkbenchRecordTypeSchema,
    id: uuid,
    recordNo: z.string().min(1),
    title: z.string().min(1),
    status: z.union([ClueStatusSchema, CaseStatusSchema]),
    sourceLabel: z.string().min(1),
    illegalType: z.string().max(50).nullable(),
    assignee: WorkbenchAssigneeSchema.nullable(),
    latestSupervisionAt: isoTimestamp.nullable(),
    workspaceId: uuid.nullable(),
    receivedAt: isoTimestamp,
    updatedAt: isoTimestamp,
  })
  .strict()
export type WorkbenchRecordSummary = z.infer<typeof WorkbenchRecordSummarySchema>

// ---------- 列表查询与分页 ----------

export const WORKBENCH_VIEWS = ['active', 'closed', 'all'] as const
export const WorkbenchViewSchema = z.enum(WORKBENCH_VIEWS)
export type WorkbenchView = z.infer<typeof WorkbenchViewSchema>

export const WORKBENCH_QUICK_FILTERS = ['unassigned', 'assigned', 'verifying', 'mine'] as const
export const WorkbenchQuickFilterSchema = z.enum(WORKBENCH_QUICK_FILTERS)
export type WorkbenchQuickFilter = z.infer<typeof WorkbenchQuickFilterSchema>

export const WORKBENCH_STATUS_FILTERS = [
  'unassigned',
  'assigned',
  'verifying',
  'in_progress',
  'closed',
] as const
export const WorkbenchStatusFilterSchema = z.enum(WORKBENCH_STATUS_FILTERS)
export type WorkbenchStatusFilter = z.infer<typeof WorkbenchStatusFilterSchema>

export const PAGE_SIZE_OPTIONS = [10, 20, 50] as const
export type PageSize = (typeof PAGE_SIZE_OPTIONS)[number]
export const DEFAULT_PAGE = 1
export const DEFAULT_PAGE_SIZE: PageSize = 20

const pageSizeSchema = z
  .number()
  .int()
  .refine((value) => (PAGE_SIZE_OPTIONS as readonly number[]).includes(value), {
    message: 'pageSize 只能是 10 / 20 / 50',
  })

export const OffsetPageQuerySchema = z
  .object({
    page: z.coerce
      .number()
      .int()
      .min(1)
      .default(DEFAULT_PAGE),
    pageSize: z.coerce.number().int().pipe(pageSizeSchema).default(DEFAULT_PAGE_SIZE),
  })
  .strict()
export type OffsetPageQuery = z.infer<typeof OffsetPageQuerySchema>

export interface OffsetPage<T> {
  readonly items: T[]
  readonly total: number
  readonly page: number
  readonly pageSize: number
}

export function OffsetPageSchema<T extends z.ZodType>(itemSchema: T) {
  return z
    .object({
      items: z.array(itemSchema),
      total: z.number().int().min(0),
      page: z.number().int().min(1),
      pageSize: pageSizeSchema,
    })
    .strict()
}

export const WorkbenchRecordSummaryPageSchema = OffsetPageSchema(WorkbenchRecordSummarySchema)
export type WorkbenchRecordSummaryPage = OffsetPage<WorkbenchRecordSummary>

export const DEFAULT_CURSOR_LIMIT = 20
export const MAX_CURSOR_LIMIT = 100

export const CursorPageQuerySchema = z
  .object({
    before: z.string().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_CURSOR_LIMIT).default(DEFAULT_CURSOR_LIMIT),
  })
  .strict()
export type CursorPageQuery = z.infer<typeof CursorPageQuerySchema>

export interface CursorPage<T> {
  readonly items: T[]
  readonly nextCursor: string | null
  readonly hasMore: boolean
}

export function CursorPageSchema<T extends z.ZodType>(itemSchema: T) {
  return z
    .object({
      items: z.array(itemSchema),
      nextCursor: z.string().min(1).nullable(),
      hasMore: z.boolean(),
    })
    .strict()
}

/** 对话消息游标分页（#204）：query 与响应复用统一游标分页约定。 */
export const ConversationMessagesQuerySchema = CursorPageQuerySchema
export type ConversationMessagesQuery = z.infer<typeof ConversationMessagesQuerySchema>

export const ConversationMessagePageSchema = CursorPageSchema(ConversationMessageSchema)
export type ConversationMessagePage = CursorPage<ConversationMessage>

export interface WorkbenchRecordsQueryParams {
  view?: WorkbenchView
  quick?: WorkbenchQuickFilter
  status?: WorkbenchStatusFilter
  assignee?: string
  q?: string
  page?: number
  pageSize?: number
}

export const WorkbenchRecordsQuerySchema = z
  .object({
    view: WorkbenchViewSchema.default('active'),
    quick: WorkbenchQuickFilterSchema.optional(),
    status: WorkbenchStatusFilterSchema.optional(),
    assignee: uuid.optional(),
    q: z.string().max(200).optional(),
    page: z.coerce
      .number()
      .int()
      .min(1)
      .default(DEFAULT_PAGE),
    pageSize: z.coerce.number().int().pipe(pageSizeSchema).default(DEFAULT_PAGE_SIZE),
  })
  .strict()
export type WorkbenchRecordsQuery = z.infer<typeof WorkbenchRecordsQuerySchema>

// ---------- 端点契约清单（基础票：actor / records / bots；后续票扩展） ----------

export const WORKBENCH_ENDPOINTS: readonly ApiContractEndpoint[] = [
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.actor,
    bearer: true,
    responses: {
      200: DemoActorSchema,
      401: HttpErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.records,
    bearer: true,
    query: WorkbenchRecordsQuerySchema,
    responses: {
      200: WorkbenchRecordSummaryPageSchema,
      401: HttpErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.bots,
    bearer: true,
    responses: {
      200: BotCatalogSchema,
      401: HttpErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.assignableUsers,
    bearer: true,
    responses: {
      200: AssignableUsersSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.clue,
    bearer: true,
    pathParams: WorkbenchClueParamsSchema,
    responses: {
      200: ClueDetailSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.clues,
    bearer: true,
    requestBody: CreateClueRequestSchema,
    responses: {
      201: ClueRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.clueAssign,
    bearer: true,
    pathParams: WorkbenchClueParamsSchema,
    requestBody: AssignClueRequestSchema,
    responses: {
      200: ClueRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.clueReturnToUnassigned,
    bearer: true,
    pathParams: WorkbenchClueParamsSchema,
    requestBody: ReturnToUnassignedRequestSchema,
    responses: {
      200: ClueRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.clueAccept,
    bearer: true,
    pathParams: WorkbenchClueParamsSchema,
    requestBody: AcceptClueRequestSchema,
    responses: {
      200: ClueRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.clueConvertToCase,
    bearer: true,
    pathParams: WorkbenchClueParamsSchema,
    requestBody: ConvertClueToCaseRequestSchema,
    responses: {
      200: CaseRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.clueClose,
    bearer: true,
    pathParams: WorkbenchClueParamsSchema,
    requestBody: CloseClueRequestSchema,
    responses: {
      200: ClueRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.clueReassign,
    bearer: true,
    pathParams: WorkbenchClueParamsSchema,
    requestBody: ReassignRequestSchema,
    responses: {
      200: ClueRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.caseReassign,
    bearer: true,
    pathParams: WorkbenchCaseParamsSchema,
    requestBody: ReassignRequestSchema,
    responses: {
      200: CaseRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.clueSupervisions,
    bearer: true,
    pathParams: WorkbenchClueParamsSchema,
    responses: {
      200: SupervisionListSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.clueSupervisions,
    bearer: true,
    pathParams: WorkbenchClueParamsSchema,
    requestBody: AppendSupervisionRequestSchema,
    responses: {
      201: SupervisionRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.caseSupervisions,
    bearer: true,
    pathParams: WorkbenchCaseParamsSchema,
    responses: {
      200: SupervisionListSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.caseSupervisions,
    bearer: true,
    pathParams: WorkbenchCaseParamsSchema,
    requestBody: AppendSupervisionRequestSchema,
    responses: {
      201: SupervisionRecordSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.case,
    bearer: true,
    pathParams: WorkbenchCaseParamsSchema,
    responses: {
      200: CaseDetailSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.workspace,
    bearer: true,
    pathParams: WorkbenchWorkspaceParamsSchema,
    responses: {
      200: WorkspaceDetailSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.workspaceMessages,
    bearer: true,
    pathParams: WorkbenchWorkspaceBotParamsSchema,
    query: ConversationMessagesQuerySchema,
    responses: {
      200: ConversationMessagePageSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.workspaceMessages,
    bearer: true,
    pathParams: WorkbenchWorkspaceBotParamsSchema,
    requestBody: SendConversationMessageRequestSchema,
    responses: {
      201: SendConversationMessageResponseSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.messageStop,
    bearer: true,
    pathParams: WorkbenchMessageParamsSchema,
    responses: {
      200: StopConversationMessageResponseSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.messageRetry,
    bearer: true,
    pathParams: WorkbenchMessageParamsSchema,
    responses: {
      200: RetryConversationMessageResponseSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.workspaceDeliverables,
    bearer: true,
    pathParams: WorkbenchWorkspaceParamsSchema,
    responses: {
      200: DeliverableSummaryListSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.workspaceDeliverables,
    bearer: true,
    pathParams: WorkbenchWorkspaceParamsSchema,
    requestBody: CreateDeliverableRequestSchema,
    responses: {
      201: DeliverableSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.deliverable,
    bearer: true,
    pathParams: WorkbenchDeliverableParamsSchema,
    responses: {
      200: DeliverableDetailSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'patch',
    path: WORKBENCH_API_ROUTES.deliverable,
    bearer: true,
    pathParams: WorkbenchDeliverableParamsSchema,
    requestBody: RenameDeliverableRequestSchema,
    responses: {
      200: DeliverableSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: StateConflictErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.deliverableVersions,
    bearer: true,
    pathParams: WorkbenchDeliverableParamsSchema,
    responses: {
      200: DeliverableVersionListSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.deliverableVersions,
    bearer: true,
    pathParams: WorkbenchDeliverableParamsSchema,
    requestBody: SaveDeliverableVersionRequestSchema,
    responses: {
      201: DeliverableVersionSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: WorkbenchErrorSchema,
    },
  },
  {
    method: 'get',
    path: WORKBENCH_API_ROUTES.deliverableVersion,
    bearer: true,
    pathParams: WorkbenchDeliverableVersionParamsSchema,
    responses: {
      200: DeliverableVersionSchema,
      401: HttpErrorSchema,
      404: WorkbenchErrorSchema,
    },
  },
  {
    method: 'delete',
    path: WORKBENCH_API_ROUTES.deliverableVersion,
    bearer: true,
    pathParams: WorkbenchDeliverableVersionParamsSchema,
    requestBody: DeleteDeliverableVersionRequestSchema,
    responses: {
      200: DeliverableVersionDeletedSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: WorkbenchErrorSchema,
    },
  },
  {
    method: 'post',
    path: WORKBENCH_API_ROUTES.deliverableVersionRestore,
    bearer: true,
    pathParams: WorkbenchDeliverableVersionParamsSchema,
    requestBody: RestoreDeliverableVersionRequestSchema,
    responses: {
      200: DeliverableVersionSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: WorkbenchErrorSchema,
    },
  },
  {
    method: 'delete',
    path: WORKBENCH_API_ROUTES.deliverable,
    bearer: true,
    pathParams: WorkbenchDeliverableParamsSchema,
    requestBody: DeleteDeliverableRequestSchema,
    responses: {
      200: DeliverableDeletedSchema,
      400: ValidationErrorSchema,
      401: HttpErrorSchema,
      403: WorkbenchErrorSchema,
      404: WorkbenchErrorSchema,
      409: WorkbenchErrorSchema,
    },
  },
]
