// 工作台基础契约（#199）：schema 严格性、枚举与标签、结案理由/去向联动校验、
// 分页默认值与范围、错误码与错误信封、Bot 目录、页面路由与 API 前缀分离、注册表汇入。
import { describe, expect, it } from 'vitest'
import {
  BOT_IDS,
  BotDefinitionSchema,
  BotIdSchema,
  CASE_STATUS_LABELS,
  CLUE_CLOSE_DISPOSITION_LABELS,
  CLUE_CLOSE_REASON_LABELS,
  CLUE_SOURCE_LABELS,
  CLUE_STATUS_LABELS,
  CLUE_STATUSES,
  CASE_STATUSES,
  CLUE_SOURCES,
  ClueCloseDispositionSchema,
  ClueCloseReasonSchema,
  ClueRecordSchema,
  CaseRecordSchema,
  CaseWorkspaceSchema,
  CursorPageQuerySchema,
  CursorPageSchema,
  DEFAULT_CURSOR_LIMIT,
  DEFAULT_PAGE,
  DEFAULT_PAGE_SIZE,
  DEMO_ROLES,
  DEMO_ROLE_LABELS,
  DemoActorSchema,
  OffsetPageQuerySchema,
  OffsetPageSchema,
  PAGE_SIZE_OPTIONS,
  SupervisionRecordSchema,
  WORKBENCH_API_PREFIX,
  WORKBENCH_API_ROUTES,
  WORKBENCH_ENDPOINTS,
  WORKBENCH_ERROR_CODES,
  WORKBENCH_ERROR_CODE_LIST,
  WORKBENCH_ROUTES,
  WorkbenchErrorCodeSchema,
  WorkbenchErrorSchema,
  WorkbenchRecordSummaryPageSchema,
  WorkbenchRecordSummarySchema,
  WorkbenchRecordsQuerySchema,
  workbenchAssignableUsersApiPath,
  workbenchCaseApiPath,
  workbenchCaseSupervisionsApiPath,
  workbenchClueApiPath,
  workbenchCluePath,
  workbenchClueSupervisionsApiPath,
  workbenchDeliverableApiPath,
  workbenchDeliverableVersionApiPath,
  workbenchDeliverableVersionsApiPath,
  workbenchDeliverableVersionRestoreApiPath,
  workbenchMessageRetryApiPath,
  workbenchMessageStopApiPath,
  workbenchRecordTargetPath,
  workbenchRecordsApiPath,
  workbenchStatusLabel,
  workbenchWorkspaceApiPath,
  workbenchWorkspaceBotPath,
  workbenchWorkspaceDeliverablesApiPath,
  workbenchWorkspaceMessagesApiPath,
  workbenchWorkspacePath,
} from './workbench.js'
import { API_CONTRACT_ENDPOINTS } from './api-registry.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

const ID = {
  supervisor: 'a0000000-0000-4000-8000-000000000001',
  handler: 'a0000000-0000-4000-8000-000000000002',
  clue: 'b0000000-0000-4000-8000-000000000001',
  case: 'c0000000-0000-4000-8000-000000000001',
  workspace: 'd0000000-0000-4000-8000-000000000001',
  supervision: 'e0000000-0000-4000-8000-000000000001',
} as const

const NOW = '2026-03-01T02:00:00.000Z'
const EARLIER = '2026-02-20T01:00:00.000Z'

const validActor = { id: ID.supervisor, displayName: '林海涛', demoRole: 'supervisor' as const }

const validClue = {
  id: ID.clue,
  clueNo: 'XS-2026-0001',
  title: '越秀区流花街道违法占用耕地线索',
  source: 'satellite' as const,
  sourceDetail: null,
  illegalType: '违法占用耕地',
  description: '卫片图斑显示占用耕地建设厂房。',
  region: '越秀区',
  status: 'unassigned' as const,
  assigneeId: null,
  workspaceId: null,
  caseId: null,
  receivedAt: EARLIER,
  updatedAt: NOW,
  revision: 1,
  closeReason: null,
  closeDisposition: null,
  closedAt: null,
  closedBy: null,
}

