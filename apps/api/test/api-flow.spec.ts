// 集成：HTTP 全链路——健康 + 执法点位创建/附近查询（真实 PostGIS，契约校验走 zod 管道）
// 测试自清理：本文件创建的全部点位统一 `http-${runId}-` 前缀，收尾删除并按前缀断言零残留——
// devenv test 跑完库里不应留下测试点位。
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { INestApplication } from '@nestjs/common'
import type { OpenAPIObject } from '@nestjs/swagger'
import {
  ConflictErrorSchema,
  CreateEnforcementPointResultSchema,
  HealthResultSchema,
  NearbyResultSchema,
  ValidationErrorSchema,
} from '@ne/contracts'
import { createApp } from '../src/bootstrap.js'
import { verifyOpenApiCompleteness } from '../src/openapi.js'
import { EnforcementPointRepo } from '../src/enforcement-point/enforcement-point.repo.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { fieldScope, type FieldScope } from './field-session.js'

// 每文件独立 boot（vitest forks 隔离），随机端口
const ctx: { app?: INestApplication; baseUrl?: string; scope?: FieldScope } = {}
const runId = randomUUID().slice(0, 8)
const PREFIX = `http-${runId}-` // 统一前缀：本文件创建的全部点位归入，清理与断言按此前缀

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app!.listen(0)
  ctx.baseUrl = await ctx.app!.getUrl()
  ctx.scope = await fieldScope(ctx.baseUrl)
})
afterAll(async () => {
  // 安全网：即使中途失败也不留残留（幂等；正常路径由清理用例显式删除并断言）
  const repo = new EnforcementPointRepo(ctx.app!.get(PrismaService))
  await repo.deleteByNamePrefix(PREFIX).catch(() => undefined)
  await ctx.app!.close()
})

