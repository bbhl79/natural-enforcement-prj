// 工作台权限纯函数矩阵（#202 / SPEC §3）：角色 × 操作 × 状态 × 承办人 × accessMode。
// 主管理论上可见全部并管理；办案人员仅本人承办可受理/对话/编辑；主管可兼任承办人；
// 非承办主管只读；已转案溯源恒只读；无权限动作不渲染（唯一例外：非承办主管 assigned 受理置灰）。
import { describe, expect, it } from 'vitest'
import {
  ACCEPT_DISABLED_REASON,
  canViewClue,
  deriveClueAccessMode,
  resolveCaseAccess,
  resolveClueAccess,
  resolveWorkbenchAccess,
  resolveWorkbenchSummaryAccess,
} from '../src/workbench/access.js'
import { WORKBENCH_ACTOR_IDS, WORKBENCH_WORKSPACE_IDS } from '../src/workbench/seeds.js'

const SUPERVISOR = { id: WORKBENCH_ACTOR_IDS.supervisor, demoRole: 'supervisor' as const }
const HANDLER1 = { id: WORKBENCH_ACTOR_IDS.handler1, demoRole: 'handler' as const }
const HANDLER2 = { id: WORKBENCH_ACTOR_IDS.handler2, demoRole: 'handler' as const }

describe('查看范围与 accessMode 派生', () => {
  it('主管可见全部线索；办案人员仅见本人承办记录（含本人承办期间已结案）', () => {
    expect(canViewClue(SUPERVISOR, { assigneeId: null })).toBe(true)
    expect(canViewClue(SUPERVISOR, { assigneeId: HANDLER1.id })).toBe(true)
    expect(canViewClue(HANDLER1, { assigneeId: HANDLER1.id })).toBe(true)
    expect(canViewClue(HANDLER1, { assigneeId: null })).toBe(false)
    expect(canViewClue(HANDLER1, { assigneeId: HANDLER2.id })).toBe(false)
  })

  it('accessMode：当前承办人且未结案可编辑；非承办主管、未分派、已结案、已转案只读', () => {
    expect(
      deriveClueAccessMode(SUPERVISOR, {
        status: 'unassigned',
        assigneeId: null,
        workspaceId: null,
      }),
    ).toBe('readonly')
    expect(
      deriveClueAccessMode(HANDLER1, {
        status: 'assigned',
        assigneeId: HANDLER1.id,
        workspaceId: null,
      }),
    ).toBe('editable')
    expect(
      deriveClueAccessMode(SUPERVISOR, {
        status: 'assigned',
        assigneeId: SUPERVISOR.id,
        workspaceId: null,
      }),
    ).toBe('editable')
    expect(
      deriveClueAccessMode(HANDLER1, {
        status: 'verifying',
        assigneeId: HANDLER1.id,
        workspaceId: WORKBENCH_WORKSPACE_IDS.d,
      }),
    ).toBe('editable')
    expect(
      deriveClueAccessMode(SUPERVISOR, {
        status: 'verifying',
        assigneeId: HANDLER1.id,
        workspaceId: WORKBENCH_WORKSPACE_IDS.d,
      }),
    ).toBe('readonly')
    expect(
      deriveClueAccessMode(HANDLER1, {
        status: 'closed',
        assigneeId: HANDLER1.id,
        workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
      }),
    ).toBe('readonly')
    expect(
      deriveClueAccessMode(HANDLER2, {
        status: 'converted',
        assigneeId: HANDLER2.id,
        workspaceId: WORKBENCH_WORKSPACE_IDS.e,
      }),
    ).toBe('readonly')
    // 已转案溯源即使外部传 editable 也不能变为可编辑
    expect(
      deriveClueAccessMode(HANDLER2, {
        status: 'converted',
        assigneeId: HANDLER2.id,
        workspaceId: WORKBENCH_WORKSPACE_IDS.e,
        accessMode: 'editable',
      }),
    ).toBe('readonly')
  })

  it('非承办主管查看他人承办的工作区只读；即使 accessMode 误传 editable 仍只读', () => {
    const decision = resolveClueAccess(SUPERVISOR, {
      status: 'verifying',
      assigneeId: HANDLER1.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.d,
      accessMode: 'editable',
    })
    expect(decision.accessMode).toBe('readonly')
    expect(decision.workspace.canView).toBe(true)
    expect(decision.workspace.readonly).toBe(true)
    expect(decision.workspace.editable).toBe(false)
    expect(decision.workspace.canInputConversation).toBe(false)
    expect(decision.workspace.canEditDeliverables).toBe(false)
  })
})

