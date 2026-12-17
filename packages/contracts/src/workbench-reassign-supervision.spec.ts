// 转派与督办契约（#210 / WB-ACTION-05、06、WB-CONTRACT-02）：
// 转派请求/路径辅助、督办追加请求/历史列表 schema、端点注册与错误响应声明。
import { describe, expect, it } from 'vitest'
import {
  AppendSupervisionRequestSchema,
  CaseRecordSchema,
  ClueRecordSchema,
  ReassignRequestSchema,
  StateConflictErrorSchema,
  SupervisionListSchema,
  SupervisionRecordSchema,
  WORKBENCH_API_ROUTES,
  WORKBENCH_ENDPOINTS,
  WorkbenchCaseParamsSchema,
  WorkbenchClueParamsSchema,
  WorkbenchErrorSchema,
  workbenchCaseReassignApiPath,
  workbenchClueReassignApiPath,
} from './workbench.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

const ID = {
  clue: 'b0000000-0000-4000-8000-000000000001',
  case: 'c0000000-0000-4000-8000-000000000001',
  assignee: 'a0000000-0000-4000-8000-000000000002',
} as const

const NOW = '2026-03-01T02:00:00.000Z'

describe('转派请求契约', () => {
  it('ReassignRequestSchema 严格校验 assigneeId 与 expectedRevision', () => {
    expect(ReassignRequestSchema.parse({ assigneeId: ID.assignee, expectedRevision: 2 })).toEqual({
      assigneeId: ID.assignee,
      expectedRevision: 2,
    })
    expect(ReassignRequestSchema.safeParse({ assigneeId: ID.assignee }).success).toBe(false)
    expect(ReassignRequestSchema.safeParse({ expectedRevision: 2 }).success).toBe(false)
    expect(ReassignRequestSchema.safeParse({ assigneeId: 'not-uuid', expectedRevision: 2 }).success).toBe(false)
    expect(ReassignRequestSchema.safeParse({ assigneeId: ID.assignee, expectedRevision: 0 }).success).toBe(false)
    expect(ReassignRequestSchema.safeParse({ assigneeId: ID.assignee, expectedRevision: 1.5 }).success).toBe(false)
    expect(
      ReassignRequestSchema.safeParse({ assigneeId: ID.assignee, expectedRevision: 2, extra: true }).success,
    ).toBe(false)
    expect(
      ReassignRequestSchema.safeParse({ assigneeId: ID.assignee, expectedRevision: 2, actorId: ID.assignee })
        .success,
    ).toBe(false)
  })

  it('路径辅助函数对 clueId/caseId 编码', () => {
    expect(workbenchClueReassignApiPath('clue 1')).toBe('/api/workbench/clues/clue%201/reassign')
    expect(workbenchCaseReassignApiPath('case 1')).toBe('/api/workbench/cases/case%201/reassign')
    expect(WORKBENCH_API_ROUTES.clueReassign).toBe('/api/workbench/clues/:clueId/reassign')
    expect(WORKBENCH_API_ROUTES.caseReassign).toBe('/api/workbench/cases/:caseId/reassign')
  })
})