async function jfetch(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${ctx.baseUrl}${path}`, init)
}

async function pointFetch(path: string, init?: RequestInit): Promise<Response> {
  const scope = ctx.scope
  if (!scope) throw new Error('种子一线会话还没有建立')
  const headers = new Headers(init?.headers)
  headers.set('authorization', `Bearer ${scope.token}`)
  let body = init?.body
  if (typeof body === 'string') {
    const parsed = JSON.parse(body) as Record<string, unknown>
    body = JSON.stringify({
      scopeKind: scope.scopeKind,
      scopeId: scope.scopeId,
      orgId: scope.orgId,
      ...parsed,
    })
  }
  return jfetch(path, { ...init, headers, body })
}

describe('health & openapi', () => {
  it('GET /health → 200（响应过 HealthResultSchema）', async () => {
    const res = await jfetch('/health')
    expect(res.status).toBe(200)
    expect(HealthResultSchema.parse(await res.json()).status).toBe('ok')
  })

  it('GET /openapi.json → 200 且通过完整契约核对', async () => {
    const res = await jfetch('/openapi.json')
    expect(res.status).toBe(200)
    const doc = (await res.json()) as OpenAPIObject
    expect(verifyOpenApiCompleteness(doc)).toEqual({ ok: true, errors: [] })
  })
})

describe('执法点位 HTTP 端点（契约校验走 zod 管道）', () => {
  it('POST 创建（响应过 CreateEnforcementPointResultSchema）+ GET nearby 命中（响应过 NearbyResultSchema）', async () => {
    const name = `${PREFIX}main`
    const created = await pointFetch('/enforcement-points', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, lat: 23.13, lng: 113.265 }),
    })
    expect(created.status).toBe(201)
    const { id } = CreateEnforcementPointResultSchema.parse(await created.json())
    expect(id).toBeGreaterThan(0)

    // 重复名称 → 409 Conflict（响应过 ConflictErrorSchema）
    const dup = await pointFetch('/enforcement-points', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name, lat: 23.13, lng: 113.265 }),
    })
    expect(dup.status).toBe(409)
    expect(ConflictErrorSchema.parse(await dup.json()).message).toContain(name)

    const nearby = await pointFetch('/enforcement-points/nearby?lat=23.1301&lng=113.2651&radiusM=500')
    expect(nearby.status).toBe(200)
    const parsed = NearbyResultSchema.parse(await nearby.json())
    const hit = parsed.points.find((p) => p.name === name)
    expect(hit).toBeDefined()
    expect(hit!.distanceM).toBeGreaterThan(0)
    expect(hit!.distanceM).toBeLessThan(500)
  })

  it('名称含 NUL 字节 → 400 + ValidationErrorSchema（契约拒绝，而非数据库 500）', async () => {
    const res = await pointFetch('/enforcement-points', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `${PREFIX}nul\u0000name`, lat: 23.13, lng: 113.265 }),
    })
    expect(res.status).toBe(400)
    const err = ValidationErrorSchema.parse(await res.json())
    expect(err.issues?.some((i) => i.path === 'name')).toBe(true)
  })

  it('纯空白/首尾空白名称 → 400 + ValidationErrorSchema（#117 修复 DEF-0001 / 同根因收口 DEF-0002）', async () => {
    // DEF-0001 反例（fast-check 收缩后最小）：纯空白单个空格
    const ws = await pointFetch('/enforcement-points', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: ' ', lat: 23.13, lng: 113.265 }),
    })
    expect(ws.status).toBe(400)
    const wsErr = ValidationErrorSchema.parse(await ws.json())
    expect(wsErr.issues?.some((i) => i.path === 'name')).toBe(true)

    // DEF-0002 反例：首尾空白填充绕过查重（尾随空格/全角空格前缀均拒）
    const padded = await pointFetch('/enforcement-points', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `${PREFIX}pad `, lat: 23.13, lng: 113.265 }),
    })
    expect(padded.status).toBe(400)
    const fullwidth = await pointFetch('/enforcement-points', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '\u3000' + PREFIX + 'fw', lat: 23.13, lng: 113.265 }),
    })
    expect(fullwidth.status).toBe(400)

    // 合法名称不受影响：内部空白照常接受（输入卫生只管首尾与控制字符）
    const inner = await pointFetch('/enforcement-points', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: `${PREFIX}珠江 新城`, lat: 23.13, lng: 113.265 }),
    })
    expect(inner.status).toBe(201)
  })

  it('名称含控制字符/双向控制符 → 400 + ValidationErrorSchema（#134 修复 DEF-0003）', async () => {
    // 非空白 C0/C1、行/段分隔符、双向控制符：与 evidence 展示名 validateOriginalName 同一 forbidden 集合
    for (const ctrl of ['\u0001', '\u0007', '\u001b', '\u007f', '\u0080', '\u2028', '\u202A', '\u2066']) {
      const res = await pointFetch('/enforcement-points', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: `${PREFIX}ctrl${ctrl}name`, lat: 23.13, lng: 113.265 }),
      })
      expect(res.status, `控制字符 U+${ctrl.codePointAt(0)?.toString(16)} 应 400`).toBe(400)
      const err = ValidationErrorSchema.parse(await res.json())
      expect(err.issues?.some((i) => i.path === 'name')).toBe(true)
    }
  })

  it('非法 body → 400 + ValidationErrorSchema；非法 query → 400 + ValidationErrorSchema', async () => {
    const badBody = await pointFetch('/enforcement-points', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x', lat: 999, lng: 0 }),
    })
    expect(badBody.status).toBe(400)
    const bodyErr = ValidationErrorSchema.parse(await badBody.json())
    expect(bodyErr.issues?.length ?? 0).toBeGreaterThan(0)

    const badQuery = await pointFetch('/enforcement-points/nearby?lat=abc&lng=113.26&radiusM=100')
    expect(badQuery.status).toBe(400)
    const queryErr = ValidationErrorSchema.parse(await badQuery.json())
    expect(queryErr.issues?.length ?? 0).toBeGreaterThan(0)
  })

  it('nearby 空坐标参数 → 400（#135 修复 DEF-0004；空串不得静默 coerce 为 0）', async () => {
    for (const [label, query] of [
      ['lat 空串', 'lat=&lng=113.2644&radiusM=5000'],
      ['lng 空串', 'lat=23.1291&lng=&radiusM=5000'],
      ['lat 纯空白', 'lat=%20&lng=113.2644&radiusM=5000'],
    ] as const) {
      const res = await pointFetch(`/enforcement-points/nearby?${query}`)
      expect(res.status, `${label} 应 400`).toBe(400)
      const err = ValidationErrorSchema.parse(await res.json())
      expect(err.issues?.length ?? 0).toBeGreaterThan(0)
    }
  })

  it('自清理：按统一前缀删除本 run 全部点位，断言零残留', async () => {
    const repo = new EnforcementPointRepo(ctx.app!.get(PrismaService))
    const deleted = await repo.deleteByNamePrefix(PREFIX)
    expect(deleted).toBe(2) // main 点位 + 内部空白合法点位
    expect(await repo.countByNamePrefix(PREFIX)).toBe(0)
  })
})