const validCase = {
  id: ID.case,
  caseNo: 'AJ-2026-0001',
  title: '越秀区流花街道违法占用耕地案',
  sourceClueId: ID.clue,
  sourceClueNo: 'XS-2026-0001',
  workspaceId: ID.workspace,
  status: 'in_progress' as const,
  assigneeId: ID.handler,
  convertedAt: NOW,
  convertedBy: ID.supervisor,
  createdAt: NOW,
  updatedAt: NOW,
  revision: 1,
}

const validWorkspace = {
  id: ID.workspace,
  originClueId: ID.clue,
  caseId: null,
  createdAt: EARLIER,
  updatedAt: NOW,
  revision: 2,
}

const validSupervision = {
  id: ID.supervision,
  targetType: 'clue' as const,
  targetId: ID.clue,
  supervisorId: ID.supervisor,
  supervisorName: '林海涛',
  requirement: '请补充核查该地块历年来地类变更与审批手续。',
  createdAt: NOW,
}

const validBot = {
  id: 'clue-verification' as const,
  sortOrder: 1,
  name: '线索核查辅助',
  intro: '围绕线索核查要点与证据材料提供核查思路与清单建议。',
  suggestedPrompts: ['核查要点有哪些？', '需要补充哪些证据？', '如何判断是否属实？'],
}

const validSummary = {
  recordType: 'clue' as const,
  id: ID.clue,
  recordNo: 'XS-2026-0001',
  title: '越秀区流花街道违法占用耕地线索',
  status: 'unassigned' as const,
  sourceLabel: '违法占用耕地',
  illegalType: '违法占用耕地',
  assignee: null,
  latestSupervisionAt: null,
  workspaceId: null,
  receivedAt: EARLIER,
  updatedAt: NOW,
}

describe('工作台枚举与中文标签', () => {
  it('线索状态/案件状态/线索来源全集与中文标签固定', () => {
    expect([...CLUE_STATUSES]).toEqual(['unassigned', 'assigned', 'verifying', 'converted', 'closed'])
    expect([...CASE_STATUSES]).toEqual(['in_progress', 'closed'])
    expect([...CLUE_SOURCES]).toEqual(['satellite', 'patrol', 'public_report', 'superior_assigned', 'other'])
    expect(CLUE_STATUS_LABELS).toEqual({
      unassigned: '未分派',
      assigned: '已分派',
      verifying: '核查中',
      converted: '已转案',
      closed: '结案',
    })
    expect(CASE_STATUS_LABELS).toEqual({ in_progress: '办理中', closed: '结案' })
    expect(CLUE_SOURCE_LABELS).toEqual({
      satellite: '卫片执法',
      patrol: '巡查发现',
      public_report: '群众举报',
      superior_assigned: '上级交办',
      other: '其他',
    })
    expect(workbenchStatusLabel('unassigned')).toBe('未分派')
    expect(workbenchStatusLabel('in_progress')).toBe('办理中')
    expect(workbenchStatusLabel('closed')).toBe('结案')
  })

  it('演示角色与标签固定', () => {
    expect([...DEMO_ROLES]).toEqual(['supervisor', 'handler'])
    expect(DEMO_ROLE_LABELS).toEqual({ supervisor: '主管', handler: '办案人员' })
  })

  it('结案理由 / 去向的 kind 集合与中文标签固定', () => {
    expect(CLUE_CLOSE_REASON_LABELS).toEqual({ invalid: '无效或不属实', duplicate: '重复线索', other: '其他' })
    expect(CLUE_CLOSE_DISPOSITION_LABELS).toEqual({
      transferred: '转其他处理渠道',
      archived: '存档备查',
      merged: '并入其他线索或案件',
      none: '无后续去向',
    })
  })
})

