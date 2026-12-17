// 受理线索 / 工作区详情 / 案件详情演示端点（#203 / SPEC §3、§4、§5）：
// - POST /api/workbench/clues/:clueId/accept：仅当前承办人（含主管本人承办）可受理；
//   assigned → verifying；1:1 创建唯一工作区、3 个 Bot 空对话与「核查材料」v1；重复/并发 409；
// - GET /api/workbench/workspaces/:workspaceId：三栏骨架、来源线索摘要、accessMode、3 对话摘要、成果摘要；
// - GET /api/workbench/cases/:caseId：案件详情 + 来源线索摘要 + 案件办理入口 accessMode；
// - 可见性：主管全见；handler 仅本人承办；被转派走原承办人 404。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CaseDetailSchema,
  ClueRecordSchema,
  WORKBENCH_ERROR_CODES,
  WorkbenchErrorSchema,
  StateConflictErrorSchema,
  ValidationErrorSchema,
  WorkspaceDetailSchema,
  type BotId,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY, listStorageKeys, workspaceStorageKey } from '../src/workbench/storage.js'
import { readRecordsStore, writeRecordsStore } from '../src/workbench/records-store.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_SEED_ACTORS,
  WORKBENCH_SEED_BOTS,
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
  keys(): string[] {
    return Array.from(this.map.keys())
  }
}

const TOKEN = 'workspace-api-token'
const NOW = '2026-12-01T00:00:00.000Z'
const BOT_ORDER: BotId[] = WORKBENCH_SEED_BOTS.map((bot) => bot.id)

afterEach(() => {
  forgetAccessToken()
  vi.restoreAllMocks()
})

function makeFetch(actorId?: string, sharedLocal?: MemoryStorage) {
  rememberAccessToken(TOKEN)
  const local = sharedLocal ?? new MemoryStorage()
  const session = new MemoryStorage()
  if (actorId) session.setItem(DEMO_ACTOR_KEY, actorId)
  const realFetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(new Request(input).url).pathname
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
  init: { method?: string; body?: unknown } = {},
): Promise<{ res: Response; body: unknown }> {
  const res = await fetchImpl(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(init.body !== undefined
      ? { body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body) }
      : {}),
  })
  const body: unknown = await res.json()
  return { res, body }
}

function workspaceKeyCount(storage: MemoryStorage): number {
  return listStorageKeys(storage).filter((key) => key.startsWith('ne:workbench-demo:v1:workspace:')).length
}

