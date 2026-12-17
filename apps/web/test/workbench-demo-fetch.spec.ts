// 工作台 demo fetch（#199 / 规格 §3、§4、§6）：
// 只接管 /api/workbench/*，其余请求原样交给真实 fetch；访问令牌为空返回 401；
// 身份来自 sessionStorage（缺省/非法回退主管，忽略客户端身份参数）；
// 记录列表按角色投影、视图/快捷/状态/承办人/搜索/分页过滤并稳定排序。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DemoActorSchema,
  HttpErrorSchema,
  WorkbenchRecordSummarySchema,
  WORKBENCH_ERROR_CODES,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY, DEMO_STORAGE_KEYS } from '../src/workbench/storage.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_SEED_ACTORS,
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_SUPERVISION_IDS,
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

const TOKEN = 'demo-access-token'
const H = { authorization: `Bearer ${TOKEN}` }

afterEach(() => {
  forgetAccessToken()
  vi.restoreAllMocks()
})

function makeFetch(
  overrides: {
    realFetch?: ReturnType<typeof vi.fn>
    session?: Storage
    local?: Storage
    token?: string | null
  } = {},
) {
  if (overrides.token === null) forgetAccessToken()
  else rememberAccessToken(overrides.token ?? TOKEN)
  const local = overrides.local ?? new MemoryStorage()
  const session = overrides.session ?? new MemoryStorage()
  const spy =
    overrides.realFetch ??
    vi.fn(async () => new Response(JSON.stringify({ passthrough: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
  const demoFetch = createWorkbenchDemoFetch({
    realFetch: spy as unknown as typeof fetch,
    localStorage: local,
    sessionStorage: session,
    now: () => '2026-12-01T00:00:00.000Z',
  })
  return { fetch: demoFetch, spy, local, session }
}

async function getJson(
  fetchImpl: typeof fetch,
  path: string,
  init: RequestInit = {},
): Promise<{ res: Response; body: unknown }> {
  const res = await fetchImpl(`http://localhost${path}`, {
    method: 'GET',
    ...init,
    headers: { ...H, ...(init.headers ?? {}) },
  })
  const body: unknown = await res.json()
  return { res, body }
}

function summaries(body: unknown) {
  return (body as { items: Array<{ id: string; recordNo: string; recordType: string; status: string }> }).items
}

describe('只接管 /api/workbench/*，其余原样透传真实 fetch', () => {
  it('非工作台请求（/auth、/health、/api/admin、/api/other）逐字节交给真实 fetch 并返回原响应', async () => {
    const { fetch: demoFetch, spy } = makeFetch()
    const paths = ['/auth/me', '/health', '/api/admin/roles', '/api/other', '/api/workbench-not']
    for (const path of paths) {
      const input = `http://localhost${path}?x=1`
      const init: RequestInit = { method: 'POST', body: '{"keep":1}', headers: { 'x-custom': 'y' } }
      const res = await demoFetch(input, init)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ passthrough: true })
    }
    expect(spy).toHaveBeenCalledTimes(paths.length)
    paths.forEach((path, index) => {
      const call = spy.mock.calls[index]
      expect(call?.[0]).toBe(`http://localhost${path}?x=1`)
      expect(call?.[1]).toEqual({ method: 'POST', body: '{"keep":1}', headers: { 'x-custom': 'y' } })
    })
  })

  it('Request 对象形式的非工作台请求也原样透传', async () => {
    const { fetch: demoFetch, spy } = makeFetch()
    const request = new Request('http://localhost/auth/me', { headers: { authorization: 'Bearer x' } })
    const res = await demoFetch(request)
    expect(res.status).toBe(200)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy.mock.calls[0]?.[0]).toBe(request)
    expect(spy.mock.calls[0]?.[1]).toBeUndefined()
  })
})

describe('访问令牌为空返回 401，不返回演示数据', () => {
  it('accessToken() 为空 → 401（HttpErrorSchema 包裹），即使带请求头也不放行、不触碰真实 fetch', async () => {
    const { fetch: demoFetch, spy, local } = makeFetch({ token: null })
    const headerCases: Array<Record<string, string>> = [
      {},
      { authorization: `Bearer ${TOKEN}` },
      { authorization: 'Bearer ' },
      { authorization: 'Basic abc' },
    ]
    for (const headers of headerCases) {
      for (const path of ['/api/workbench/actor', '/api/workbench/records', '/api/workbench/unknown']) {
        const res = await demoFetch(`http://localhost${path}`, { headers })
        expect(res.status).toBe(401)
        expect(res.headers.get('content-type')).toContain('application/json')
        const body = HttpErrorSchema.parse(await res.json())
        expect(body.statusCode).toBe(401)
        expect(body.message.length).toBeGreaterThan(0)
      }
    }
    expect(spy).not.toHaveBeenCalled()
    expect(local.length).toBe(0)
  })

  it('携带非空 Bearer 令牌放行', async () => {
    const { fetch: demoFetch, spy } = makeFetch()
    const { res, body } = await getJson(demoFetch, '/api/workbench/actor')
    expect(res.status).toBe(200)
    expect(DemoActorSchema.parse(body)).toEqual(WORKBENCH_SEED_ACTORS.supervisor)
    // 会话守卫先做一次真实 /auth/me 确认
    expect(spy).toHaveBeenCalledTimes(1)
    expect(String(spy.mock.calls[0]?.[0])).toContain('/auth/me')
  })
})

describe('GET /api/workbench/actor', () => {
  it('缺省回退主管；读取 sessionStorage 中的演示身份；非法值回退主管；忽略客户端身份参数', async () => {
    const { fetch: demoFetch, session } = makeFetch()
    let result = await getJson(demoFetch, '/api/workbench/actor')
    expect(result.res.status).toBe(200)
    expect(DemoActorSchema.parse(result.body)).toEqual(WORKBENCH_SEED_ACTORS.supervisor)

    session.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler1)
    result = await getJson(demoFetch, '/api/workbench/actor?actorId=' + WORKBENCH_ACTOR_IDS.handler2 + '&role=supervisor&userId=x')
    expect(DemoActorSchema.parse(result.body)).toEqual(WORKBENCH_SEED_ACTORS.handler1)

    session.setItem(DEMO_ACTOR_KEY, 'bogus-actor')
    result = await getJson(demoFetch, '/api/workbench/actor')
    expect(DemoActorSchema.parse(result.body)).toEqual(WORKBENCH_SEED_ACTORS.supervisor)

    // 不把身份参数写入存储、不改写已有非法值
    expect(session.getItem(DEMO_ACTOR_KEY)).toBe('bogus-actor')
  })

  it('首次请求自动完成种子初始化，响应为 application/json', async () => {
    const { fetch: demoFetch, local } = makeFetch()
    const res = await demoFetch('http://localhost/api/workbench/actor', { headers: H })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(local.getItem(DEMO_STORAGE_KEYS.meta)).not.toBeNull()
  })
})