describe('演示 actor 契约', () => {
  it('接受主管与办案人员，拒绝非法角色、非法 UUID 与未知字段', () => {
    expect(DemoActorSchema.parse(validActor)).toEqual(validActor)
    expect(
      DemoActorSchema.parse({ id: ID.handler, displayName: '周敏', demoRole: 'handler' }).demoRole,
    ).toBe('handler')
    expect(DemoActorSchema.safeParse({ ...validActor, demoRole: 'admin' }).success).toBe(false)
    expect(DemoActorSchema.safeParse({ ...validActor, id: 'not-a-uuid' }).success).toBe(false)
    expect(DemoActorSchema.safeParse({ ...validActor, displayName: '' }).success).toBe(false)
    expect(DemoActorSchema.safeParse({ ...validActor, accessToken: 'x' }).success).toBe(false)
  })
})

describe('结案理由与结案去向联动校验', () => {
  it('invalid / duplicate 可无备注；other 必须填写 1–500 字非空备注', () => {
    expect(ClueCloseReasonSchema.safeParse({ kind: 'invalid', note: null }).success).toBe(true)
    expect(ClueCloseReasonSchema.safeParse({ kind: 'duplicate', note: '与 XS-2026-0002 重复' }).success).toBe(
      true,
    )
    expect(ClueCloseReasonSchema.safeParse({ kind: 'other', note: null }).success).toBe(false)
    expect(ClueCloseReasonSchema.safeParse({ kind: 'other', note: '' }).success).toBe(false)
    expect(ClueCloseReasonSchema.safeParse({ kind: 'other', note: '   ' }).success).toBe(false)
    expect(ClueCloseReasonSchema.safeParse({ kind: 'other', note: 'x'.repeat(501) }).success).toBe(false)
    expect(ClueCloseReasonSchema.safeParse({ kind: 'other', note: 'x'.repeat(500) }).success).toBe(true)
    expect(ClueCloseReasonSchema.safeParse({ kind: 'other', note: '历史遗留地类差异' }).success).toBe(true)
    expect(ClueCloseReasonSchema.safeParse({ kind: 'invalid', note: 'x'.repeat(501) }).success).toBe(false)
    expect(ClueCloseReasonSchema.safeParse({ kind: 'other', note: '说明', extra: true }).success).toBe(false)
    expect(ClueCloseReasonSchema.safeParse({ kind: 'unknown', note: null }).success).toBe(false)
  })

  it('transferred 必须填写 ≤500 字去向说明；其余去向说明可空', () => {
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'transferred', detail: null }).success).toBe(false)
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'transferred', detail: '' }).success).toBe(false)
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'transferred', detail: '  ' }).success).toBe(false)
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'transferred', detail: 'x'.repeat(501) }).success).toBe(
      false,
    )
    expect(
      ClueCloseDispositionSchema.safeParse({ kind: 'transferred', detail: '移交属地街道综合行政执法队' })
        .success,
    ).toBe(true)
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'archived', detail: null }).success).toBe(true)
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'none', detail: null }).success).toBe(true)
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'merged', detail: null }).success).toBe(true)
    expect(
      ClueCloseDispositionSchema.safeParse({ kind: 'merged', detail: '并入 XS-2026-0003 线索' }).success,
    ).toBe(true)
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'merged', detail: 'x'.repeat(501) }).success).toBe(
      false,
    )
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'archived', detail: null, extra: 1 }).success).toBe(
      false,
    )
    expect(ClueCloseDispositionSchema.safeParse({ kind: 'burn', detail: null }).success).toBe(false)
  })
})

