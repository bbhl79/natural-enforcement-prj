// 线索结案契约（#211 / WB-ACTION-07、WB-CONTRACT-01/02）：
// 请求体 `{ reason, disposition, expectedRevision }` 严格校验与理由/去向联动；
// 端点登记 POST /api/workbench/clues/:clueId/close 与响应/错误契约；不新增案件结案路由。
import { describe, expect, it } from 'vitest'
import {
  CloseClueRequestSchema,
  ClueRecordSchema,
  WORKBENCH_API_ROUTES,
  WORKBENCH_ENDPOINTS,
  StateConflictErrorSchema,
  WorkbenchClueParamsSchema,
  WorkbenchErrorSchema,
  workbenchClueCloseApiPath,
} from './workbench.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

const ID = {
  supervisor: 'a0000000-0000-4000-8000-000000000001',
  clue: 'b0000000-0000-4000-8000-000000000001',
  case: 'c0000000-0000-4000-8000-000000000001',
} as const

const baseReason = { kind: 'invalid' as const, note: null }
const baseDisposition = { kind: 'archived' as const, detail: null }

describe('CloseClueRequestSchema 结案请求契约', () => {
  it('接受合法组合：理由 invalid/duplicate 无需说明；other 必填 1–500 说明；去向联动', () => {
    expect(
      CloseClueRequestSchema.parse({
        reason: { kind: 'invalid', note: null },
        disposition: { kind: 'archived', detail: null },
        expectedRevision: 2,
      }),
    ).toEqual({
      reason: { kind: 'invalid', note: null },
      disposition: { kind: 'archived', detail: null },
      expectedRevision: 2,
    })
    expect(
      CloseClueRequestSchema.parse({
        reason: { kind: 'duplicate', note: null },
        disposition: { kind: 'merged', detail: '并入 XS-2026-0003 线索并案核查' },
        expectedRevision: 3,
      }),
    ).toEqual({
      reason: { kind: 'duplicate', note: null },
      disposition: { kind: 'merged', detail: '并入 XS-2026-0003 线索并案核查' },
      expectedRevision: 3,
    })
    expect(
      CloseClueRequestSchema.parse({
        reason: { kind: 'other', note: '经复核无违法行为' },
        disposition: { kind: 'transferred', detail: '移交属地街道' },
        expectedRevision: 4,
      }),
    ).toEqual({
      reason: { kind: 'other', note: '经复核无违法行为' },
      disposition: { kind: 'transferred', detail: '移交属地街道' },
      expectedRevision: 4,
    })
    expect(
      CloseClueRequestSchema.parse({
        reason: { kind: 'other', note: 'x'.repeat(500) },
        disposition: { kind: 'merged', detail: null },
        expectedRevision: 1,
      }),
    ).toEqual({
      reason: { kind: 'other', note: 'x'.repeat(500) },
      disposition: { kind: 'merged', detail: null },
      expectedRevision: 1,
    })
    expect(
      CloseClueRequestSchema.parse({
        reason: { kind: 'duplicate', note: '重复说明可选' },
        disposition: { kind: 'none', detail: null },
        expectedRevision: 1,
      }).reason,
    ).toEqual({ kind: 'duplicate', note: '重复说明可选' })
  })

  it('拒绝缺失/非法枚举/超长/空白说明/根字段多余', () => {
    expect(CloseClueRequestSchema.safeParse({ disposition: baseDisposition, expectedRevision: 1 }).success).toBe(false)
    expect(CloseClueRequestSchema.safeParse({ reason: baseReason, expectedRevision: 1 }).success).toBe(false)
    expect(CloseClueRequestSchema.safeParse({ reason: baseReason, disposition: baseDisposition }).success).toBe(false)
    expect(
      CloseClueRequestSchema.safeParse({ reason: baseReason, disposition: baseDisposition, expectedRevision: 0 }).success,
    ).toBe(false)
    expect(
      CloseClueRequestSchema.safeParse({ reason: baseReason, disposition: baseDisposition, expectedRevision: 1.5 }).success,
    ).toBe(false)
    expect(
      CloseClueRequestSchema.safeParse({
        reason: { kind: 'unknown', note: null },
        disposition: baseDisposition,
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    expect(
      CloseClueRequestSchema.safeParse({
        reason: baseReason,
        disposition: { kind: 'burn', detail: null },
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    expect(
      CloseClueRequestSchema.safeParse({
        reason: baseReason,
        disposition: baseDisposition,
        expectedRevision: 1,
        actorId: ID.supervisor,
      }).success,
    ).toBe(false)
    expect(
      CloseClueRequestSchema.safeParse({
        reason: { kind: 'invalid', note: null, extra: 1 },
        disposition: baseDisposition,
        expectedRevision: 1,
      }).success,
    ).toBe(false)
  })

  it('other 必须提供非空白 1–500 字补充说明', () => {
    for (const note of [null, '', '   ', 'x'.repeat(501)]) {
      const parsed = CloseClueRequestSchema.safeParse({
        reason: { kind: 'other', note },
        disposition: baseDisposition,
        expectedRevision: 1,
      })
      expect(parsed.success).toBe(false)
    }
    expect(
      CloseClueRequestSchema.safeParse({
        reason: { kind: 'other', note: '其他理由说明' },
        disposition: baseDisposition,
        expectedRevision: 1,
      }).success,
    ).toBe(true)
    expect(
      CloseClueRequestSchema.safeParse({
        reason: { kind: 'invalid', note: 'x'.repeat(501) },
        disposition: baseDisposition,
        expectedRevision: 1,
      }).success,
    ).toBe(false)
  })

  it('transferred 必须提供非空白 1–500 字渠道说明；merged 选填 ≤500 字', () => {
    for (const detail of [null, '', '   ', 'x'.repeat(501)]) {
      expect(
        CloseClueRequestSchema.safeParse({
          reason: baseReason,
          disposition: { kind: 'transferred', detail },
          expectedRevision: 1,
        }).success,
      ).toBe(false)
    }
    for (const detail of [null, '并入线索 XS-2026-0003', 'x'.repeat(500)]) {
      expect(
        CloseClueRequestSchema.safeParse({
          reason: baseReason,
          disposition: { kind: 'merged', detail },
          expectedRevision: 1,
        }).success,
      ).toBe(true)
    }
    expect(
      CloseClueRequestSchema.safeParse({
        reason: baseReason,
        disposition: { kind: 'merged', detail: 'x'.repeat(501) },
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    expect(
      CloseClueRequestSchema.safeParse({
        reason: baseReason,
        disposition: { kind: 'archived', detail: 'x'.repeat(501) },
        expectedRevision: 1,
      }).success,
    ).toBe(false)
    expect(
      CloseClueRequestSchema.safeParse({
        reason: baseReason,
        disposition: { kind: 'none', detail: null },
        expectedRevision: 1,
      }).success,
    ).toBe(true)
  })
})

describe('线索结案端点注册与路径辅助', () => {
  it('workbenchClueCloseApiPath 对 clueId 编码；路由常量存在且无案件结案路由', () => {
    expect(WORKBENCH_API_ROUTES.clueClose).toBe('/api/workbench/clues/:clueId/close')
    expect(workbenchClueCloseApiPath('clue 1')).toBe('/api/workbench/clues/clue%201/close')
    expect(Object.values(WORKBENCH_API_ROUTES).some((path) => /cases\/:caseId\/close/.test(path))).toBe(
      false,
    )
    expect(
      WORKBENCH_ENDPOINTS.some((item) => /\/cases\/:caseId\/close$/.test(item.path)),
    ).toBe(false)
  })

  it('登记 POST /clues/:clueId/close 的请求体与响应/错误契约', () => {
    const endpoint = WORKBENCH_ENDPOINTS.find(
      (item) => item.method === 'post' && item.path === WORKBENCH_API_ROUTES.clueClose,
    )
    expect(endpoint).toBeDefined()
    expect(endpoint?.bearer).toBe(true)
    expect(endpoint?.pathParams).toBe(WorkbenchClueParamsSchema)
    expect(endpoint?.requestBody).toBe(CloseClueRequestSchema)
    expect(endpoint?.responses[200]).toBe(ClueRecordSchema)
    expect(endpoint?.responses[400]).toBe(ValidationErrorSchema)
    expect(endpoint?.responses[401]).toBe(HttpErrorSchema)
    expect(endpoint?.responses[403]).toBe(WorkbenchErrorSchema)
    expect(endpoint?.responses[404]).toBe(WorkbenchErrorSchema)
    expect(endpoint?.responses[409]).toBe(StateConflictErrorSchema)
  })

  it('结案响应沿用 ClueRecordSchema（含完整结案字段，closed 状态）', () => {
    const parsed = ClueRecordSchema.safeParse({
      id: ID.clue,
      clueNo: 'XS-2026-0001',
      title: '线索',
      source: 'patrol',
      sourceDetail: null,
      illegalType: null,
      description: '描述',
      region: null,
      status: 'closed',
      assigneeId: null,
      workspaceId: null,
      caseId: null,
      receivedAt: '2026-03-01T02:00:00.000Z',
      updatedAt: '2026-03-02T02:00:00.000Z',
      revision: 2,
      closeReason: { kind: 'other', note: '经核无违法行为' },
      closeDisposition: { kind: 'transferred', detail: '移交属地街道' },
      closedAt: '2026-03-02T02:00:00.000Z',
      closedBy: ID.supervisor,
    })
    expect(parsed.success).toBe(true)
  })
})
