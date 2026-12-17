// 成果与版本演示端点（#206 / SPEC §4、§9）：
// GET/POST /workspaces/:workspaceId/deliverables、GET/PATCH /deliverables/:deliverableId、
// GET/POST /deliverables/:deliverableId/versions；权限、revision、版本号、50 版上限与 409 冲突。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DeliverableDetailSchema,
  DeliverableLimitReachedErrorSchema,
  DeliverableSchema,
  DeliverableSummaryListSchema,
  DeliverableVersionListSchema,
  DeliverableVersionSchema,
  StateConflictErrorSchema,
  ValidationErrorSchema,
  VersionConflictErrorSchema,
  WORKBENCH_ERROR_CODES,
  WorkbenchErrorSchema,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY, workspaceStorageKey } from '../src/workbench/storage.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_VERSION_IDS,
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

const TOKEN = 'deliverable-api-token'
let now = '2026-12-01T00:00:00.000Z'

afterEach(() => {
  forgetAccessToken()
  now = '2026-12-01T00:00:00.000Z'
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
    now: () => now,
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

const C_WS = WORKBENCH_WORKSPACE_IDS.c
const C_DEL = WORKBENCH_DELIVERABLE_IDS.c.material
const C_V1 = WORKBENCH_VERSION_IDS.c.materialV1
const F2_WS = WORKBENCH_WORKSPACE_IDS.f2
const F2_DEL = WORKBENCH_DELIVERABLE_IDS.f2.material
const D_WS = WORKBENCH_WORKSPACE_IDS.d
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2
const HANDLER1 = WORKBENCH_ACTOR_IDS.handler1

describe('GET/POST /api/workbench/workspaces/:workspaceId/deliverables', () => {
  it('列表返回按创建时间正序的成果摘要（含情境 D 多份成果）；无权/不存在 404', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    const cList = await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`)
    expect(cList.res.status).toBe(200)
    const summaries = DeliverableSummaryListSchema.parse(cList.body)
    expect(summaries.map((item) => item.title)).toEqual(['核查材料'])
    expect(summaries[0]).toMatchObject({
      id: C_DEL,
      workspaceId: C_WS,
      latestVersionId: C_V1,
      latestVersionNumber: 1,
      corrupted: false,
    })

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    const dList = await request(handler1Fetch, `/api/workbench/workspaces/${D_WS}/deliverables`)
    expect(dList.res.status).toBe(200)
    expect(DeliverableSummaryListSchema.parse(dList.body).map((item) => item.title)).toEqual([
      '核查材料',
      '核查要点表',
      '《立案（不予立案）呈批表》草稿',
    ])

    // 非承办 handler 访问他人工作区 404；不存在 workspace 404
    expect((await request(handler1Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`)).res.status).toBe(404)
    expect(
      (await request(handler2Fetch, '/api/workbench/workspaces/00000000-0000-4000-8000-0000000000ff/deliverables'))
        .res.status,
    ).toBe(404)

    // 非承办主管只读可查看列表
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const supList = await request(supervisorFetch, `/api/workbench/workspaces/${C_WS}/deliverables`)
    expect(supList.res.status).toBe(200)
    expect(DeliverableSummaryListSchema.parse(supList.body)).toHaveLength(1)
  })

  it('当前承办人新建 Markdown 成果：0 版空白、追加列表末尾、标题去空白 1–50 字', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    now = '2026-12-05T03:00:00.000Z'
    const createdRes = await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
      method: 'POST',
      body: { title: '  补充核查说明  ', kind: 'markdown' },
    })
    expect(createdRes.res.status).toBe(201)
    const created = DeliverableSchema.parse(createdRes.body)
    expect(created).toMatchObject({
      workspaceId: C_WS,
      title: '补充核查说明',
      kind: 'markdown',
      origin: 'manual',
      latestVersionId: null,
      latestVersionNumber: 0,
      createdAt: now,
      updatedAt: now,
      revision: 1,
    })
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/i)

    const list = DeliverableSummaryListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`)).body,
    )
    expect(list.map((item) => item.id)).toEqual([C_DEL, created.id])
    expect(list[list.length - 1]).toMatchObject({
      title: '补充核查说明',
      latestVersionNumber: 0,
      latestVersionId: null,
      origin: 'manual',
      corrupted: false,
    })

    const detail = DeliverableDetailSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${created.id}`)).body,
    )
    expect(detail).toMatchObject({
      id: created.id,
      latestVersion: null,
      latestVersionNumber: 0,
      versionCount: 0,
      corrupted: false,
    })

    // 支持新建空白表格成果（0 版）
    now = '2026-12-05T03:05:00.000Z'
    const tableRes = await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
      method: 'POST',
      body: { title: '核查要点表', kind: 'table' },
    })
    expect(tableRes.res.status).toBe(201)
    expect(DeliverableSchema.parse(tableRes.body)).toMatchObject({
      title: '核查要点表',
      kind: 'table',
      origin: 'manual',
      latestVersionNumber: 0,
    })

    // 校验失败 400
    for (const body of [
      {},
      { title: '   ', kind: 'markdown' },
      { title: 'x'.repeat(51), kind: 'markdown' },
      { title: '标题', kind: 'other' },
      { title: '标题', kind: 'markdown', expectedRevision: 1 },
    ]) {
      const invalid = await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
        method: 'POST',
        body,
      })
      expect(invalid.res.status).toBe(400)
      ValidationErrorSchema.parse(invalid.body)
    }
    const badJson = await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
      method: 'POST',
      body: '{"title":',
    })
    expect(badJson.res.status).toBe(400)
  })

  it('只读/无权写边界：非承办主管、已结案、无权 handler 拒绝', async () => {
    const local = new MemoryStorage()
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const readonly = await request(supervisorFetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
      method: 'POST',
      body: { title: '越权新建', kind: 'markdown' },
    })
    expect(readonly.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(readonly.body).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    const hidden = await request(handler1Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
      method: 'POST',
      body: { title: '越权新建', kind: 'markdown' },
    })
    expect(hidden.res.status).toBe(404)
    expect(WorkbenchErrorSchema.parse(hidden.body).code).toBe(
      WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
    )

    // 已结案线索工作区（F2）保留只读访问但不能新建
    const closed = await request(handler1Fetch, `/api/workbench/workspaces/${F2_WS}/deliverables`, {
      method: 'POST',
      body: { title: '结案后新建', kind: 'markdown' },
    })
    expect(closed.res.status).toBe(403)
  })
})