describe('督办历史与追加请求契约', () => {
  const validSupervision = {
    id: 'e0000000-0000-4000-8000-000000000001',
    targetType: 'clue' as const,
    targetId: ID.clue,
    supervisorId: 'a0000000-0000-4000-8000-000000000001',
    supervisorName: '林海涛',
    requirement: '请补充核查用地审批手续。',
    createdAt: NOW,
  }

  it('AppendSupervisionRequestSchema 要求去空白后 1–500 字且携带 expectedRevision', () => {
    expect(
      AppendSupervisionRequestSchema.parse({ requirement: '请补充核查用地审批手续。', expectedRevision: 2 }),
    ).toEqual({ requirement: '请补充核查用地审批手续。', expectedRevision: 2 })
    expect(
      AppendSupervisionRequestSchema.parse({ requirement: 'x'.repeat(500), expectedRevision: 1 }),
    ).toEqual({ requirement: 'x'.repeat(500), expectedRevision: 1 })
    for (const requirement of ['', '   ', '\n\t', 'x'.repeat(501)]) {
      expect(
        AppendSupervisionRequestSchema.safeParse({ requirement, expectedRevision: 1 }).success,
      ).toBe(false)
    }
    expect(AppendSupervisionRequestSchema.safeParse({ requirement: '要求' }).success).toBe(false)
    expect(AppendSupervisionRequestSchema.safeParse({ requirement: '要求', expectedRevision: 0 }).success).toBe(
      false,
    )
    expect(
      AppendSupervisionRequestSchema.safeParse({ requirement: '要求', expectedRevision: 1, extra: 1 }).success,
    ).toBe(false)
  })

  it('SupervisionListSchema 严格校验历史记录数组', () => {
    expect(SupervisionListSchema.parse([validSupervision])).toEqual([validSupervision])
    expect(SupervisionListSchema.parse([])).toEqual([])
    expect(SupervisionRecordSchema.parse(validSupervision)).toEqual(validSupervision)
    expect(SupervisionListSchema.safeParse([{ ...validSupervision, requirement: '' }]).success).toBe(false)
  })
})

describe('转派与督办端点注册', () => {
  function endpoint(method: 'get' | 'post', path: string) {
    return WORKBENCH_ENDPOINTS.find((item) => item.method === method && item.path === path)
  }

  it('登记线索/案件转派端点并声明 role 之外不接收身份字段', () => {
    const clue = endpoint('post', WORKBENCH_API_ROUTES.clueReassign)
    expect(clue?.pathParams).toBe(WorkbenchClueParamsSchema)
    expect(clue?.requestBody).toBe(ReassignRequestSchema)
    expect(clue?.responses[200]).toBe(ClueRecordSchema)
    expect(clue?.responses[400]).toBe(ValidationErrorSchema)
    expect(clue?.responses[401]).toBe(HttpErrorSchema)
    expect(clue?.responses[403]).toBe(WorkbenchErrorSchema)
    expect(clue?.responses[404]).toBe(WorkbenchErrorSchema)
    expect(clue?.responses[409]).toBe(StateConflictErrorSchema)

    const caseEp = endpoint('post', WORKBENCH_API_ROUTES.caseReassign)
    expect(caseEp?.pathParams).toBe(WorkbenchCaseParamsSchema)
    expect(caseEp?.requestBody).toBe(ReassignRequestSchema)
    expect(caseEp?.responses[200]).toBe(CaseRecordSchema)
    expect(caseEp?.responses[400]).toBe(ValidationErrorSchema)
    expect(caseEp?.responses[409]).toBe(StateConflictErrorSchema)

    for (const ep of [clue, caseEp]) {
      expect(ep?.bearer).toBe(true)
    }
  })

  it('登记线索/案件督办查询与追加端点', () => {
    for (const [getPath, postPath, params] of [
      [WORKBENCH_API_ROUTES.clueSupervisions, WORKBENCH_API_ROUTES.clueSupervisions, WorkbenchClueParamsSchema],
      [WORKBENCH_API_ROUTES.caseSupervisions, WORKBENCH_API_ROUTES.caseSupervisions, WorkbenchCaseParamsSchema],
    ] as const) {
      const getEp = endpoint('get', getPath)
      expect(getEp?.pathParams).toBe(params)
      expect(getEp?.responses[200]).toBe(SupervisionListSchema)
      expect(getEp?.responses[401]).toBe(HttpErrorSchema)
      expect(getEp?.responses[404]).toBe(WorkbenchErrorSchema)

      const postEp = endpoint('post', postPath)
      expect(postEp?.pathParams).toBe(params)
      expect(postEp?.requestBody).toBe(AppendSupervisionRequestSchema)
      expect(postEp?.responses[201]).toBe(SupervisionRecordSchema)
      expect(postEp?.responses[400]).toBe(ValidationErrorSchema)
      expect(postEp?.responses[401]).toBe(HttpErrorSchema)
      expect(postEp?.responses[403]).toBe(WorkbenchErrorSchema)
      expect(postEp?.responses[404]).toBe(WorkbenchErrorSchema)
      expect(postEp?.responses[409]).toBe(StateConflictErrorSchema)
    }
  })
})
