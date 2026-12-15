// 成果三级损坏与配额/不可用降级 API 集成测试（#214 / WB-DELIV-08、09）：
// 真实 demo fetch + 真实存储适配器；经文档化 localStorage 键注入单条损坏与写入配额/不可用错误。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DeliverableDetailSchema,
  DeliverableLimitReachedErrorSchema,
  DeliverableSummaryListSchema,
  DeliverableVersionListSchema,
  DeliverableVersionSchema,
  WORKBENCH_ERROR_CODES,
  WorkbenchErrorSchema,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import {
  DEMO_ACTOR_KEY,
  DemoStorageError,
  readRawValue,
  workspaceStorageKey,
  writeRawValue,
} from '../src/workbench/storage.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_VERSION_IDS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'

class MemoryStorage implements Storage {
  protected map = new Map<string, string>()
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

class ToggleFailStorage extends MemoryStorage {
  failWrites = false
  failReads = false
  blockedKeyPrefix: string | null = null
  mode: 'quota' | 'unavailable' = 'quota'

  override getItem(key: string): string | null {
    if (this.failReads && (this.blockedKeyPrefix === null || key.startsWith(this.blockedKeyPrefix))) {
      throw new Error('storage unavailable')
    }
    return super.getItem(key)
  }

  override setItem(key: string, value: string): void {
    if (this.failWrites && (this.blockedKeyPrefix === null || key.startsWith(this.blockedKeyPrefix))) {
      if (this.mode === 'quota') {
        const error = new Error('quota exceeded')
        error.name = 'QuotaExceededError'
        throw error
      }
      throw new Error('storage unavailable')
    }
    super.setItem(key, value)
  }
}

const TOKEN = 'deliverable-degradation-api-token'
let now = '2026-12-12T00:00:00.000Z'

afterEach(() => {
  forgetAccessToken()
  now = '2026-12-12T00:00:00.000Z'
  vi.restoreAllMocks()
})

function makeFetch(actorId: string | undefined, sharedLocal: Storage) {
  rememberAccessToken(TOKEN)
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
    localStorage: sharedLocal,
    sessionStorage: session,
    now: () => now,
  })
  return { fetch: fetchImpl, realFetch }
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
  let body: unknown
  try {
    body = await res.json()
  } catch {
    body = null
  }
  return { res, body }
}

const C_WS = WORKBENCH_WORKSPACE_IDS.c
const C_DEL = WORKBENCH_DELIVERABLE_IDS.c.material
const C_V1 = WORKBENCH_VERSION_IDS.c.materialV1
const D_WS = WORKBENCH_WORKSPACE_IDS.d
const D_MATERIAL = WORKBENCH_DELIVERABLE_IDS.d.material
const D_POINTS = WORKBENCH_DELIVERABLE_IDS.d.points
const D_FILING = WORKBENCH_DELIVERABLE_IDS.d.filingForm
const HANDLER1 = WORKBENCH_ACTOR_IDS.handler1
const HANDLER2 = WORKBENCH_ACTOR_IDS.handler2

function versionIdOf(versionNumber: number): string {
  return `f6000000-0000-4000-8000-${String(versionNumber).padStart(12, '0')}`
}

function mutateWorkspaceRaw(storage: Storage, workspaceId: string, mutate: (data: Record<string, unknown>) => void): void {
  const key = workspaceStorageKey(workspaceId)
  const raw = readRawValue(key, storage)
  if (raw === null) throw new Error('workspace key missing')
  const parsed = JSON.parse(raw) as { data: Record<string, unknown> }
  mutate(parsed.data)
  writeRawValue(key, JSON.stringify(parsed), storage)
}

/** 安装 3 个健康版本，便于后续定向改坏其中一条。 */
async function installThreeVersions(local: Storage): Promise<void> {
  const { fetch: fetchImpl } = makeFetch(HANDLER2, local)
  await request(fetchImpl, `/api/workbench/workspaces/${C_WS}`)
  const base = readWorkspaceData(C_WS, { storage: local, now }).data!
  const original = base.deliverables.find((item) => item.id === C_DEL)!
  const versions = [1, 2, 3].map((versionNumber) =>
    DeliverableVersionSchema.parse({
      id: versionIdOf(versionNumber),
      deliverableId: C_DEL,
      workspaceId: C_WS,
      versionNumber,
      note: `第 ${versionNumber} 版说明`,
      content: { kind: 'markdown', markdown: `# 第 ${versionNumber} 版正文\n\n内容 ${versionNumber}` },
      savedBy: { id: HANDLER2, displayName: '吴磊', kind: 'user' },
      createdAt: `2026-03-01T0${versionNumber}:00:00.000Z`,
    }),
  )
  const latest = versions[2]!
  writeWorkspaceData(
    C_WS,
    {
      ...base,
      deliverables: base.deliverables.map((item) =>
        item.id === C_DEL
          ? {
              ...original,
              latestVersionId: latest.id,
              latestVersionNumber: 3,
              revision: 4,
              updatedAt: latest.createdAt,
            }
          : item,
      ),
      versions,
    },
    { storage: local, now },
  )
}