describe('主管线索操作矩阵', () => {
  it('unassigned：可查看、可分派、可结案；不可退回/转派/督办/转案/受理；无线索工作区', () => {
    const decision = resolveClueAccess(SUPERVISOR, {
      status: 'unassigned',
      assigneeId: null,
      workspaceId: null,
    })
    expect(decision.canView).toBe(true)
    expect(decision.accessMode).toBe('readonly')
    expect(decision.actions.assign).toMatchObject({ visible: true, enabled: true })
    expect(decision.actions.closeClue).toMatchObject({ visible: true, enabled: true })
    expect(decision.actions.returnToUnassigned.visible).toBe(false)
    expect(decision.actions.reassign.visible).toBe(false)
    expect(decision.actions.supervise.visible).toBe(false)
    expect(decision.actions.convertToCase.visible).toBe(false)
    expect(decision.actions.accept.visible).toBe(false)
    expect(decision.actions.closeCase.visible).toBe(false)
    expect(decision.workspace.canView).toBe(false)
    expect(decision.listActions).toEqual({
      assign: true,
      reassign: false,
      supervise: false,
      close: true,
    })
  })

  it('assigned 非本人承办：受理按钮可见但置灰并说明「仅当前承办人可受理」；可退回/转派/督办/结案', () => {
    const decision = resolveClueAccess(SUPERVISOR, {
      status: 'assigned',
      assigneeId: HANDLER1.id,
      workspaceId: null,
    })
    expect(decision.isAssignee).toBe(false)
    expect(decision.accessMode).toBe('readonly')
    expect(decision.actions.accept).toEqual({
      visible: true,
      enabled: false,
      disabledReason: ACCEPT_DISABLED_REASON,
    })
    expect(ACCEPT_DISABLED_REASON).toBe('仅当前承办人可受理')
    expect(decision.actions.returnToUnassigned).toMatchObject({ visible: true, enabled: true })
    expect(decision.actions.reassign).toMatchObject({ visible: true, enabled: true })
    expect(decision.actions.supervise).toMatchObject({ visible: true, enabled: true })
    expect(decision.actions.closeClue).toMatchObject({ visible: true, enabled: true })
    expect(decision.actions.convertToCase.visible).toBe(false)
    expect(decision.actions.assign.visible).toBe(false)
    expect(decision.workspace.canView).toBe(false)
    expect(decision.listActions).toEqual({
      assign: false,
      reassign: true,
      supervise: true,
      close: true,
    })
  })

  it('主管本人承办 assigned：可受理、可退回/转派/结案，不显示督办', () => {
    const decision = resolveClueAccess(SUPERVISOR, {
      status: 'assigned',
      assigneeId: SUPERVISOR.id,
      workspaceId: null,
    })
    expect(decision.isAssignee).toBe(true)
    expect(decision.accessMode).toBe('editable')
    expect(decision.actions.accept).toMatchObject({ visible: true, enabled: true, disabledReason: null })
    expect(decision.actions.returnToUnassigned.enabled).toBe(true)
    expect(decision.actions.reassign.enabled).toBe(true)
    expect(decision.actions.closeClue.enabled).toBe(true)
    expect(decision.actions.supervise.visible).toBe(false)
    expect(decision.listActions).toEqual({
      assign: false,
      reassign: true,
      supervise: false,
      close: true,
    })
  })

  it('verifying：主管可转派/督办（非本人）/转案/结案；本人承办时督办隐藏且工作区可编辑', () => {
    const other = resolveClueAccess(SUPERVISOR, {
      status: 'verifying',
      assigneeId: HANDLER1.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.d,
    })
    expect(other.actions.reassign.enabled).toBe(true)
    expect(other.actions.supervise.enabled).toBe(true)
    expect(other.actions.convertToCase.enabled).toBe(true)
    expect(other.actions.closeClue.enabled).toBe(true)
    expect(other.actions.accept.visible).toBe(false)
    expect(other.actions.returnToUnassigned.visible).toBe(false)
    expect(other.listActions).toEqual({
      assign: false,
      reassign: true,
      supervise: true,
      close: true,
    })

    const own = resolveClueAccess(SUPERVISOR, {
      status: 'verifying',
      assigneeId: SUPERVISOR.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.d,
    })
    expect(own.actions.supervise.visible).toBe(false)
    expect(own.actions.reassign.enabled).toBe(true)
    expect(own.actions.convertToCase.enabled).toBe(true)
    expect(own.actions.closeClue.enabled).toBe(true)
    expect(own.accessMode).toBe('editable')
    expect(own.workspace).toMatchObject({
      canView: true,
      editable: true,
      readonly: false,
      canInputConversation: true,
      canEditDeliverables: true,
      isTraceOnly: false,
    })
  })

  it('closed 线索无状态变更动作；有工作区时只读查看，无工作区不进入工作区', () => {
    const withWorkspace = resolveClueAccess(SUPERVISOR, {
      status: 'closed',
      assigneeId: HANDLER1.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
    })
    for (const action of Object.values(withWorkspace.actions)) {
      expect(action.visible).toBe(false)
      expect(action.enabled).toBe(false)
    }
    expect(withWorkspace.accessMode).toBe('readonly')
    expect(withWorkspace.workspace).toMatchObject({
      canView: true,
      editable: false,
      readonly: true,
      canInputConversation: false,
      canEditDeliverables: false,
    })
    expect(withWorkspace.listActions).toEqual({
      assign: false,
      reassign: false,
      supervise: false,
      close: false,
    })

    const noWorkspace = resolveClueAccess(SUPERVISOR, {
      status: 'closed',
      assigneeId: HANDLER2.id,
      workspaceId: null,
    })
    expect(noWorkspace.workspace.canView).toBe(false)
  })

  it('converted 已转案线索溯源恒只读：无任何状态变更动作，不暴露可编辑工作区', () => {
    for (const actor of [SUPERVISOR, HANDLER2]) {
      const decision = resolveClueAccess(actor, {
        status: 'converted',
        assigneeId: HANDLER2.id,
        workspaceId: WORKBENCH_WORKSPACE_IDS.e,
        accessMode: 'editable',
      })
      expect(decision.canView).toBe(true)
      expect(decision.accessMode).toBe('readonly')
      for (const action of Object.values(decision.actions)) {
        expect(action.visible).toBe(false)
        expect(action.enabled).toBe(false)
      }
      expect(decision.workspace).toMatchObject({
        canView: false,
        editable: false,
        readonly: false,
        canInputConversation: false,
        canEditDeliverables: false,
        isTraceOnly: true,
      })
      expect(decision.listActions).toEqual({
        assign: false,
        reassign: false,
        supervise: false,
        close: false,
      })
    }
  })
})