describe('POST /api/workbench/clues/:clueId/accept 受理', () => {
  it('当前承办人受理 assigned 线索：assigned → verifying，1:1 建唯一工作区、3 空对话与核查材料 v1', async () => {
    const local = new MemoryStorage()
    const { fetch: handlerFetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const before = await request(handlerFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}`)
    expect(before.res.status).toBe(200)
    expect(workspaceKeyCount(local)).toBe(4)

    const { res, body } = await request(
      handlerFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/accept`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(res.status).toBe(200)
    const accepted = ClueRecordSchema.parse(body)
    expect(accepted).toMatchObject({
      id: WORKBENCH_CLUE_IDS.b,
      status: 'verifying',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      caseId: null,
      revision: 3,
      updatedAt: NOW,
    })
    expect(accepted.workspaceId).toMatch(/^[0-9a-f-]{36}$/i)
    expect(accepted.workspaceId).not.toBeNull()
    const workspaceId = accepted.workspaceId as string

    expect(workspaceKeyCount(local)).toBe(5)
    const stored = readRecordsStore({ storage: local, now: NOW }).data.clues.find(
      (clue) => clue.id === WORKBENCH_CLUE_IDS.b,
    )
    expect(stored).toEqual(accepted)

    const workspaceRead = readWorkspaceData(workspaceId, { storage: local, now: NOW })
    expect(workspaceRead.status).toBe('ok')
    const data = workspaceRead.data
    expect(data).not.toBeNull()
    if (!data) throw new Error('missing workspace data')
    expect(data.workspace).toMatchObject({
      id: workspaceId,
      originClueId: WORKBENCH_CLUE_IDS.b,
      caseId: null,
      createdAt: NOW,
      updatedAt: NOW,
      revision: 1,
    })
    expect(data.conversations).toHaveLength(3)
    expect(data.conversations.map((item) => item.botId)).toEqual(BOT_ORDER)
    for (const conversation of data.conversations) {
      expect(conversation).toMatchObject({ workspaceId, createdAt: NOW, updatedAt: NOW })
    }
    expect(data.messages).toEqual([])
    expect(data.deliverables).toHaveLength(1)
    expect(data.deliverables[0]).toMatchObject({
      workspaceId,
      title: '核查材料',
      kind: 'markdown',
      origin: 'seed',
      latestVersionNumber: 1,
      createdAt: NOW,
      updatedAt: NOW,
      revision: 1,
    })
    expect(data.versions).toHaveLength(1)
    const version = data.versions[0]!
    expect(version).toMatchObject({
      deliverableId: data.deliverables[0]!.id,
      workspaceId,
      versionNumber: 1,
      createdAt: NOW,
    })
    expect(data.deliverables[0]!.latestVersionId).toBe(version.id)
    expect(version.content.kind).toBe('markdown')
    expect(version.content.kind === 'markdown' && version.content.markdown.trim().length > 0).toBe(true)
    expect(version.savedBy).toEqual({
      id: WORKBENCH_ACTOR_IDS.handler1,
      displayName: WORKBENCH_SEED_ACTORS.handler1.displayName,
      kind: 'user',
    })
  })

  it('主管本人承办可受理；非承办主管 403；未受理/重复受理/并发冲突 409 且不产生第二套', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const nonAssignee = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/accept`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(nonAssignee.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(nonAssignee.body).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)
    expect(workspaceKeyCount(local)).toBe(4)

    // 分派给主管自己后受理
    const assigned = await request(supervisorFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/assign`, {
      method: 'POST',
      body: { assigneeId: WORKBENCH_ACTOR_IDS.supervisor, expectedRevision: 1 },
    })
    expect(assigned.res.status).toBe(200)
    const selfAccept = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/accept`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(selfAccept.res.status).toBe(200)
    const acceptedSelf = ClueRecordSchema.parse(selfAccept.body)
    expect(acceptedSelf).toMatchObject({
      status: 'verifying',
      assigneeId: WORKBENCH_ACTOR_IDS.supervisor,
      revision: 3,
    })
    const selfWorkspaceId = acceptedSelf.workspaceId as string
    const selfWorkspace = await request(
      supervisorFetch,
      `/api/workbench/workspaces/${selfWorkspaceId}`,
    )
    expect(selfWorkspace.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(selfWorkspace.body).accessMode).toBe('editable')

    // unassigned 线索不可受理（409）
    const unassignedAttempt = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/accept`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    // B 仍是 assigned 给 handler1，主管非承办：403
    expect(unassignedAttempt.res.status).toBe(403)

    // 重复受理（过期 revision / 状态已变更）409 STATE_CONFLICT，不建第二套
    const replay = await request(supervisorFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/accept`, {
      method: 'POST',
      body: { expectedRevision: 2 },
    })
    expect(replay.res.status).toBe(409)
    const conflict = StateConflictErrorSchema.parse(replay.body)
    expect(conflict.code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
    expect(conflict.revision).toBe(3)
    expect(conflict.status).toBe('verifying')
    expect(workspaceKeyCount(local)).toBe(5)
    expect(listStorageKeys(local).filter((key) => key === workspaceStorageKey(selfWorkspaceId))).toHaveLength(1)

    // 并发受理 B：仅一个成功，另一个 409，仍只创建 1 个工作区（种子 4 + A + B = 6）
    const { fetch: handlerFetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const [first, second] = await Promise.all([
      request(handlerFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/accept`, {
        method: 'POST',
        body: { expectedRevision: 2 },
      }),
      request(handlerFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/accept`, {
        method: 'POST',
        body: { expectedRevision: 2 },
      }),
    ])
    expect([first.res.status, second.res.status].sort()).toEqual([200, 409])
    expect(workspaceKeyCount(local)).toBe(6)
    const storedB = readRecordsStore({ storage: local, now: NOW }).data.clues.find(
      (clue) => clue.id === WORKBENCH_CLUE_IDS.b,
    )
    expect(storedB?.status).toBe('verifying')
    expect(storedB?.revision).toBe(3)
  })

  it('未分派线索受理 409；办案人员访问他人/未分派线索 404；请求体校验 400', async () => {
    const { fetch: supervisorFetch } = makeFetch()
    const unassigned = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/accept`,
      { method: 'POST', body: { expectedRevision: 1 } },
    )
    expect(unassigned.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(unassigned.body).status).toBe('unassigned')

    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2)
    for (const path of [
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/accept`,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.a}/accept`,
      '/api/workbench/clues/00000000-0000-4000-8000-0000000000ff/accept',
      '/api/workbench/clues/not-a-uuid/accept',
    ]) {
      const hidden = await request(handler2Fetch, path, {
        method: 'POST',
        body: { expectedRevision: 2 },
      })
      expect(hidden.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(hidden.body).code).toBe(
        WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      )
      expect(JSON.stringify(hidden.body)).not.toContain('海珠区')
    }

    const { fetch: handlerFetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1)
    for (const body of [{}, { expectedRevision: 0 }, { expectedRevision: 2, extra: 1 }]) {
      const invalid = await request(
        handlerFetch,
        `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/accept`,
        { method: 'POST', body },
      )
      expect(invalid.res.status).toBe(400)
      ValidationErrorSchema.parse(invalid.body)
    }
    const badJson = await request(
      handlerFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.b}/accept`,
      { method: 'POST', body: '{"expectedRevision":' },
    )
    expect(badJson.res.status).toBe(400)
  })
})

describe('GET /api/workbench/workspaces/:workspaceId 三栏骨架与权限', () => {
  it('当前承办人读取线索工作区：editable、3 个对话摘要、成果摘要含最新版本与 corrupted 标记', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const { res, body } = await request(
      handler2Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`,
    )
    expect(res.status).toBe(200)
    const detail = WorkspaceDetailSchema.parse(body)
    expect(detail.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.c)
    expect(detail.workspace.id).toBe(WORKBENCH_WORKSPACE_IDS.c)
    expect(detail.record).toMatchObject({
      recordType: 'clue',
      id: WORKBENCH_CLUE_IDS.c,
      recordNo: WORKBENCH_RECORD_NUMBERS.clues.c,
      title: '白云区太和镇疑似非法开采砂石线索',
      status: 'verifying',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      workspaceId: WORKBENCH_WORKSPACE_IDS.c,
    })
    expect(detail.sourceClue).toMatchObject({
      id: WORKBENCH_CLUE_IDS.c,
      clueNo: WORKBENCH_RECORD_NUMBERS.clues.c,
      status: 'verifying',
      source: 'patrol',
    })
    expect(detail.accessMode).toBe('editable')
    expect(detail.conversations.map((item) => item.botId)).toEqual(BOT_ORDER)
    for (const conversation of detail.conversations) {
      expect(conversation).toMatchObject({
        workspaceId: WORKBENCH_WORKSPACE_IDS.c,
        generationStatus: 'idle',
        messageCount: 0,
        lastMessageAt: null,
      })
    }
    expect(detail.deliverables).toEqual([
      expect.objectContaining({
        workspaceId: WORKBENCH_WORKSPACE_IDS.c,
        title: '核查材料',
        kind: 'markdown',
        origin: 'seed',
        latestVersionNumber: 1,
        corrupted: false,
      }),
    ])
  })

  it('主管查看他人工作区只读；非本人承办 handler 404；被转派走原承办人 404；不存在/非法 ID 404 不泄露', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const supervisorRead = await request(
      supervisorFetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`,
    )
    expect(supervisorRead.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(supervisorRead.body).accessMode).toBe('readonly')

    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const hidden = await request(
      handler1Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`,
    )
    expect(hidden.res.status).toBe(404)
    expect(WorkbenchErrorSchema.parse(hidden.body).code).toBe(
      WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
    )
    expect(JSON.stringify(hidden.body)).not.toContain('白云区')
    expect(JSON.stringify(hidden.body)).not.toContain('title')

    for (const path of [
      '/api/workbench/workspaces/00000000-0000-4000-8000-0000000000ff',
      '/api/workbench/workspaces/not-a-uuid',
    ]) {
      const missing = await request(supervisorFetch, path)
      expect(missing.res.status).toBe(404)
    }

    // 转派 D（handler1 → handler2）：原承办人立即失去访问权，新承办人可编辑
    const reassign = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.d}/reassign`,
      {
        method: 'POST',
        body: { assigneeId: WORKBENCH_ACTOR_IDS.handler2, expectedRevision: 3 },
      },
    )
    // reassign 端点由后续票实现；若尚未实现则直接改写存储模拟转派结果
    if (reassign.res.status !== 200) {
      const records = readRecordsStore({ storage: local, now: NOW }).data
      writeRecordsStore(
        {
          ...records,
          clues: records.clues.map((clue) =>
            clue.id === WORKBENCH_CLUE_IDS.d
              ? { ...clue, assigneeId: WORKBENCH_ACTOR_IDS.handler2, revision: clue.revision + 1 }
              : clue,
          ),
        },
        { storage: local, now: NOW },
      )
    }
    const oldAssignee = await request(
      handler1Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`,
    )
    expect(oldAssignee.res.status).toBe(404)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const newAssignee = await request(
      handler2Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.d}`,
    )
    expect(newAssignee.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(newAssignee.body).accessMode).toBe('editable')
  })

  it('已转案案件工作区按案件办理入口返回案件记录与 editable；已结案线索工作区只读', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const caseWorkspace = await request(
      handler2Fetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.e}`,
    )
    expect(caseWorkspace.res.status).toBe(200)
    const detail = WorkspaceDetailSchema.parse(caseWorkspace.body)
    expect(detail.record).toMatchObject({
      recordType: 'case',
      id: WORKBENCH_CASE_IDS.e,
      recordNo: WORKBENCH_RECORD_NUMBERS.cases.e,
      title: '番禺区石碁镇非法采砂案',
      status: 'in_progress',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
    })
    expect(detail.sourceClue).toMatchObject({
      id: WORKBENCH_CLUE_IDS.e,
      clueNo: WORKBENCH_RECORD_NUMBERS.clues.e,
      status: 'converted',
    })
    expect(detail.accessMode).toBe('editable')

    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const supervisorView = await request(
      supervisorFetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.e}`,
    )
    expect(supervisorView.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(supervisorView.body).accessMode).toBe('readonly')

    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const f2 = await request(handler1Fetch, `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.f2}`)
    expect(f2.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(f2.body)).toMatchObject({
      accessMode: 'readonly',
      record: { recordType: 'clue', status: 'closed' },
    })
    const f2Supervisor = await request(
      supervisorFetch,
      `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.f2}`,
    )
    expect(f2Supervisor.res.status).toBe(200)
    expect(WorkspaceDetailSchema.parse(f2Supervisor.body).accessMode).toBe('readonly')
    const f2Other = await request(handler2Fetch, `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.f2}`)
    expect(f2Other.res.status).toBe(404)
  })

  it('成果摘要按创建时间正序；单个成果损坏只标记 corrupted，不白屏也不返回损坏正文', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    // 先触发 bootstrap
    await request(handler2Fetch, `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`)
    const read = readWorkspaceData(WORKBENCH_WORKSPACE_IDS.c, { storage: local, now: NOW })
    const base = read.data!
    const original = base.deliverables[0]!
    const second = {
      ...original,
      id: 'f1000000-0000-4000-8000-000000000099',
      title: '核查要点表',
      kind: 'table' as const,
      origin: 'bot' as const,
      latestVersionId: 'f2000000-0000-4000-8000-000000000099',
      latestVersionNumber: 1,
      createdAt: '2026-12-02T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
    }
    const secondVersion = {
      ...base.versions[0]!,
      id: 'f2000000-0000-4000-8000-000000000099',
      deliverableId: second.id,
      versionNumber: 1,
      content: {
        kind: 'table' as const,
        template: 'verification_points' as const,
        rows: [{ id: 'row-1', item: '用地审批', finding: '未提供', remark: '' }],
      },
      createdAt: '2026-12-02T00:00:00.000Z',
    }
    writeWorkspaceData(
      WORKBENCH_WORKSPACE_IDS.c,
      {
        ...base,
        deliverables: [second, original],
        versions: [secondVersion, ...base.versions],
      },
      { storage: local, now: NOW },
    )
    const ordered = WorkspaceDetailSchema.parse(
      (await request(handler2Fetch, `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`)).body,
    )
    expect(ordered.deliverables.map((item) => item.title)).toEqual(['核查材料', '核查要点表'])

    // 损坏第二个成果的元数据（非法 origin），应仍保留该项并标记 corrupted
    const rawKey = workspaceStorageKey(WORKBENCH_WORKSPACE_IDS.c)
    const raw = JSON.parse(local.getItem(rawKey) ?? '{}') as {
      data: { deliverables: Array<Record<string, unknown>> }
    }
    raw.data.deliverables[0]!.origin = 'bogus'
    local.setItem(rawKey, JSON.stringify(raw))
    const damaged = await request(handler2Fetch, `/api/workbench/workspaces/${WORKBENCH_WORKSPACE_IDS.c}`)
    expect((damaged.body as { workspaceId?: string }).workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.c)
    const damagedDetail = WorkspaceDetailSchema.parse(damaged.body)
    expect(damagedDetail.deliverables).toHaveLength(2)
    expect(damagedDetail.deliverables[1]).toMatchObject({ title: '核查要点表', corrupted: true })
    expect(JSON.stringify(damagedDetail.deliverables[1])).not.toContain('markdown')
  })
})

describe('GET /api/workbench/cases/:caseId 案件详情', () => {
  it('返回案件记录、来源线索摘要、workspaceId 与案件办理入口 accessMode', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const own = await request(handler2Fetch, `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}`)
    expect(own.res.status).toBe(200)
    const detail = CaseDetailSchema.parse(own.body)
    expect(detail).toMatchObject({
      id: WORKBENCH_CASE_IDS.e,
      caseNo: WORKBENCH_RECORD_NUMBERS.cases.e,
      title: '番禺区石碁镇非法采砂案',
      sourceClueId: WORKBENCH_CLUE_IDS.e,
      sourceClueNo: WORKBENCH_RECORD_NUMBERS.clues.e,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
      status: 'in_progress',
      assigneeId: WORKBENCH_ACTOR_IDS.handler2,
      accessMode: 'editable',
    })
    expect(detail.sourceClue).toMatchObject({
      id: WORKBENCH_CLUE_IDS.e,
      clueNo: WORKBENCH_RECORD_NUMBERS.clues.e,
      title: '番禺区石碁镇非法采砂案线索',
      status: 'converted',
      source: 'superior_assigned',
    })

    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const supervisorView = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}`,
    )
    expect(supervisorView.res.status).toBe(200)
    expect(CaseDetailSchema.parse(supervisorView.body).accessMode).toBe('readonly')

    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    for (const path of [
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}`,
      '/api/workbench/cases/00000000-0000-4000-8000-0000000000ff',
      '/api/workbench/cases/not-a-uuid',
    ]) {
      const hidden = await request(handler1Fetch, path)
      expect(hidden.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(hidden.body).code).toBe(
        WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      )
      expect(JSON.stringify(hidden.body)).not.toContain('番禺区')
    }
  })

  it('未转案的线索不会产生案件记录；案件详情数据源来自 records 种子与转案结果', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    await request(supervisorFetch, `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}`)
    const records = readRecordsStore({ storage: local, now: NOW }).data
    expect(records.cases.filter((item) => item.status === 'closed')).toHaveLength(0)
    expect(buildWorkbenchSeedRecords().cases).toHaveLength(1)
  })
})
