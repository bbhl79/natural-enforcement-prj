// 转派与督办演示端点（#210 / WB-ACTION-05、06）：
// 直接经 createWorkbenchDemoFetch 走 HTTP 边界：权限/可见性、状态边界、revision 乐观并发、
// 转派交接与失权、案件转派走案件端点、督办追加/历史/不改主状态。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CaseDetailSchema,
  CaseRecordSchema,
  ClueDetailSchema,
  ClueRecordSchema,
  SupervisionListSchema,
  SupervisionRecordSchema,
  WORKBENCH_ERROR_CODES,
  WorkbenchErrorSchema,
  StateConflictErrorSchema,
  ValidationErrorSchema,
  WorkspaceDetailSchema,
  type ConversationMessagePage,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { readRecordsStore, writeRecordsStore } from '../src/workbench/records-store.js'
import {
  readConversationDraft,
  writeConversationDraft,
} from '../src/workbench/conversation-drafts.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_SUPERVISION_IDS,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedRecords,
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

const TOKEN = 'reassign-supervision-api-token'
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

function storedRecords(local: MemoryStorage) {
  return readRecordsStore({ storage: local, now: NOW }).data
}

function storedClue(local: MemoryStorage, clueId: string) {
  return storedRecords(local).clues.find((clue) => clue.id === clueId)
}

function storedCase(local: MemoryStorage, caseId: string) {
  return storedRecords(local).cases.find((item) => item.id === caseId)
}