describe('GET /api/workbench/records 主管投影与排序', () => {
  it('主管见全部在办/已结案线索与案件，已转案线索不占行，按 updatedAt 降序、同刻 receivedAt 降序', async () => {
    const { fetch: demoFetch } = makeFetch()
    const { res, body } = await getJson(demoFetch, '/api/workbench/records')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('application/json')
    const page = body as { items: unknown[]; total: number; page: number; pageSize: number }
    expect(page.page).toBe(1)
    expect(page.pageSize).toBe(20)
    for (const item of page.items) {
      expect(() => WorkbenchRecordSummarySchema.parse(item)).not.toThrow()
    }
    // 默认 view=active：已结案 F1/F2 不在默认列表
    expect(page.total).toBe(5)
    expect(page.items).toHaveLength(5)
    expect(summaries(body).map((item) => item.recordNo)).toEqual([
      WORKBENCH_RECORD_NUMBERS.cases.e,
      WORKBENCH_RECORD_NUMBERS.clues.c,
      WORKBENCH_RECORD_NUMBERS.clues.d,
      WORKBENCH_RECORD_NUMBERS.clues.b,
      WORKBENCH_RECORD_NUMBERS.clues.a,
    ])
    // 已转案线索编号绝不出现
    expect(summaries(body).some((item) => item.recordNo === WORKBENCH_RECORD_NUMBERS.clues.e)).toBe(false)
    expect(summaries(body).some((item) => item.id === WORKBENCH_CLUE_IDS.e)).toBe(false)

    const all = await getJson(demoFetch, '/api/workbench/records?view=all')
    expect(all.res.status).toBe(200)
    expect((all.body as { total: number }).total).toBe(7)
    expect(summaries(all.body).map((item) => item.recordNo)).toEqual([
      WORKBENCH_RECORD_NUMBERS.clues.f2,
      'AJ-2026-0001',
      'XS-2026-0003',
      'XS-2026-0004',
      'XS-2026-0002',
      'XS-2026-0001',
      'XS-2026-0006',
    ])
    // C 与 D 的 updatedAt 同刻：C 的 receivedAt 更晚，排在 D 之前
    const c = summaries(all.body).findIndex((item) => item.id === WORKBENCH_CLUE_IDS.c)
    const d = summaries(all.body).findIndex((item) => item.id === WORKBENCH_CLUE_IDS.d)
    expect(c).toBeLessThan(d)
  })

  it('字段投影：sourceLabel 优先 illegalType 否则来源中文；assignee 关联姓名；latestSupervisionAt 取最新督办；案件沿用来源线索接收时间', async () => {
    const { fetch: demoFetch } = makeFetch()
    const { body } = await getJson(demoFetch, '/api/workbench/records?view=all')
    const items = (body as { items: Array<Record<string, unknown>> }).items
    const byId = new Map(items.map((item) => [item['id'] as string, item]))

    const a = byId.get(WORKBENCH_CLUE_IDS.a)
    expect(a).toMatchObject({
      recordType: 'clue',
      recordNo: 'XS-2026-0001',
      status: 'unassigned',
      sourceLabel: '违法占用耕地',
      illegalType: '违法占用耕地',
      assignee: null,
      latestSupervisionAt: null,
      workspaceId: null,
      receivedAt: WORKBENCH_SEED_TIMESTAMPS.aReceivedAt,
      updatedAt: WORKBENCH_SEED_TIMESTAMPS.aUpdatedAt,
    })

    const b = byId.get(WORKBENCH_CLUE_IDS.b)
    expect(b).toMatchObject({
      recordType: 'clue',
      recordNo: 'XS-2026-0002',
      status: 'assigned',
      sourceLabel: '群众举报',
      illegalType: null,
      assignee: { id: WORKBENCH_ACTOR_IDS.handler1, displayName: '周敏' },
      latestSupervisionAt: null,
      workspaceId: null,
    })

    const c = byId.get(WORKBENCH_CLUE_IDS.c)
    expect(c).toMatchObject({
      recordType: 'clue',
      status: 'verifying',
      sourceLabel: '非法采矿',
      assignee: { id: WORKBENCH_ACTOR_IDS.handler2, displayName: '吴磊' },
      workspaceId: WORKBENCH_WORKSPACE_IDS.c,
      latestSupervisionAt: null,
    })

    const d = byId.get(WORKBENCH_CLUE_IDS.d)
    expect(d).toMatchObject({
      recordType: 'clue',
      status: 'verifying',
      sourceLabel: '违法占用林地',
      assignee: { id: WORKBENCH_ACTOR_IDS.handler1, displayName: '周敏' },
      latestSupervisionAt: WORKBENCH_SEED_TIMESTAMPS.dSupervision2At,
      workspaceId: WORKBENCH_WORKSPACE_IDS.d,
      updatedAt: WORKBENCH_SEED_TIMESTAMPS.dUpdatedAt,
    })

    const caseRow = byId.get(WORKBENCH_CASE_IDS.e)
    expect(caseRow).toMatchObject({
      recordType: 'case',
      recordNo: 'AJ-2026-0001',
      title: '番禺区石碁镇非法采砂案',
      status: 'in_progress',
      sourceLabel: '非法采砂',
      illegalType: '非法采砂',
      assignee: { id: WORKBENCH_ACTOR_IDS.handler2, displayName: '吴磊' },
      latestSupervisionAt: WORKBENCH_SEED_TIMESTAMPS.eSupervisionAt,
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
      receivedAt: WORKBENCH_SEED_TIMESTAMPS.eReceivedAt,
      updatedAt: WORKBENCH_SEED_TIMESTAMPS.eCaseUpdatedAt,
    })

    const f1 = byId.get(WORKBENCH_CLUE_IDS.f1)
    expect(f1).toMatchObject({
      status: 'closed',
      sourceLabel: '违法建设',
      assignee: { id: WORKBENCH_ACTOR_IDS.handler2, displayName: '吴磊' },
      workspaceId: null,
    })
    const f2 = byId.get(WORKBENCH_CLUE_IDS.f2)
    expect(f2).toMatchObject({
      status: 'closed',
      sourceLabel: '土地闲置',
      assignee: { id: WORKBENCH_ACTOR_IDS.handler1, displayName: '周敏' },
      workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
    })
    expect(WORKBENCH_SEED_RECORDS.supervisions.some((item) => item.id === WORKBENCH_SUPERVISION_IDS.d2)).toBe(true)
  })
})

