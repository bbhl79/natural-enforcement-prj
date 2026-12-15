// 确认转案与只读溯源演示端点（#212 / WB-ACTION-09、WB-LIST-10、WB-ROUTE-08/09、WB-WS-05）：
// 直接经 createWorkbenchDemoFetch 走 HTTP 边界：
// - 仅主管、仅 verifying；同一工作区创建唯一 CaseRecord，线索 converted、案件 in_progress；
// - 工作区 ID、对话、消息、成果、版本、督办记录原样沿用不复制；
// - 同一 expectedRevision 幂等 200 既有案件；过期 revision 且已转案 409 携带 caseId；
// - 案件详情 / 工作区 / 线索详情 / 列表投影与 accessMode 按入口权限派生；
// - 种子 E 沿用同一 workspaceId 且 workspacedata 一致；不预置已结案案件。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CaseDetailSchema,
  CaseRecordSchema,
  ClueDetailSchema,
  StateConflictErrorSchema,
  SupervisionListSchema,
  ValidationErrorSchema,
  WORKBENCH_ERROR_CODES,
  WorkbenchErrorSchema,
  WorkbenchRecordSummaryPageSchema,
  WorkspaceDetailSchema,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY, listStorageKeys } from '../src/workbench/storage.js'
import { readRecordsStore } from '../src/workbench/records-store.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_SEED_WORKSPACES,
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

const TOKEN = 'convert-to-case-api-token'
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
  return listStorageKeys(storage).filter((key) =>
    key.startsWith('ne:workbench-demo:v1:workspace:'),
  ).length
}

function storedRecords(local: MemoryStorage) {
  return readRecordsStore({ storage: local, now: NOW }).data
}

const D = {
  clueId: WORKBENCH_CLUE_IDS.d,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.d,
  workspaceId: WORKBENCH_WORKSPACE_IDS.d,
  title: '黄埔区新龙镇违法占用林地建设堆场线索',
  caseTitle: '黄埔区新龙镇违法占用林地建设堆场',
}
const C = {
  clueId: WORKBENCH_CLUE_IDS.c,
  clueNo: WORKBENCH_RECORD_NUMBERS.clues.c,
  workspaceId: WORKBENCH_WORKSPACE_IDS.c,
  title: '白云区太和镇疑似非法开采砂石线索',
  caseTitle: '白云区太和镇疑似非法开采砂石',
}

