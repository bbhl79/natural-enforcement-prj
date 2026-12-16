// 工作台线索详情 / 承办人目录 / 模拟接收 / 分派 / 退回未分派演示端点（#202）。
// 直接经 createWorkbenchDemoFetch 走 HTTP 边界：校验可见性、404 防探测、revision 递增、
// 409 STATE_CONFLICT 不覆盖、越权与请求校验错误模型、持久化到 records 存储。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AssignableUsersSchema,
  ClueDetailSchema,
  ClueRecordSchema,
  DemoActorSchema,
  WORKBENCH_ERROR_CODES,
  WorkbenchErrorSchema,
  StateConflictErrorSchema,
  ValidationErrorSchema,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { readRecordsStore } from '../src/workbench/records-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_SEED_ACTORS,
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

const TOKEN = 'clue-api-token'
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
  init: { method?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ res: Response; body: unknown }> {
  const res = await fetchImpl(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(init.headers ?? {}),
    },
    ...(init.body !== undefined
      ? { body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body) }
      : {}),
  })
  const body: unknown = await res.json()
  return { res, body }
}

function storedClue(local: MemoryStorage, clueId: string) {
  const read = readRecordsStore({ storage: local, now: NOW })
  return read.data.clues.find((clue) => clue.id === clueId)
}

describe('GET /api/workbench/clues/:clueId 可见性与 accessMode', () => {
  it('主管可见全部线索（含未分派/已转案/已结案），accessMode 按承办人与状态派生', async () => {
    const { fetch: demoFetch } = makeFetch()
    const a = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`)
    expect(a.res.status).toBe(200)
    expect(ClueDetailSchema.parse(a.body)).toMatchObject({
      id: WORKBENCH_CLUE_IDS.a,
      status: 'unassigned',
      accessMode: 'readonly',
    })

    const b = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(ClueDetailSchema.parse(b.body)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      accessMode: 'readonly',
    })

    const c = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}`)
    expect(ClueDetailSchema.parse(c.body)).toMatchObject({
      status: 'verifying',
      accessMode: 'readonly',
    })

    const e = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.e}`)
    expect(ClueDetailSchema.parse(e.body)).toMatchObject({
      status: 'converted',
      accessMode: 'readonly',
    })

    const f2 = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.f2}`)
    expect(ClueDetailSchema.parse(f2.body)).toMatchObject({
      status: 'closed',
      accessMode: 'readonly',
    })
  })

  it('办案人员仅可读本人承办线索；他人/未分派/不存在统一 404 且不泄露标题或状态', async () => {
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1)
    const own = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(own.res.status).toBe(200)
    expect(ClueDetailSchema.parse(own.body)).toMatchObject({
      id: WORKBENCH_CLUE_IDS.b,
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      accessMode: 'editable',
    })
    const ownVerifying = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}`)
    expect(ClueDetailSchema.parse(ownVerifying.body).accessMode).toBe('editable')
    const ownClosed = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.f2}`)
    expect(ClueDetailSchema.parse(ownClosed.body)).toMatchObject({
      status: 'closed',
      accessMode: 'readonly',
    })

    const hiddenPaths = [
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}`,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.e}`,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.f1}`,
      '/api/workbench/clues/00000000-0000-4000-8000-0000000000ff',
      '/api/workbench/clues/not-a-uuid',
    ]
    for (const path of hiddenPaths) {
      const { res, body } = await request(handler1Fetch, path)
      expect(res.status).toBe(404)
      const error = WorkbenchErrorSchema.parse(body)
      expect(error.code).toBe(WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN)
      const serialized = JSON.stringify(body)
      expect(serialized).not.toContain('越秀区')
      expect(serialized).not.toContain('核查中')
      expect(serialized).not.toContain('已结案')
      expect(body).not.toHaveProperty('title')
      expect(body).not.toHaveProperty('status')
    }
  })

  it('已转案线索溯源即使当前承办人也是只读；分派后新承办人立即获得访问权', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const converted = await request(handler2Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.e}`)
    expect(converted.res.status).toBe(200)
    expect(ClueDetailSchema.parse(converted.body).accessMode).toBe('readonly')

    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const assigned = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1 },
      },
    )
    expect(assigned.res.status).toBe(200)
    const fresh = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`)
    expect(fresh.res.status).toBe(200)
    expect(ClueDetailSchema.parse(fresh.body)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      accessMode: 'editable',
    })
    const handler2Fresh = await request(handler2Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`)
    expect(handler2Fresh.res.status).toBe(404)
  })
})