describe('POST /api/workbench/clues/:clueId/reassign 转派线索', () => {
  it('主管转派已分派线索：更换承办人、不改主状态、revision 递增；原承办人立即失权，新承办人与主管可见', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)

    const reassigned = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 2 },
      },
    )
    expect(reassigned.res.status).toBe(200)
    const updated = ClueRecordSchema.parse(reassigned.body)
    expect(updated).toMatchObject({
      id: WORKBENCH_CLUE_IDS.b,
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      revision: 3,
      updatedAt: NOW,
      workspaceId: null,
      caseId: null,
      clueNo: 'XS-2026-0002',
    })
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)).toEqual(updated)

    // 主管仍可见
    const supervisorDetail = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`,
    )
    expect(supervisorDetail.res.status).toBe(200)
    expect(ClueDetailSchema.parse(supervisorDetail.body)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      revision: 3,
      accessMode: 'readonly',
    })

    // 原承办人立即失去访问权：详情 404、列表不可见
    const oldDetail = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(oldDetail.res.status).toBe(404)
    expect(WorkbenchErrorSchema.parse(oldDetail.body).code).toBe(
      WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
    )
    expect(JSON.stringify(oldDetail.body)).not.toContain('噪声')
    const oldList = await request(handler1Fetch, '/api/workbench/records?view=all')
    const oldIds = (oldList.body as { items: Array<{ id: string }> }).items.map((item) => item.id)
    expect(oldIds).not.toContain(WORKBENCH_CLUE_IDS.b)

    // 新承办人立即获得访问权，可编辑
    const newDetail = await request(handler2Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(newDetail.res.status).toBe(200)
    expect(ClueDetailSchema.parse(newDetail.body)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      accessMode: 'editable',
    })
    const newList = await request(handler2Fetch, '/api/workbench/records?view=all')
    expect(
      (newList.body as { items: Array<{ id: string; assignee: { id: string } }> }).items.find(
        (item) => item.id === WORKBENCH_CLUE_IDS.b,
      )?.assignee.id,
    ).toBe(WORKBENCH_ACTOR_IDS.handler2)

    // 列表投影同步新承办人
    const supervisorList = await request(supervisorFetch, '/api/workbench/records?view=all')
    const row = (
      supervisorList.body as {
        items: Array<{ id: string; assignee: { id: string; displayName: string } | null }>
      }
    ).items.find((item) => item.id === WORKBENCH_CLUE_IDS.b)
    expect(row?.assignee).toEqual({ id: WORKBENCH_ACTOR_IDS.handler2, displayName: '吴磊' })
  })

  it('转派核查中线索：已保存对话/成果/历史版本/督办记录随工作区交接；未保存草稿不交接；原承办人 404 不因后来结案恢复', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)

    // 转派前：周敏可访问工作区；写入一份仅属于周敏的未保存对话草稿
    const before = await request(handler1Fetch, `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`)
    expect(before.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(before.body).accessMode).toBe('editable')
    writeConversationDraft(
      WORKBENCH_ACTOR_IDS.handler1,
      {
        workspaceId: WORKBENCH_WORKSPACE_IDS.d,
        botId: 'clue-verification',
        content: '原承办人未发送草稿',
        updatedAt: NOW,
      },
      local,
    )

    const reassigned = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 3 },
      },
    )
    expect(reassigned.res.status).toBe(200)
    expect(ClueRecordSchema.parse(reassigned.body)).toMatchObject({
      id: WORKBENCH_CLUE_IDS.d,
      status: 'verifying',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      revision: 4,
      workspaceId: WORKBENCH_WORKSPACE_IDS.d,
    })

    // 原承办人：线索、工作区、对话、成果、督办记录全部 404
    for (const path of [
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}`,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}/bots/clue-verification/messages`,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}/deliverables`,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`,
    ]) {
      const denied = await request(handler1Fetch, path)
      expect(denied.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(denied.body).code).toBe(
        WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      )
    }

    // 新承办人：工作区可编辑，历史对话、成果、历史版本与督办记录完整可见
    const workspace = await request(
      handler2Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`,
    )
    expect(workspace.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(workspace.body)).toMatchObject({
      accessMode: 'editable',
      record: {
        recordType: 'clue',
        id: WORKBENCH_CLUE_IDS.d,
        assigneeId: WORKBENCH_ACTOR_IDS.handler2,
        revision: 4,
      },
    })
    const messages = await request(
      handler2Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}/bots/clue-verification/messages?limit=100`,
    )
    expect(messages.res.status).toBe(200)
    expect(((messages.body as ConversationMessagePage).items.length)).toBe(60)
    const deliverables = await request(
      handler2Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}/deliverables`,
    )
    expect(deliverables.res.status).toBe(200)
    const supervisions = await request(
      handler2Fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`,
    )
    expect(supervisions.res.status).toBe(200)
    expect(SupervisionListSchema.parse(supervisions.body).map((item) => item.id)).toEqual([
      WORKBENCH_SUPERVISION_IDS.d1,
      WORKBENCH_SUPERVISION_IDS.d2,
    ])

    // 未保存草稿不交接：原承办人键仍在，新承办人无任何草稿
    expect(
      readConversationDraft(
        WORKBENCH_ACTOR_IDS.handler1,
        WORKBENCH_WORKSPACE_IDS.d,
        'clue-verification',
        local,
      ),
    ).toMatchObject({ content: '原承办人未发送草稿' })
    expect(
      readConversationDraft(
        WORKBENCH_ACTOR_IDS.handler2,
        WORKBENCH_WORKSPACE_IDS.d,
        'clue-verification',
        local,
      ),
    ).toBeNull()

    // 主管仍可见全部记录，不因他人转派变无权限
    const supervisorView = await request(
      supervisorFetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`,
    )
    expect(supervisorView.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(supervisorView.body).accessMode).toBe('readonly')

    // 后来结案：原承办人仍 404（不是只读），新承办人只读但仍可见
    const records = storedRecords(local)
    writeRecordsStore(
      {
        ...records,
        clues: records.clues.map((clue) =>
          clue.id === WORKBENCH_CLUE_IDS.d
            ? {
                ...clue,
                status: 'closed',
                revision: clue.revision + 1,
                updatedAt: NOW,
                closeReason: { kind: 'invalid', note: null },
                closeDisposition: { kind: 'none', detail: null },
                closedAt: NOW,
                closedBy: WORKBENCH_ACTOR_IDS.supervisor,
              }
            : clue,
        ),
      },
      { storage: local, now: NOW },
    )
    const oldAfterClose = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}`)
    expect(oldAfterClose.res.status).toBe(404)
    const oldWorkspaceAfterClose = await request(
      handler1Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`,
    )
    expect(oldWorkspaceAfterClose.res.status).toBe(404)
    const newAfterClose = await request(handler2Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}`)
    expect(newAfterClose.res.status).toBe(200)
    expect(ClueDetailSchema.parse(newAfterClose.body)).toMatchObject({
      status: 'closed',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      accessMode: 'readonly',
    })
  })

  it('过期 revision 或状态不允许返回 409 STATE_CONFLICT 且不覆盖；请求校验 400；越权 403/404', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)

    // 非法状态：unassigned / converted / closed
    const conflicts: Array<{ id: string; revision: number; status: string }> = [
      { id: WORKBENCH_CLUE_IDS.a, revision: 1, status: 'unassigned' },
      { id: WORKBENCH_CLUE_IDS.e, revision: 4, status: 'converted' },
      { id: WORKBENCH_CLUE_IDS.f1, revision: 3, status: 'closed' },
      { id: WORKBENCH_CLUE_IDS.f2, revision: 5, status: 'closed' },
    ]
    for (const target of conflicts) {
      const result = await request(
        supervisorFetch,
        `/api/workbench/clues/${target.id}/reassign`,
        {
          method: 'POST',
          body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: target.revision },
        },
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

    // 过期 revision（B 当前 revision=2）
    const stale = await request(supervisorFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`, {
      method: 'POST',
      body: { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 1 },
    })
    expect(stale.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(stale.body)).toMatchObject({
      revision: 2,
      status: 'assigned',
    })
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)).toMatchObject({
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 2,
    })

    // 非主管：可见（本人承办）403，不可见（未分派/他人/不存在）404
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const forbidden = await request(
      handler1Fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 2 },
      },
    )
    expect(forbidden.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(forbidden.body).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)
    for (const [path, body] of [
      [`/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/reassign`, { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1 }],
      [`/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/reassign`, { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 2 }],
      ['/api/workbench/clues/00000000-0000-4000-8000-0000000000ff/reassign', { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1 }],
    ] as const) {
      const result = await request(handler1Fetch, path, { method: 'POST', body })
      expect(result.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(result.body).code).toBe(
        WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      )
    }

    // 请求校验 400（strict，不含 identity 字段）
    for (const body of [
      {},
      { assigneeId: WORKBENCH_ACTOR_IDS.handler2 },
      { expectedRevision: 2 },
      { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 0 },
      { assigneeId: 'not-uuid', expectedRevision: 2 },
      { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 2, actorId: WORKBENCH_ACTOR_IDS.supervisor },
      { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 2, extra: true },
    ]) {
      const result = await request(
        supervisorFetch,
        `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`,
        { method: 'POST', body },
      )
      expect(result.res.status).toBe(400)
      ValidationErrorSchema.parse(result.body)
    }
    const unknownAssignee = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: 'a0000000-0000-4000-8000-000000000099', expectedRevision: 2 },
      },
    )
    expect(unknownAssignee.res.status).toBe(400)
    expect(
      ValidationErrorSchema.parse(unknownAssignee.body).issues?.some((issue) =>
        issue.path.includes('assigneeId'),
      ),
    ).toBe(true)
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 2,
    })
  })

  it('主管可转派给自己（兼任承办人）：状态不变、可编辑、原承办人失权', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const result = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.supervisor, expectedRevision: 2 },
      },
    )
    expect(result.res.status).toBe(200)
    expect(ClueRecordSchema.parse(result.body)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.supervisor,
      revision: 3,
    })
    const detail = await request(supervisorFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(ClueDetailSchema.parse(detail.body)).toMatchObject({
      assigneeId: WORKBENCH_ACTOR_IDS.supervisor,
      accessMode: 'editable',
    })
    expect((await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)).res.status).toBe(404)
  })
})