describe('单条成果/版本损坏只降级该条（WB-DELIV-08）', () => {
  it('成果元数据损坏：列表保留该项标 corrupted，详情返回 corrupted 占位且不携带损坏正文，其他成果正常', async () => {
    const local = new MemoryStorage()
    const { fetch: fetchImpl } = makeFetch(HANDLER1, local)
    expect((await request(fetchImpl, `/api/workbench/workspaces/${D_WS}`)).res.status).toBe(200)
    mutateWorkspaceRaw(local, D_WS, (data) => {
      const deliverables = data['deliverables'] as Array<Record<string, unknown>>
      const points = deliverables.find((item) => item['id'] === D_POINTS)!
      points['title'] = 12345
      points['kind'] = { broken: true }
    })

    const list = await request(fetchImpl, `/api/workbench/workspaces/${D_WS}/deliverables`)
    expect(list.res.status).toBe(200)
    const summaries = DeliverableSummaryListSchema.parse(list.body)
    expect(summaries).toHaveLength(3)
    expect(summaries.find((item) => item.id === D_POINTS)).toMatchObject({
      id: D_POINTS,
      corrupted: true,
    })
    expect(summaries.find((item) => item.id === D_MATERIAL)?.corrupted).toBe(false)
    expect(summaries.find((item) => item.id === D_FILING)?.corrupted).toBe(false)

    const detail = await request(fetchImpl, `/api/workbench/deliverables/${D_POINTS}`)
    expect(detail.res.status).toBe(200)
    const parsed = DeliverableDetailSchema.parse(detail.body)
    expect(parsed).toMatchObject({
      id: D_POINTS,
      corrupted: true,
      latestVersion: null,
      versionCount: 2,
    })
    expect(JSON.stringify(detail.body)).not.toContain('broken')
    expect(JSON.stringify(detail.body)).not.toContain('12345')

    // 同键其他成果仍可正常读取正文
    const materialDetail = DeliverableDetailSchema.parse(
      (await request(fetchImpl, `/api/workbench/deliverables/${D_MATERIAL}`)).body,
    )
    expect(materialDetail.corrupted).toBe(false)
    expect(materialDetail.latestVersion?.versionNumber).toBe(3)

    const filingDetail = DeliverableDetailSchema.parse(
      (await request(fetchImpl, `/api/workbench/deliverables/${D_FILING}`)).body,
    )
    expect(filingDetail.corrupted).toBe(false)
    expect(filingDetail.latestVersion?.versionNumber).toBe(2)
  })

  it('最新正文损坏：详情 corrupted 且无正文；版本列表保留损坏版本标记且不带损坏正文；单独读取/恢复被拒', async () => {
    const local = new MemoryStorage()
    await installThreeVersions(local)
    mutateWorkspaceRaw(local, C_WS, (data) => {
      const versions = data['versions'] as Array<Record<string, unknown>>
      const v3 = versions.find((item) => item['id'] === versionIdOf(3))!
      ;(v3['content'] as Record<string, unknown>)['markdown'] = 123
      v3['note'] = '损坏版本不应泄露'
    })
    const { fetch: fetchImpl } = makeFetch(HANDLER2, local)

    const detail = DeliverableDetailSchema.parse(
      (await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    expect(detail).toMatchObject({
      latestVersionId: versionIdOf(3),
      latestVersionNumber: 3,
      latestVersion: null,
      versionCount: 3,
      corrupted: true,
    })

    const list = await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}/versions`)
    expect(list.res.status).toBe(200)
    const entries = DeliverableVersionListSchema.parse(list.body)
    expect(entries).toHaveLength(3)
    const healthy = entries.filter((item) => !item.corrupted)
    expect(healthy.map((item) => item.versionNumber)).toEqual([1, 2])
    const corrupted = entries.find((item) => item.corrupted === true)!
    expect(corrupted).toMatchObject({
      id: versionIdOf(3),
      deliverableId: C_DEL,
      versionNumber: 3,
      corrupted: true,
    })
    expect(JSON.stringify(list.body)).not.toContain('123')
    expect(JSON.stringify(list.body)).not.toContain('损坏版本不应泄露')
    expect((corrupted as { content?: unknown }).content).toEqual({ kind: 'markdown', markdown: '' })

    const single = await request(
      fetchImpl,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(3)}`,
    )
    expect(single.res.status).not.toBe(200)
    expect(JSON.stringify(single.body)).not.toContain('123')

    const restore = await request(
      fetchImpl,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(3)}/restore`,
      { method: 'POST', body: { expectedRevision: detail.revision } },
    )
    expect(restore.res.status).toBeGreaterThanOrEqual(400)
  })

  it('单个历史版本损坏：标 corrupted，禁用预览/恢复/下载，仅当前承办人可删除；删除后其余版本不受影响', async () => {
    const local = new MemoryStorage()
    await installThreeVersions(local)
    mutateWorkspaceRaw(local, C_WS, (data) => {
      const versions = data['versions'] as Array<Record<string, unknown>>
      const v2 = versions.find((item) => item['id'] === versionIdOf(2))!
      ;(v2['content'] as Record<string, unknown>)['markdown'] = { broken: true }
    })
    const { fetch: fetchImpl } = makeFetch(HANDLER2, local)

    const list = await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}/versions`)
    const entries = DeliverableVersionListSchema.parse(list.body)
    const corrupted = entries.find((item) => item.corrupted === true)!
    expect(corrupted).toMatchObject({
      id: versionIdOf(2),
      versionNumber: 2,
      corrupted: true,
    })
    expect(JSON.stringify(list.body)).not.toContain('broken')

    const detail = DeliverableDetailSchema.parse(
      (await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    expect(detail.corrupted).toBe(false)
    expect(detail.versionCount).toBe(3)

    // 只读主管不能删除；无权人员 404；当前承办人可删
    const { fetch: supervisorFetch } = makeFetch(undefined, local)
    const readonlyDelete = await request(
      supervisorFetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(2)}`,
      { method: 'DELETE', body: { expectedRevision: detail.revision } },
    )
    expect(readonlyDelete.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(readonlyDelete.body).code).toBe(
      WORKBENCH_ERROR_CODES.FORBIDDEN,
    )

    const { fetch: handler1Fetch } = makeFetch(HANDLER1, local)
    const hiddenDelete = await request(
      handler1Fetch,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(2)}`,
      { method: 'DELETE', body: { expectedRevision: detail.revision } },
    )
    expect(hiddenDelete.res.status).toBe(404)

    const deleted = await request(
      fetchImpl,
      `/api/workbench/deliverables/${C_DEL}/versions/${versionIdOf(2)}`,
      { method: 'DELETE', body: { expectedRevision: detail.revision } },
    )
    expect(deleted.res.status).toBe(200)
    const afterEntries = DeliverableVersionListSchema.parse(
      (await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}/versions`)).body,
    )
    expect(afterEntries.map((item) => item.versionNumber)).toEqual([1, 3])
    expect(afterEntries.every((item) => !item.corrupted)).toBe(true)
    const stored = readWorkspaceData(C_WS, { storage: local, now }).data!
    expect(stored.versions.map((item) => item.versionNumber)).toEqual([1, 3])
    expect(stored.deliverables.find((item) => item.id === C_DEL)?.latestVersionNumber).toBe(3)
  })

  it('最新正文损坏可重置：保存追加新版本且不改写历史损坏原文；达到 50 版上限仍阻止', async () => {
    const local = new MemoryStorage()
    await installThreeVersions(local)
    mutateWorkspaceRaw(local, C_WS, (data) => {
      const versions = data['versions'] as Array<Record<string, unknown>>
      const v3 = versions.find((item) => item['id'] === versionIdOf(3))!
      ;(v3['content'] as Record<string, unknown>)['markdown'] = 123
    })
    const rawBefore = readRawValue(workspaceStorageKey(C_WS), local)!
    const { fetch: fetchImpl } = makeFetch(HANDLER2, local)
    const detail = DeliverableDetailSchema.parse(
      (await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    expect(detail.corrupted).toBe(true)

    const saved = await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: versionIdOf(3),
        content: { kind: 'markdown', markdown: '# 重置后的新正文' },
        note: '重置为空白模板后保存',
        expectedRevision: detail.revision,
      },
    })
    expect(saved.res.status).toBe(201)
    const version = DeliverableVersionSchema.parse(saved.body)
    expect(version).toMatchObject({ versionNumber: 4, deliverableId: C_DEL })

    const afterDetail = DeliverableDetailSchema.parse(
      (await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    expect(afterDetail).toMatchObject({
      latestVersionId: version.id,
      latestVersionNumber: 4,
      versionCount: 4,
      corrupted: false,
      revision: detail.revision + 1,
    })
    expect(afterDetail.latestVersion?.content).toEqual({
      kind: 'markdown',
      markdown: '# 重置后的新正文',
    })

    // 历史损坏版本原文仍保留、未被改写（raw 聚合里查 v3 原始损坏内容）
    const rawAfter = JSON.parse(readRawValue(workspaceStorageKey(C_WS), local)!) as {
      data: { versions: Array<Record<string, unknown>> }
    }
    const rawV3 = rawAfter.data.versions.find((item) => item['id'] === versionIdOf(3))!
    expect(rawV3['content']).toEqual({ kind: 'markdown', markdown: 123 })
    expect(rawBefore).toContain('"markdown":123')

    // 50 版上限（含损坏版本）：阻止保存第 51 版
    const local50 = new MemoryStorage()
    const { fetch: fetch50 } = makeFetch(HANDLER2, local50)
    await request(fetch50, `/api/workbench/workspaces/${C_WS}`)
    const base = readWorkspaceData(C_WS, { storage: local50, now }).data!
    const original = base.deliverables.find((item) => item.id === C_DEL)!
    const rawVersions: unknown[] = Array.from({ length: 50 }, (_, index) => {
      const n = index + 1
      return DeliverableVersionSchema.parse({
        id: versionIdOf(n),
        deliverableId: C_DEL,
        workspaceId: C_WS,
        versionNumber: n,
        note: `v${n}`,
        content: { kind: 'markdown', markdown: `正文 ${n}` },
        savedBy: { id: HANDLER2, displayName: '吴磊', kind: 'user' },
        createdAt: `2026-03-01T00:00:${String(n).padStart(2, '0')}.000Z`,
      })
    })
    ;(rawVersions[49] as Record<string, unknown>)['content'] = { kind: 'markdown', markdown: 123 }
    const rawAggregate = JSON.parse(readRawValue(workspaceStorageKey(C_WS), local50)!) as {
      data: Record<string, unknown>
    }
    rawAggregate.data['deliverables'] = [
      {
        ...original,
        latestVersionId: versionIdOf(50),
        latestVersionNumber: 50,
        revision: 6,
      },
    ]
    rawAggregate.data['versions'] = rawVersions
    writeRawValue(workspaceStorageKey(C_WS), JSON.stringify(rawAggregate), local50)

    const detail50 = DeliverableDetailSchema.parse(
      (await request(fetch50, `/api/workbench/deliverables/${C_DEL}`)).body,
    )
    expect(detail50.corrupted).toBe(true)
    expect(detail50.versionCount).toBe(50)
    const blocked = await request(fetch50, `/api/workbench/deliverables/${C_DEL}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: versionIdOf(50),
        content: { kind: 'markdown', markdown: '第 51 版' },
        expectedRevision: detail50.revision,
      },
    })
    expect(blocked.res.status).toBe(409)
    expect(DeliverableLimitReachedErrorSchema.parse(blocked.body).code).toBe(
      WORKBENCH_ERROR_CODES.DELIVERABLE_LIMIT_REACHED,
    )
    expect(readWorkspaceData(C_WS, { storage: local50, now }).data!.versions).toHaveLength(49)
  })
})

