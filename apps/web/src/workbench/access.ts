// 工作台前端权限纯函数（#202 / 规格 §3）：
// 依据演示角色、承办人、记录类型/状态、工作区与 accessMode 派生查看范围与动作可用性。
// - 主管可见全部线索与案件并管理；办案人员仅见本人承办记录（含本人承办期间已结案只读）。
// - 受理/对话/成果编辑仅当前承办人开放；主管可兼任承办人；非承办主管查看他人工作区只读。
// - 已转案线索溯源恒只读，不能借工作区 accessMode 变为可编辑。
// - 无权限按钮一律不渲染；唯一例外：非承办主管在 assigned 线索详情的「受理」置灰并说明原因。
// - 不读取 CurrentUser、不新增认证权限点、不从真实角色码推断；纯函数无副作用。
import type {
  CaseStatus,
  ClueAccessMode,
  ClueRecord,
  ClueStatus,
  DemoRole,
  WorkbenchRecordSummary,
  WorkbenchRecordType,
} from '@ne/contracts'

export type WorkbenchAccessMode = ClueAccessMode

export const ACCEPT_DISABLED_REASON = '仅当前承办人可受理'

export interface WorkbenchActorIdentity {
  readonly id: string
  readonly demoRole: DemoRole
}

export interface WorkbenchActionPermission {
  /** 是否渲染该入口 */
  readonly visible: boolean
  /** 是否可用；visible=true 且 enabled=false 时显示禁用态与 disabledReason */
  readonly enabled: boolean
  /** 可见但禁用的原因（已锁定文案用于唯一例外受理按钮） */
  readonly disabledReason: string | null
}

export interface WorkbenchWorkspaceAccess {
  /** 当前记录是否可进入工作区（未受理/无工作区/已转案溯源均为 false） */
  readonly canView: boolean
  /** 是否可输入对话/编辑成果 */
  readonly editable: boolean
  /** 可查看但只读（非承办主管、已结案） */
  readonly readonly: boolean
  readonly canInputConversation: boolean
  readonly canEditDeliverables: boolean
  /** 已转案线索溯源恒只读 */
  readonly isTraceOnly: boolean
}

export interface WorkbenchListActionAvailability {
  readonly assign: boolean
  readonly reassign: boolean
  readonly supervise: boolean
  readonly close: boolean
}

export interface WorkbenchAccessDecision {
  readonly canView: boolean
  readonly isAssignee: boolean
  readonly accessMode: WorkbenchAccessMode
  readonly actions: {
    readonly assign: WorkbenchActionPermission
    readonly returnToUnassigned: WorkbenchActionPermission
    readonly reassign: WorkbenchActionPermission
    readonly accept: WorkbenchActionPermission
    readonly supervise: WorkbenchActionPermission
    readonly convertToCase: WorkbenchActionPermission
    readonly closeClue: WorkbenchActionPermission
    readonly closeCase: WorkbenchActionPermission
  }
  readonly workspace: WorkbenchWorkspaceAccess
  /** 列表行内操作（仅主管可见；与详情决策同源） */
  readonly listActions: WorkbenchListActionAvailability
}

export interface WorkbenchAccessInput {
  readonly actorId: string
  readonly demoRole: DemoRole
  readonly recordType: WorkbenchRecordType
  readonly status: ClueStatus | CaseStatus
  readonly assigneeId: string | null
  /** 线索/案件记录是否已关联工作区；缺省按状态推断 */
  readonly workspaceId?: string | null
  /** 服务端/详情派生的 accessMode；仍会受角色、承办人、状态与已转案溯源约束 */
  readonly accessMode?: WorkbenchAccessMode
}

function allow(): WorkbenchActionPermission {
  return { visible: true, enabled: true, disabledReason: null }
}

function deny(): WorkbenchActionPermission {
  return { visible: false, enabled: false, disabledReason: null }
}

function disabled(reason: string): WorkbenchActionPermission {
  return { visible: true, enabled: false, disabledReason: reason }
}

function hasWorkspaceValue(input: WorkbenchAccessInput): boolean {
  if (input.workspaceId !== undefined) return input.workspaceId !== null && input.workspaceId !== ''
  if (input.recordType === 'clue') return input.status === 'verifying'
  return input.status === 'in_progress'
}

/**
 * 解析记录访问决策。
 * 注意：`accessMode` 只会收紧不会放宽——非承办人、已结案、已转案溯源恒为只读。
 */