describe('线索 / 案件 / 工作区 / 督办实体契约', () => {
  it('ClueRecord 接受完整线索并拒绝未知字段、非法枚举、非法修订号与时间', () => {
    expect(ClueRecordSchema.parse(validClue)).toEqual(validClue)
    expect(ClueRecordSchema.safeParse({ ...validClue, extra: true }).success).toBe(false)
    expect(ClueRecordSchema.safeParse({ ...validClue, status: 'unknown' }).success).toBe(false)
    expect(ClueRecordSchema.safeParse({ ...validClue, source: 'rumor' }).success).toBe(false)
    expect(ClueRecordSchema.safeParse({ ...validClue, revision: 0 }).success).toBe(false)
    expect(ClueRecordSchema.safeParse({ ...validClue, revision: 1.5 }).success).toBe(false)
    expect(ClueRecordSchema.safeParse({ ...validClue, receivedAt: '2026-03-01' }).success).toBe(false)
    expect(ClueRecordSchema.safeParse({ ...validClue, illegalType: 'x'.repeat(51) }).success).toBe(false)
    expect(ClueRecordSchema.safeParse({ ...validClue, sourceDetail: 'x'.repeat(101) }).success).toBe(false)
    expect(
      ClueRecordSchema.safeParse({
        ...validClue,
        status: 'closed',
        closeReason: { kind: 'other', note: null },
      }).success,
    ).toBe(false)
    expect(
      ClueRecordSchema.safeParse({
        ...validClue,
        status: 'closed',
        closeReason: { kind: 'other', note: '已核实无违法行为' },
        closeDisposition: { kind: 'transferred', detail: '移交属地街道' },
        closedAt: NOW,
        closedBy: ID.supervisor,
      }).success,
    ).toBe(true)
  })

  it('CaseRecord 接受完整案件并严格校验', () => {
    expect(CaseRecordSchema.parse(validCase)).toEqual(validCase)
    expect(CaseRecordSchema.safeParse({ ...validCase, extra: 1 }).success).toBe(false)
    expect(CaseRecordSchema.safeParse({ ...validCase, status: 'converted' }).success).toBe(false)
    expect(CaseRecordSchema.safeParse({ ...validCase, caseNo: '' }).success).toBe(false)
    expect(CaseRecordSchema.safeParse({ ...validCase, workspaceId: null }).success).toBe(false)
    expect(CaseRecordSchema.safeParse({ ...validCase, convertedBy: 'bad' }).success).toBe(false)
    expect(CaseRecordSchema.safeParse({ ...validCase, revision: -1 }).success).toBe(false)
  })

  it('CaseWorkspace 接受空案件（未转案）与转案后关联', () => {
    expect(CaseWorkspaceSchema.parse(validWorkspace)).toEqual(validWorkspace)
    expect(CaseWorkspaceSchema.parse({ ...validWorkspace, caseId: ID.case }).caseId).toBe(ID.case)
    expect(CaseWorkspaceSchema.safeParse({ ...validWorkspace, extra: 1 }).success).toBe(false)
    expect(CaseWorkspaceSchema.safeParse({ ...validWorkspace, id: 'nope' }).success).toBe(false)
  })

  it('SupervisionRecord 需求 1–500 字且拒绝未知字段', () => {
    expect(SupervisionRecordSchema.parse(validSupervision)).toEqual(validSupervision)
    expect(
      SupervisionRecordSchema.safeParse({ ...validSupervision, targetType: 'case', targetId: ID.case }).success,
    ).toBe(true)
    expect(SupervisionRecordSchema.safeParse({ ...validSupervision, targetType: 'workspace' }).success).toBe(
      false,
    )
    expect(SupervisionRecordSchema.safeParse({ ...validSupervision, requirement: '' }).success).toBe(false)
    expect(SupervisionRecordSchema.safeParse({ ...validSupervision, requirement: '   ' }).success).toBe(false)
    expect(SupervisionRecordSchema.safeParse({ ...validSupervision, requirement: 'x'.repeat(501) }).success).toBe(
      false,
    )
    expect(SupervisionRecordSchema.safeParse({ ...validSupervision, extra: 1 }).success).toBe(false)
  })
})

describe('WorkbenchRecordSummary 列表投影契约', () => {
  it('接受线索与案件行，来源标签必填，承办人可空，严格拒绝未知字段', () => {
    expect(WorkbenchRecordSummarySchema.parse(validSummary)).toEqual(validSummary)
    expect(
      WorkbenchRecordSummarySchema.parse({
        ...validSummary,
        recordType: 'case',
        status: 'in_progress',
        assignee: { id: ID.handler, displayName: '周敏' },
        workspaceId: ID.workspace,
      }).assignee,
    ).toEqual({ id: ID.handler, displayName: '周敏' })
    expect(WorkbenchRecordSummarySchema.safeParse({ ...validSummary, extra: 1 }).success).toBe(false)
    expect(WorkbenchRecordSummarySchema.safeParse({ ...validSummary, sourceLabel: '' }).success).toBe(false)
    expect(
      WorkbenchRecordSummarySchema.safeParse({ ...validSummary, assignee: { id: ID.handler } }).success,
    ).toBe(false)
    expect(WorkbenchRecordSummarySchema.safeParse({ ...validSummary, status: 'nope' }).success).toBe(false)
  })
})