describe('GET /api/workbench/assignable-users 仅主管可读', () => {
  it('主管获得含办案人员与主管自己的用户列表；办案人员调用返回 404', async () => {
    const { fetch: supervisorFetch } = makeFetch()
    const ok = await request(supervisorFetch, '/api/workbench/assignable-users')
    expect(ok.res.status).toBe(200)
    const users = AssignableUsersSchema.parse(ok.body)
    expect(users.map((actor) => DemoActorSchema.parse(actor))).toHaveLength(3)
    expect(users).toEqual(expect.arrayContaining([WORKBENCH_SEED_ACTORS.supervisor, WORKBENCH_SEED_ACTORS.handler1, WORKBENCH_SEED_ACTORS.handler2]))

    for (const actorId of [WORKBENCH_ACTOR_IDS.handler1, WORKBENCH_ACTOR_IDS.handler2]) {
      const { fetch: handlerFetch } = makeFetch(actorId)
      const hidden = await request(handlerFetch, '/api/workbench/assignable-users')
      expect(hidden.res.status).toBe(404)
      const error = WorkbenchErrorSchema.parse(hidden.body)
      expect(error.code).toBe(WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN)
    }
  })
})

describe('POST /api/workbench/clues 模拟接收', () => {
  it('主管创建 unassigned 线索：revision=1、无 illegalType、clueNo 递增、写入 records 存储', async () => {
    const { fetch: demoFetch, local } = makeFetch()
    const { res, body } = await request(demoFetch, '/api/workbench/clues', {
      method: 'POST',
      body: {
        title: '  新接收的违法建设线索  ',
        source: 'patrol',
        description: '  巡查发现新增违建  ',
        region: ' 天河区 ',
        sourceDetail: ' 巡查记录 2026-12 ',
      },
    })
    expect(res.status).toBe(201)
    const created = ClueRecordSchema.parse(body)
    expect(created).toMatchObject({
      title: '新接收的违法建设线索',
      source: 'patrol',
      description: '巡查发现新增违建',
      region: '天河区',
      sourceDetail: '巡查记录 2026-12',
      illegalType: null,
      status: 'unassigned',
      assigneeId: null,
      workspaceId: null,
      caseId: null,
      revision: 1,
      receivedAt: NOW,
      updatedAt: NOW,
      closeReason: null,
      closeDisposition: null,
      closedAt: null,
      closedBy: null,
    })
    expect(created.clueNo).toBe('XS-2026-0008')
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/i)

    const stored = storedClue(local, created.id)
    expect(stored).toEqual(created)

    const detail = await request(demoFetch, `/api/workbench/clues/${created.id}`)
    expect(detail.res.status).toBe(200)
    expect(ClueDetailSchema.parse(detail.body)).toMatchObject({
      id: created.id,
      status: 'unassigned',
      accessMode: 'readonly',
    })

    const list = await request(demoFetch, '/api/workbench/records')
    const items = (list.body as { items: Array<{ id: string; recordNo: string }> }).items
    expect(items.some((item) => item.id === created.id && item.recordNo === 'XS-2026-0008')).toBe(true)

    const second = await request(demoFetch, '/api/workbench/clues', {
      method: 'POST',
      body: { title: '第二条', source: 'other', description: '描述' },
    })
    expect(ClueRecordSchema.parse(second.body).clueNo).toBe('XS-2026-0009')
    expect(ClueRecordSchema.parse(second.body).region).toBeNull()
    expect(ClueRecordSchema.parse(second.body).sourceDetail).toBeNull()
  })

  it('校验失败返回 400 ValidationError（含 issues）且不写入；illegalType/expectedRevision 被 strict 拒绝', async () => {
    const { fetch: demoFetch, local } = makeFetch()
    await request(demoFetch, '/api/workbench/actor')
    const before = readRecordsStore({ storage: local, now: NOW }).data.clues.length
    expect(before).toBe(7)
    const invalidBodies: unknown[] = [
      {},
      { title: '', source: 'patrol', description: '描述' },
      { title: '   ', source: 'patrol', description: '描述' },
      { title: '标题', source: 'patrol', description: '   ' },
      { title: '标题', source: 'bogus', description: '描述' },
      { title: '标题', source: 'patrol', description: '描述', illegalType: '非法采矿' },
      { title: '标题', source: 'patrol', description: '描述', expectedRevision: 1 },
      { title: '标题', source: 'patrol', description: '描述', sourceDetail: 'x'.repeat(101) },
      { title: 'x'.repeat(201), source: 'patrol', description: '描述' },
    ]
    for (const body of invalidBodies) {
      const result = await request(demoFetch, '/api/workbench/clues', { method: 'POST', body })
      expect(result.res.status).toBe(400)
      const error = ValidationErrorSchema.parse(result.body)
      expect(error.statusCode).toBe(400)
      expect(Array.isArray(error.issues)).toBe(true)
      expect((error.issues ?? []).length).toBeGreaterThan(0)
    }
    const badJson = await request(demoFetch, '/api/workbench/clues', {
      method: 'POST',
      body: '{"title":',
    })
    expect(badJson.res.status).toBe(400)
    ValidationErrorSchema.parse(badJson.body)
    expect(readRecordsStore({ storage: local, now: NOW }).data.clues.length).toBe(before)
  })

  it('写操作覆盖 records 时保留同键中其他损坏条目（不被静默丢弃）', async () => {
    const { fetch: demoFetch, local } = makeFetch()
    await request(demoFetch, '/api/workbench/actor')
    const raw = JSON.parse(
      local.getItem('ne:workbench-demo:v1:records') ?? 'null',
    ) as {
      data: { clues: Array<Record<string, unknown>>; cases: Array<Record<string, unknown>> }
    }
    const corruptedClue = { ...raw.data.clues[0], title: '' }
    const corruptedCase = { ...raw.data.cases[0], status: 'bogus' }
    raw.data.clues[0] = corruptedClue
    raw.data.cases[0] = corruptedCase
    local.setItem('ne:workbench-demo:v1:records', JSON.stringify(raw))

    const created = await request(demoFetch, '/api/workbench/clues', {
      method: 'POST',
      body: { title: '损坏共存时新建线索', source: 'patrol', description: '描述' },
    })
    expect(created.res.status).toBe(201)

    const persisted = JSON.parse(
      local.getItem('ne:workbench-demo:v1:records') ?? 'null',
    ) as { data: { clues: Array<Record<string, unknown>>; cases: Array<Record<string, unknown>> } }
    expect(persisted.data.clues[0]).toEqual(corruptedClue)
    expect(persisted.data.cases[0]).toEqual(corruptedCase)
    const reread = readRecordsStore({ storage: local, now: NOW })
    expect(reread.corrupted.map((marker) => marker.kind)).toEqual(['clue', 'case'])
    expect(reread.data.clues.some((clue) => clue.id === ClueRecordSchema.parse(created.body).id)).toBe(
      true,
    )
  })

  it('办案人员调用模拟接收返回 403 FORBIDDEN 且不写入', async () => {
    const { fetch: handlerFetch, local } = makeFetch(WORKBENCH_ACTOR_IDS.handler1)
    await request(handlerFetch, '/api/workbench/actor')
    const before = readRecordsStore({ storage: local, now: NOW }).data.clues.length
    expect(before).toBe(7)
    const { res, body } = await request(handlerFetch, '/api/workbench/clues', {
      method: 'POST',
      body: { title: '越权线索', source: 'patrol', description: '描述' },
    })
    expect(res.status).toBe(403)
    const error = WorkbenchErrorSchema.parse(body)
    expect(error.code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)
    expect(readRecordsStore({ storage: local, now: NOW }).data.clues.length).toBe(before)
  })
})

