// 工作台线索详情、模拟接收、分派、退回未分派与承办人目录契约（#202）。
import { describe, expect, it } from 'vitest'
import {
  AssignableUsersSchema,
  AssignClueRequestSchema,
  CLUE_ACCESS_MODES,
  ClueAccessModeSchema,
  ClueDetailSchema,
  ClueRecordSchema,
  CreateClueRequestSchema,
  ReturnToUnassignedRequestSchema,
  WORKBENCH_API_ROUTES,
  WORKBENCH_ENDPOINTS,
  WorkbenchClueParamsSchema,
  WorkbenchErrorSchema,
  StateConflictErrorSchema,
  workbenchClueApiPath,
  workbenchClueAssignApiPath,
  workbenchClueReturnToUnassignedApiPath,
} from './workbench.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

const ID = {
  supervisor: 'a0000000-0000-4000-8000-000000000001',
  handler1: 'a0000000-0000-4000-8000-000000000002',
  clue: 'b0000000-0000-4000-8000-000000000001',
} as const

const NOW = '2026-03-01T02:00:00.000Z'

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
  receivedAt: NOW,
  updatedAt: NOW,
  revision: 1,
  closeReason: null,
  closeDisposition: null,
  closedAt: null,
  closedBy: null,
}

describe('线索详情与 accessMode 契约', () => {
  it('accessMode 只允许 editable / readonly；ClueDetailSchema 严格携带 accessMode', () => {
    expect([...CLUE_ACCESS_MODES]).toEqual(['editable', 'readonly'])
    expect(ClueAccessModeSchema.safeParse('editable').success).toBe(true)
    expect(ClueAccessModeSchema.safeParse('readonly').success).toBe(true)
    expect(ClueAccessModeSchema.safeParse('readwrite').success).toBe(false)

    expect(ClueDetailSchema.parse({ ...validClue, accessMode: 'readonly' })).toEqual({
      ...validClue,
      accessMode: 'readonly',
    })
    expect(ClueDetailSchema.parse({ ...validClue, accessMode: 'editable' }).accessMode).toBe('editable')
    expect(ClueDetailSchema.safeParse(validClue).success).toBe(false)
    expect(ClueDetailSchema.safeParse({ ...validClue, accessMode: 'readonly', extra: 1 }).success).toBe(false)
    expect(ClueDetailSchema.safeParse({ ...validClue, accessMode: 'editable', revision: 0 }).success).toBe(false)
  })

  it('AssignableUsersSchema 为演示用户列表，严格校验元素', () => {
    const actors = [
      { id: ID.supervisor, displayName: '林海涛', demoRole: 'supervisor' },
      { id: ID.handler1, displayName: '周敏', demoRole: 'handler' },
    ]
    expect(AssignableUsersSchema.parse(actors)).toEqual(actors)
    expect(AssignableUsersSchema.parse([])).toEqual([])
    expect(AssignableUsersSchema.safeParse([{ id: ID.handler1, displayName: '周敏', demoRole: 'admin' }]).success).toBe(
      false,
    )
    expect(AssignableUsersSchema.safeParse([{ ...actors[0], extra: true }]).success).toBe(false)
    expect(AssignableUsersSchema.safeParse([{ id: 'bad', displayName: '林海涛', demoRole: 'supervisor' }]).success).toBe(
      false,
    )
  })
})