describe('办案人员线索操作矩阵', () => {
  it('本人承办 assigned：可受理/后续对话编辑，不渲染任何状态变更按钮', () => {
    const decision = resolveClueAccess(HANDLER1, {
      status: 'assigned',
      assigneeId: HANDLER1.id,
      workspaceId: null,
    })
    expect(decision.canView).toBe(true)
    expect(decision.isAssignee).toBe(true)
    expect(decision.accessMode).toBe('editable')
    expect(decision.actions.accept).toMatchObject({ visible: true, enabled: true, disabledReason: null })
    for (const key of [
      'assign',
      'returnToUnassigned',
      'reassign',
      'supervise',
      'convertToCase',
      'closeClue',
      'closeCase',
    ] as const) {
      expect(decision.actions[key].visible).toBe(false)
      expect(decision.actions[key].enabled).toBe(false)
    }
    expect(decision.listActions).toEqual({
      assign: false,
      reassign: false,
      supervise: false,
      close: false,
    })
  })

  it('本人承办 verifying：可对话/编辑；管理动作全部不可见；不可受理', () => {
    const decision = resolveClueAccess(HANDLER1, {
      status: 'verifying',
      assigneeId: HANDLER1.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.d,
    })
    expect(decision.accessMode).toBe('editable')
    expect(decision.actions.accept.visible).toBe(false)
    expect(decision.actions.supervise.visible).toBe(false)
    expect(decision.actions.convertToCase.visible).toBe(false)
    expect(decision.actions.closeClue.visible).toBe(false)
    expect(decision.actions.reassign.visible).toBe(false)
    expect(decision.workspace).toMatchObject({
      canView: true,
      editable: true,
      readonly: false,
      canInputConversation: true,
      canEditDeliverables: true,
    })
  })

  it('非本人承办或未分派：不可见，全部动作不可见（受理置灰例外只属于非承办主管）', () => {
    for (const clue of [
      { status: 'unassigned' as const, assigneeId: null, workspaceId: null },
      { status: 'assigned' as const, assigneeId: HANDLER2.id, workspaceId: null },
      {
        status: 'verifying' as const,
        assigneeId: HANDLER2.id,
        workspaceId: WORKBENCH_WORKSPACE_IDS.c,
      },
    ]) {
      const decision = resolveClueAccess(HANDLER1, clue)
      expect(decision.canView).toBe(false)
      expect(decision.actions.accept.visible).toBe(false)
      expect(decision.workspace.canView).toBe(false)
    }
  })

  it('本人承办已结案线索保留只读访问且无状态变更动作', () => {
    const decision = resolveClueAccess(HANDLER1, {
      status: 'closed',
      assigneeId: HANDLER1.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
      accessMode: 'editable',
    })
    expect(decision.canView).toBe(true)
    expect(decision.accessMode).toBe('readonly')
    expect(decision.workspace).toMatchObject({
      canView: true,
      readonly: true,
      editable: false,
      canInputConversation: false,
      canEditDeliverables: false,
    })
    for (const action of Object.values(decision.actions)) {
      expect(action.visible).toBe(false)
    }
  })
})