describe('POST /api/workbench/cases/:caseId/reassign 转派案件', () => {
  it('主管转派办理中案件走案件端点：不改主状态、revision 递增；工作区/对话/成果/督办交接，原承办人 404', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)

    const result = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 2 },
      },
    )
    expect(result.res.status).toBe(200)
    const updated = CaseRecordSchema.parse(result.body)
    expect(updated).toMatchObject({
      id: WORKBENCH_CASE_IDS.e,
      caseNo: 'AJ-2026-0001',
      status: 'in_progress',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 3,
      updatedAt: NOW,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
    })
    expect(storedCase(local, WORKBENCH_CASE_IDS.e)).toEqual(updated)

    // 原承办人（吴磊）立即失权：案件、工作区、来源线索溯源与列表均不可见
    for (const path of [
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}`,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.e}`,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.e}/bots/clue-verification/messages`,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.e}/deliverables`,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.e}`,
    ]) {
      const denied = await request(handler2Fetch, path)
      expect(denied.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(denied.body).code).toBe(
        WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      )
    }
    const oldList = await request(handler2Fetch, '/api/workbench/records?view=all')
    const oldRows = (oldList.body as { items: Array<{ id: string }> }).items.map((item) => item.id)
    expect(oldRows).not.toContain(WORKBENCH_CASE_IDS.e)
    expect(oldRows).not.toContain(WORKBENCH_CLUE_IDS.e)

    // 新承办人（周敏）立即获得案件与工作区：可编辑，对话/成果/督办记录完整，来源线索只读溯源
    const caseDetail = await request(handler1Fetch, `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}`)
    expect(caseDetail.res.status).toBe(200)
    expect(CaseDetailSchema.parse(caseDetail.body)).toMatchObject({
      id: WORKBENCH_CASE_IDS.e,
      status: 'in_progress',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 3,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
      accessMode: 'editable',
    })
    const workspace = await request(
      handler1Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.e}`,
    )
    expect(workspace.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(workspace.body)).toMatchObject({
      accessMode: 'editable',
      record: {
        recordType: 'case',
        id: WORKBENCH_CASE_IDS.e,
        assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      },
    })
    expect(
      (await request(handler1Fetch, `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.e}/deliverables`)).res.status,
    ).toBe(200)
    const supervisions = await request(
      handler1Fetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
    )
    expect(supervisions.res.status).toBe(200)
    expect(SupervisionListSchema.parse(supervisions.body).map((item) => item.id)).toEqual([
      WORKBENCH_SUPERVISION_IDS.e1,
    ])
    const sourceTrace = await request(handler1Fetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.e}`)
    expect(sourceTrace.res.status).toBe(200)
    expect(ClueDetailSchema.parse(sourceTrace.body)).toMatchObject({
      status: 'converted',
      accessMode: 'readonly',
    })

    // 主管仍可见全部记录；列表案件行反映新承办人
    const supervisorCase = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}`,
    )
    expect(supervisorCase.res.status).toBe(200)
    expect(CaseDetailSchema.parse(supervisorCase.body).accessMode).toBe('readonly')
    const supervisorList = await request(supervisorFetch, '/api/workbench/records?view=all')
    const row = (
      supervisorList.body as {
        items: Array<{ id: string; assignee: { id: string; displayName: string } | null }>
      }
    ).items.find((item) => item.id === WORKBENCH_CASE_IDS.e)
    expect(row?.assignee).toEqual({ id: WORKBENCH_ACTOR_IDS.handler1, displayName: '周敏' })
  })

  it('案件转派权限/状态/版本冲突：非主管 403/404、非 in_progress 409、过期 revision 409 不覆盖、校验 400', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)

    // 预置一条已结案案件占位，验证 closed 不可转派（先完成种子初始化再写覆盖）
    bootstrapWorkbenchDemoStorage({ storage: local, now: NOW })
    const records = buildWorkbenchSeedRecords()
    const closedCase = {
      ...records.cases[0]!,
      id: 'c0000000-0000-4000-8000-000000000002',
      caseNo: 'AJ-2026-0002',
      status: 'closed' as const,
      revision: 1,
    }
    writeRecordsStore(
      { ...records, cases: [...records.cases, closedCase] },
      { storage: local, now: NOW },
    )
    const closedResult = await request(
      supervisorFetch,
      `/api/workbench/cases/${closedCase.id}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1 },
      },
    )
    expect(closedResult.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(closedResult.body)).toMatchObject({
      revision: 1,
      status: 'closed',
    })
    expect(storedCase(local, closedCase.id)).toMatchObject({ status: 'closed', revision: 1 })

    // 首次转派成功，过期 revision 再转派被 409 拒绝且不覆盖
    const first = await request(supervisorFetch, `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/reassign`, {
      method: 'POST',
      body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 2 },
    })
    expect(first.res.status).toBe(200)
    const stale = await request(supervisorFetch, `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/reassign`, {
      method: 'POST',
      body: { assigneeId: WORKBENCH_ACTOR_IDS.supervisor, expectedRevision: 2 },
    })
    expect(stale.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(stale.body)).toMatchObject({
      revision: 3,
      status: 'in_progress',
    })
    expect(storedCase(local, WORKBENCH_CASE_IDS.e)).toMatchObject({
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 3,
    })

    // 非主管：当前承办人可见但越权 403；不可见 404
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const feasibleForbidden = await request(
      handler1Fetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 3 },
      },
    )
    expect(feasibleForbidden.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(feasibleForbidden.body).code).toBe(
      WORKBENCH_ERROR_CODES.FORBIDDEN,
    )
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const hidden = await request(
      handler2Fetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 3 },
      },
    )
    expect(hidden.res.status).toBe(404)
    const unknown = await request(
      supervisorFetch,
      '/api/workbench/cases/00000000-0000-4000-8000-0000000000ff/reassign',
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 1 },
      },
    )
    expect(unknown.res.status).toBe(404)

    // 请求校验与不可分派用户
    for (const body of [
      {},
      { assigneeId: WORKBENCH_ACTOR_IDS.handler1 },
      { expectedRevision: 3 },
      { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 0 },
      { assigneeId: WORKBENCH_ACTOR_IDS.handler1, expectedRevision: 3, role: 'supervisor' },
    ]) {
      const result = await request(
        supervisorFetch,
        `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/reassign`,
        { method: 'POST', body },
      )
      expect(result.res.status).toBe(400)
      ValidationErrorSchema.parse(result.body)
    }
    const unknownAssignee = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: 'a0000000-0000-4000-8000-000000000099', expectedRevision: 3 },
      },
    )
    expect(unknownAssignee.res.status).toBe(400)
    expect(
      ValidationErrorSchema.parse(unknownAssignee.body).issues?.some((issue) =>
        issue.path.includes('assigneeId'),
      ),
    ).toBe(true)
    expect(storedCase(local, WORKBENCH_CASE_IDS.e)).toMatchObject({
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 3,
    })
  })
})

describe('GET/POST /api/workbench/clues/:clueId/supervisions 线索督办', () => {
  it('主管与当前承办人可只读查看督办历史（按时间正序）；未授权/不存在 404', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)

    const supervisorRead = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`,
    )
    expect(supervisorRead.res.status).toBe(200)
    const history = SupervisionListSchema.parse(supervisorRead.body)
    expect(history.map((item) => item.id)).toEqual([
      WORKBENCH_SUPERVISION_IDS.d1,
      WORKBENCH_SUPERVISION_IDS.d2,
    ])
    expect(history[0]).toMatchObject({
      targetType: 'clue',
      targetId: WORKBENCH_CLUE_IDS.d,
      supervisorId: WORKBENCH_ACTOR_IDS.supervisor,
      supervisorName: '林海涛',
      requirement: '请补充核查该地块历年来地类变更与审批手续，形成核查要点表。',
      createdAt: WORKBENCH_SEED_TIMESTAMPS.dSupervision1At,
    })

    // 当前承办人可只读查看
    const handlerRead = await request(
      handler1Fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`,
    )
    expect(handlerRead.res.status).toBe(200)
    expect(SupervisionListSchema.parse(handlerRead.body)).toEqual(history)

    // 无督办历史返回空列表
    const empty = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
    )
    expect(empty.res.status).toBe(200)
    expect(SupervisionListSchema.parse(empty.body)).toEqual([])

    // 未授权/不存在统一 404 不泄露（吴磊可见自己的 C 与本人承办的 E，其余 404）
    for (const path of [
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/supervisions`,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/supervisions`,
      '/api/workbench/clues/00000000-0000-4000-8000-0000000000ff/supervisions',
      '/api/workbench/clues/not-a-uuid/supervisions',
    ]) {
      const result = await request(handler2Fetch, path)
      expect(result.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(result.body).code).toBe(
        WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      )
    }
  })

  it('主管追加督办要求：去空白 1–500 字、记录时间/主管/姓名、revision 递增不改主状态、更新最近督办时间', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)

    const appended = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '  请补充现场照片与询问笔录  ', expectedRevision: 2 },
      },
    )
    expect(appended.res.status).toBe(201)
    const created = SupervisionRecordSchema.parse(appended.body)
    expect(created).toMatchObject({
      targetType: 'clue',
      targetId: WORKBENCH_CLUE_IDS.b,
      supervisorId: WORKBENCH_ACTOR_IDS.supervisor,
      supervisorName: '林海涛',
      requirement: '请补充现场照片与询问笔录',
      createdAt: NOW,
    })
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/i)

    // 主状态不变、revision 递增
    const stored = storedClue(local, WORKBENCH_CLUE_IDS.b)
    expect(stored).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      revision: 3,
      updatedAt: NOW,
    })
    expect(storedRecords(local).supervisions.some((item) => item.id === created.id)).toBe(true)

    // 历史可见，列表督办列更新为最近督办时间
    const history = await request(
      handler1Fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
    )
    expect(history.res.status).toBe(200)
    expect(SupervisionListSchema.parse(history.body).map((item) => item.id)).toEqual([created.id])
    const list = await request(supervisorFetch, '/api/workbench/records?view=all')
    const row = (
      list.body as { items: Array<{ id: string; latestSupervisionAt: string | null }> }
    ).items.find((item) => item.id === WORKBENCH_CLUE_IDS.b)
    expect(row?.latestSupervisionAt).toBe(NOW)

    // 过期 revision 409 不覆盖
    const stale = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '过期提交', expectedRevision: 2 },
      },
    )
    expect(stale.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(stale.body)).toMatchObject({
      revision: 3,
      status: 'assigned',
    })
    expect(storedRecords(local).supervisions).toHaveLength(4)
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)?.revision).toBe(3)

    // 500 字上限可接受，追加后 revision 继续递增
    const boundary = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
      {
        method: 'POST',
        body: { requirement: 'x'.repeat(500), expectedRevision: 3 },
      },
    )
    expect(boundary.res.status).toBe(201)
    expect(SupervisionRecordSchema.parse(boundary.body).requirement).toHaveLength(500)
    expect(storedClue(local, WORKBENCH_CLUE_IDS.b)).toMatchObject({
      status: 'assigned',
      revision: 4,
    })
    const latestHistory = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
    )
    expect(SupervisionListSchema.parse(latestHistory.body).map((item) => item.id)).toEqual([
      created.id,
      SupervisionRecordSchema.parse(boundary.body).id,
    ])
  })

  it('督办权限与状态边界：非主管 403/404、未分派/已转案/已结案 409、本人承办不可自我督办 403、不存在 404', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)

    // 状态不允许：unassigned / converted / closed
    for (const target of [
      { id: WORKBENCH_CLUE_IDS.a, revision: 1, status: 'unassigned' },
      { id: WORKBENCH_CLUE_IDS.e, revision: 4, status: 'converted' },
      { id: WORKBENCH_CLUE_IDS.f1, revision: 3, status: 'closed' },
      { id: WORKBENCH_CLUE_IDS.f2, revision: 5, status: 'closed' },
    ]) {
      const result = await request(
        supervisorFetch,
        `/api/workbench/clues/${target.id}/supervisions`,
        {
          method: 'POST',
          body: { requirement: '不应写入', expectedRevision: target.revision },
        },
      )
      expect(result.res.status).toBe(409)
      expect(StateConflictErrorSchema.parse(result.body)).toMatchObject({
        revision: target.revision,
        status: target.status,
      })
      expect(storedRecords(local).supervisions).toHaveLength(3)
      expect(storedClue(local, target.id)).toMatchObject({
        revision: target.revision,
        status: target.status,
      })
    }

    // 非主管：本人承办线索可见但越权 403；他人/未分派 404
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const ownForbidden = await request(
      handler1Fetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '办案人员不可督办', expectedRevision: 2 },
      },
    )
    expect(ownForbidden.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(ownForbidden.body).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)
    for (const [path, body] of [
      [`/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/supervisions`, { requirement: '越权', expectedRevision: 1 }],
      [`/api/workbench/clues/${WORKBENCH_CLUE_IDS.c}/supervisions`, { requirement: '越权', expectedRevision: 2 }],
      ['/api/workbench/clues/00000000-0000-4000-8000-0000000000ff/supervisions', { requirement: '越权', expectedRevision: 1 }],
    ] as const) {
      const result = await request(handler1Fetch, path, { method: 'POST', body })
      expect(result.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(result.body).code).toBe(
        WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      )
    }

    // 本人承办不可自我督办：主管先分派/受理给自己（assigned 线索）
    const selfAssign = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.supervisor, expectedRevision: 1 },
      },
    )
    expect(selfAssign.res.status).toBe(200)
    const selfSupervise = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '自我督办', expectedRevision: 2 },
      },
    )
    expect(selfSupervise.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(selfSupervise.body).code).toBe(
      WORKBENCH_ERROR_CODES.FORBIDDEN,
    )
    expect(storedClue(local, WORKBENCH_CLUE_IDS.a)).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.supervisor,
      revision: 2,
    })

    // 请求校验 400：requirement 去空白 1–500 字、expectedRevision、strict 无身份字段
    for (const body of [
      {},
      { requirement: '要求' },
      { expectedRevision: 2 },
      { requirement: '', expectedRevision: 2 },
      { requirement: '   ', expectedRevision: 2 },
      { requirement: 'x'.repeat(501), expectedRevision: 2 },
      { requirement: '要求', expectedRevision: 0 },
      { requirement: '要求', expectedRevision: 2, supervisorId: WORKBENCH_ACTOR_IDS.supervisor },
      { requirement: '要求', expectedRevision: 2, extra: true },
    ]) {
      const result = await request(
        supervisorFetch,
        `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
        { method: 'POST', body },
      )
      expect(result.res.status).toBe(400)
      ValidationErrorSchema.parse(result.body)
    }
    const badJson = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/supervisions`,
      { method: 'POST', body: '{"requirement":' },
    )
    expect(badJson.res.status).toBe(400)
    ValidationErrorSchema.parse(badJson.body)
    expect(storedRecords(local).supervisions).toHaveLength(3)
  })
})

describe('GET/POST /api/workbench/cases/:caseId/supervisions 案件督办', () => {
  it('案件督办历史与追加：同时覆盖案件、权限只读/越权、closed 不可督办、本人承办不可自我督办', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)

    // 主管与当前承办人可读历史；他人 404
    const supervisorHistory = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
    )
    expect(supervisorHistory.res.status).toBe(200)
    expect(SupervisionListSchema.parse(supervisorHistory.body).map((item) => item.id)).toEqual([
      WORKBENCH_SUPERVISION_IDS.e1,
    ])
    const handlerHistory = await request(
      handler2Fetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
    )
    expect(handlerHistory.res.status).toBe(200)
    expect(SupervisionListSchema.parse(handlerHistory.body)).toEqual(
      SupervisionListSchema.parse(supervisorHistory.body),
    )
    const hiddenHistory = await request(
      handler1Fetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
    )
    expect(hiddenHistory.res.status).toBe(404)
    for (const path of [
      '/api/workbench/cases/00000000-0000-4000-8000-0000000000ff/supervisions',
      '/api/workbench/cases/not-a-uuid/supervisions',
    ]) {
      expect((await request(supervisorFetch, path)).res.status).toBe(404)
    }

    // 主管追加案件督办：记录 targetType=case，不改 in_progress，revision 递增，列表督办时间更新
    const appended = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '  请完善立案呈批表草稿  ', expectedRevision: 2 },
      },
    )
    expect(appended.res.status).toBe(201)
    const created = SupervisionRecordSchema.parse(appended.body)
    expect(created).toMatchObject({
      targetType: 'case',
      targetId: WORKBENCH_CASE_IDS.e,
      supervisorId: WORKBENCH_ACTOR_IDS.supervisor,
      supervisorName: '林海涛',
      requirement: '请完善立案呈批表草稿',
      createdAt: NOW,
    })
    expect(storedCase(local, WORKBENCH_CASE_IDS.e)).toMatchObject({
      status: 'in_progress',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      revision: 3,
      updatedAt: NOW,
    })
    const historyAfter = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
    )
    expect(SupervisionListSchema.parse(historyAfter.body).map((item) => item.id)).toEqual([
      WORKBENCH_SUPERVISION_IDS.e1,
      created.id,
    ])
    const list = await request(supervisorFetch, '/api/workbench/records?view=all')
    const row = (
      list.body as { items: Array<{ id: string; latestSupervisionAt: string | null }> }
    ).items.find((item) => item.id === WORKBENCH_CASE_IDS.e)
    expect(row?.latestSupervisionAt).toBe(NOW)

    // 非主管越权：当前承办人（吴磊）403；他人（周敏）404
    const forbidden = await request(
      handler2Fetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '越权督办', expectedRevision: 3 },
      },
    )
    expect(forbidden.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(forbidden.body).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)
    const hidden = await request(
      handler1Fetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '越权督办', expectedRevision: 3 },
      },
    )
    expect(hidden.res.status).toBe(404)

    // 过期 revision 409 不覆盖
    const stale = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '过期提交', expectedRevision: 2 },
      },
    )
    expect(stale.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(stale.body)).toMatchObject({
      revision: 3,
      status: 'in_progress',
    })
    expect(storedRecords(local).supervisions).toHaveLength(4)

    // 本人承办不可自我督办：主管先把案件转派给自己
    const toSelf = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.supervisor, expectedRevision: 3 },
      },
    )
    expect(toSelf.res.status).toBe(200)
    const selfSupervise = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '自我督办', expectedRevision: 4 },
      },
    )
    expect(selfSupervise.res.status).toBe(403)
    expect(storedCase(local, WORKBENCH_CASE_IDS.e)).toMatchObject({
      assigneeId: WORKBENCH_ACTOR_IDS.supervisor,
      status: 'in_progress',
      revision: 4,
    })

    // closed 案件不可督办（先初始化种子后写入 closed 案件占位）
    bootstrapWorkbenchDemoStorage({ storage: local, now: NOW })
    const records = storedRecords(local)
    const closedCase = {
      ...records.cases.find((item) => item.id === WORKBENCH_CASE_IDS.e)!,
      id: 'c0000000-0000-4000-8000-000000000002',
      caseNo: 'AJ-2026-0002',
      status: 'closed' as const,
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      revision: 1,
    }
    writeRecordsStore(
      { ...records, cases: [...records.cases, closedCase] },
      { storage: local, now: NOW },
    )
    const closedResult = await request(
      supervisorFetch,
      `/api/workbench/cases/${closedCase.id}/supervisions`,
      {
        method: 'POST',
        body: { requirement: '已结案不可督办', expectedRevision: 1 },
      },
    )
    expect(closedResult.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(closedResult.body)).toMatchObject({
      revision: 1,
      status: 'closed',
    })
  })
})

// 保持种子常量引用，确保测试基准来自导出常量
expect(WORKBENCH_SEED_TIMESTAMPS.dSupervision1At).toBe('2026-03-04T03:00:00.000Z')
expect(SupervisionRecordSchema).toBeDefined()
