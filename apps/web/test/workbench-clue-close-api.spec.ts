// 线索结案演示端点（#211 / WB-ACTION-07、WB-CONTRACT-02、WB-WS-05）：
// 直接经 createWorkbenchDemoFetch 走 HTTP 边界：仅主管、状态 unassigned/assigned/verifying、
// 理由/去向联动严格校验、revision 乐观并发、写入结案字段与状态终态；
// 结案后不可再受理/分派/退回/转派/督办/重复结案；工作区只读且保留结案时承办人只读访问；
// 被转派走的原承办人仍为 404；无案件结案端点。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CaseDetailSchema,
  ClueDetailSchema,
  ClueRecordSchema,
  StateConflictErrorSchema,
  ValidationErrorSchema,
  WorkspaceDetailSchema,
  WORKBENCH_ERROR_CODES,
  type CloseClueRequest,
  type WorkspaceDetail,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { readRecordsStore } from '../src/workbench/records-store.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'

class MemoryStorage implements Storage {
  private map = new Map<string, string>()
  get length(): number {
    return this.map.size
  }
  clear(): void {
    this.map.clear()
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) ?? null) : null
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null
  }
  removeItem(key: string): void {
    this.map.delete(key)
  }
  setItem(key: string, value: string): void {
    this.map.set(key, String(value))
  }
}

const TOKEN = 'clue-close-api-token'
const NOW = '2026-12-01T00:00:00.000Z'

afterEach(() => {
  forgetAccessToken()
  vi.restoreAllMocks()
})

function makeFetch(actorId?: string, sharedLocal?: MemoryStorage) {
  rememberAccessToken(TOKEN)
  const local = sharedLocal ?? new MemoryStorage()
  const session = new MemoryStorage()
  if (actorId) session.setItem(DEMO_ACTOR_KEY, actorId)
  const realFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(new Request(input, init).url).pathname
    if (path === '/auth/me') {
      return new Response(JSON.stringify({ message: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ message: '不应触达真实 fetch' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  })
  const fetchImpl = createWorkbenchDemoFetch({
    realFetch: realFetch as unknown as typeof fetch,
    localStorage: local,
    sessionStorage: session,
    now: () => NOW,
  })
  return { fetch: fetchImpl, local, session, realFetch }
}

async function request(
  fetchImpl: typeof fetch,
  path: string,
  init: { method?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> } = {},
): Promise<{ res: Response; body: unknown }> {
  const res = await fetchImpl(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(init.body !== undefined || init.rawBody !== undefined
        ? { 'content-type': 'application/json' }
        : {}),
      ...(init.headers ?? {}),
    },
    ...(init.rawBody !== undefined
      ? { body: init.rawBody }
      : init.body !== undefined
        ? { body: JSON.stringify(init.body) }
        : {}),
  })
  const body: unknown = await res.json()
  return { res, body }
}

function storedRecords(local: MemoryStorage) {
  return readRecordsStore({ storage: local, now: NOW }).data
}

function storedClue(local: MemoryStorage, clueId: string) {
  return storedRecords(local).clues.find((clue) => clue.id === clueId)
}

function validBody(
  patch: Partial<CloseClueRequest> = {},
): CloseClueRequest {
  return {
    reason: { kind: 'invalid', note: null },
    disposition: { kind: 'archived', detail: null },
    expectedRevision: 1,
    ...patch,
  }
}

