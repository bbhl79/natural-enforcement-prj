// 成果版本生命周期演示端点（#208 / SPEC §4、§9.4）：
// GET/DELETE /deliverables/:deliverableId/versions/:versionId、
// POST .../versions/:versionId/restore、DELETE /deliverables/:deliverableId；
// 权限/状态冲突/最新版本不可删/50 版上限/版本号单调不复用/DELIVERABLE_NOT_EMPTY。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DeliverableDeletedSchema,
  DeliverableDetailSchema,
  DeliverableLimitReachedErrorSchema,
  DeliverableNotEmptyErrorSchema,
  DeliverableSchema,
  DeliverableVersionDeletedSchema,
  DeliverableVersionListSchema,
  DeliverableVersionSchema,
  StateConflictErrorSchema,
  ValidationErrorSchema,
  WORKBENCH_ERROR_CODES,
  WorkbenchErrorSchema,
  type DeliverableVersion,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY, workspaceStorageKey } from '../src/workbench/storage.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  readRecordsStore,
  writeRecordsStore,
  type WorkbenchRecordsData,
} from '../src/workbench/records-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_DELIVERABLE_IDS,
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

const TOKEN = 'deliverable-versions-api-token'
let now = '2026-12-10T00:00:00.000Z'

afterEach(() => {
  forgetAccessToken()
  now = '2026-12-10T00:00:00.000Z'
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
const F2_DEL = WORKBENCH_DELIVERABLE_IDS.f2.material
const HANDLER1 = WORKBENCH_ACTOR_IDS.handler1
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2

function versionIdOf(versionNumber: number): string {
  return `f4000000-0000-4000-8000-${String(versionNumber).padStart(12, '0')}`
}

interface VersionSpec {
  readonly versionNumber: number
  readonly markdown: string
  readonly note?: string | null
}

/** 直接经真实初始化入口写入种子后，为工作区 C 的核查材料安装确定版本集合。 */
async function installVersions(
  local: MemoryStorage,
  specs: readonly VersionSpec[],
  options: { readonly deliverableRevision?: number } = {},
) {
  const fetchImpl = makeFetch(HANDLER2, local).fetch
  await request(fetchImpl, `/api/workbench/workspaces/${C_WS}`)
  const base = readWorkspaceData(C_WS, { storage: local, now }).data!
  const original = base.deliverables.find((item) => item.id === C_DEL)!
  const versions: DeliverableVersion[] = specs.map((spec) =>
    DeliverableVersionSchema.parse({
      id: versionIdOf(spec.versionNumber),
      deliverableId: C_DEL,
      workspaceId: C_WS,
      versionNumber: spec.versionNumber,
      note: spec.note ?? null,
      content: { kind: 'markdown', markdown: spec.markdown },
      savedBy: { id: HANDLER2, displayName: '吴磊', kind: 'user' },
      createdAt: new Date(Date.UTC(2026, 2, 1, 0, spec.versionNumber, 0)).toISOString(),
    }),
  )
  const latest = versions[versions.length - 1]!
  const deliverableRevision = options.deliverableRevision ?? 4
  writeWorkspaceData(
    C_WS,
    {
      ...base,
      deliverables: base.deliverables.map((item) =>
        item.id === C_DEL
          ? {
              ...original,
              latestVersionId: latest.id,
              latestVersionNumber: latest.versionNumber,
              revision: deliverableRevision,
            }
          : item,
      ),
      versions,
    },
    { storage: local, now },
  )
  return { versions, latest, deliverableRevision }
}

const THREE_SPECS: readonly VersionSpec[] = [
  { versionNumber: 1, markdown: '# 第一版正文', note: '初稿' },
  { versionNumber: 2, markdown: '# 第二版正文', note: '补充核查' },
  { versionNumber: 3, markdown: '# 第三版正文', note: '最终稿' },
]

describe('GET/DELETE /api/workbench/deliverables/:deliverableId/versions/:versionId', () => {
  it('读取单个历史版本：权限同工作区，跨成果或不存在 404', async () => {
    const local = new MemoryStorage()
    await installVersions(local, THREE_SPECS)
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    const got = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(2)}`,
    )
    expect(got.res.status).toBe(200)
    const version = DeliverableVersionSchema.parse(got.body)
    expect(version).toMatchObject({
      id: versionIdOf(2),
      deliverableId: C_DEL,
      versionNumber: 2,
      note: '补充核查',
      content: { kind: 'markdown', markdown: '# 第二版正文' },
    })

    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    expect(
      (
        await request(
          supervisorFetch,
          `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}`,
        )
      ).res.status,
    ).toBe(200)

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    const hidden = await request(
      handler1Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}`,
    )
    expect(hidden.res.status).toBe(404)
    expect(WorkbenchErrorSchema.parse(hidden.body).code).toBe(
      WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
    )

    const missing = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/00000000-0000-4000-8000-0000000000ff`,
    )
    expect(missing.res.status).toBe(404)

    // 已结案只读工作区仍可读取历史版本
    const f2 = await request(
      handler1Fetch,
      `/api/workbench/deliverables/${F2_DEL}/versions/${WORKBENCH_VERSION_IDS.f2.materialV1}`,
    )
    expect(f2.res.status).toBe(200)

    // 版本与成果归属不符（主管对 F2 可见，但 v1 不属于 F2 成果）404
    const mismatched = await request(
      supervisorFetch,
      `/api/workbench/deliverables/${F2_DEL}/versions/${versionIdOf(1)}`,
    )
    expect(mismatched.res.status).toBe(404)
  })

  it('删除非最新历史版本：不改变最新版本、版本号不复用，最新版本/冲突/权限边界', async () => {
    const local = new MemoryStorage()
    const installed = await installVersions(local, THREE_SPECS)
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    now = '2026-12-10T03:00:00.000Z'

    const removed = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(2)}`,
      { method: 'DELETE', body: { expectedRevision: installed.deliverableRevision } },
    )
    expect(removed.res.status).toBe(200)
    expect(DeliverableVersionDeletedSchema.parse(removed.body)).toEqual({
      id: versionIdOf(2),
      deliverableId: C_DEL,
      removed: true,
    })

    const detail = DeliverableDetailSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    expect(detail).toMatchObject({
      latestVersionId: installed.latest.id,
      latestVersionNumber: 3,
      versionCount: 2,
      revision: installed.deliverableRevision + 1,
      updatedAt: now,
    })
    expect(detail.latestVersion?.content).toEqual({
      kind: 'markdown',
      markdown: '# 第三版正文',
    })
    const versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions.map((item) => item.versionNumber)).toEqual([1, 3])
    expect(versions.find((item) => item.versionNumber === 1)?.content).toEqual({
      kind: 'markdown',
      markdown: '# 第一版正文',
    })
    expect(
      (
        await request(
          handler2Fetch,
          `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(2)}`,
        )
      ).res.status,
    ).toBe(404)

    // 删除后保存新版本：版本号取历史最大值 + 1（不落入刚删掉的 v2）
    const saved = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: installed.latest.id,
        content: { kind: 'markdown', markdown: '# 第四版正文' },
        expectedRevision: installed.deliverableRevision + 1,
      },
    })
    expect(saved.res.status).toBe(201)
    expect(DeliverableVersionSchema.parse(saved.body).versionNumber).toBe(4)

    // 最新版本不可单独删除
    const latestId = DeliverableVersionSchema.parse(saved.body).id
    const latestDelete = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${latestId}`,
      { method: 'DELETE', body: { expectedRevision: installed.deliverableRevision + 2 } },
    )
    expect(latestDelete.res.status).toBe(409)
    const latestBody = StateConflictErrorSchema.parse(latestDelete.body)
    expect(latestBody.code).toBe(WORKBENCH_ERROR_CODES.STATE_CONFLICT)
    expect(latestBody.message).toContain('最新版本')

    // 过期 expectedRevision 409 STATE_CONFLICT 附当前 revision
    const stale = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}`,
      { method: 'DELETE', body: { expectedRevision: 4 } },
    )
    expect(stale.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(stale.body)).toMatchObject({
      code: WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      revision: installed.deliverableRevision + 2,
    })

    // 权限：非承办主管 403；无权 handler 404；已结案承办人 403
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const forbidden = await request(
      supervisorFetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}`,
      { method: 'DELETE', body: { expectedRevision: installed.deliverableRevision + 2 } },
    )
    expect(forbidden.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(forbidden.body).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    expect(
      (
        await request(handler1Fetch, `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}`, {
          method: 'DELETE',
          body: { expectedRevision: installed.deliverableRevision + 2 },
        })
      ).res.status,
    ).toBe(404)
    expect(
      (
        await request(handler1Fetch, `/api/workbench/deliverables/${F2_DEL}/versions/${WORKBENCH_VERSION_IDS.f2.materialV1}`, {
          method: 'DELETE',
          body: { expectedRevision: 1 },
        })
      ).res.status,
    ).toBe(403)

    // 校验失败 400
    for (const body of [{}, { expectedRevision: 0 }, { expectedRevision: 9, extra: 1 }]) {
      const invalid = await request(
        handler2Fetch,
        `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}`,
        { method: 'DELETE', body },
      )
      expect(invalid.res.status).toBe(400)
      ValidationErrorSchema.parse(invalid.body)
    }
    // 目标版本不存在 404
    const missing = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(99)}`,
      { method: 'DELETE', body: { expectedRevision: installed.deliverableRevision + 2 } },
    )
    expect(missing.res.status).toBe(404)
  })
})