describe('Bot 目录契约', () => {
  it('固定 3 个 Bot ID 且顺序固定；BotDefinition 必须恰好 3 条建议提问', () => {
    expect([...BOT_IDS]).toEqual(['clue-verification', 'document-drafting', 'regulation-search'])
    expect(BotIdSchema.safeParse('clue-verification').success).toBe(true)
    expect(BotIdSchema.safeParse('document-drafting').success).toBe(true)
    expect(BotIdSchema.safeParse('regulation-search').success).toBe(true)
    expect(BotIdSchema.safeParse('other-bot').success).toBe(false)
    expect(BotDefinitionSchema.parse(validBot)).toEqual(validBot)
    expect(BotDefinitionSchema.safeParse({ ...validBot, suggestedPrompts: ['a', 'b'] }).success).toBe(false)
    expect(BotDefinitionSchema.safeParse({ ...validBot, suggestedPrompts: ['a', 'b', 'c', 'd'] }).success).toBe(
      false,
    )
    expect(BotDefinitionSchema.safeParse({ ...validBot, suggestedPrompts: ['a', 'b', ''] }).success).toBe(false)
    expect(BotDefinitionSchema.safeParse({ ...validBot, sortOrder: 0 }).success).toBe(false)
    expect(BotDefinitionSchema.safeParse({ ...validBot, id: 'unknown' }).success).toBe(false)
    expect(BotDefinitionSchema.safeParse({ ...validBot, extra: 1 }).success).toBe(false)
  })
})