describe('POST /api/workbench/clues/:clueId/close 线索结案', () => {
  it('主管结案未分派线索：写入 closeReason/closeDisposition/closedAt/closedBy，状态 closed、revision 递增、无工作区', async () => {
    const local = new MemoryStorage()
    const { fetch } = makeFetch(undefined, local)
    const res = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/close`, {
      method: 'POST',
      body: {
        reason: { kind: 'other', note: '  经核查无违法事实  ' },
        disposition: { kind: 'transferred', detail: '  移交属地街道处理  ' },
        expectedRevision: 1,
      },
    })
    expect(res.res.status).toBe(200)
    const updated = ClueRecordSchema.parse(res.body)
    expect(updated).toMatchObject({
      id: WORKBENCH_CLUE_IDS.a,
      clueNo: WORKBENCH_RECORD_NUMBERS.clues.a,
      status: 'closed',
      assigneeId: null,
      workspaceId: null,
      caseId: null,
      closeReason: { kind: 'other', note: '经核查无违法事实' },
      closeDisposition: { kind: 'transferred', detail: '移交属地街道处理' },
      closedAt: NOW,
      closedBy: WORKBENCH_ACTOR_IDS.supervisor,
      revision: 2,
      updatedAt: NOW,
    })
    expect(storedClue(local, WORKBENCH_CLUE_IDS.a)).toEqual(updated)

    const detail = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`)
    expect(detail.res.status).toBe(200)
    const detailBody = ClueDetailSchema.parse(detail.body)
    expect(detailBody).toMatchObject({
      status: 'closed',
      accessMode: 'readonly',
      closeReason: updated.closeReason,
      closeDisposition: updated.closeDisposition,
      closedAt: NOW,
      closedBy: WORKBENCH_ACTOR_IDS.supervisor,
    })
  })

  it('主管结案已分派线索：保留承办人只读访问；重复线索并入去向 detail 选填', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const res = await request(supervisorFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/close`, {
      method: 'POST',
      body: {
        reason: { kind: 'duplicate', note: null },
        disposition: { kind: 'merged', detail: null },
        expectedRevision: 2,
      },
    })
    expect(res.res.status).toBe(200)
    const updated = ClueRecordSchema.parse(res.body)
    expect(updated).toMatchObject({
      status: 'closed',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      workspaceId: null,
      closeReason: { kind: 'duplicate', note: null },
      closeDisposition: { kind: 'merged', detail: null },
      closedBy: WORKBENCH_ACTOR_IDS.supervisor,
      revision: 3,
    })

    // 结案时承办人保留只读访问（含结案字段），其他办案人员仍为 404
    const own = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(own.res.status).toBe(200)
    expect(ClueDetailSchema.parse(own.body)).toMatchObject({
      status: 'closed',
      accessMode: 'readonly',
      closeReason: { kind: 'duplicate', note: null },
      closeDisposition: { kind: 'merged', detail: null },
    })
    const other = await request(handler2Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(other.res.status).toBe(404)
  })

  it('主管结案核查中线索：保留 workspaceId；工作区/对话只读；原承办人保留只读访问', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const res = await request(supervisorFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/close`, {
      method: 'POST',
      body: {
        reason: { kind: 'invalid', note: null },
        disposition: { kind: 'archived', detail: null },
        expectedRevision: 2,
      },
    })
    expect(res.res.status).toBe(200)
    const updated = ClueRecordSchema.parse(res.body)
    expect(updated).toMatchObject({
      status: 'closed',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      workspaceId: WORKBENCH_WORKSPACE_IDS.c,
      caseId: null,
      closedBy: WORKBENCH_ACTOR_IDS.supervisor,
      revision: 3,
    })

    const clueDetail = await request(handler2Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}`)
    expect(clueDetail.res.status).toBe(200)
    expect(ClueDetailSchema.parse(clueDetail.body)).toMatchObject({
      status: 'closed',
      accessMode: 'readonly',
      workspaceId: WORKBENCH_WORKSPACE_IDS.c,
    })

    const workspace = await request(
      handler2Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`,
    )
    expect(workspace.res.status).toBe(200)
    const workspaceBody = WorkspaceDetailSchema.parse(workspace.body)
    expect(workspaceBody).toMatchObject({
      workspaceId: WORKBENCH_WORKSPACE_IDS.c,
      accessMode: 'readonly',
      record: {
        recordType: 'clue',
        id: WORKBENCH_CLUE_IDS.c,
        status: 'closed',
        assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      },
    })
    expect(workspaceBody.conversations).toHaveLength(3)

    // 结案后对话写入被拒绝且不落盘
    const workspaceBefore = readWorkspaceData(WORKBENCH_WORKSPACE_IDS.c, {
      storage: local,
      now: NOW,
    }).data!
    const messagesBefore = workspaceBefore.messages.length
    const send = await request(
      handler2Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}/bots/clue-verification/messages`,
      {
        method: 'POST',
        body: { content: '结案后不应发送' },
      },
    )
    expect(send.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(send.body).code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
    expect(
      readWorkspaceData(WORKBENCH_WORKSPACE_IDS.c, { storage: local, now: NOW }).data!.messages,
    ).toHaveLength(messagesBefore)
  })

  it('结案后不可再受理/分派/退回/转派/督办/重复结案（均 409 STATE_CONFLICT 且不覆盖）', async () => {
    const local = new MemoryStorage()
    const { fetch } = makeFetch(undefined, local)
    const closeC = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/close`, {
      method: 'POST',
      body: validBody({
        reason: { kind: 'invalid', note: null },
        disposition: { kind: 'none', detail: null },
        expectedRevision: 2,
      }),
    })
    expect(closeC.res.status).toBe(200)
    const afterClose = storedClue(local, WORKBENCH_CLUE_IDS.c)!

    const attempts: Array<{ path: string; body: unknown }> = [
      {
        path: `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/accept`,
        body: { expectedRevision: 3 },
      },
      {
        path: `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/assign`,
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 3 },
      },
      {
        path: `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/return-to-unassigned`,
        body: { expectedRevision: 3 },
      },
      {
        path: `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/reassign`,
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 3 },
      },
      {
        path: `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/supervisions`,
        body: { requirement: '结案后督办', expectedRevision: 3 },
      },
      {
        path: `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/close`,
        body: validBody({
          reason: { kind: 'duplicate', note: null },
          disposition: { kind: 'archived', detail: null },
          expectedRevision: 3,
        }),
      },
    ]
    for (const attempt of attempts) {
      const res = await request(fetch, attempt.path, { method: 'POST', body: attempt.body })
      expect(res.res.status, attempt.path).toBe(409)
      const conflict = StateConflictErrorSchema.parse(res.body)
      expect(conflict.code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
      expect(conflict.revision).toBe(afterClose.revision)
      expect(conflict.status).toBe('closed')
    }
    expect(storedClue(local, WORKBENCH_CLUE_IDS.c)).toEqual(afterClose)

    // 未分派 / 已分派结案后同样不可再分派/退回/受理
    const closeA = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/close`, {
      method: 'POST',
      body: validBody(),
    })
    expect(closeA.res.status).toBe(200)
    const assignA = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`, {
      method: 'POST',
      body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 2 },
    })
    expect(assignA.res.status).toBe(409)

    const closeB = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/close`, {
      method: 'POST',
      body: validBody({ expectedRevision: 2 }),
    })
    expect(closeB.res.status).toBe(200)
    const returnB = await request(
      fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/return-to-unassigned`,
      { method: 'POST', body: { expectedRevision: 3 } },
    )
    expect(returnB.res.status).toBe(409)
  })

  it('已结案/已转案线索不可结案；过期 revision 409 且不覆盖；非法 expectedRevision 400', async () => {
    const local = new MemoryStorage()
    const { fetch } = makeFetch(undefined, local)
    await request(fetch, '/api/workbench/actor')
    for (const clueId of [WORKBENCH_CLUE_IDS.f1, WORKBENCH_CLUE_IDS.f2, WORKBENCH_CLUE_IDS.e]) {
      const builtIn = storedClue(local, clueId)!
      const res = await request(fetch, `/api/workbench/clues/${clueId}/close`, {
        method: 'POST',
        body: validBody({ expectedRevision: builtIn.revision }),
      })
      expect(res.res.status, clueId).toBe(409)
      expect(StateConflictErrorSchema.parse(res.body).code).toBe(
        WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      )
      expect(storedClue(local, clueId)).toEqual(builtIn)
    }

    const before = storedClue(local, WORKBENCH_CLUE_IDS.a)!
    const stale = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/close`, {
      method: 'POST',
      body: validBody({ expectedRevision: 99 }),
    })
    expect(stale.res.status).toBe(409)
    const staleBody = StateConflictErrorSchema.parse(stale.body)
    expect(staleBody).toMatchObject({
      code: WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      revision: before.revision,
      status: 'unassigned',
    })
    expect(storedClue(local, WORKBENCH_CLUE_IDS.a)).toEqual(before)

    const zero = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/close`, {
      method: 'POST',
      body: validBody({ expectedRevision: 0 }),
    })
    expect(zero.res.status).toBe(400)
    expect(ValidationErrorSchema.safeParse(zero.body).success).toBe(true)
  })

  it('仅主管：办案人员访问未分派/他人线索 404；本人承办线索 403；均不修改记录', async () => {
    const local = new MemoryStorage()
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)

    // 未分派 A 对办案人员不可见 → 404
    const unassigned = await request(
      handler1Fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/close`,
      { method: 'POST', body: validBody() },
    )
    expect(unassigned.res.status).toBe(404)
    expect(storedClue(local, WORKBENCH_CLUE_IDS.a)?.status).toBe('unassigned')

    // 他人承办 C 对 handler1 不可见 → 404
    const notOwn = await request(
      handler1Fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/close`,
      { method: 'POST', body: validBody({ expectedRevision: 2 }) },
    )
    expect(notOwn.res.status).toBe(404)

    // 本人承办 B 可见但非主管 → 403 FORBIDDEN
    const own = await request(
      handler1Fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/close`,
      { method: 'POST', body: validBody({ expectedRevision: 2 }) },
    )
    expect(own.res.status).toBe(403)
    expect((own.body as { code?: string }).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)?.status).toBe('assigned')

    // 本人承办核查中 C 可见但非主管 → 403
    const ownVerifying = await request(
      handler2Fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/close`,
      { method: 'POST', body: validBody({ expectedRevision: 2 }) },
    )
    expect(ownVerifying.res.status).toBe(403)
    expect(storedClue(local, WORKBENCH_CLUE_IDS.c)?.status).toBe('verifying')
  })

  it('理由/去向联动与字段校验失败返回 400 ValidationErrorSchema（含 issues）且不写记录', async () => {
    const local = new MemoryStorage()
    const { fetch } = makeFetch(undefined, local)
    await request(fetch, '/api/workbench/actor')
    const before = storedClue(local, WORKBENCH_CLUE_IDS.a)!
    const cases: Array<{ name: string; body: unknown; path?: string }> = [
      {
        name: 'other 缺补充说明',
        body: validBody({ reason: { kind: 'other', note: null } }),
        path: 'reason.note',
      },
      {
        name: 'other 空白补充说明',
        body: validBody({ reason: { kind: 'other', note: '   ' } }),
        path: 'reason.note',
      },
      {
        name: 'other 补充说明超 500',
        body: validBody({ reason: { kind: 'other', note: 'x'.repeat(501) } }),
        path: 'reason.note',
      },
      {
        name: 'transferred 缺渠道说明',
        body: validBody({ disposition: { kind: 'transferred', detail: null } }),
        path: 'disposition.detail',
      },
      {
        name: 'transferred 渠道说明超 500',
        body: validBody({ disposition: { kind: 'transferred', detail: 'x'.repeat(501) } }),
        path: 'disposition.detail',
      },
      {
        name: 'missing reason',
        body: { disposition: { kind: 'none', detail: null }, expectedRevision: 1 },
        path: 'reason',
      },
      {
        name: 'missing disposition',
        body: { reason: { kind: 'invalid', note: null }, expectedRevision: 1 },
        path: 'disposition',
      },
      {
        name: 'extra field',
        body: { ...validBody(), actorId: WORKBENCH_ACTOR_IDS.supervisor },
      },
    ]
    for (const item of cases) {
      const res = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/close`, {
        method: 'POST',
        body: item.body,
      })
      expect(res.res.status, item.name).toBe(400)
      const parsed = ValidationErrorSchema.parse(res.body)
      const issues = parsed.issues ?? []
      expect(issues.length, item.name).toBeGreaterThan(0)
      if (item.path) {
        expect(
          issues.some((issue) => issue.path === item.path),
          `${item.name} -> ${item.path}`,
        ).toBe(true)
      }
    }
    const badJson = await request(fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/close`, {
      method: 'POST',
      rawBody: '{bad json',
    })
    expect(badJson.res.status).toBe(400)
    expect(ValidationErrorSchema.safeParse(badJson.body).success).toBe(true)
    expect(storedClue(local, WORKBENCH_CLUE_IDS.a)).toEqual(before)

    const missing = await request(
      fetch,
      '/api/workbench/clues/00000000-0000-4000-8000-0000000000ff/close',
      { method: 'POST', body: validBody() },
    )
    expect(missing.res.status).toBe(404)
    const malformed = await request(fetch, '/api/workbench/clues/not-a-uuid/close', {
      method: 'POST',
      body: validBody(),
    })
    expect(malformed.res.status).toBe(404)
  })

  it('先在核查中工作区转派再结案：被转派走的原承办人访问线索与工作区均为 404，新承办人只读', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)

    const reassigned = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 2 },
      },
    )
    expect(reassigned.res.status).toBe(200)
    const closed = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/close`,
      {
        method: 'POST',
        body: validBody({
          reason: { kind: 'other', note: '核查后转交其他渠道' },
          disposition: { kind: 'transferred', detail: '移交属地街道' },
          expectedRevision: 3,
        }),
      },
    )
    expect(closed.res.status).toBe(200)

    const oldClue = await request(handler2Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}`)
    expect(oldClue.res.status).toBe(404)
    const oldWorkspace = await request(
      handler2Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`,
    )
    expect(oldWorkspace.res.status).toBe(404)

    const newClue = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}`)
    expect(newClue.res.status).toBe(200)
    expect(ClueDetailSchema.parse(newClue.body)).toMatchObject({
      status: 'closed',
      accessMode: 'readonly',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
    })
    const newWorkspace = await request(
      handler1Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`,
    )
    expect(newWorkspace.res.status).toBe(200)
    const workspace = WorkspaceDetailSchema.parse(newWorkspace.body)
    expect(workspace.accessMode).toBe('readonly')
    expect(workspace.record.assigneeId).toBe(WORKBENCH_ACTOR_IDS.handler1)
    expect(workspace.record.status).toBe('closed')
  })

  it('种子 F 两条 closed 线索经详情读取保留完整结案字段；F2 工作区为只读；无案件结案端点', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)

    const f1 = await request(supervisorFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.f1}`)
    expect(f1.res.status).toBe(200)
    expect(ClueDetailSchema.parse(f1.body)).toMatchObject({
      status: 'closed',
      workspaceId: null,
      closeReason: { kind: 'duplicate', note: null },
      closeDisposition: { kind: 'merged', detail: expect.any(String) },
      closedBy: WORKBENCH_ACTOR_IDS.supervisor,
    })

    const f2 = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.f2}`)
    expect(f2.res.status).toBe(200)
    const f2Body = ClueDetailSchema.parse(f2.body)
    expect(f2Body).toMatchObject({
      status: 'closed',
      accessMode: 'readonly',
      workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
      closeReason: { kind: 'other', note: expect.any(String) },
      closeDisposition: { kind: 'transferred', detail: expect.any(String) },
      closedBy: WORKBENCH_ACTOR_IDS.supervisor,
    })
    const f2Workspace = await request(
      handler1Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.f2}`,
    )
    expect(f2Workspace.res.status).toBe(200)
    const parsedWorkspace: WorkspaceDetail = WorkspaceDetailSchema.parse(f2Workspace.body)
    expect(parsedWorkspace.accessMode).toBe('readonly')
    expect(parsedWorkspace.record.status).toBe('closed')

    const caseClose = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/close`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(caseClose.res.status).toBe(404)
    const caseDetail = await request(supervisorFetch, `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}`)
    expect(CaseDetailSchema.parse(caseDetail.body).status).toBe('in_progress')
  })
})