describe('POST /api/workbench/deliverables/:deliverableId/versions/:versionId/restore', () => {
  it('追加式恢复：复制旧版本内容生成新版本、版本说明「恢复自 vN」、不改写历史版本', async () => {
    const local = new MemoryStorage()
    const installed = await installVersions(local, THREE_SPECS)
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    now = '2026-12-10T04:00:00.000Z'

    const restoredRes = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}/restore`,
      { method: 'POST', body: { expectedRevision: installed.deliverableRevision } },
    )
    expect(restoredRes.res.status).toBe(200)
    const restored = DeliverableVersionSchema.parse(restoredRes.body)
    expect(restored).toMatchObject({
      deliverableId: C_DEL,
      workspaceId: C_WS,
      versionNumber: 4,
      note: '恢复自 v1',
      content: { kind: 'markdown', markdown: '# 第一版正文' },
      savedBy: { id: HANDLER2, displayName: '吴磊', kind: 'user' },
      createdAt: now,
    })
    expect(restored.id).not.toBe(versionIdOf(1))

    const detail = DeliverableDetailSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    expect(detail).toMatchObject({
      latestVersionId: restored.id,
      latestVersionNumber: 4,
      versionCount: 4,
      revision: installed.deliverableRevision + 1,
      updatedAt: now,
    })
    expect(detail.latestVersion).toEqual(restored)

    const versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions.map((item) => item.versionNumber)).toEqual([1, 2, 3, 4])
    // 历史版本内容与版本说明未被改写
    for (const original of installed.versions) {
      expect(versions.find((item) => item.id === original.id)).toEqual(original)
    }
    expect(versions[3]).toEqual(restored)
  })

  it('50 版上限阻止恢复并提示导出或删除旧版本；删除非最新历史版本后保留数下降可再恢复，版本号取历史最大值 + 1', async () => {
    const local = new MemoryStorage()
    const specs: VersionSpec[] = Array.from({ length: 50 }, (_, index) => ({
      versionNumber: index + 1,
      markdown: `第 ${index + 1} 版正文`,
      note: `第 ${index + 1} 版`,
    }))
    const installed = await installVersions(local, specs, { deliverableRevision: 7 })
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    now = '2026-12-10T05:00:00.000Z'

    const blocked = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}/restore`,
      { method: 'POST', body: { expectedRevision: installed.deliverableRevision } },
    )
    expect(blocked.res.status).toBe(409)
    const limitError = DeliverableLimitReachedErrorSchema.parse(blocked.body)
    expect(limitError.code).toBe(WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED)
    expect(limitError.message).toContain('请先导出或删除旧版本')
    let versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions).toHaveLength(50)

    // 删除一个非最新历史版本 → 保留数降至 49
    const deleted = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(2)}`,
      { method: 'DELETE', body: { expectedRevision: installed.deliverableRevision } },
    )
    expect(deleted.res.status).toBe(200)
    versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions).toHaveLength(49)

    // 保留数下降后恢复成功：新版本号取历史最大值 50 + 1，不重用 2
    const restoredRes = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}/restore`,
      { method: 'POST', body: { expectedRevision: installed.deliverableRevision + 1 } },
    )
    expect(restoredRes.res.status).toBe(200)
    const restored = DeliverableVersionSchema.parse(restoredRes.body)
    expect(restored.versionNumber).toBe(51)
    expect(restored.note).toBe('恢复自 v1')
    expect(restored.content).toEqual({ kind: 'markdown', markdown: '第 1 版正文' })

    // 再次达到 50 版后显式保存也被阻止
    const saveBlocked = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions`,
      {
        method: 'POST',
        body: {
          baseVersionId: restored.id,
          content: { kind: 'markdown', markdown: '第 52 版正文' },
          expectedRevision: installed.deliverableRevision + 2,
        },
      },
    )
    expect(saveBlocked.res.status).toBe(409)
    expect(DeliverableLimitReachedErrorSchema.parse(saveBlocked.body).code).toBe(
      WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED,
    )
  })

  it('恢复冲突与权限边界：过期 revision 409、目标缺失 404、只读 403、校验失败 400、最新版本不可恢复', async () => {
    const local = new MemoryStorage()
    const installed = await installVersions(local, THREE_SPECS)
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)

    const stale = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}/restore`,
      { method: 'POST', body: { expectedRevision: 3 } },
    )
    expect(stale.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(stale.body)).toMatchObject({
      code: WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      revision: installed.deliverableRevision,
    })

    const latestRestore = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(3)}/restore`,
      { method: 'POST', body: { expectedRevision: installed.deliverableRevision } },
    )
    expect(latestRestore.res.status).toBe(409)

    const missing = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(99)}/restore`,
      { method: 'POST', body: { expectedRevision: installed.deliverableRevision } },
    )
    expect(missing.res.status).toBe(404)

    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const forbidden = await request(
      supervisorFetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}/restore`,
      { method: 'POST', body: { expectedRevision: installed.deliverableRevision } },
    )
    expect(forbidden.res.status).toBe(403)

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    expect(
      (
        await request(
          handler1Fetch,
          `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}/restore`,
          { method: 'POST', body: { expectedRevision: installed.deliverableRevision } },
        )
      ).res.status,
    ).toBe(404)
    expect(
      (
        await request(
          handler1Fetch,
          `/api/workbench/deliverables/${F2_DEL}/versions/${WORKBENCH_VERSION_IDS.f2.materialV1}/restore`,
          { method: 'POST', body: { expectedRevision: 1 } },
        )
      ).res.status,
    ).toBe(403)

    for (const body of [{}, { expectedRevision: 0 }, { expectedRevision: 4, extra: 1 }]) {
      const invalid = await request(
        handler2Fetch,
        `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}/restore`,
        { method: 'POST', body },
      )
      expect(invalid.res.status).toBe(400)
      ValidationErrorSchema.parse(invalid.body)
    }

    const versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions.map((item) => item.versionNumber)).toEqual([1, 2, 3])
    expect(versions.find((item) => item.versionNumber === 3)?.id).toBe(versionIdOf(3))
  })
})

describe('DELETE /api/workbench/deliverables/:deliverableId', () => {
  it('仅允许删除手动新建且从未保存过版本的空白成果；已有版本或非手动成果返回 DELIVERABLE_NOT_EMPTY', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    now = '2026-12-10T06:00:00.000Z'
    const created = DeliverableSchema.parse(
      (
        await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
          method: 'POST',
          body: { title: '空白现场记录', kind: 'markdown' },
        })
      ).body,
    )
    expect(created).toMatchObject({ origin: 'manual', latestVersionNumber: 0, latestVersionId: null })

    // 种子成果（origin=seed，已有版本）返回 DELIVERABLE_NOT_EMPTY
    const seedDelete = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`, {
      method: 'DELETE',
      body: { expectedRevision: 1 },
    })
    expect(seedDelete.res.status).toBe(409)
    const seedError = DeliverableNotEmptyErrorSchema.parse(seedDelete.body)
    expect(seedError.code).toBe(WORKBENCH_ERROR_CODES.DELIVERABLE_NOT_EMPTY)
    expect(
      (
        await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}`)
      ).res.status,
    ).toBe(200)

    // 手动成果保存过版本后不可整份删除
    const manualWithVersion = DeliverableSchema.parse(
      (
        await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
          method: 'POST',
          body: { title: '已有版本记录', kind: 'markdown' },
        })
      ).body,
    )
    const saved = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${manualWithVersion.id}/versions`,
      {
        method: 'POST',
        body: {
          baseVersionId: null,
          content: { kind: 'markdown', markdown: '已保存正文' },
          expectedRevision: 1,
        },
      },
    )
    expect(saved.res.status).toBe(201)
    const nonEmpty = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${manualWithVersion.id}`,
      { method: 'DELETE', body: { expectedRevision: 2 } },
    )
    expect(nonEmpty.res.status).toBe(409)
    expect(DeliverableNotEmptyErrorSchema.parse(nonEmpty.body).code).toBe(
      WORKBENCH_ERROR_CODES.DELIVERABLE_NOT_EMPTY,
    )

    // 过期 revision：改名后旧 revision 删除空白成果 409 STATE_CONFLICT
    const renamed = await request(handler2Fetch, `/api/workbench/deliverables/${created.id}`, {
      method: 'PATCH',
      body: { title: '空白现场记录（改名）', expectedRevision: 1 },
    })
    expect(renamed.res.status).toBe(200)
    const stale = await request(handler2Fetch, `/api/workbench/deliverables/${created.id}`, {
      method: 'DELETE',
      body: { expectedRevision: 1 },
    })
    expect(stale.res.status).toBe(409)
    expect(StateConflictErrorSchema.parse(stale.body)).toMatchObject({
      code: WORKBENCH_ERROR_CODES.STATE_CONFLICT,
      revision: 2,
    })

    // 空白手动成果删除成功：列表/详情/版本均不可再读
    const deleted = await request(handler2Fetch, `/api/workbench/deliverables/${created.id}`, {
      method: 'DELETE',
      body: { expectedRevision: 2 },
    })
    expect(deleted.res.status).toBe(200)
    expect(DeliverableDeletedSchema.parse(deleted.body)).toEqual({
      id: created.id,
      removed: true,
    })
    const list = (
      await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`)
    ).body as Array<{ id: string }>
    expect(list.some((item) => item.id === created.id)).toBe(false)
    expect(
      (await request(handler2Fetch, `/api/workbench/deliverables/${created.id}`)).res.status,
    ).toBe(404)
    expect(
      (
        await request(
          handler2Fetch,
          `/api/workbench/deliverables/${created.id}/versions`,
        )
      ).res.status,
    ).toBe(404)
    // 工作区存储仍可读
    expect(local.getItem(workspaceStorageKey(C_WS))).not.toBeNull()
  })

  it('删除空成果的权限与校验边界：只读 403、无权 404、非法 body 400', async () => {
    const local = new MemoryStorage()
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    const created = DeliverableSchema.parse(
      (
        await request(handler2Fetch, `/api/workbench/workspaces/${C_WS}/deliverables`, {
          method: 'POST',
          body: { title: '待删空白成果', kind: 'table' },
        })
      ).body,
    )

    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const forbidden = await request(supervisorFetch, `/api/workbench/deliverables/${created.id}`, {
      method: 'DELETE',
      body: { expectedRevision: 1 },
    })
    expect(forbidden.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(forbidden.body).code).toBe(WORKBENCH_ERROR_CODES.FORBIDDEN)

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    expect(
      (
        await request(handler1Fetch, `/api/workbench/deliverables/${created.id}`, {
          method: 'DELETE',
          body: { expectedRevision: 1 },
        })
      ).res.status,
    ).toBe(404)
    // 已结案只读：即便已有版本也先按权限拒绝 403
    expect(
      (
        await request(handler1Fetch, `/api/workbench/deliverables/${F2_DEL}`, {
          method: 'DELETE',
          body: { expectedRevision: 1 },
        })
      ).res.status,
    ).toBe(403)

    for (const body of [{}, { expectedRevision: 0 }, { expectedRevision: 1, extra: 1 }]) {
      const invalid = await request(handler2Fetch, `/api/workbench/deliverables/${created.id}`, {
        method: 'DELETE',
        body,
      })
      expect(invalid.res.status).toBe(400)
      ValidationErrorSchema.parse(invalid.body)
    }
    const badJson = await request(handler2Fetch, `/api/workbench/deliverables/${created.id}`, {
      method: 'DELETE',
      body: '{"expectedRevision":',
    })
    expect(badJson.res.status).toBe(400)

    // 非法 body 后成果仍在
    expect(
      (await request(handler2Fetch, `/api/workbench/deliverables/${created.id}`)).res.status,
    ).toBe(200)
  })
})