describe('POST /api/workbench/clues/:clueId/assign 分派', () => {
  it('主管将未分派线索分派给办案人员或自己：unassigned → assigned，revision 递增并反映到详情与列表', async () => {
    const { fetch: demoFetch, local } = makeFetch()
    const { res, body } = await request(
      demoFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1 },
      },
    )
    expect(res.status).toBe(200)
    const updated = ClueRecordSchema.parse(body)
    expect(updated).toMatchObject({
      id: WORKBENCH_CLUE_IDS.a,
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 2,
      updatedAt: NOW,
      workspaceId: null,
      caseId: null,
    })
    expect(storedClue(local, WORKBENCH_CLUE_IDS.a)).toEqual(updated)

    const detail = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}`)
    expect(ClueDetailSchema.parse(detail.body)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 2,
    })

    const list = await request(demoFetch, `/api/workbench/records?view=all`)
    const rows = (list.body as { items: Array<Record<string, unknown>> }).items
    const row = rows.find((item) => item['id'] === WORKBENCH_CLUE_IDS.a)
    expect(row).toMatchObject({
      status: 'assigned',
      assignee: { id: WORKBENCH_ACTOR_IDS.handler1, displayName: '周敏' },
    })

    // 也可以分派给主管自己
    const self = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/return-to-unassigned`, {
      method: 'POST',
      body: { expectedRevision: 2 },
    })
    expect(self.res.status).toBe(200)
    const selfAssign = await request(
      demoFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/assign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.supervisor, expectedRevision: 3 },
      },
    )
    expect(selfAssign.res.status).toBe(200)
    expect(ClueRecordSchema.parse(selfAssign.body)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.supervisor,
      revision: 4,
    })
  })

  it('过期 revision 或状态已变更返回 409 STATE_CONFLICT（带当前 revision/status）且不覆盖最新状态', async () => {
    const { fetch: demoFetch, local } = makeFetch()
    const first = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`, {
      method: 'POST',
      body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1 },
    })
    expect(first.res.status).toBe(200)

    const stale = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`, {
      method: 'POST',
      body: { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 1 },
    })
    expect(stale.res.status).toBe(409)
    const conflict = StateConflictErrorSchema.parse(stale.body)
    expect(conflict.code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
    expect(conflict.revision).toBe(2)
    expect(conflict.status).toBe('assigned')
    expect(storedClue(local, WORKBENCH_CLUE_IDS.a)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 2,
    })

    const targets: Array<{ id: string; revision: number; status: string }> = [
      { id: WORKBENCH_CLUE_IDS.b, revision: 2, status: 'assigned' },
      { id: WORKBENCH_CLUE_IDS.c, revision: 2, status: 'verifying' },
      { id: WORKBENCH_CLUE_IDS.e, revision: 4, status: 'converted' },
      { id: WORKBENCH_CLUE_IDS.f1, revision: 3, status: 'closed' },
    ]
    for (const target of targets) {
      const result = await request(demoFetch, `/api/workbench/clues/${target.id}/assign`, {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: target.revision },
      })
      expect(result.res.status).toBe(409)
      const error = StateConflictErrorSchema.parse(result.body)
      expect(error.revision).toBe(target.revision)
      expect(error.status).toBe(target.status)
      expect(storedClue(local, target.id)).toMatchObject({
        revision: target.revision,
        status: target.status,
      })
    }
  })

  it('办案人员越权：可见但非主管 403，未分派/他人/不存在 404；请求体校验 400；无效承办人 400', async () => {
    const { fetch: handlerFetch, local } = makeFetch(WORKBENCH_ACTOR_IDS.handler1)
    const visibleForbidden = await request(
      handlerFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/assign`,
      { method: 'POST', body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 2 } },
    )
    expect(visibleForbidden.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(visibleForbidden.body).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)

    for (const [path, body] of [
      [`/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`, { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1 }],
      [`/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/assign`, { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 2 }],
      ['/api/workbench/clues/00000000-0000-4000-8000-0000000000ff/assign', { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1 }],
    ] as const) {
      const result = await request(handlerFetch, path, { method: 'POST', body })
      expect(result.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(result.body).code).toBe(WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN)
    }

    const { fetch: demoFetch } = makeFetch()
    for (const body of [
      { expectedRevision: 1 },
      { assigneeId: WORKBENCH_ACTOR_IDS.handler1 },
      { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 0 },
      { assigneeId: 'not-uuid', expectedRevision: 1 },
      { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1, extra: true },
    ]) {
      const result = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`, {
        method: 'POST',
        body,
      })
      expect(result.res.status).toBe(400)
      ValidationErrorSchema.parse(result.body)
    }

    const unknownAssignee = await request(
      demoFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`,
      {
        method: 'POST',
        body: {
          assigneeId: 'a0000000-0000-4000-8000-000000000099',
          expectedRevision: 1,
        },
      },
    )
    expect(unknownAssignee.res.status).toBe(400)
    const issueBody = ValidationErrorSchema.parse(unknownAssignee.body)
    expect(issueBody.issues?.some((issue) => issue.path.includes('assigneeId'))).toBe(true)
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)).toMatchObject({ status: 'assigned', revision: 2 })
  })
})

describe('POST /api/workbench/clues/:clueId/return-to-unassigned 退回未分派', () => {
  it('主管将 assigned 未受理线索退回 unassigned：清空承办人、revision 递增、原承办人失去访问权', async () => {
    const local = new MemoryStorage()
    const { fetch: demoFetch } = makeFetch(undefined, local)
    const { res, body } = await request(
      demoFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/return-to-unassigned`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(res.status).toBe(200)
    const returned = ClueRecordSchema.parse(body)
    expect(returned).toMatchObject({
      id: WORKBENCH_CLUE_IDS.b,
      status: 'unassigned',
      assigneeId: null,
      revision: 3,
      updatedAt: NOW,
    })
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)).toEqual(returned)

    const supervisorDetail = await request(demoFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(ClueDetailSchema.parse(supervisorDetail.body)).toMatchObject({
      status: 'unassigned',
      assigneeId: null,
      accessMode: 'readonly',
    })

    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const lost = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(lost.res.status).toBe(404)
    expect(WorkbenchErrorSchema.parse(lost.body).code).toBe(WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN)
    const handlerList = await request(handler1Fetch, '/api/workbench/records?view=all')
    const visibleIds = (handlerList.body as { items: Array<{ id: string }> }).items.map((item) => item.id)
    expect(visibleIds).not.toContain(WORKBENCH_CLUE_IDS.b)

    // 主管仍可在列表看到未分派线索
    const supervisorList = await request(demoFetch, '/api/workbench/records?quick=unassigned')
    const rows = (supervisorList.body as { items: Array<{ recordNo: string }> }).items
    expect(rows.some((row) => row.recordNo === WORKBENCH_RECORD_NUMBERS.clues.b)).toBe(true)
  })

  it('verifying/closed/converted/unassigned 不可退回；过期 revision 409；均不覆盖最新状态', async () => {
    const { fetch: demoFetch, local } = makeFetch()
    const conflictCases: Array<{ id: string; revision: number; status: string }> = [
      { id: WORKBENCH_CLUE_IDS.a, revision: 1, status: 'unassigned' },
      { id: WORKBENCH_CLUE_IDS.c, revision: 2, status: 'verifying' },
      { id: WORKBENCH_CLUE_IDS.e, revision: 4, status: 'converted' },
      { id: WORKBENCH_CLUE_IDS.f1, revision: 3, status: 'closed' },
      { id: WORKBENCH_CLUE_IDS.f2, revision: 5, status: 'closed' },
    ]
    for (const target of conflictCases) {
      const result = await request(
        demoFetch,
        `/api/workbench/clues/${target.id}/return-to-unassigned`,
        { method: 'POST', body: { expectedRevision: target.revision } },
      )
      expect(result.res.status).toBe(409)
      const error = StateConflictErrorSchema.parse(result.body)
      expect(error.code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
      expect(error.revision).toBe(target.revision)
      expect(error.status).toBe(target.status)
      expect(storedClue(local, target.id)).toMatchObject({
        revision: target.revision,
        status: target.status,
      })
    }

    const stale = await request(
      demoFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/return-to-unassigned`,
      { method: 'POST', body: { expectedRevision: 1 } },
    )
    expect(stale.res.status).toBe(409)
    const staleError = StateConflictErrorSchema.parse(stale.body)
    expect(staleError.revision).toBe(2)
    expect(staleError.status).toBe('assigned')
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 2,
    })
  })

  it('办案人员越权 403/404；请求体校验 400；均不改变状态', async () => {
    const { fetch: handlerFetch, local } = makeFetch(WORKBENCH_ACTOR_IDS.handler1)
    const forbidden = await request(
      handlerFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/return-to-unassigned`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(forbidden.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(forbidden.body).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)

    for (const path of [
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/return-to-unassigned`,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/return-to-unassigned`,
      '/api/workbench/clues/nope/return-to-unassigned',
    ]) {
      const result = await request(handlerFetch, path, {
        method: 'POST',
        body: { expectedRevision: 2 },
      })
      expect(result.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(result.body).code).toBe(WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN)
    }

    const { fetch: demoFetch } = makeFetch()
    for (const body of [{}, { expectedRevision: 0 }, { expectedRevision: 2, assigneeId: WORKBENCH_ACTOR_IDS.handler1 }, { expectedRevision: 2, extra: 1 }]) {
      const result = await request(
        demoFetch,
        `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/return-to-unassigned`,
        { method: 'POST', body },
      )
      expect(result.res.status).toBe(400)
      ValidationErrorSchema.parse(result.body)
    }
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 2,
    })
  })
})