describe('分页契约', () => {
  it('OffsetPageQuerySchema 默认 page=1 / pageSize=20，只接受 10/20/50，严格拒绝未知字段', () => {
    expect(DEFAULT_PAGE).toBe(1)
    expect(DEFAULT_PAGE_SIZE).toBe(20)
    expect([...PAGE_SIZE_OPTIONS]).toEqual([10, 20, 50])
    expect(OffsetPageQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 })
    expect(OffsetPageQuerySchema.parse({ page: '3', pageSize: '50' })).toEqual({ page: 3, pageSize: 50 })
    expect(OffsetPageQuerySchema.parse({ page: '1', pageSize: '10' })).toEqual({ page: 1, pageSize: 10 })
    expect(OffsetPageQuerySchema.safeParse({ pageSize: '15' }).success).toBe(false)
    expect(OffsetPageQuerySchema.safeParse({ pageSize: '100' }).success).toBe(false)
    expect(OffsetPageQuerySchema.safeParse({ page: '0' }).success).toBe(false)
    expect(OffsetPageQuerySchema.safeParse({ page: '-1' }).success).toBe(false)
    expect(OffsetPageQuerySchema.safeParse({ page: 'abc' }).success).toBe(false)
    expect(OffsetPageQuerySchema.safeParse({ page: '1.5' }).success).toBe(false)
    expect(OffsetPageQuerySchema.safeParse({ extra: 'x' }).success).toBe(false)
  })

  it('OffsetPageSchema 校验 items/total/page/pageSize 并严格拒绝未知字段', () => {
    const PageSchema = OffsetPageSchema(WorkbenchRecordSummarySchema)
    expect(PageSchema.parse({ items: [validSummary], total: 1, page: 1, pageSize: 20 }).total).toBe(1)
    expect(PageSchema.safeParse({ items: [], total: 0, page: 1, pageSize: 10 }).success).toBe(true)
    expect(PageSchema.safeParse({ items: [], total: -1, page: 1, pageSize: 20 }).success).toBe(false)
    expect(PageSchema.safeParse({ items: [], total: 0, page: 0, pageSize: 20 }).success).toBe(false)
    expect(PageSchema.safeParse({ items: [], total: 0, page: 1, pageSize: 15 }).success).toBe(false)
    expect(PageSchema.safeParse({ items: [{}], total: 1, page: 1, pageSize: 20 }).success).toBe(false)
    expect(PageSchema.safeParse({ items: [], total: 0, page: 1, pageSize: 20, extra: 1 }).success).toBe(false)
    expect(WorkbenchRecordSummaryPageSchema.safeParse({ items: [validSummary], total: 1, page: 1, pageSize: 20 }).success).toBe(true)
    expect(WorkbenchRecordSummaryPageSchema.safeParse({ items: [{ ...validSummary, extra: 1 }], total: 1, page: 1, pageSize: 20 }).success).toBe(false)
  })

  it('CursorPageQuerySchema 默认 limit=20，before 可选；CursorPageSchema 校验游标页', () => {
    expect(DEFAULT_CURSOR_LIMIT).toBe(20)
    expect(CursorPageQuerySchema.parse({})).toEqual({ limit: 20 })
    expect(CursorPageQuerySchema.parse({ before: 'cursor-1', limit: '50' })).toEqual({
      before: 'cursor-1',
      limit: 50,
    })
    expect(CursorPageQuerySchema.safeParse({ limit: '0' }).success).toBe(false)
    expect(CursorPageQuerySchema.safeParse({ limit: '101' }).success).toBe(false)
    expect(CursorPageQuerySchema.safeParse({ before: '' }).success).toBe(false)
    expect(CursorPageQuerySchema.safeParse({ extra: 1 }).success).toBe(false)
    const CursorSchema = CursorPageSchema(WorkbenchRecordSummarySchema)
    expect(CursorSchema.parse({ items: [], nextCursor: null, hasMore: false })).toEqual({
      items: [],
      nextCursor: null,
      hasMore: false,
    })
    expect(CursorSchema.parse({ items: [validSummary], nextCursor: 'c2', hasMore: true }).hasMore).toBe(true)
    expect(CursorSchema.safeParse({ items: [], nextCursor: null }).success).toBe(false)
    expect(CursorSchema.safeParse({ items: [], nextCursor: '', hasMore: false }).success).toBe(false)
    expect(CursorSchema.safeParse({ items: [], nextCursor: null, hasMore: false, extra: 1 }).success).toBe(false)
  })

  it('WorkbenchRecordsQuerySchema 校验视图/快捷/状态/承办人/搜索并复用分页默认值', () => {
    expect(WorkbenchRecordsQuerySchema.parse({})).toEqual({ view: 'active', page: 1, pageSize: 20 })
    expect(
      WorkbenchRecordsQuerySchema.parse({
        view: 'closed',
        quick: 'mine',
        status: 'closed',
        assignee: ID.handler,
        q: '耕地',
        page: '2',
        pageSize: '10',
      }),
    ).toEqual({
      view: 'closed',
      quick: 'mine',
      status: 'closed',
      assignee: ID.handler,
      q: '耕地',
      page: 2,
      pageSize: 10,
    })
    expect(WorkbenchRecordsQuerySchema.safeParse({ view: 'weird' }).success).toBe(false)
    expect(WorkbenchRecordsQuerySchema.safeParse({ quick: 'closed' }).success).toBe(false)
    expect(WorkbenchRecordsQuerySchema.safeParse({ status: 'converted' }).success).toBe(false)
    expect(WorkbenchRecordsQuerySchema.safeParse({ assignee: 'not-uuid' }).success).toBe(false)
    expect(WorkbenchRecordsQuerySchema.safeParse({ q: 'x'.repeat(201) }).success).toBe(false)
    expect(WorkbenchRecordsQuerySchema.safeParse({ actorId: ID.handler }).success).toBe(false)
  })
})