describe('办案人员可见范围与越权 query 不扩大范围', () => {
  it('周敏只见到分配给自己的 B/D/F2（含本人承办期间已结案只读），不见未分派 A 与他人记录', async () => {
    const session = new MemoryStorage()
    session.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler1)
    const { fetch: demoFetch } = makeFetch({ session })
    const active = await getJson(demoFetch, '/api/workbench/records')
    expect(summaries(active.body).map((item) => item.recordNo)).toEqual(['XS-2026-0004', 'XS-2026-0002'])
    expect((active.body as { total: number }).total).toBe(2)

    const all = await getJson(demoFetch, '/api/workbench/records?view=all')
    expect(summaries(all.body).map((item) => item.recordNo)).toEqual([
      'XS-2026-0007',
      'XS-2026-0004',
      'XS-2026-0002',
    ])
    expect(summaries(all.body).some((item) => item.id === WORKBENCH_CLUE_IDS.a)).toBe(false)
    expect(summaries(all.body).some((item) => item.id === WORKBENCH_CASE_IDS.e)).toBe(false)
    expect(summaries(all.body).some((item) => item.id === WORKBENCH_CLUE_IDS.c)).toBe(false)
  })

  it('吴磊见到 C/E 案件/F1（含已结案 F1 与本人案件），不见周敏与未分派记录', async () => {
    const session = new MemoryStorage()
    session.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler2)
    const { fetch: demoFetch } = makeFetch({ session })
    const active = await getJson(demoFetch, '/api/workbench/records')
    expect(summaries(active.body).map((item) => item.recordNo)).toEqual(['AJ-2026-0001', 'XS-2026-0003'])
    const all = await getJson(demoFetch, '/api/workbench/records?view=all')
    expect(summaries(all.body).map((item) => item.recordNo)).toEqual([
      'AJ-2026-0001',
      'XS-2026-0003',
      'XS-2026-0006',
    ])
    expect(summaries(all.body).some((item) => item.id === WORKBENCH_CLUE_IDS.a)).toBe(false)
    expect(summaries(all.body).some((item) => item.id === WORKBENCH_CLUE_IDS.b)).toBe(false)
  })

  it('办案人员携带 assignee 指向他人、或非法参数、或客户端身份参数，都不扩大范围且非法项静默回退', async () => {
    const session = new MemoryStorage()
    session.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler2)
    const { fetch: demoFetch, local } = makeFetch({ session })
    const { res, body } = await getJson(
      demoFetch,
      `/api/workbench/records?view=all&assignee=${WORKBENCH_ACTOR_IDS.handler1}&page=0&pageSize=99&status=bogus&quick=bogus&actorId=${WORKBENCH_ACTOR_IDS.handler1}`,
    )
    expect(res.status).toBe(200)
    const page = body as { items: unknown[]; total: number; page: number; pageSize: number }
    expect(page.total).toBe(3)
    expect(page.page).toBe(1)
    expect(page.pageSize).toBe(20)
    expect(summaries(body).map((item) => item.recordNo)).toEqual([
      'AJ-2026-0001',
      'XS-2026-0003',
      'XS-2026-0006',
    ])
    expect(local.getItem(DEMO_STORAGE_KEYS.meta)).not.toBeNull()

    // 办案人员请求主管专属 quick=unassigned：忽略而非放宽
    const quick = await getJson(demoFetch, '/api/workbench/records?view=active&quick=unassigned')
    expect(summaries(quick.body).map((item) => item.recordNo)).toEqual(['AJ-2026-0001', 'XS-2026-0003'])
  })
})