describe('损坏成果的删除与重置规则（WB-DELIV-08）', () => {
  it('手动新建且从未保存过版本的损坏成果可删除；已有版本的损坏成果拒绝整份删除', async () => {
    const local = new MemoryStorage()
    const { fetch: fetchImpl } = makeFetch(HANDLER2, local)
    now = '2026-12-12T03:00:00.000Z'
    const created = await request(fetchImpl, `/api/workbench/workspaces/${C_WS}/deliverables`, {
      method: 'POST',
      body: { title: '临时空白成果', kind: 'markdown' },
    })
    expect(created.res.status).toBe(201)
    const createdId = (created.body as { id: string }).id

    mutateWorkspaceRaw(local, C_WS, (data) => {
      const deliverables = data['deliverables'] as Array<Record<string, unknown>>
      const target = deliverables.find((item) => item['id'] === createdId)!
      target['title'] = { broken: true }
    })

    const detail = DeliverableDetailSchema.parse(
      (await request(fetchImpl, `/api/workbench/deliverables/${createdId}`)).body,
    )
    expect(detail).toMatchObject({
      id: createdId,
      origin: 'manual',
      latestVersionId: null,
      latestVersionNumber: 0,
      versionCount: 0,
      corrupted: true,
    })
    const deleted = await request(fetchImpl, `/api/workbench/deliverables/${createdId}`, {
      method: 'DELETE',
      body: { expectedRevision: detail.revision },
    })
    expect(deleted.res.status).toBe(200)
    const rawAfter = JSON.parse(readRawValue(workspaceStorageKey(C_WS), local)!) as {
      data: { deliverables: Array<Record<string, unknown>> }
    }
    expect(rawAfter.data.deliverables.some((item) => item['id'] === createdId)).toBe(false)
    // 种子成果不受影响
    expect(
      DeliverableDetailSchema.parse(
        (await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}`)).body,
      ).corrupted,
    ).toBe(false)

    // 手动成果保存过版本后损坏元数据：不可整份删除（DELIVERABLE_NOT_EMPTY）
    const created2 = await request(fetchImpl, `/api/workbench/workspaces/${C_WS}/deliverables`, {
      method: 'POST',
      body: { title: '有版本的手动成果', kind: 'markdown' },
    })
    const created2Id = (created2.body as { id: string }).id
    now = '2026-12-12T04:00:00.000Z'
    const saved = await request(fetchImpl, `/api/workbench/deliverables/${created2Id}/versions`, {
      method: 'POST',
      body: {
        baseVersionId: null,
        content: { kind: 'markdown', markdown: '第一版' },
        expectedRevision: 1,
      },
    })
    expect(saved.res.status).toBe(201)
    mutateWorkspaceRaw(local, C_WS, (data) => {
      const deliverables = data['deliverables'] as Array<Record<string, unknown>>
      const target = deliverables.find((item) => item['id'] === created2Id)!
      target['title'] = 999
    })
    const detail2 = DeliverableDetailSchema.parse(
      (await request(fetchImpl, `/api/workbench/deliverables/${created2Id}`)).body,
    )
    expect(detail2.corrupted).toBe(true)
    const refused = await request(fetchImpl, `/api/workbench/deliverables/${created2Id}`, {
      method: 'DELETE',
      body: { expectedRevision: detail2.revision },
    })
    expect(refused.res.status).toBe(409)
    expect(WorkbenchErrorSchema.parse(refused.body).code).toBe(
      WORKBENCH_ERROR_CODES.DELIVERABLE_NOT_EMPTY,
    )
  })
})

describe('配额不足/存储不可用不伪装成 HTTP 500，抛出结构化 DemoStorageError（WB-DELIV-09）', () => {
  it('写入配额不足：保存版本拒绝并抛出 DemoStorageError(quota_exceeded)，不写入新版本', async () => {
    const local = new ToggleFailStorage()
    const { fetch: fetchImpl } = makeFetch(HANDLER2, local)
    await request(fetchImpl, `/api/workbench/workspaces/${C_WS}`)
    const before = readRawValue(workspaceStorageKey(C_WS), local)
    local.blockedKeyPrefix = workspaceStorageKey(C_WS)
    local.mode = 'quota'
    local.failWrites = true
    let caught: unknown
    try {
      await request(fetchImpl, `/api/workbench/deliverables/${C_DEL}/versions`, {
        method: 'POST',
        body: {
          baseVersionId: C_V1,
          content: { kind: 'markdown', markdown: '配额失败不应写入' },
          expectedRevision: 1,
        },
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DemoStorageError)
    expect((caught as DemoStorageError).reason).toBe('quota_exceeded')
    expect(readRawValue(workspaceStorageKey(C_WS), local)).toBe(before)
  })

  it('存储不可用：读/写均抛出 DemoStorageError(unavailable)，不返回伪 500 响应', async () => {
    const local = new ToggleFailStorage()
    local.failReads = true
    local.failWrites = true
    local.mode = 'unavailable'
    const { fetch: fetchImpl } = makeFetch(HANDLER2, local)
    let caught: unknown
    try {
      await fetchImpl(`http://localhost/api/workbench/actor`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DemoStorageError)
    expect((caught as DemoStorageError).reason).toBe('unavailable')
  })
})