describe('工作台错误码与错误信封', () => {
  it('6 个错误码固定且 schema 只接受这些码', () => {
    expect(WORKBENCH_ERROR_CODES).toEqual({
      NOT_FOUND_OR_FORBIDDEN: 'NOT_FOUND_OR_FORBIDDEN',
      FORBIDDEN: 'FORBIDDEN',
      STATE_CONFLICT: 'STATE_CONFLICT',
      VERSION_CONFLICT: 'VERSION_CONFLICT',
      DELIVERABLE_LIMIT_REACHED: 'DELIVERABLE_LIMIT_REACHED',
      DELIVERABLE_NOT_EMPTY: 'DELIVERABLE_NOT_EMPTY',
    })
    expect([...WORKBENCH_ERROR_CODE_LIST]).toEqual([
      'NOT_FOUND_OR_FORBIDDEN',
      'FORBIDDEN',
      'STATE_CONFLICT',
      'VERSION_CONFLICT',
      'DELIVERABLE_LIMIT_REACHED',
      'DELIVERABLE_NOT_EMPTY',
    ])
    for (const code of WORKBENCH_ERROR_CODE_LIST) {
      expect(WorkbenchErrorCodeSchema.safeParse(code).success).toBe(true)
    }
    expect(WorkbenchErrorCodeSchema.safeParse('NOT_A_CODE').success).toBe(false)
  })

  it('沿用 HttpErrorSchema / ValidationErrorSchema 形状，409 载荷可携带扩展字段', () => {
    const notFound = { statusCode: 404, code: WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN, message: '无权访问或记录不存在' }
    expect(HttpErrorSchema.safeParse(notFound).success).toBe(true)
    expect(WorkbenchErrorSchema.safeParse(notFound).success).toBe(true)
    expect(WorkbenchErrorSchema.safeParse({ ...notFound, code: 'BAD' }).success).toBe(false)
    expect(
      WorkbenchErrorSchema.safeParse({
        statusCode: 409,
        code: WORKBENCH_ERROR_CODES.STATE_CONFLICT,
        message: '当前状态不可转案',
        revision: 3,
        status: 'closed',
        caseId: ID.case,
      }).success,
    ).toBe(true)
    expect(
      ValidationErrorSchema.safeParse({
        statusCode: 400,
        message: '请求参数校验失败',
        issues: [{ path: 'title', code: 'too_small', message: '标题不能为空' }],
      }).success,
    ).toBe(true)
  })
})