export function resolveWorkbenchAccess(input: WorkbenchAccessInput): WorkbenchAccessDecision {
  const isSupervisor = input.demoRole === 'supervisor'
  const isAssignee = input.assigneeId !== null && input.assigneeId === input.actorId
  const canView = isSupervisor || isAssignee
  const isClue = input.recordType === 'clue'
  const isCase = input.recordType === 'case'
  const isTraceOnly = isClue && input.status === 'converted'
  const isClosed = input.status === 'closed'
  const requestedMode: WorkbenchAccessMode = input.accessMode ?? 'editable'
  const accessMode: WorkbenchAccessMode =
    !isTraceOnly && !isClosed && canView && isAssignee && requestedMode === 'editable'
      ? 'editable'
      : 'readonly'

  const clueStatus = isClue ? (input.status as ClueStatus) : null
  const caseStatus = isCase ? (input.status as CaseStatus) : null

  const assign = isSupervisor && clueStatus === 'unassigned' ? allow() : deny()
  const returnToUnassigned = isSupervisor && clueStatus === 'assigned' ? allow() : deny()
  const reassign =
    isSupervisor &&
    ((clueStatus === 'assigned' || clueStatus === 'verifying') || caseStatus === 'in_progress')
      ? allow()
      : deny()

  let accept: WorkbenchActionPermission = deny()
  if (clueStatus === 'assigned') {
    if (isAssignee && accessMode === 'editable') accept = allow()
    // 唯一可见但禁用的例外：非承办主管在 assigned 线索详情看到「受理」置灰并说明原因
    else if (isSupervisor && !isAssignee) accept = disabled(ACCEPT_DISABLED_REASON)
  }

  const supervise =
    isSupervisor &&
    !isAssignee &&
    ((clueStatus === 'assigned' || clueStatus === 'verifying') || caseStatus === 'in_progress')
      ? allow()
      : deny()
  const convertToCase = isSupervisor && clueStatus === 'verifying' ? allow() : deny()
  const closeClue =
    isSupervisor &&
    (clueStatus === 'unassigned' || clueStatus === 'assigned' || clueStatus === 'verifying')
      ? allow()
      : deny()
  // 案件结案规则尚未锁定：不提供入口/端点
  const closeCase = deny()

  const workspaceApplicable = isClue
    ? !isTraceOnly && (clueStatus === 'verifying' || (clueStatus === 'closed' && hasWorkspaceValue(input)))
    : isCase && (caseStatus === 'in_progress' || (caseStatus === 'closed' && hasWorkspaceValue(input)))
  const canViewWorkspace = canView && workspaceApplicable && hasWorkspaceValue(input)
  const workspaceEditable = canViewWorkspace && accessMode === 'editable'
  const workspaceReadonly = canViewWorkspace && accessMode === 'readonly'

  return {
    canView,
    isAssignee,
    accessMode,
    actions: {
      assign,
      returnToUnassigned,
      reassign,
      accept,
      supervise,
      convertToCase,
      closeClue,
      closeCase,
    },
    workspace: {
      canView: canViewWorkspace,
      editable: workspaceEditable,
      readonly: workspaceReadonly,
      canInputConversation: workspaceEditable,
      canEditDeliverables: workspaceEditable,
      isTraceOnly,
    },
    listActions: {
      assign: assign.visible && assign.enabled,
      reassign: reassign.visible && reassign.enabled,
      supervise: supervise.visible && supervise.enabled,
      close: closeClue.visible && closeClue.enabled,
    },
  }
}

export function resolveClueAccess(
  actor: WorkbenchActorIdentity,
  clue: {
    readonly status: ClueStatus
    readonly assigneeId: string | null
    readonly workspaceId?: string | null
    readonly accessMode?: WorkbenchAccessMode
  },
): WorkbenchAccessDecision {
  return resolveWorkbenchAccess({
    actorId: actor.id,
    demoRole: actor.demoRole,
    recordType: 'clue',
    status: clue.status,
    assigneeId: clue.assigneeId,
    workspaceId: clue.workspaceId,
    accessMode: clue.accessMode,
  })
}

export function resolveCaseAccess(
  actor: WorkbenchActorIdentity,
  caseRecord: {
    readonly status: CaseStatus
    readonly assigneeId: string | null
    readonly workspaceId?: string | null
    readonly accessMode?: WorkbenchAccessMode
  },
): WorkbenchAccessDecision {
  return resolveWorkbenchAccess({
    actorId: actor.id,
    demoRole: actor.demoRole,
    recordType: 'case',
    status: caseRecord.status,
    assigneeId: caseRecord.assigneeId,
    workspaceId: caseRecord.workspaceId,
    accessMode: caseRecord.accessMode,
  })
}

export function resolveWorkbenchSummaryAccess(
  actor: WorkbenchActorIdentity,
  summary: Pick<WorkbenchRecordSummary, 'recordType' | 'status' | 'assignee' | 'workspaceId'> & {
    readonly accessMode?: WorkbenchAccessMode
  },
): WorkbenchAccessDecision {
  return resolveWorkbenchAccess({
    actorId: actor.id,
    demoRole: actor.demoRole,
    recordType: summary.recordType,
    status: summary.status,
    assigneeId: summary.assignee?.id ?? null,
    workspaceId: summary.workspaceId,
    accessMode: summary.accessMode,
  })
}

/** 线索详情接口派生的 accessMode：已转案恒只读。 */
export function deriveClueAccessMode(
  actor: WorkbenchActorIdentity,
  clue: Pick<ClueRecord, 'status' | 'assigneeId' | 'workspaceId'> & {
    readonly accessMode?: WorkbenchAccessMode
  },
): WorkbenchAccessMode {
  return resolveClueAccess(actor, clue).accessMode
}

/** 查看可见范围：主管全部可见；办案人员仅本人承办记录可见；未分派/他人记录不可见。 */
export function canViewWorkspaceRecord(
  actor: WorkbenchActorIdentity,
  assigneeId: string | null,
): boolean {
  return actor.demoRole === 'supervisor' || (assigneeId !== null && assigneeId === actor.id)
}

export function canViewClue(
  actor: WorkbenchActorIdentity,
  clue: { readonly assigneeId: string | null },
): boolean {
  return canViewWorkspaceRecord(actor, clue.assigneeId)
}