describe('GET/PATCH /api/workbench/deliverables/:deliverableId', () => {
  it('读取成果详情：最新版本与正文；用户权限范围与 404 防探测', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    const own = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`)
    expect(own.res.status).toBe(200)
    const detail = DeliverableDetailSchema.parse(own.body)
    expect(detail).toMatchObject({
      id: C_DEL,
      workspaceId: C_WS,
      title: '核查材料',
      kind: 'markdown',
      latestVersionId: C_V1,
      latestVersionNumber: 1,
      versionCount: 1,
      corrupted: false,
    })
    expect(detail.latestVersion).toMatchObject({
      id: C_V1,
      deliverableId: C_DEL,
      versionNumber: 1,
      content: { kind: 'markdown' },
    })

    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    expect((await request(supervisorFetch, `/api/workbench/deliverables/${C_DEL}`)).res.status).toBe(200)

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    for (const path of [
      `/api/workbench/deliverables/${C_DEL}`,
      '/api/workbench/deliverables/00000000-0000-4000-8000-0000000000ff',
      '/api/workbench/deliverables/not-a-uuid',
    ]) {
      const hidden = await request(handler1Fetch, path)
      expect(hidden.res.status).toBe(404)
      expect(WorkbenchErrorSchema.parse(hidden.body).code).toBe(
        WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
      )
      expect(JSON.stringify(hidden.body)).not.toContain('核查材料')
    }

    // 已结案工作区成果可只读读取
    const f2 = await request(handler1Fetch, `/api/workbench/deliverables/${F2_DEL}`)
    expect(f2.res.status).toBe(200)
    expect(DeliverableDetailSchema.parse(f2.body).id).toBe(F2_DEL)
  })

  it('重命名仅改元数据不生成版本；expectedRevision 冲突 409；只读 403', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    now = '2026-12-06T01:00:00.000Z'
    const renamed = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`, {
      method: 'PATCH',
      body: { title: '  核查材料（修订） ', expectedRevision: 1 },
    })
    expect(renamed.res.status).toBe(200)
    const body = DeliverableSchema.parse(renamed.body)
    expect(body).toMatchObject({
      id: C_DEL,
      title: '核查材料（修订）',
      latestVersionId: C_V1,
      latestVersionNumber: 1,
      revision: 2,
      updatedAt: now,
    })
    // 没有生成新版本
    const versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions).toHaveLength(1)
    expect(versions[0]!.versionNumber).toBe(1)

    const detail = DeliverableDetailSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    expect(detail).toMatchObject({ title: '核查材料（修订）', revision: 2, versionCount: 1 })

    // 过期 revision 409 STATE_CONFLICT，不覆盖标题
    const conflict = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`, {
      method: 'PATCH',
      body: { title: '旧基准改名', expectedRevision: 1 },
    })
    expect(conflict.res.status).toBe(409)
    const conflictBody = StateConflictErrorSchema.parse(conflict.body)
    expect(conflictBody.code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
    expect(conflictBody.revision).toBe(2)
    expect(
      DeliverableDetailSchema.parse(
        (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`)).body,
      ).title,
    ).toBe('核查材料（修订）')

    // 只读主管 403，无权 handler 404，非法标题 400
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const readonly = await request(supervisorFetch, `/api/workbench/deliverables/${C_DEL}`, {
      method: 'PATCH',
      body: { title: '越权改名', expectedRevision: 2 },
    })
    expect(readonly.res.status).toBe(403)

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    const hidden = await request(handler1Fetch, `/api/workbench/deliverables/${C_DEL}`, {
      method: 'PATCH',
      body: { title: '越权改名', expectedRevision: 2 },
    })
    expect(hidden.res.status).toBe(404)

    for (const body of [
      { title: '   ', expectedRevision: 2 },
      { title: 'x'.repeat(51), expectedRevision: 2 },
      { title: '新名', expectedRevision: 0 },
      { title: '新名', expectedRevision: 2, extra: 1 },
    ]) {
      const invalid = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`, {
        method: 'PATCH',
        body,
      })
      expect(invalid.res.status).toBe(400)
      ValidationErrorSchema.parse(invalid.body)
    }
    const closed = await request(handler1Fetch, `/api/workbench/deliverables/${F2_DEL}`, {
      method: 'PATCH',
      body: { title: '结案后改名', expectedRevision: 1 },
    })
    expect(closed.res.status).toBe(403)
  })
})

describe('POST/GET /api/workbench/deliverables/:deliverableId/versions', () => {
  it('保存版本：追加 vN、记录保存人与版本说明、当前正文等于最新版本；版本列表可按版本号读取', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    now = '2026-12-07T04:00:00.000Z'
    const content = { kind: 'markdown' as const, markdown: '# 核查材料\n\n已补充现场核查情况。' }
    const saved = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: { baseVersionId: C_V1, content, note: ' 补充现场情况 ', expectedRevision: 1 },
    })
    expect(saved.res.status).toBe(201)
    const version = DeliverableVersionSchema.parse(saved.body)
    expect(version).toMatchObject({
      deliverableId: C_DEL,
      workspaceId: C_WS,
      versionNumber: 2,
      note: '补充现场情况',
      content,
      savedBy: {
        id: HANDLER2,
        displayName: '吴磊',
        kind: 'user',
      },
      createdAt: now,
    })
    expect(version.id).not.toBe(C_V1)

    const detail = DeliverableDetailSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    expect(detail).toMatchObject({
      latestVersionId: version.id,
      latestVersionNumber: 2,
      revision: 2,
      versionCount: 2,
      updatedAt: now,
      corrupted: false,
    })
    expect(detail.latestVersion).toEqual(version)

    const versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions.map((item) => item.versionNumber)).toEqual([1, 2])
    expect(versions[0]).toMatchObject({ id: C_V1, versionNumber: 1 })
    expect(versions[1]).toEqual(version)

    // 未提供版本说明时存 null（trim 后为空也存 null）
    now = '2026-12-07T05:00:00.000Z'
    const noNote = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: version.id,
        content: { kind: 'markdown', markdown: '# 核查材料\n\n第三版正文。' },
        note: '   ',
        expectedRevision: 2,
      },
    })
    expect(noNote.res.status).toBe(201)
    expect(DeliverableVersionSchema.parse(noNote.body)).toMatchObject({
      versionNumber: 3,
      note: null,
    })

    // 工作区详情摘要同样反映最新版本
    const workspaceDetail = await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}`)
    expect(workspaceDetail.res.status).toBe(200)
    expect(
      (workspaceDetail.body as { deliverables: Array<{ latestVersionNumber: number }> }).deliverables[0]
        ?.latestVersionNumber,
    ).toBe(3)
  })

  it('0 版手动成果首次保存生成 v1（baseVersionId 为 null）', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    now = '2026-12-08T01:00:00.000Z'
    const created = DeliverableSchema.parse(
      (
        await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
          method: 'POST',
          body: { title: '现场核查记录', kind: 'markdown' },
        })
      ).body,
    )
    const content = { kind: 'markdown' as const, markdown: '首次保存的正文' }
    const saved = await request(handler2Fetch, `/api/workbench/deliverables/${created.id}/versions`, {
      method: 'POST',
      body: { baseVersionId: null, content, expectedRevision: 1 },
    })
    expect(saved.res.status).toBe(201)
    const version = DeliverableVersionSchema.parse(saved.body)
    expect(version).toMatchObject({
      deliverableId: created.id,
      versionNumber: 1,
      content,
      createdAt: now,
    })
    const detail = DeliverableDetailSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${created.id}`)).body,
    )
    expect(detail).toMatchObject({
      latestVersionId: version.id,
      latestVersionNumber: 1,
      versionCount: 1,
      revision: 2,
    })
    expect(detail.latestVersion).toEqual(version)
  })

  it('保存校验：空白、类型不匹配、零改动、版本说明超长、未知字段 400；不写坏数据', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    const validContent = { kind: 'markdown' as const, markdown: '新正文' }

    const cases: Array<Record<string, unknown>> = [
      // 纯空白 Markdown
      {
        baseVersionId: C_V1,
        content: { kind: 'markdown', markdown: ' \n ' },
        expectedRevision: 1,
      },
      // 内容类型与成果类型不一致
      {
        baseVersionId: C_V1,
        content: {
          kind: 'table',
          template: 'verification_points',
          rows: [{ id: 'r1', item: '核查', finding: '已核实', remark: '' }],
        },
        expectedRevision: 1,
      },
      // 版本说明超 100
      {
        baseVersionId: C_V1,
        content: validContent,
        note: 'x'.repeat(101),
        expectedRevision: 1,
      },
      // 未知字段
      { baseVersionId: C_V1, content: validContent, expectedRevision: 1, extra: 1 },
      // 版本号 0 / 缺少 baseVersionId
      { baseVersionId: C_V1, content: validContent, expectedRevision: 0 },
      { content: validContent, expectedRevision: 1 },
    ]
    for (const body of cases) {
      const res = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
        method: 'POST',
        body,
      })
      expect(res.res.status).toBe(400)
      ValidationErrorSchema.parse(res.body)
    }

    // 与最新版本内容完全一致 → 400（不产生重复版本）
    const detail = DeliverableDetailSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    const unchanged = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: C_V1,
        content: detail.latestVersion!.content,
        expectedRevision: 1,
      },
    })
    expect(unchanged.res.status).toBe(400)
    ValidationErrorSchema.parse(unchanged.body)

    // 仍未新增版本
    const versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions).toHaveLength(1)
  })

  it('baseVersionId 落后返回 409 VERSION_CONFLICT 附最新版本；revision 过期返回 409 STATE_CONFLICT', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    now = '2026-12-09T01:00:00.000Z'
    const v2 = DeliverableVersionSchema.parse(
      (
        await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
          method: 'POST',
          body: {
            baseVersionId: C_V1,
            content: { kind: 'markdown', markdown: 'v2 正文' },
            expectedRevision: 1,
          },
        })
      ).body,
    )

    // 基准仍是 v1（落后），即使 revision 也过期，优先报版本冲突并带最新信息
    const versionConflict = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: C_V1,
        content: { kind: 'markdown', markdown: '基于 v1 的修改' },
        expectedRevision: 1,
      },
    })
    expect(versionConflict.res.status).toBe(409)
    const conflictBody = VersionConflictErrorSchema.parse(versionConflict.body)
    expect(conflictBody).toMatchObject({
      code: WORKBENCH_ERROR_CODES.VERSION_CONFLICT,
      latestVersionId: v2.id,
      latestVersionNumber: 2,
    })

    // 0 版基准已落后（已被其他标签保存为 v1）：latestVersionId 有值
    // 基准匹配最新但 revision 过期 → STATE_CONFLICT 附当前 revision
    const stateConflict = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: v2.id,
        content: { kind: 'markdown', markdown: '另一处编辑' },
        expectedRevision: 1,
      },
    })
    expect(stateConflict.res.status).toBe(409)
    const stateBody = StateConflictErrorSchema.parse(stateConflict.body)
    expect(stateBody).toMatchObject({
      code: WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      revision: 2,
    })

    // 最新版本仍只有 2 版
    const versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions.map((item) => item.versionNumber)).toEqual([1, 2])
  })

  it('只读/无权写边界；读取版本列表权限同工作区', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    const valid = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)
    expect(valid.res.status).toBe(200)

    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    expect(
      (await request(supervisorFetch, `/api/workbench/deliverables/${C_DEL}/versions`)).res.status,
    ).toBe(200)
    const readonlySave = await request(supervisorFetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: C_V1,
        content: { kind: 'markdown', markdown: '主管越权保存' },
        expectedRevision: 1,
      },
    })
    expect(readonlySave.res.status).toBe(403)

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    expect(
      (await request(handler1Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).res.status,
    ).toBe(404)
    const hiddenSave = await request(handler1Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: C_V1,
        content: { kind: 'markdown', markdown: '无权保存' },
        expectedRevision: 1,
      },
    })
    expect(hiddenSave.res.status).toBe(404)

    // 已结案 F2 只读：可读版本列表，不可保存
    const f2Versions = await request(handler1Fetch, `/api/workbench/deliverables/${F2_DEL}/versions`)
    expect(f2Versions.res.status).toBe(200)
    expect(DeliverableVersionListSchema.parse(f2Versions.body)).toHaveLength(1)
    const f2Save = await request(handler1Fetch, `/api/workbench/deliverables/${F2_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: WORKBENCH_VERSION_IDS.f2.materialV1,
        content: { kind: 'markdown', markdown: '结案后保存' },
        expectedRevision: 1,
      },
    })
    expect(f2Save.res.status).toBe(403)
  })

  it('达到 50 版上限返回 409 DELIVERABLE_LIMIT_REACHED，不写入第 51 版', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    // 先触发 bootstrap
    await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}`)
    const base = readWorkspaceData(C_WS, { storage: local, now }).data!
    const original = base.deliverables[0]!
    const makeVersionId = (n: number) =>
      `f3000000-0000-4000-8000-${String(n).padStart(12, '0')}`
    const versions = Array.from({ length: 50 }, (_, index) => {
      const number = index + 1
      return DeliverableVersionSchema.parse({
        id: makeVersionId(number),
        deliverableId: C_DEL,
        workspaceId: C_WS,
        versionNumber: number,
        note: `第 ${number} 版`,
        content: { kind: 'markdown', markdown: `第 ${number} 版正文` },
        savedBy: { id: HANDLER2, displayName: '吴磊', kind: 'user' },
        createdAt: WORKBENCH_SEED_TIMESTAMPS.cWorkspaceCreatedAt,
      })
    })
    const latest = versions[49]!
    writeWorkspaceData(
      C_WS,
      {
        ...base,
        deliverables: [
          {
            ...original,
            latestVersionId: latest.id,
            latestVersionNumber: 50,
            revision: 4,
          },
        ],
        versions,
      },
      { storage: local, now },
    )
    expect(local.getItem(workspaceStorageKey(C_WS))).not.toBeNull()

    const limit = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: latest.id,
        content: { kind: 'markdown', markdown: '第 51 版正文' },
        expectedRevision: 4,
      },
    })
    expect(limit.res.status).toBe(409)
    const error = DeliverableLimitReachedErrorSchema.parse(limit.body)
    expect(error.code).toBe(WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED)
    expect(error.message).toContain('请先导出或删除旧版本')
    const stored = readWorkspaceData(C_WS, { storage: local, now }).data!
    expect(stored.versions).toHaveLength(50)
    expect(stored.deliverables[0]!.latestVersionNumber).toBe(50)
  })
})