describe('路由与 API 前缀分离', () => {
  it('页面路径使用 /workbench*，不占用 /api/workbench 前缀', () => {
    expect(WORKBENCH_ROUTES).toEqual({
      list: '/workbench',
      clueDetail: '/workbench/clues/:clueId',
      workspace: '/workbench/workspaces/:workspaceId',
      workspaceBot: '/workbench/workspaces/:workspaceId/bots/:botId',
    })
    for (const path of Object.values(WORKBENCH_ROUTES)) {
      expect(path.startsWith('/workbench')).toBe(true)
      expect(path.startsWith(WORKBENCH_API_PREFIX)).toBe(false)
    }
    expect(WORKBENCH_API_PREFIX).toBe('/api/workbench')
    for (const path of Object.values(WORKBENCH_API_ROUTES)) {
      expect(path.startsWith('/api/workbench/')).toBe(true)
    }
    expect(Object.values(WORKBENCH_API_ROUTES).some((path) => path.startsWith(WORKBENCH_ROUTES.list + '/'))).toBe(
      false,
    )
    expect(new Set(Object.values(WORKBENCH_API_ROUTES)).size).toBe(Object.keys(WORKBENCH_API_ROUTES).length)
  })

  it('页面路径与 API 路径辅助函数对 id 做 URI 编码', () => {
    expect(workbenchCluePath('clue/1')).toBe('/workbench/clues/clue%2F1')
    expect(workbenchWorkspacePath('ws 1')).toBe('/workbench/workspaces/ws%201')
    expect(workbenchWorkspaceBotPath('ws-1', 'clue-verification')).toBe(
      '/workbench/workspaces/ws-1/bots/clue-verification',
    )
    expect(workbenchRecordTargetPath(validSummary)).toBe(`/workbench/clues/${ID.clue}`)
    expect(
      workbenchRecordTargetPath({ id: ID.clue, workspaceId: ID.workspace }),
    ).toBe(`/workbench/workspaces/${ID.workspace}`)
    expect(
      workbenchRecordTargetPath({ id: ID.case, workspaceId: ID.workspace }),
    ).toBe(`/workbench/workspaces/${ID.workspace}`)
  })

  it('API 路径辅助函数覆盖 actor / assignable-users / records / clues / cases / messages / deliverables', () => {
    expect(workbenchRecordsApiPath()).toBe('/api/workbench/records')
    expect(workbenchAssignableUsersApiPath()).toBe('/api/workbench/assignable-users')
    expect(WORKBENCH_API_ROUTES.actor).toBe('/api/workbench/actor')
    expect(WORKBENCH_API_ROUTES.bots).toBe('/api/workbench/bots')
    expect(workbenchClueApiPath('clue 1')).toBe('/api/workbench/clues/clue%201')
    expect(workbenchClueSupervisionsApiPath('clue 1')).toBe('/api/workbench/clues/clue%201/supervisions')
    expect(workbenchCaseApiPath('case 1')).toBe('/api/workbench/cases/case%201')
    expect(workbenchCaseSupervisionsApiPath('case 1')).toBe('/api/workbench/cases/case%201/supervisions')
    expect(workbenchWorkspaceApiPath('ws 1')).toBe('/api/workbench/workspaces/ws%201')
    expect(workbenchWorkspaceMessagesApiPath('ws 1', 'document-drafting')).toBe(
      '/api/workbench/workspaces/ws%201/bots/document-drafting/messages',
    )
    expect(workbenchMessageStopApiPath('msg 1')).toBe('/api/workbench/messages/msg%201/stop')
    expect(workbenchMessageRetryApiPath('msg 1')).toBe('/api/workbench/messages/msg%201/retry')
    expect(workbenchWorkspaceDeliverablesApiPath('ws 1')).toBe('/api/workbench/workspaces/ws%201/deliverables')
    expect(workbenchDeliverableApiPath('del 1')).toBe('/api/workbench/deliverables/del%201')
    expect(workbenchDeliverableVersionsApiPath('del 1')).toBe('/api/workbench/deliverables/del%201/versions')
    expect(workbenchDeliverableVersionApiPath('del 1', 'v 2')).toBe(
      '/api/workbench/deliverables/del%201/versions/v%202',
    )
    expect(workbenchDeliverableVersionRestoreApiPath('del 1', 'v 2')).toBe(
      '/api/workbench/deliverables/del%201/versions/v%202/restore',
    )
  })
})

describe('工作台端点注册表', () => {
  it('基础端点声明 actor / records / bots，全部 bearer 且路径在 /api/workbench/ 下', () => {
    const keys = WORKBENCH_ENDPOINTS.map((endpoint) => `${endpoint.method.toUpperCase()} ${endpoint.path}`)
    expect(keys).toEqual(
      expect.arrayContaining([
        'GET /api/workbench/actor',
        'GET /api/workbench/records',
        'GET /api/workbench/bots',
      ]),
    )
    for (const endpoint of WORKBENCH_ENDPOINTS) {
      expect(endpoint.path.startsWith('/api/workbench/')).toBe(true)
      expect(endpoint.bearer).toBe(true)
      expect(endpoint.responses[401]).toBe(HttpErrorSchema)
    }
    const actor = WORKBENCH_ENDPOINTS.find((endpoint) => endpoint.path === WORKBENCH_API_ROUTES.actor)
    expect(actor?.responses[200]).toBe(DemoActorSchema)
    const records = WORKBENCH_ENDPOINTS.find((endpoint) => endpoint.path === WORKBENCH_API_ROUTES.records)
    expect(records?.responses[200]).toBe(WorkbenchRecordSummaryPageSchema)
    expect(records?.query).toBe(WorkbenchRecordsQuerySchema)
    const bots = WORKBENCH_ENDPOINTS.find((endpoint) => endpoint.path === WORKBENCH_API_ROUTES.bots)
    expect(bots).toBeDefined()
  })

  it('全部工作台端点经注册表汇入 API_CONTRACT_ENDPOINTS', () => {
    for (const endpoint of WORKBENCH_ENDPOINTS) {
      expect(API_CONTRACT_ENDPOINTS).toContain(endpoint)
    }
  })
})