describe('模拟接收、分派、退回未分派请求契约', () => {
  it('CreateClueRequestSchema 必填标题/来源/简要描述，选填区域与来源说明，不含 illegalType 与 expectedRevision', () => {
    expect(
      CreateClueRequestSchema.parse({
        title: '新线索',
        source: 'patrol',
        description: '巡查发现的问题线索',
      }),
    ).toEqual({ title: '新线索', source: 'patrol', description: '巡查发现的问题线索' })
    expect(
      CreateClueRequestSchema.parse({
        title: '新线索',
        source: 'other',
        description: '描述',
        region: '越秀区',
        sourceDetail: '群众来信转办',
      }),
    ).toEqual({
      title: '新线索',
      source: 'other',
      description: '描述',
      region: '越秀区',
      sourceDetail: '群众来信转办',
    })
    expect(CreateClueRequestSchema.parse({ title: 'x', source: 'satellite', description: 'y', region: null }).region).toBeNull()

    expect(CreateClueRequestSchema.safeParse({ source: 'patrol', description: 'x' }).success).toBe(false)
    expect(CreateClueRequestSchema.safeParse({ title: 'x', description: 'y' }).success).toBe(false)
    expect(CreateClueRequestSchema.safeParse({ title: 'x', source: 'patrol' }).success).toBe(false)
    expect(CreateClueRequestSchema.safeParse({ title: '   ', source: 'patrol', description: 'x' }).success).toBe(false)
    expect(CreateClueRequestSchema.safeParse({ title: 'x', source: 'patrol', description: '  ' }).success).toBe(false)
    expect(CreateClueRequestSchema.safeParse({ title: 'x', source: 'unknown', description: 'y' }).success).toBe(false)
    expect(CreateClueRequestSchema.safeParse({ title: 'x', source: 'patrol', description: 'y', illegalType: '非法采矿' }).success).toBe(
      false,
    )
    expect(CreateClueRequestSchema.safeParse({ title: 'x', source: 'patrol', description: 'y', expectedRevision: 1 }).success).toBe(
      false,
    )
    expect(
      CreateClueRequestSchema.safeParse({ title: 'x', source: 'patrol', description: 'y', sourceDetail: 'x'.repeat(101) })
        .success,
    ).toBe(false)
    expect(CreateClueRequestSchema.safeParse({ title: 'x', source: 'patrol', description: 'y', region: 'x'.repeat(101) }).success).toBe(
      false,
    )
    expect(CreateClueRequestSchema.safeParse({ title: 'x'.repeat(201), source: 'patrol', description: 'y' }).success).toBe(false)
  })

  it('AssignClueRequestSchema 严格校验 assigneeId 与 expectedRevision', () => {
    expect(AssignClueRequestSchema.parse({ assigneeId: ID.handler1, expectedRevision: 1 })).toEqual({
      assigneeId: ID.handler1,
      expectedRevision: 1,
    })
    expect(AssignClueRequestSchema.parse({ assigneeId: ID.supervisor, expectedRevision: 3 }).assigneeId).toBe(ID.supervisor)
    expect(AssignClueRequestSchema.safeParse({ assigneeId: ID.handler1 }).success).toBe(false)
    expect(AssignClueRequestSchema.safeParse({ assigneeId: 'not-uuid', expectedRevision: 1 }).success).toBe(false)
    expect(AssignClueRequestSchema.safeParse({ assigneeId: ID.handler1, expectedRevision: 0 }).success).toBe(false)
    expect(AssignClueRequestSchema.safeParse({ assigneeId: ID.handler1, expectedRevision: 1.5 }).success).toBe(false)
    expect(AssignClueRequestSchema.safeParse({ assigneeId: ID.handler1, expectedRevision: 1, extra: true }).success).toBe(false)
  })

  it('ReturnToUnassignedRequestSchema 只接收 expectedRevision', () => {
    expect(ReturnToUnassignedRequestSchema.parse({ expectedRevision: 2 })).toEqual({ expectedRevision: 2 })
    expect(ReturnToUnassignedRequestSchema.safeParse({}).success).toBe(false)
    expect(ReturnToUnassignedRequestSchema.safeParse({ expectedRevision: 0 }).success).toBe(false)
    expect(ReturnToUnassignedRequestSchema.safeParse({ expectedRevision: 2, assigneeId: ID.handler1 }).success).toBe(false)
    expect(ReturnToUnassignedRequestSchema.safeParse({ expectedRevision: 2, extra: 1 }).success).toBe(false)
  })

  it('WorkbenchClueParamsSchema 校验 clueId 路径参数', () => {
    expect(WorkbenchClueParamsSchema.parse({ clueId: ID.clue })).toEqual({ clueId: ID.clue })
    expect(WorkbenchClueParamsSchema.safeParse({ clueId: '' }).success).toBe(false)
    expect(WorkbenchClueParamsSchema.safeParse({ clueId: ID.clue, extra: 1 }).success).toBe(false)
  })

  it('API 路径辅助函数对 clueId 编码', () => {
    expect(workbenchClueApiPath('clue 1')).toBe('/api/workbench/clues/clue%201')
    expect(workbenchClueAssignApiPath('clue 1')).toBe('/api/workbench/clues/clue%201/assign')
    expect(workbenchClueReturnToUnassignedApiPath('clue 1')).toBe(
      '/api/workbench/clues/clue%201/return-to-unassigned',
    )
  })
})

describe('工作台新增端点注册', () => {
  function endpoint(method: 'get' | 'post', path: string) {
    return WORKBENCH_ENDPOINTS.find((item) => item.method === method && item.path === path)
  }

  it('登记 assignable-users / clue / clues / assign / return-to-unassigned 并声明请求与响应契约', () => {
    const assignable = endpoint('get', WORKBENCH_API_ROUTES.assignableUsers)
    expect(assignable?.responses[200]).toBe(AssignableUsersSchema)
    expect(assignable?.responses[404]).toBe(WorkbenchErrorSchema)

    const clue = endpoint('get', WORKBENCH_API_ROUTES.clue)
    expect(clue?.pathParams).toBe(WorkbenchClueParamsSchema)
    expect(clue?.responses[200]).toBe(ClueDetailSchema)
    expect(clue?.responses[404]).toBe(WorkbenchErrorSchema)

    const create = endpoint('post', WORKBENCH_API_ROUTES.clues)
    expect(create?.requestBody).toBe(CreateClueRequestSchema)
    expect(create?.responses[201]).toBe(ClueRecordSchema)
    expect(create?.responses[400]).toBe(ValidationErrorSchema)
    expect(create?.responses[403]).toBe(WorkbenchErrorSchema)

    const assign = endpoint('post', WORKBENCH_API_ROUTES.clueAssign)
    expect(assign?.pathParams).toBe(WorkbenchClueParamsSchema)
    expect(assign?.requestBody).toBe(AssignClueRequestSchema)
    expect(assign?.responses[200]).toBe(ClueRecordSchema)
    expect(assign?.responses[400]).toBe(ValidationErrorSchema)
    expect(assign?.responses[403]).toBe(WorkbenchErrorSchema)
    expect(assign?.responses[404]).toBe(WorkbenchErrorSchema)
    expect(assign?.responses[409]).toBe(StateConflictErrorSchema)

    const back = endpoint('post', WORKBENCH_API_ROUTES.clueReturnToUnassigned)
    expect(back?.pathParams).toBe(WorkbenchClueParamsSchema)
    expect(back?.requestBody).toBe(ReturnToUnassignedRequestSchema)
    expect(back?.responses[200]).toBe(ClueRecordSchema)
    expect(back?.responses[409]).toBe(StateConflictErrorSchema)

    for (const ep of [assignable, clue, create, assign, back]) {
      expect(ep).toBeDefined()
      expect(ep?.bearer).toBe(true)
      expect(ep?.responses[401]).toBe(HttpErrorSchema)
    }
  })
})