describe('案件操作矩阵与列表投影辅助', () => {
  it('in_progress 案件：非承办主管只读工作区但可转派/督办；本人承办可编辑且不显示督办；无案件结案入口', () => {
    const other = resolveCaseAccess(SUPERVISOR, {
      status: 'in_progress',
      assigneeId: HANDLER2.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
    })
    expect(other.accessMode).toBe('readonly')
    expect(other.actions.reassign.enabled).toBe(true)
    expect(other.actions.supervise.enabled).toBe(true)
    expect(other.actions.assign.visible).toBe(false)
    expect(other.actions.returnToUnassigned.visible).toBe(false)
    expect(other.actions.accept.visible).toBe(false)
    expect(other.actions.convertToCase.visible).toBe(false)
    expect(other.actions.closeClue.visible).toBe(false)
    expect(other.actions.closeCase.visible).toBe(false)
    expect(other.workspace).toMatchObject({
      canView: true,
      readonly: true,
      editable: false,
      canInputConversation: false,
      canEditDeliverables: false,
    })

    const own = resolveCaseAccess(SUPERVISOR, {
      status: 'in_progress',
      assigneeId: SUPERVISOR.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
    })
    expect(own.accessMode).toBe('editable')
    expect(own.actions.supervise.visible).toBe(false)
    expect(own.actions.reassign.enabled).toBe(true)
    expect(own.workspace.editable).toBe(true)

    const handler = resolveCaseAccess(HANDLER2, {
      status: 'in_progress',
      assigneeId: HANDLER2.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
    })
    expect(handler.accessMode).toBe('editable')
    expect(handler.workspace.editable).toBe(true)
    expect(handler.actions.reassign.visible).toBe(false)
    expect(handler.actions.supervise.visible).toBe(false)
    expect(handler.actions.closeCase.visible).toBe(false)
  })

  it('案件 closed 仅占位：无状态变更动作，只读', () => {
    const decision = resolveCaseAccess(SUPERVISOR, {
      status: 'closed',
      assigneeId: HANDLER2.id,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
    })
    expect(decision.accessMode).toBe('readonly')
    expect(decision.actions.closeCase.visible).toBe(false)
    expect(decision.actions.reassign.visible).toBe(false)
    expect(decision.workspace.readonly).toBe(true)
  })

  it('resolveWorkbenchSummaryAccess 与详情决策一致（列表行操作来源）', () => {
    const row = {
      recordType: 'clue' as const,
      status: 'unassigned' as const,
      assignee: null,
      workspaceId: null,
    }
    const decision = resolveWorkbenchSummaryAccess(SUPERVISOR, row)
    expect(decision.actions.assign.visible).toBe(true)
    expect(decision.listActions.assign).toBe(true)
    const handlerDecision = resolveWorkbenchSummaryAccess(HANDLER1, row)
    expect(handlerDecision.canView).toBe(false)
    expect(handlerDecision.listActions.assign).toBe(false)

    const caseDecision = resolveWorkbenchSummaryAccess(SUPERVISOR, {
      recordType: 'case',
      status: 'in_progress',
      assignee: { id: HANDLER2.id, displayName: '吴磊' },
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
    })
    expect(caseDecision.actions.reassign.visible).toBe(true)
    expect(caseDecision.actions.supervise.visible).toBe(true)
    expect(caseDecision.workspace.canView).toBe(true)
  })

  it('resolveWorkbenchAccess 默认 accessMode 按承办人与状态推导且不抛出', () => {
    const decision = resolveWorkbenchAccess({
      actorId: SUPERVISOR.id,
      demoRole: 'supervisor',
      recordType: 'clue',
      status: 'unassigned',
      assigneeId: null,
    })
    expect(decision.actions.assign.enabled).toBe(true)
  })
})