describe('多标签权限优先与冲突另存（#215）', () => {
  function mutateRecords(
    local: MemoryStorage,
    updater: (data: WorkbenchRecordsData) => WorkbenchRecordsData,
  ): void {
    const read = readRecordsStore({ storage: local, now })
    writeRecordsStore(updater(read.data), { storage: local, now })
  }

  it('线索已结案优先于版本冲突：保存/恢复/删除写前重读拒绝 403 并提示权限优先文案，不新增版本', async () => {
    const local = new MemoryStorage()
    const installed = await installVersions(local, THREE_SPECS)
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)
    mutateRecords(local, (data) => ({
      ...data,
      clues: data.clues.map((clue) =>
        clue.workspaceId === C_WS
          ? {
              ...clue,
              status: 'closed',
              closeReason: { kind: 'invalid', note: null },
              closeDisposition: { kind: 'archived', detail: null },
              closedAt: now,
              closedBy: WORKBENCH_ACTOR_IDS.supervisor,
              revision: clue.revision + 1,
              updatedAt: now,
            }
          : clue,
      ),
    }))

    const staleSave = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: WORKBENCH_VERSION_IDS.c.materialV1,
        content: { kind: 'markdown', markdown: '结案后冲突另存' },
        note: '基于 v1 编辑，冲突另存',
        expectedRevision: installed.deliverableRevision,
      },
    })
    expect(staleSave.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(staleSave.body)).toMatchObject({
      code: WORKBENCH_ERROR_CODES.FORBIDDEN,
      message: '你已不是当前承办人或记录已只读',
    })

    const staleRestore = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}/restore`,
      { method: 'POST', body: { expectedRevision: installed.deliverableRevision } },
    )
    expect(staleRestore.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(staleRestore.body).message).toBe(
      '你已不是当前承办人或记录已只读',
    )

    const staleDelete = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(2)}`,
      { method: 'DELETE', body: { expectedRevision: installed.deliverableRevision } },
    )
    expect(staleDelete.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(staleDelete.body).message).toBe(
      '你已不是当前承办人或记录已只读',
    )

    const versions = DeliverableVersionListSchema.parse(
      (await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(versions).toHaveLength(3)
  })

  it('被转派走后优先 404 而非版本冲突；未失权时冲突另存按最新基准追加并带冲突附注', async () => {
    const local = new MemoryStorage()
    const installed = await installVersions(local, THREE_SPECS)
    const { fetch: handler2Fetch } = makeFetch(HANDLER2, local)

    // 以最新版本 v3 为基准冲突另存：追加 v4，不影响历史版本
    const saved = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: installed.latest.id,
        content: { kind: 'markdown', markdown: '# 冲突另存 v4' },
        note: '基于 v1 编辑，冲突另存',
        expectedRevision: installed.deliverableRevision,
      },
    })
    expect(saved.res.status).toBe(201)
    const v4 = DeliverableVersionSchema.parse(saved.body)
    expect(v4).toMatchObject({
      versionNumber: 4,
      note: '基于 v1 编辑，冲突另存',
      content: { kind: 'markdown', markdown: '# 冲突另存 v4' },
    })

    // 他页把线索转派走：原承办人写前重读 404，而不是基于旧基准的 409 VERSION_CONFLICT
    mutateRecords(local, (data) => ({
      ...data,
      clues: data.clues.map((clue) =>
        clue.workspaceId === C_WS
          ? {
              ...clue,
              assigneeId: HANDLER1,
              revision: clue.revision + 1,
              updatedAt: now,
            }
          : clue,
      ),
    }))
    const staleSave = await request(handler2Fetch, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: installed.latest.id,
        content: { kind: 'markdown', markdown: '被转派后的冲突另存' },
        expectedRevision: installed.deliverableRevision,
      },
    })
    expect(staleSave.res.status).toBe(404)
    expect(WorkbenchErrorSchema.parse(staleSave.body).code).toBe(
      WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
    )

    const staleRestore = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(1)}/restore`,
      { method: 'POST', body: { expectedRevision: installed.deliverableRevision + 1 } },
    )
    expect(staleRestore.res.status).toBe(404)

    const staleDelete = await request(
      handler2Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(2)}`,
      { method: 'DELETE', body: { expectedRevision: installed.deliverableRevision + 1 } },
    )
    expect(staleDelete.res.status).toBe(404)

    const stored = readWorkspaceData(C_WS, { storage: local, now }).data!
    expect(stored.versions.map((item) => item.versionNumber)).toEqual([1, 2, 3, 4])
  })
})
