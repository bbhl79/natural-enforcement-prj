// 确认转案契约（#212 / SPEC §4 / WB-ACTION-09）：
// 请求只接收 expectedRevision；响应与既有 CaseRecord 同形；409 状态冲突可附 caseId。
import { describe, expect, it } from 'vitest'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'
import {
  CaseRecordSchema,
  ConvertClueToCaseRequestSchema,
  ConvertClueToCaseResponseSchema,
  StateConflictErrorSchema,
  WORKBENCH_API_ROUTES,
  WORKBENCH_ENDPOINTS,
  WORKBENCH_ERROR_CODES,
  WorkbenchClueParamsSchema,
  WorkbenchErrorSchema,
  workbenchClueConvertToCaseApiPath,
} from './workbench.js'

const ID = {
  supervisor: 'a0000000-0000-4000-8000-000000000001',
  handler: 'a0000000-0000-4000-8000-000000000002',
  clue: 'b0000000-0000-4000-8000-000000000001',
  case: 'c0000000-0000-4000-8000-000000000001',
  workspace: 'd0000000-0000-4000-8000-000000000001',
} as const
const NOW = '2026-03-08T04:00:00.000Z'

describe('确认转案请求与路径契约', () => {
  it('ConvertClueToCaseRequestSchema 只接收 positive expectedRevision，严格拒绝未知字段', () => {
    expect(ConvertClueToCaseRequestSchema.parse({ expectedRevision: 2 })).toEqual({
      expectedRevision: 2,
    })
    expect(ConvertClueToCaseRequestSchema.safeParse({}).success).toBe(false)
    expect(ConvertClueToCaseRequestSchema.safeParse({ expectedRevision: 0 }).success).toBe(false)
    expect(
      ConvertClueToCaseRequestSchema.safeParse({ expectedRevision: 2, assigneeId: ID.handler })
        .success,
    ).toBe(false)
    expect(
      ConvertClueToCaseRequestSchema.safeParse({ expectedRevision: 2, extra: true }).success,
    ).toBe(false)
  })

  it('确认转案路径按目录规则编码 clueId', () => {
    expect(workbenchClueConvertToCaseApiPath('clue 1')).toBe(
      '/api/workbench/clues/clue%201/convert-to-case',
    )
    expect(WORKBENCH_API_ROUTES.clueConvertToCase).toBe(
      '/api/workbench/clues/:clueId/convert-to-case',
    )
  })

  it('响应与 CaseRecord 同形；409 STATE_CONFLICT 可携带 caseId', () => {
    const caseRecord = {
      id: ID.case,
      caseNo: 'AJ-2026-0002',
      title: '越秀区流花街道违法占用耕地建设厂房',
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
    expect(ConvertClueToCaseResponseSchema.parse(caseRecord)).toEqual(
      CaseRecordSchema.parse(caseRecord),
    )

    const conflictBody = {
      statusCode: 409,
      error: 'Conflict',
      message: '记录状态已变更，请刷新后重试',
      code: WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      revision: 3,
      status: 'converted',
      caseId: ID.case,
    }
    expect(StateConflictErrorSchema.parse(conflictBody)).toEqual(conflictBody)
    expect(WorkbenchErrorSchema.parse(conflictBody).code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
    expect(
      StateConflictErrorSchema.safeParse({ ...conflictBody, caseId: 'not-a-uuid' }).success,
    ).toBe(false)
  })

  it('WORKBENCH_ENDPOINTS 登记 POST convert-to-case 端点与完整错误响应', () => {
    const ep = WORKBENCH_ENDPOINTS.find(
      (item) =>
        item.method === 'post' && item.path === WORKBENCH_API_ROUTES.clueConvertToCase,
    )
    expect(ep).toBeDefined()
    expect(ep?.pathParams).toBe(WorkbenchClueParamsSchema)
    expect(ep?.requestBody).toBe(ConvertClueToCaseRequestSchema)
    expect(ep?.responses[200]).toBe(CaseRecordSchema)
    expect(ep?.responses[400]).toBe(ValidationErrorSchema)
    expect(ep?.responses[401]).toBe(HttpErrorSchema)
    expect(ep?.responses[403]).toBe(WorkbenchErrorSchema)
    expect(ep?.responses[404]).toBe(WorkbenchErrorSchema)
    expect(ep?.responses[409]).toBe(StateConflictErrorSchema)
  })
})