describe('query 过滤：view / quick / status / assignee / q / page / pageSize', () => {
  it('view：active / closed / all，非法值回退 active', async () => {
    const { fetch: demoFetch } = makeFetch()
    const active = await getJson(demoFetch, '/api/workbench/records?view=active')
    expect((active.body as { total: number }).total).toBe(5)
    const closed = await getJson(demoFetch, '/api/workbench/records?view=closed')
    expect(summaries(closed.body).map((item) => item.recordNo)).toEqual(['XS-2026-0007', 'XS-2026-0006'])
    const all = await getJson(demoFetch, '/api/workbench/records?view=all')
    expect((all.body as { total: number }).total).toBe(7)
    const invalid = await getJson(demoFetch, '/api/workbench/records?view=not-a-view')
    expect((invalid.body as { total: number }).total).toBe(5)
    expect(summaries(invalid.body).map((item) => item.recordNo)).toEqual(
      summaries(active.body).map((item) => item.recordNo),
    )
  })

  it('主管 quick：未分派 / 待受理 / 核查中 / 我承办的；非法值忽略', async () => {
    const { fetch: demoFetch } = makeFetch()
    const unassigned = await getJson(demoFetch, '/api/workbench/records?quick=unassigned')
    expect(summaries(unassigned.body).map((item) => item.recordNo)).toEqual(['XS-2026-0001'])
    const assigned = await getJson(demoFetch, '/api/workbench/records?quick=assigned')
    expect(summaries(assigned.body).map((item) => item.recordNo)).toEqual(['XS-2026-0002'])
    const verifying = await getJson(demoFetch, '/api/workbench/records?quick=verifying')
    expect(summaries(verifying.body).map((item) => item.recordNo)).toEqual(['XS-2026-0003', 'XS-2026-0004'])
    const mine = await getJson(demoFetch, '/api/workbench/records?view=all&quick=mine')
    expect((mine.body as { total: number }).total).toBe(0)
    const invalid = await getJson(demoFetch, '/api/workbench/records?quick=not-real')
    expect((invalid.body as { total: number }).total).toBe(5)
  })

  it('办案人员 quick：待受理 / 我在办的（核查中线索 + 办理中案件）', async () => {
    const session = new MemoryStorage()
    session.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler2)
    const { fetch: demoFetch } = makeFetch({ session })
    const assigned = await getJson(demoFetch, '/api/workbench/records?quick=assigned')
    expect((assigned.body as { total: number }).total).toBe(0)
    const mine = await getJson(demoFetch, '/api/workbench/records?quick=mine')
    expect(summaries(mine.body).map((item) => item.recordNo)).toEqual(['AJ-2026-0001', 'XS-2026-0003'])

    const session1 = new MemoryStorage()
    session1.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler1)
    const fetch1 = makeFetch({ session: session1 }).fetch
    const assigned1 = await getJson(fetch1, '/api/workbench/records?quick=assigned')
    expect(summaries(assigned1.body).map((item) => item.recordNo)).toEqual(['XS-2026-0002'])
    const mine1 = await getJson(fetch1, '/api/workbench/records?quick=mine')
    expect(summaries(mine1.body).map((item) => item.recordNo)).toEqual(['XS-2026-0004'])
  })

  it('status 过滤（不含 converted；非法值忽略）；assignee 仅主管生效且非法 UUID 忽略', async () => {
    const supervisor = makeFetch()
    const unassigned = await getJson(supervisor.fetch, '/api/workbench/records?status=unassigned')
    expect(summaries(unassigned.body).map((item) => item.recordNo)).toEqual(['XS-2026-0001'])
    const closed = await getJson(supervisor.fetch, '/api/workbench/records?view=all&status=closed')
    expect(summaries(closed.body).map((item) => item.recordNo)).toEqual(['XS-2026-0007', 'XS-2026-0006'])
    const invalidStatus = await getJson(supervisor.fetch, '/api/workbench/records?status=converted')
    expect((invalidStatus.body as { total: number }).total).toBe(5)

    const byHandler1 = await getJson(
      supervisor.fetch,
      `/api/workbench/records?view=all&assignee=${WORKBENCH_ACTOR_IDS.handler1}`,
    )
    expect(summaries(byHandler1.body).map((item) => item.recordNo)).toEqual([
      'XS-2026-0007',
      'XS-2026-0004',
      'XS-2026-0002',
    ])
    const bySupervisor = await getJson(
      supervisor.fetch,
      `/api/workbench/records?assignee=${WORKBENCH_ACTOR_IDS.supervisor}`,
    )
    expect((bySupervisor.body as { total: number }).total).toBe(0)
    const invalidAssignee = await getJson(supervisor.fetch, '/api/workbench/records?assignee=not-uuid')
    expect((invalidAssignee.body as { total: number }).total).toBe(5)

    const handlerSession = new MemoryStorage()
    handlerSession.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler2)
    const handlerFetch = makeFetch({ session: handlerSession }).fetch
    const handlerScoped = await getJson(
      handlerFetch,
      `/api/workbench/records?assignee=${WORKBENCH_ACTOR_IDS.handler1}`,
    )
    expect((handlerScoped.body as { total: number }).total).toBe(2)
  })

  it('搜索仅匹配编号/标题/线索来源/违法类型（不区分大小写、不搜描述），且始终限制在角色范围内', async () => {
    const { fetch: demoFetch } = makeFetch()
    const byNo = await getJson(demoFetch, '/api/workbench/records?q=xs-2026-0001')
    expect(summaries(byNo.body).map((item) => item.recordNo)).toEqual(['XS-2026-0001'])
    const bySourceChinese = await getJson(demoFetch, '/api/workbench/records?q=卫片执法')
    expect(summaries(bySourceChinese.body).map((item) => item.recordNo).sort()).toEqual([
      'XS-2026-0001',
      'XS-2026-0004',
    ])
    const byIllegalType = await getJson(demoFetch, '/api/workbench/records?q=非法采砂')
    expect(summaries(byIllegalType.body).map((item) => item.recordNo)).toEqual(['AJ-2026-0001'])
    const byTitle = await getJson(demoFetch, '/api/workbench/records?q=夜间施工噪声')
    expect(summaries(byTitle.body).map((item) => item.recordNo)).toEqual(['XS-2026-0002'])
    // 描述字段不参与搜索
    const descriptionOnly = await getJson(demoFetch, '/api/workbench/records?q=钢结构厂房')
    expect((descriptionOnly.body as { total: number }).total).toBe(0)
    const noMatch = await getJson(demoFetch, '/api/workbench/records?q=完全不存在的关键字')
    expect(noMatch.body).toMatchObject({ items: [], total: 0, page: 1, pageSize: 20 })
    const blank = await getJson(demoFetch, '/api/workbench/records?q=%20%20')
    expect((blank.body as { total: number }).total).toBe(5)

    const handlerSession = new MemoryStorage()
    handlerSession.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler2)
    const handlerFetch = makeFetch({ session: handlerSession }).fetch
    const outOfScope = await getJson(handlerFetch, '/api/workbench/records?q=XS-2026-0001')
    expect((outOfScope.body as { total: number }).total).toBe(0)
  })

  it('分页：pageSize 仅 10/20/50，非法 page/pageSize 回退默认；超出页返回空 items 但 total 不变', async () => {
    const { fetch: demoFetch } = makeFetch()
    const p2 = await getJson(demoFetch, '/api/workbench/records?view=all&page=2&pageSize=10')
    expect(p2.body).toEqual({ items: [], total: 7, page: 2, pageSize: 10 })
    const badPage = await getJson(demoFetch, '/api/workbench/records?view=all&page=abc&pageSize=15')
    const badPageBody = badPage.body as { page: number; pageSize: number; total: number; items: unknown[] }
    expect(badPageBody.page).toBe(1)
    expect(badPageBody.pageSize).toBe(20)
    expect(badPageBody.total).toBe(7)
    expect(badPageBody.items).toHaveLength(7)
    const negPage = await getJson(demoFetch, '/api/workbench/records?view=all&page=-1&pageSize=50')
    expect((negPage.body as { page: number }).page).toBe(1)
    expect((negPage.body as { pageSize: number }).pageSize).toBe(50)
  })
})