describe('POST /api/workbench/clues/:clueId/convert-to-case 成功与沿用', () => {
  it('主管转案核查中线索：同一工作区建唯一案件、线索 converted、默认沿用承办人，工作区内容原样沿用不复制', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)

    // 先触发 bootstrap 并读取转案前工作区快照（D：60 条长历史 + 多成果多版本 + 2 条督办）
    const beforeClue = await request(supervisorFetch, `/api/workbench/clues/${D.clueId}`)
    expect(beforeClue.res.status).toBe(200)
    const beforeWorkspaceRead = readWorkspaceData(D.workspaceId, { storage: local, now: NOW })
    expect(beforeWorkspaceRead.status).toBe('ok')
    const beforeWorkspace = beforeWorkspaceRead.data!
    const beforeRecords = storedRecords(local)
    const beforeConversations = structuredClone(beforeWorkspace.conversations)
    const beforeMessages = structuredClone(beforeWorkspace.messages)
    const beforeDeliverables = structuredClone(beforeWorkspace.deliverables)
    const beforeVersions = structuredClone(beforeWorkspace.versions)
    const beforeSupervisions = structuredClone(beforeRecords.supervisions)
    expect(beforeMessages.length).toBeGreaterThan(0)
    expect(beforeDeliverables.length).toBeGreaterThan(0)
    expect(beforeVersions.length).toBeGreaterThan(0)
    expect(workspaceKeyCount(local)).toBe(4)

    const { res, body } = await request(
      supervisorFetch,
      `/api/workbench/clues/${D.clueId}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 3 } },
    )
    expect(res.status).toBe(200)
    const created = CaseRecordSchema.parse(body)
    expect(created).toMatchObject({
      caseNo: 'AJ-2026-0002',
      title: D.caseTitle,
      sourceClueId: D.clueId,
      sourceClueNo: D.clueNo,
      workspaceId: D.workspaceId,
      status: 'in_progress',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      convertedBy: WORKBENCH_ACTOR_IDS.supervisor,
      convertedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
      revision: 1,
    })
    expect(created.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
    expect(created.id).not.toBe(WORKBENCH_CASE_IDS.e)

    // 线索进入 converted 终态并回填 caseId / workspaceId 不变；revision 递增
    const afterRecords = storedRecords(local)
    const updatedClue = afterRecords.clues.find((clue) => clue.id === D.clueId)!
    expect(updatedClue).toEqual({
      ...beforeRecords.clues.find((clue) => clue.id === D.clueId)!,
      status: 'converted',
      caseId: created.id,
      revision: 4,
      updatedAt: NOW,
    })
    expect(updatedClue.workspaceId).toBe(D.workspaceId)
    expect(afterRecords.cases).toHaveLength(beforeRecords.cases.length + 1)
    expect(afterRecords.cases.filter((item) => item.sourceClueId === D.clueId)).toHaveLength(1)
    expect(afterRecords.supervisions).toEqual(beforeSupervisions)

    // 没有新建第二套工作区；工作区 ID、对话、消息、成果、版本原样沿用，仅聚合 caseId/revision/updatedAt 更新
    expect(workspaceKeyCount(local)).toBe(4)
    const afterWorkspaceRead = readWorkspaceData(D.workspaceId, { storage: local, now: NOW })
    expect(afterWorkspaceRead.status).toBe('ok')
    const afterWorkspace = afterWorkspaceRead.data!
    expect(afterWorkspace.workspace).toEqual({
      ...beforeWorkspace.workspace,
      caseId: created.id,
      revision: beforeWorkspace.workspace.revision + 1,
      updatedAt: NOW,
    })
    expect(afterWorkspace.conversations).toEqual(beforeConversations)
    expect(afterWorkspace.messages).toEqual(beforeMessages)
    expect(afterWorkspace.deliverables).toEqual(beforeDeliverables)
    expect(afterWorkspace.versions).toEqual(beforeVersions)

    // 案件详情：含来源线索摘要、workspaceId 与案件办理入口 accessMode（承办人 editable / 主管 readonly）
    const caseAsHandler = await request(handler1Fetch, `/api/workbench/cases/${created.id}`)
    expect(caseAsHandler.res.status).toBe(200)
    const caseDetail = CaseDetailSchema.parse(caseAsHandler.body)
    expect(caseDetail).toMatchObject({
      ...created,
      workspaceId: D.workspaceId,
      accessMode: 'editable',
    })
    expect(caseDetail.sourceClue).toMatchObject({
      id: D.clueId,
      clueNo: D.clueNo,
      title: D.title,
      status: 'converted',
      caseId: created.id,
      workspaceId: D.workspaceId,
    })
    const caseAsSupervisor = await request(supervisorFetch, `/api/workbench/cases/${created.id}`)
    expect(CaseDetailSchema.parse(caseAsSupervisor.body).accessMode).toBe('readonly')

    // 工作区三栏：记录切换为同一工作区内的案件；承办人可编辑、主管只读；督办历史沿用
    const workspaceAsHandler = await request(
      handler1Fetch,
      `/api/workbench/workspaces/${D.workspaceId}`,
    )
    expect(workspaceAsHandler.res.status).toBe(200)
    const workspaceDetail = WorkspaceDetailSchema.parse(workspaceAsHandler.body)
    expect(workspaceDetail).toMatchObject({
      workspaceId: D.workspaceId,
      accessMode: 'editable',
      record: {
        recordType: 'case',
        id: created.id,
        recordNo: created.caseNo,
        title: created.title,
        status: 'in_progress',
        assigneeId: WORKBENCH_ACTOR_IDS.handler1,
        workspaceId: D.workspaceId,
        revision: 1,
      },
    })
    expect(workspaceDetail.sourceClue).toMatchObject({
      id: D.clueId,
      clueNo: D.clueNo,
      status: 'converted',
    })
    expect(workspaceDetail.conversations.map((item) => item.botId)).toEqual([
      'clue-verification',
      'document-drafting',
      'regulation-search',
    ])
    expect(workspaceDetail.deliverables.map((item) => item.id)).toEqual(
      beforeDeliverables.map((item) => item.id),
    )
    const workspaceAsSupervisor = await request(
      supervisorFetch,
      `/api/workbench/workspaces/${D.workspaceId}`,
    )
    expect(WorkspaceDetailSchema.parse(workspaceAsSupervisor.body).accessMode).toBe('readonly')

    const caseSupervisions = await request(
      handler1Fetch,
      `/api/workbench/cases/${created.id}/supervisions`,
    )
    expect(caseSupervisions.res.status).toBe(200)
    expect(SupervisionListSchema.parse(caseSupervisions.body).map((item) => item.id)).toEqual([
      WORKBENCH_SUPERVISION_IDS.d1,
      WORKBENCH_SUPERVISION_IDS.d2,
    ])

    // 已转案线索溯源恒只读（即使访问者就是当前承办人）；主管可见只读；转派走原承办人 404
    const clueTrace = await request(handler1Fetch, `/api/workbench/clues/${D.clueId}`)
    expect(clueTrace.res.status).toBe(200)
    expect(ClueDetailSchema.parse(clueTrace.body)).toMatchObject({
      status: 'converted',
      caseId: created.id,
      accessMode: 'readonly',
    })
    const clueTraceSupervisor = await request(supervisorFetch, `/api/workbench/clues/${D.clueId}`)
    expect(ClueDetailSchema.parse(clueTraceSupervisor.body).accessMode).toBe('readonly')

    // 列表投影：在办/全部仅保留案件行、已转案线索不占行、已结案视图无此记录
    const supervisorActive = await request(supervisorFetch, '/api/workbench/records?view=active')
    const activePage = WorkbenchRecordSummaryPageSchema.parse(supervisorActive.body)
    expect(activePage.items.some((item) => item.id === D.clueId)).toBe(false)
    const caseRow = activePage.items.find((item) => item.id === created.id)
    expect(caseRow).toMatchObject({
      recordType: 'case',
      recordNo: 'AJ-2026-0002',
      title: D.caseTitle,
      status: 'in_progress',
      workspaceId: D.workspaceId,
      assignee: { id: WORKBENCH_ACTOR_IDS.handler1, displayName: '周敏' },
      latestSupervisionAt: '2026-03-06T06:00:00.000Z',
    })
    for (const view of ['active', 'all']) {
      const page = WorkbenchRecordSummaryPageSchema.parse(
        (await request(supervisorFetch, `/api/workbench/records?view=${view}`)).body,
      )
      expect(page.items.some((item) => item.id === D.clueId)).toBe(false)
      if (view === 'all') {
        expect(page.items.filter((item) => item.workspaceId === D.workspaceId)).toHaveLength(1)
      }
    }
    const closedView = WorkbenchRecordSummaryPageSchema.parse(
      (await request(supervisorFetch, '/api/workbench/records?view=closed')).body,
    )
    expect(closedView.items.some((item) => item.id === D.clueId || item.id === created.id)).toBe(
      false,
    )
    // 原承办人列表与新承办人可见性
    const handlerList = WorkbenchRecordSummaryPageSchema.parse(
      (await request(handler1Fetch, '/api/workbench/records?view=all')).body,
    )
    expect(handlerList.items.some((item) => item.id === created.id)).toBe(true)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)
    const otherList = WorkbenchRecordSummaryPageSchema.parse(
      (await request(handler2Fetch, '/api/workbench/records?view=all')).body,
    )
    expect(otherList.items.some((item) => item.id === created.id)).toBe(false)
  })

  it('多次转案按年生成唯一递增案件编号 AJ-YYYY-xxxx', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const first = await request(
      supervisorFetch,
      `/api/workbench/clues/${C.clueId}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(first.res.status).toBe(200)
    expect(CaseRecordSchema.parse(first.body).caseNo).toBe('AJ-2026-0002')

    const second = await request(
      supervisorFetch,
      `/api/workbench/clues/${D.clueId}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 3 } },
    )
    expect(second.res.status).toBe(200)
    const secondCase = CaseRecordSchema.parse(second.body)
    expect(secondCase.caseNo).toBe('AJ-2026-0003')
    expect(secondCase.workspaceId).toBe(D.workspaceId)
    expect(secondCase.title).toBe(D.caseTitle)
    expect(CaseRecordSchema.parse(first.body).title).toBe(C.caseTitle)
    const caseNos = storedRecords(local).cases.map((item) => item.caseNo)
    expect(new Set(caseNos).size).toBe(caseNos.length)
    expect(caseNos).toEqual(expect.arrayContaining(['AJ-2026-0001', 'AJ-2026-0002', 'AJ-2026-0003']))
  })
})

describe('确认转案幂等与 409 caseId 冲突', () => {
  it('同一 expectedRevision 重复点击/重试幂等返回 200 及既有 CaseRecord，不新建第二套案件/对话/成果', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    await request(supervisorFetch, `/api/workbench/clues/${C.clueId}`)
    const beforeWorkspace = structuredClone(
      readWorkspaceData(C.workspaceId, { storage: local, now: NOW }).data!,
    )

    const first = await request(
      supervisorFetch,
      `/api/workbench/clues/${C.clueId}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(first.res.status).toBe(200)
    const created = CaseRecordSchema.parse(first.body)
    const afterFirstWorkspace = readWorkspaceData(C.workspaceId, { storage: local, now: NOW }).data!
    expect(afterFirstWorkspace.conversations).toHaveLength(3)
    expect(afterFirstWorkspace.deliverables).toHaveLength(1)
    expect(afterFirstWorkspace.messages).toEqual(beforeWorkspace.messages)

    const replay = await request(
      supervisorFetch,
      `/api/workbench/clues/${C.clueId}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(replay.res.status).toBe(200)
    expect(CaseRecordSchema.parse(replay.body)).toEqual(created)
    const again = await request(
      supervisorFetch,
      `/api/workbench/clues/${C.clueId}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(again.res.status).toBe(200)
    expect(CaseRecordSchema.parse(again.body)).toEqual(created)

    const records = storedRecords(local)
    expect(records.cases).toHaveLength(2)
    expect(records.cases.filter((item) => item.sourceClueId === C.clueId)).toHaveLength(1)
    expect(records.clues.find((clue) => clue.id === C.clueId)).toMatchObject({
      status: 'converted',
      caseId: created.id,
      revision: 3,
    })
    expect(workspaceKeyCount(local)).toBe(4)
    const afterReplayWorkspace = readWorkspaceData(C.workspaceId, { storage: local, now: NOW }).data!
    expect(afterReplayWorkspace.workspace).toEqual(afterFirstWorkspace.workspace)
    expect(afterReplayWorkspace.conversations).toEqual(afterFirstWorkspace.conversations)
    expect(afterReplayWorkspace.deliverables).toEqual(afterFirstWorkspace.deliverables)
    expect(afterReplayWorkspace.versions).toEqual(afterFirstWorkspace.versions)
  })

  it('并发重复确认只创建一套案件与工作区内容，重复方幂等返回既有案件', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    await request(supervisorFetch, `/api/workbench/clues/${C.clueId}`)
    const [first, second] = await Promise.all([
      request(supervisorFetch, `/api/workbench/clues/${C.clueId}/convert-to-case`, {
        method: 'POST',
        body: { expectedRevision: 2 },
      }),
      request(supervisorFetch, `/api/workbench/clues/${C.clueId}/convert-to-case`, {
        method: 'POST',
        body: { expectedRevision: 2 },
      }),
    ])
    expect(first.res.status).toBe(200)
    expect(second.res.status).toBe(200)
    expect(CaseRecordSchema.parse(first.body).id).toBe(CaseRecordSchema.parse(second.body).id)
    const records = storedRecords(local)
    expect(records.cases).toHaveLength(2)
    expect(workspaceKeyCount(local)).toBe(4)
    const workspace = readWorkspaceData(C.workspaceId, { storage: local, now: NOW }).data!
    expect(workspace.conversations).toHaveLength(3)
    expect(workspace.deliverables).toHaveLength(1)
  })

  it('过期 expectedRevision 且记录已转案返回 409 STATE_CONFLICT 并附带 caseId；不覆盖不新建', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    await request(supervisorFetch, `/api/workbench/clues/${C.clueId}`)
    const created = CaseRecordSchema.parse(
      (
        await request(supervisorFetch, `/api/workbench/clues/${C.clueId}/convert-to-case`, {
          method: 'POST',
          body: { expectedRevision: 2 },
        })
      ).body,
    )
    const snapshot = structuredClone(
      readWorkspaceData(C.workspaceId, { storage: local, now: NOW }).data!,
    )

    for (const staleRevision of [1, 3]) {
      const stale = await request(
        supervisorFetch,
        `/api/workbench/clues/${C.clueId}/convert-to-case`,
        { method: 'POST', body: { expectedRevision: staleRevision } },
      )
      expect(stale.res.status).toBe(409)
      const conflict = StateConflictErrorSchema.parse(stale.body)
      expect(conflict.code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
      expect(conflict.caseId).toBe(created.id)
      expect(conflict.status).toBe('converted')
      expect(conflict.revision).toBe(3)
    }
    const records = storedRecords(local)
    expect(records.cases).toHaveLength(2)
    expect(records.clues.find((clue) => clue.id === C.clueId)).toMatchObject({
      status: 'converted',
      caseId: created.id,
      revision: 3,
    })
    expect(readWorkspaceData(C.workspaceId, { storage: local, now: NOW }).data!).toEqual(snapshot)

    // 种子 E 已转案线索：过期 revision 同样 409 并带既有 caseId
    const seedEConflict = await request(
      supervisorFetch,
      `/api/workbench/clues/${WORKBENCH_CLUE_IDS.e}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 1 } },
    )
    expect(seedEConflict.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(seedEConflict.body).caseId).toBe(WORKBENCH_CASE_IDS.e)
    expect(storedRecords(local).cases).toHaveLength(2)
  })
})

describe('确认转案权限、状态与请求校验', () => {
  it('仅主管可用：办案人员本人承办 403、他人记录 404；非 verifying 409；校验 400；不存在 404', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const { fetch: handler1Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler1, local)
    const { fetch: handler2Fetch } = makeFetch(WORKBENCH_ACTOR_IDS.handler2, local)

    // 本人承办的核查中线索：办案人员可见但写越权 -> 403
    const handlerOwn = await request(
      handler1Fetch,
      `/api/workbench/clues/${D.clueId}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 3 } },
    )
    expect(handlerOwn.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(handlerOwn.body).code).toBe(
      WORKBENCH_ERROR_CODES.FORBIDDEN,
    )
    // 他人承办：404 防探测，不泄露标题
    const handlerOther = await request(
      handler2Fetch,
      `/api/workbench/clues/${D.clueId}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 3 } },
    )
    expect(handlerOther.res.status).toBe(404)
    expect(WorkbenchErrorSchema.parse(handlerOther.body).code).toBe(
      WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
    )
    expect(JSON.stringify(handlerOther.body)).not.toContain('黄埔区')
    expect(storedRecords(local).cases).toHaveLength(1)

    // 未分派 / 已分派 / 已结案不可转案：409 STATE_CONFLICT 无 caseId
    for (const attempt of [
      { clueId: WORKBENCH_CLUE_IDS.a, expectedRevision: 1 },
      { clueId: WORKBENCH_CLUE_IDS.b, expectedRevision: 2 },
      { clueId: WORKBENCH_CLUE_IDS.f1, expectedRevision: 3 },
    ]) {
      const res = await request(
        supervisorFetch,
        `/api/workbench/clues/${attempt.clueId}/convert-to-case`,
        { method: 'POST', body: { expectedRevision: attempt.expectedRevision } },
      )
      expect(res.res.status).toBe(409)
      const conflict = StateConflictErrorSchema.parse(res.body)
      expect(conflict.code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
      expect(conflict.caseId).toBeUndefined()
    }

    // verifying 但过期 revision：409 无 caseId，不改变状态
    const staleVerifying = await request(
      supervisorFetch,
      `/api/workbench/clues/${D.clueId}/convert-to-case`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(staleVerifying.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(staleVerifying.body).caseId).toBeUndefined()
    expect(storedRecords(local).clues.find((clue) => clue.id === D.clueId)?.status).toBe(
      'verifying',
    )

    // 请求体严格校验
    for (const body of [{}, { expectedRevision: 0 }, { expectedRevision: 3, extra: 1 }]) {
      const invalid = await request(
        supervisorFetch,
        `/api/workbench/clues/${D.clueId}/convert-to-case`,
        { method: 'POST', body },
      )
      expect(invalid.res.status).toBe(400)
      ValidationErrorSchema.parse(invalid.body)
    }
    const badJson = await request(
      supervisorFetch,
      `/api/workbench/clues/${D.clueId}/convert-to-case`,
      { method: 'POST', body: '{"expectedRevision":' },
    )
    expect(badJson.res.status).toBe(400)

    // 不存在 / 非法 ID 404；未初始化的 unknown id 不泄露
    for (const clueId of ['00000000-0000-4000-8000-0000000000ff', 'not-a-uuid']) {
      const missing = await request(
        supervisorFetch,
        `/api/workbench/clues/${clueId}/convert-to-case`,
        { method: 'POST', body: { expectedRevision: 1 } },
      )
      expect(missing.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(missing.body).code).toBe(
        WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      )
    }
    expect(storedRecords(local).cases).toHaveLength(1)
  })

  it('案件 closed 仅作类型占位：无案件结案端点、不预置已结案案件', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    await request(supervisorFetch, '/api/workbench/actor')
    const records = storedRecords(local)
    expect(records.cases.every((item) => item.status !== 'closed')).toBe(true)
    expect(records.cases.map((item) => item.caseNo)).toEqual(['AJ-2026-0001'])

    const closeAttempt = await request(
      supervisorFetch,
      `/api/workbench/cases/${WORKBENCH_CASE_IDS.e}/close`,
      { method: 'POST', body: { expectedRevision: 2 } },
    )
    expect(closeAttempt.res.status).toBe(404)
    expect(storedRecords(local).cases.find((item) => item.id === WORKBENCH_CASE_IDS.e)?.status).toBe(
      'in_progress',
    )
    // 线索记录本身（converted）也不能被再次转案为新案件
    const oldClue = ClueDetailSchema.parse(
      (await request(supervisorFetch, `/api/workbench/clues/${WORKBENCH_CLUE_IDS.e}`)).body,
    )
    expect(oldClue.status).toBe('converted')
  })
})

describe('种子 E 已转案线索 / 案件沿用同一工作区且 workspacedata 一致', () => {
  it('线索 E、案件 E、工作区 E 互指同一 workspaceId，工作区聚合 caseId/originClueId 一致且无已结案案件', () => {
    const clue = WORKBENCH_SEED_RECORDS.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.e)!
    const caseRecord = WORKBENCH_SEED_RECORDS.cases.find(
      (item) => item.id === WORKBENCH_CASE_IDS.e,
    )!
    const workspace = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.e]!
    expect(clue.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.e)
    expect(caseRecord.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.e)
    expect(workspace.workspace).toMatchObject({
      id: WORKBENCH_WORKSPACE_IDS.e,
      originClueId: WORKBENCH_CLUE_IDS.e,
      caseId: WORKBENCH_CASE_IDS.e,
    })
    expect(workspace.conversations.every((item) => item.workspaceId === WORKBENCH_WORKSPACE_IDS.e)).toBe(
      true,
    )
    expect(workspace.deliverables.every((item) => item.workspaceId === WORKBENCH_WORKSPACE_IDS.e)).toBe(
      true,
    )
    expect(workspace.versions.every((item) => item.workspaceId === WORKBENCH_WORKSPACE_IDS.e)).toBe(
      true,
    )
    expect(buildWorkbenchSeedRecords().cases.every((item) => item.status !== 'closed')).toBe(true)
  })
})