describe('未知工作台端点与损坏数据降级', () => {
  it('未实现的 /api/workbench/* 端点返回结构化 404（不落到真实 fetch）', async () => {
    const { fetch: demoFetch, spy } = makeFetch()
    for (const path of ['/api/workbench/cases/not-real', '/api/workbench/workspaces/nope', '/api/workbench/nope']) {
      const res = await demoFetch(`http://localhost${path}`, { headers: H })
      expect(res.status).toBe(404)
      const body = HttpErrorSchema.parse(await res.json())
      expect(body.statusCode).toBe(404)
      expect(body.message.length).toBeGreaterThan(0)
    }
    // 真实 fetch 只被用于 /auth/me 会话确认，工作台端点绝不落到真实 fetch
    const called = spy.mock.calls.map((call) => String(call[0]))
    expect(called.length).toBeGreaterThan(0)
    expect(called.every((url) => !url.includes('/api/workbench'))).toBe(true)
  })

  it('单条线索损坏时跳过该条，其余健康记录正常返回（不 500）', async () => {
    const { fetch: demoFetch, local } = makeFetch()
    await getJson(demoFetch, '/api/workbench/actor')
    const raw = local.getItem(DEMO_STORAGE_KEYS.records)
    if (!raw) throw new Error('seeds not initialized')
    const parsed = JSON.parse(raw) as { data: { clues: Array<Record<string, unknown>> } }
    const first = parsed.data.clues[0]
    if (!first) throw new Error('missing seeded clue')
    first['title'] = ''
    local.setItem(DEMO_STORAGE_KEYS.records, JSON.stringify(parsed))
    const { res, body } = await getJson(demoFetch, '/api/workbench/records?view=all')
    expect(res.status).toBe(200)
    expect((body as { total: number }).total).toBe(6)
    expect(summaries(body).some((item) => item.id === WORKBENCH_CLUE_IDS.a)).toBe(false)
    expect(summaries(body).some((item) => item.id === WORKBENCH_CLUE_IDS.b)).toBe(true)
  })

  it('错误码常量包含契约声明的 6 个值', () => {
    expect(Object.values(WORKBENCH_ERROR_CODES)).toHaveLength(6)
    expect(WORKBENCH_SEED_RECORDS.clues.length).toBe(7)
  })
})
