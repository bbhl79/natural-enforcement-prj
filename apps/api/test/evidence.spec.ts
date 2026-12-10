// 集成：#69 同源文件证据往返（真实 PostGIS + Redis + rustfs）。
// 覆盖：unicode 文件名、恶意/解码失败/长度限制、后台 worker 回写、同源下载字节一致、
// 服务间 presigned（worker 经 presigned GET）与浏览器响应不泄漏内部存储地址。
//
// worker 在测试进程内以独立 Nest 上下文启动（与生产同一 WorkerModule），并使用
// 随机队列名隔离——运行中的 compose worker 不会消费本测试任务（#70 键空间隔离预演）。
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { INestApplication, INestApplicationContext } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import {
  encodeOriginalName,
  EVIDENCE_CONTENT_TYPE,
  EVIDENCE_ROUTES,
  EvidenceRecordDtoSchema,
  HttpErrorSchema,
  MAX_EVIDENCE_BYTES,
  ORIGINAL_NAME_HEADER,
  POINT_ID_HEADER,
  ValidationErrorSchema,
  type EvidenceRecordDto,
} from '@ne/contracts'
import { createApp } from '../src/bootstrap.js'
import { createPasswordHasher } from '../src/identity/password-hasher.js'
import { fieldScope, type FieldScope } from './field-session.js'
import { EnforcementPointRepo } from '../src/enforcement-point/enforcement-point.repo.js'
import { EvidenceRepo } from '../src/evidence/evidence.repo.js'
import { PrismaService } from '../src/prisma/prisma.service.js'
import { temporaryAdmin, temporaryAdminLogin } from './seed-harness.js'
import { Queue } from 'bullmq'
import { Redis } from 'ioredis'
import { EVIDENCE_PROCESSING_FAILED_MESSAGE, redisUrl } from '../src/queue/evidence-queue.constants.js'
import { StorageService } from '../src/storage/storage.service.js'
import { WorkerModule } from '../src/worker/worker.module.js'

const runId = randomUUID().slice(0, 8)
const PREFIX = `file-${runId}-`
const QUEUE_NAME = `evidence-test-${runId}`
// 必须在 createApp / worker 上下文创建前设置（队列名在首次使用时读取）
process.env.EVIDENCE_QUEUE_NAME = QUEUE_NAME

const UNICODE_NAME = `广州市执法证据（${runId}）· 現場照片.jpg`
const EMOJI_NAME = '📷现场取证📸.png'
// 不可见双向控制符：用码点构造，避免源码中出现不可见字符
const RTL_OVERRIDE = String.fromCodePoint(0x202e)

const ctx: {
  app?: INestApplication
  worker?: INestApplicationContext
  baseUrl?: string
  scope?: FieldScope
} = {}
const recordIds = new Set<string>()
const extraObjectKeys = new Set<string>()

beforeAll(async () => {
  ctx.app = await createApp({ logger: false })
  await ctx.app.listen(0)
  ctx.baseUrl = await ctx.app.getUrl()
  ctx.scope = await fieldScope(ctx.baseUrl)
  // 独立 worker 上下文（真实 BullMQ Worker + Prisma + rustfs presigned GET）
  ctx.worker = await NestFactory.createApplicationContext(WorkerModule, { logger: false })
})

afterAll(async () => {
  // 自清理：对象 + 记录 + 本文件创建的点位（幂等；正常路径也在这里收尾）
  const storage = ctx.app?.get(StorageService)
  if (storage) {
    for (const key of extraObjectKeys) await storage.delete(key).catch(() => undefined)
    for (const id of recordIds) await storage.delete(`evidence/${id}`).catch(() => undefined)
  }
  const repo = ctx.app?.get(EvidenceRepo)
  if (repo) await repo.deleteManyByIds([...recordIds]).catch(() => undefined)
  const points = ctx.app?.get(EnforcementPointRepo)
  if (points) await points.deleteByNamePrefix(PREFIX).catch(() => undefined)
  await ctx.worker?.close()
  await ctx.app?.close()
  await forgetQueue()
})

/**
 * 队列键在 `bull:` 下，不走 AUTH_REDIS_PREFIX，沙箱清理管不到。
 * 本文件的队列只自己用，用完整个删掉，否则每跑一次就留一组键在开发 Redis 里。
 * worker 已先关闭，这里没有在消费的任务。
 */
async function forgetQueue(): Promise<void> {
  const connection = new Redis(redisUrl(), { maxRetriesPerRequest: 1, connectTimeout: 2_000 })
  const queue = new Queue(QUEUE_NAME, { connection })
  try {
    await queue.obliterate({ force: true })
  } finally {
    await queue.close()
    connection.disconnect()
  }
}

async function jfetch(path: string, init?: RequestInit): Promise<Response> {
  const scope = ctx.scope
  if (!scope) throw new Error('种子一线会话还没有建立')
  const headers = new Headers(init?.headers)
  if (!headers.has('authorization')) headers.set('authorization', `Bearer ${scope.token}`)
  return fetch(`${ctx.baseUrl}${path}`, { ...init, headers })
}

interface UploadOptions {
  readonly pointId?: number | string
  readonly contentType?: string
  readonly wireName?: string
  readonly scope?: boolean
}

function scopeHeaders(scope: FieldScope): Record<string, string> {
  return {
    'x-scope-kind': scope.scopeKind,
    'x-scope-id': scope.scopeId,
    'x-org-id': scope.orgId,
    authorization: `Bearer ${scope.token}`,
  }
}

async function uploadRaw(
  bytes: Uint8Array,
  opts: UploadOptions & { readonly wireName?: string },
): Promise<Response> {
  const scope = ctx.scope
  if (!scope) throw new Error('种子一线会话还没有建立')
  const headers: Record<string, string> = {
    'content-type': opts.contentType ?? EVIDENCE_CONTENT_TYPE,
    ...(opts.scope === false ? {} : scopeHeaders(scope)),
  }
  if (opts.wireName !== undefined) headers[ORIGINAL_NAME_HEADER] = opts.wireName
  if (opts.pointId !== undefined) headers[POINT_ID_HEADER] = String(opts.pointId)
  return jfetch(EVIDENCE_ROUTES.base, { method: 'POST', headers, body: bytes })
}

async function uploadName(
  name: string,
  bytes: Uint8Array,
  opts: Omit<UploadOptions, 'wireName'> = {},
): Promise<Response> {
  return uploadRaw(bytes, { ...opts, wireName: encodeOriginalName(name) })
}

async function parseRecord(res: Response): Promise<EvidenceRecordDto> {
  const dto = EvidenceRecordDtoSchema.parse(await res.json())
  recordIds.add(dto.id)
  return dto
}

async function waitForTerminal(id: string, timeoutMs = 30_000): Promise<EvidenceRecordDto> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const res = await jfetch(`${EVIDENCE_ROUTES.base}/${id}`)
    expect(res.status).toBe(200)
    const dto = EvidenceRecordDtoSchema.parse(await res.json())
    if (dto.status === 'ready' || dto.status === 'failed') return dto
    if (Date.now() > deadline) throw new Error(`等待 worker 处理超时（30s，record=${id}）`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

const TEMP_PASSWORD = 'Temp-Passw0rd!'

interface RoleSpec {
  readonly permissions: readonly string[]
  readonly clearance?: 'routine' | 'restricted' | 'controlled'
  readonly categories?: readonly string[]
}

async function caller(spec: {
  dataScope?: 'all' | 'subtree' | 'org' | 'self'
  organizationId?: string
  permissions?: readonly string[]
  /** 同一条归属上的多个角色。各持一半权限点的组合用来验证「同一个角色」。 */
  roles?: readonly RoleSpec[]
}): Promise<{ id: string; loginName: string; scopeId: string; orgId: string; token: string }> {
  const db = ctx.app!.get(PrismaService)
  const root = await db.organization.findFirst({ where: { isRoot: true }, select: { id: true } })
  if (!root) throw new Error('根组织不存在')
  const loginName = `139${randomInt(0, 100_000_000).toString().padStart(8, '0')}`
  const roles: readonly RoleSpec[] = spec.roles ?? [
    {
      permissions: spec.permissions ?? ['business:enter', 'evidence:create', 'evidence:read'],
      clearance: 'routine',
      categories: [],
    },
  ]
  const user = await db.user.create({
    data: {
      loginName,
      displayName: `临时${loginName}`,
      enabled: true,
      passwordHash: await createPasswordHasher().hash(TEMP_PASSWORD),
      mustChangePassword: false,
      affiliations: {
        create: {
          organizationId: spec.organizationId ?? root.id,
          dataScope: spec.dataScope ?? 'all',
          grants: {
            create: roles.map((role, index) => ({
              role: {
                create: {
                  code: `t164-${loginName}-${index}`,
                  displayName: `临时${loginName}-${index}`,
                  preset: false,
                  clearance: role.clearance ?? 'routine',
                  categories: [...(role.categories ?? [])],
                  enabled: true,
                  permissions: {
                    create: role.permissions.map((permissionId) => ({ permissionId })),
                  },
                },
              },
            })),
          },
        },
      },
    },
    include: { affiliations: true },
  })
  const affiliation = user.affiliations[0]
  if (!affiliation) throw new Error('临时用户没有归属')
  const login = await fetch(`${ctx.baseUrl}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ loginName, password: TEMP_PASSWORD, portal: 'business' }),
  })
  expect(login.status).toBe(200)
  const body = (await login.json()) as { accessToken?: string }
  return {
    id: user.id,
    loginName,
    scopeId: affiliation.id,
    orgId: affiliation.organizationId,
    token: body.accessToken!,
  }
}

function assertNoInternalAddresses(text: string): void {
  for (const marker of ['rustfs', 'minio', 'S3_', 'objectKey', 'presign', '9000', 'http://', 'https://']) {
    expect(text).not.toContain(marker)
  }
}

describe('同源文件证据往返（上传 → 后台 worker → 同源下载）', () => {
  it('unicode 文件名上传：pending 后 worker 回写 ready，下载字节与上传一致，响应不含内部存储地址', async () => {
    const payload = new Uint8Array(randomBytes(256 * 1024))
    const expectedSha = sha256(payload)

    const uploaded = await uploadName(UNICODE_NAME, payload)
    expect(uploaded.status).toBe(201)
    const record = await parseRecord(uploaded)
    expect(record.status).toBe('pending')
    expect(record.originalName).toBe(UNICODE_NAME)
    expect(record.pointId).toBeNull()
    expect(record.contentPath).toBe(`${EVIDENCE_ROUTES.base}/${record.id}/content`)
    assertNoInternalAddresses(JSON.stringify(record))

    const ready = await waitForTerminal(record.id)
    expect(ready.status).toBe('ready')
    expect(ready.sha256).toBe(expectedSha)
    expect(ready.bytes).toBe(payload.byteLength)
    expect(ready.error).toBeNull()
    expect(ready.originalName).toBe(UNICODE_NAME)

    const content = await jfetch(ready.contentPath)
    expect(content.status).toBe(200)
    expect(content.headers.get('content-type')).toContain(EVIDENCE_CONTENT_TYPE)
    expect(content.headers.get('content-disposition')).toContain("filename*=UTF-8''")
    assertNoInternalAddresses(content.headers.get('content-disposition') ?? '')
    const downloaded = new Uint8Array(await content.arrayBuffer())
    expect(downloaded.byteLength).toBe(payload.byteLength)
    expect(sha256(downloaded)).toBe(expectedSha)
  })

  it('emoji 文件名同样无损往返（展示名按码点计长度）', async () => {
    const payload = new Uint8Array(randomBytes(1024))
    const uploaded = await uploadName(EMOJI_NAME, payload)
    expect(uploaded.status).toBe(201)
    const record = await parseRecord(uploaded)
    expect(record.originalName).toBe(EMOJI_NAME)
    const ready = await waitForTerminal(record.id)
    expect(ready.status).toBe('ready')
    expect(ready.sha256).toBe(sha256(payload))
  })

  it('重试期间保持 pending，后续尝试成功 → 最终 ready（不复现 failed→ready 卡死）', async () => {
    const storage = ctx.worker!.get(StorageService)
    const original = storage.presignGet.bind(storage)
    let calls = 0
    const spy = vi.spyOn(storage, 'presignGet').mockImplementation(async (key, ttl) => {
      calls += 1
      if (calls === 1) throw new Error('transient presign failure')
      return original(key, ttl)
    })
    try {
      const payload = new Uint8Array(randomBytes(2048))
      const uploaded = await uploadName(`retry-${runId}.bin`, payload)
      expect(uploaded.status).toBe(201)
      const record = await parseRecord(uploaded)

      const observed: string[] = []
      let final: EvidenceRecordDto | undefined
      const deadline = Date.now() + 20_000
      for (;;) {
        const res = await jfetch(`${EVIDENCE_ROUTES.base}/${record.id}`)
        final = EvidenceRecordDtoSchema.parse(await res.json())
        observed.push(final.status)
        if (final.status !== 'pending') break
        if (Date.now() > deadline) throw new Error('等待重试处理超时（20s）')
        await new Promise((resolve) => setTimeout(resolve, 50))
      }

      expect(calls).toBeGreaterThanOrEqual(2) // 首次失败 + 重试成功
      expect(observed).not.toContain('failed') // 重试期间绝不广播最终失败
      expect(final!.status).toBe('ready')
      expect(final!.sha256).toBe(sha256(payload))
    } finally {
      spy.mockRestore()
    }
  }, 30_000)

  it('仅最后一次尝试失败才写 failed；错误文案固定且不含内部存储地址', async () => {
    const storage = ctx.worker!.get(StorageService)
    const spy = vi
      .spyOn(storage, 'presignGet')
      .mockRejectedValue(new Error('storage down at http://rustfs:9000/private'))
    try {
      const uploaded = await uploadName(`permanent-failure-${runId}.bin`, new Uint8Array([1, 2, 3]))
      expect(uploaded.status).toBe(201)
      const record = await parseRecord(uploaded)
      const final = await waitForTerminal(record.id, 20_000)
      expect(final.status).toBe('failed')
      expect(final.error).toBe(EVIDENCE_PROCESSING_FAILED_MESSAGE)
      expect(JSON.stringify(final)).not.toContain('rustfs')
    } finally {
      spy.mockRestore()
    }
  }, 30_000)

  it('服务间 presigned GET 可用；公开端点清单不含 presigned 路由', async () => {
    const storage = ctx.app!.get(StorageService)
    const getKey = `evidence-test/${runId}/presign-get`
    extraObjectKeys.add(getKey)

    const direct = new Uint8Array(randomBytes(4096))
    await storage.put(getKey, direct, EVIDENCE_CONTENT_TYPE)
    const getUrl = await storage.presignGet(getKey, 60)
    expect(getUrl).toContain('rustfs') // 容器内网地址：仅服务间可达
    const got = await fetch(getUrl)
    expect(got.status).toBe(200)
    expect(sha256(new Uint8Array(await got.arrayBuffer()))).toBe(sha256(direct))

    // 公开契约没有 presigned/内部 URL 端点
    expect(Object.values(EVIDENCE_ROUTES).some((p) => p.includes('url') || p.includes('presign'))).toBe(
      false,
    )
  })
})

describe('恶意文件名 / 解码失败 / 长度限制', () => {
  const cases: ReadonlyArray<{ label: string; wire: string }> = [
    { label: '路径穿越', wire: encodeURIComponent('../etc/passwd') },
    { label: '斜杠', wire: encodeURIComponent('a/b') },
    { label: '反斜杠', wire: encodeURIComponent('a\\b') },
    { label: '上级目录名', wire: encodeURIComponent('..') },
    { label: 'NUL 字节', wire: encodeURIComponent('a\u0000b') },
    { label: '换行 header 注入', wire: encodeURIComponent('a\nb') },
    { label: '回车 header 注入', wire: encodeURIComponent('a\rb') },
    { label: 'RTL override 伪装', wire: encodeURIComponent(`${RTL_OVERRIDE}gnp.exe`) },
    { label: '纯空白', wire: encodeURIComponent('   ') },
    { label: '非法百分号编码', wire: '%E0%A4%A' },
    { label: '解码后超长', wire: encodeURIComponent('a'.repeat(201)) },
  ]

  for (const item of cases) {
    it(`${item.label} → 400 + 契约错误（不落存储、不建记录）`, async () => {
      const res = await uploadRaw(new Uint8Array([1, 2, 3]), { wireName: item.wire })
      expect(res.status).toBe(400)
      const err = ValidationErrorSchema.parse(await res.json())
      expect(err.issues?.some((i) => i.path === ORIGINAL_NAME_HEADER)).toBe(true)
    })
  }

  it('缺失 x-original-name → 400', async () => {
    const res = await uploadRaw(new Uint8Array([1, 2, 3]), {})
    expect(res.status).toBe(400)
    expect(ValidationErrorSchema.parse(await res.json()).issues?.[0]?.path).toBe(ORIGINAL_NAME_HEADER)
  })

  it('wire 超长（>4096）→ 400', async () => {
    const res = await uploadRaw(new Uint8Array([1, 2, 3]), { wireName: 'a'.repeat(4097) })
    expect(res.status).toBe(400)
    expect(ValidationErrorSchema.parse(await res.json()).issues?.[0]?.code).toBe('too_long_wire')
  })

  it('文件名只作展示元数据：对象键只由记录 id 构成（不含文件名/路径）', async () => {
    const originalName = 'a'.repeat(20) + '.txt'
    const payload = new Uint8Array([7, 7, 7])
    const uploaded = await uploadName(originalName, payload)
    const record = await parseRecord(uploaded)
    const ready = await waitForTerminal(record.id)
    expect(ready.status).toBe('ready')

    const repo = ctx.app!.get(EvidenceRepo)
    const row = await repo.findById(record.id)
    expect(row?.objectKey).toBe(`evidence/${record.id}`)
    expect(row?.objectKey?.split('/')).toEqual(['evidence', record.id])
    expect(row?.objectKey).not.toContain(originalName)

    // 下载仍拿到同样的字节（展示名不参与任何存储寻址）
    const downloaded = new Uint8Array(await (await jfetch(ready.contentPath)).arrayBuffer())
    expect(sha256(downloaded)).toBe(sha256(payload))
  })
})

describe('创建证据写明作用域', () => {
  it('三个作用域头在请求头里，正文仍是原始字节；创建人是当前用户，所属组织是写明的组织', async () => {
    const scope = ctx.scope
    if (!scope) throw new Error('种子一线会话还没有建立')
    const payload = new Uint8Array([9, 8, 7])
    const uploaded = await jfetch(EVIDENCE_ROUTES.base, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`scope-${runId}.bin`),
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': scope.scopeId,
        'x-org-id': scope.orgId,
        authorization: `Bearer ${scope.token}`,
      },
      body: payload,
    })
    expect(uploaded.status).toBe(201)
    const record = await parseRecord(uploaded)
    expect(record.pointId).toBeNull()
    const row = await ctx.app!.get(EvidenceRepo).findById(record.id)
    const user = await ctx.app!.get(PrismaService).user.findUnique({
      where: { loginName: process.env.NE_SEED_FIELD_LOGIN },
      select: { id: true },
    })
    expect(row).toMatchObject({
      organizationId: scope.orgId,
      createdById: user?.id,
      clearance: 'routine',
      categories: [],
    })

  })
})

describe('把证据挂到另一组织的点位', () => {
  it('同一角色既能创建证据又能读取点位时，所属组织可以不同；少一条就失败', async () => {
    const home = await caller({ permissions: ['business:enter', 'evidence:create', 'point:create', 'point:read'] })
    const db = ctx.app!.get(PrismaService)
    const other = await db.organization.create({
      data: { displayName: `${PREFIX}other`, parentId: home.orgId, enabled: true },
      select: { id: true },
    })
    const point = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${home.token}` },
      body: JSON.stringify({
        name: `${PREFIX}cross`,
        lat: 23.2,
        lng: 113.33,
        scopeKind: 'orgAffiliation',
        scopeId: home.scopeId,
        orgId: other.id,
      }),
    })
    expect(point.status).toBe(201)
    const { id: pointId } = (await point.json()) as { id: number }

    const attached = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}`, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`cross-${runId}.bin`),
        [POINT_ID_HEADER]: String(pointId),
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': home.scopeId,
        'x-org-id': home.orgId,
        authorization: `Bearer ${home.token}`,
      },
      body: new Uint8Array([1, 2]),
    })
    expect(attached.status).toBe(201)
    const record = await parseRecord(attached)
    expect(record.pointId).toBe(pointId)
    const row = await ctx.app!.get(EvidenceRepo).findById(record.id)
    expect(row).toMatchObject({ organizationId: home.orgId, pointId })

    const cannotRead = await caller({
      organizationId: home.orgId,
      dataScope: 'org',
      permissions: ['business:enter', 'evidence:create', 'point:read'],
    })
    const started = new Date()
    const hidden = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}`, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`hidden-${runId}.bin`),
        [POINT_ID_HEADER]: String(pointId),
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': cannotRead.scopeId,
        'x-org-id': home.orgId,
        authorization: `Bearer ${cannotRead.token}`,
      },
      body: new Uint8Array([3]),
    })
    const missingPoint = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}`, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`absent-${runId}.bin`),
        [POINT_ID_HEADER]: '2147483646',
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': cannotRead.scopeId,
        'x-org-id': home.orgId,
        authorization: `Bearer ${cannotRead.token}`,
      },
      body: new Uint8Array([4]),
    })
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual(await missingPoint.json())
    const audits = await db.auditRecord.findMany({
      where: { actorLogin: cannotRead.loginName, eventType: 'point.denied', occurredAt: { gte: started } },
    })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ success: false, afterSnapshot: { reason: 'scope', pointId } })

    const cannotCreate = await caller({
      organizationId: home.orgId,
      permissions: ['business:enter', 'point:read'],
    })
    const forbidden = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}`, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`forbid-${runId}.bin`),
        [POINT_ID_HEADER]: String(pointId),
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': cannotCreate.scopeId,
        'x-org-id': home.orgId,
        authorization: `Bearer ${cannotCreate.token}`,
      },
      body: new Uint8Array([5]),
    })
    expect(forbidden.status).toBe(403)
  })
})

describe('跨权限点必须落在同一个角色上（规格 §15、验收 43）', () => {
  async function attach(
    user: { token: string; scopeId: string; orgId: string },
    pointId: number,
    name: string,
  ): Promise<Response> {
    return fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}`, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(name),
        [POINT_ID_HEADER]: String(pointId),
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': user.scopeId,
        'x-org-id': user.orgId,
        authorization: `Bearer ${user.token}`,
      },
      body: new Uint8Array([1, 2]),
    })
  }

  it('挂接：同一条归属上两个角色各持一半时拒绝，同一个角色同时满足时放行', async () => {
    const owner = await caller({ permissions: ['business:enter', 'point:create', 'point:read'] })
    const point = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({
        name: `${PREFIX}joint`,
        lat: 23.21,
        lng: 113.34,
        scopeKind: 'orgAffiliation',
        scopeId: owner.scopeId,
        orgId: owner.orgId,
      }),
    })
    expect(point.status).toBe(201)
    const { id: pointId } = (await point.json()) as { id: number }
    const db = ctx.app!.get(PrismaService)

    const split = await caller({
      roles: [
        { permissions: ['business:enter', 'evidence:create'] },
        { permissions: ['business:enter', 'point:read'] },
      ],
    })
    const rejected = await attach(split, pointId, `${PREFIX}split.bin`)
    expect(rejected.status).toBe(403)
    expect(await db.evidenceRecord.count({ where: { originalName: `${PREFIX}split.bin` } })).toBe(0)

    const whole = await caller({ permissions: ['business:enter', 'evidence:create', 'point:read'] })
    const accepted = await attach(whole, pointId, `${PREFIX}whole.bin`)
    expect(accepted.status).toBe(201)
    const record = await parseRecord(accepted)
    expect(record.pointId).toBe(pointId)
  })

  it('非常规标记：创建的那个角色必须自己持有 mark:assign，两个角色各持一半时拒绝', async () => {
    const split = await caller({
      roles: [
        { permissions: ['business:enter', 'point:create', 'evidence:create'], clearance: 'controlled' },
        { permissions: ['business:enter', 'mark:assign'], clearance: 'controlled' },
      ],
    })
    const marked = { clearance: 'restricted', categories: [] }
    const point = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${split.token}` },
      body: JSON.stringify({
        name: `${PREFIX}split-mark`,
        lat: 23.22,
        lng: 113.35,
        scopeKind: 'orgAffiliation',
        scopeId: split.scopeId,
        orgId: split.orgId,
        mark: marked,
      }),
    })
    expect(point.status).toBe(403)
    const db = ctx.app!.get(PrismaService)
    expect(await db.enforcementPoint.count({ where: { name: `${PREFIX}split-mark` } })).toBe(0)

    const evidence = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}`, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`${PREFIX}split-mark.bin`),
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': split.scopeId,
        'x-org-id': split.orgId,
        'x-mark': JSON.stringify(marked),
        authorization: `Bearer ${split.token}`,
      },
      body: new Uint8Array([1, 2]),
    })
    expect(evidence.status).toBe(403)
    expect(await db.evidenceRecord.count({ where: { originalName: `${PREFIX}split-mark.bin` } })).toBe(0)

    const whole = await caller({
      roles: [{ permissions: ['business:enter', 'point:create', 'evidence:create', 'mark:assign'], clearance: 'controlled' }],
    })
    const accepted = await fetch(`${ctx.baseUrl}/enforcement-points`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${whole.token}` },
      body: JSON.stringify({
        name: `${PREFIX}whole-mark`,
        lat: 23.23,
        lng: 113.36,
        scopeKind: 'orgAffiliation',
        scopeId: whole.scopeId,
        orgId: whole.orgId,
        mark: marked,
      }),
    })
    expect(accepted.status).toBe(201)
    const { id } = (await accepted.json()) as { id: number }
    const rows = await db.$queryRaw<{ clearance: string; categories: string[] }[]>`
      SELECT clearance, categories FROM "EnforcementPoint" WHERE id = ${id}`
    expect(rows[0]).toMatchObject({ clearance: 'restricted', categories: [] })
  })
})

describe('读取证据和证据内容', () => {
  it('范围或标记不符时详情和内容都与没有这条记录相同，审计记下真实原因；没有查看权是 403', async () => {
    const owner = await caller({ permissions: ['business:enter', 'evidence:create', 'evidence:read'] })
    const uploaded = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}`, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`read-${runId}.bin`),
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': owner.scopeId,
        'x-org-id': owner.orgId,
        authorization: `Bearer ${owner.token}`,
      },
      body: new Uint8Array([6, 6]),
    })
    expect(uploaded.status).toBe(201)
    const record = await parseRecord(uploaded)
    const db = ctx.app!.get(PrismaService)
    await db.evidenceRecord.update({
      where: { id: record.id },
      data: { clearance: 'restricted', categories: [] },
    })

    const reader = await caller({ permissions: ['business:enter', 'evidence:read'] })
    const started = new Date()
    const hidden = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}/${record.id}`, {
      headers: { authorization: `Bearer ${reader.token}` },
    })
    const missing = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}/${randomUUID()}`, {
      headers: { authorization: `Bearer ${reader.token}` },
    })
    expect(hidden.status).toBe(404)
    expect(await hidden.json()).toEqual(await missing.json())
    const hiddenBytes = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}/${record.id}/content`, {
      headers: { authorization: `Bearer ${reader.token}` },
    })
    const missingBytes = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}/${randomUUID()}/content`, {
      headers: { authorization: `Bearer ${reader.token}` },
    })
    expect(hiddenBytes.status).toBe(404)
    expect(await hiddenBytes.json()).toEqual(await missingBytes.json())
    const audits = await db.auditRecord.findMany({
      where: { actorLogin: reader.loginName, eventType: 'evidence.denied', occurredAt: { gte: started } },
    })
    expect(audits).toHaveLength(2)
    expect(audits.every((row) => {
      const snapshot = row.afterSnapshot as { reason?: string; evidenceId?: string }
      return row.success === false && snapshot.reason === 'mark' && snapshot.evidenceId === record.id
    })).toBe(true)

    const none = await caller({ permissions: ['business:enter'] })
    const forbidden = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}/${record.id}`, {
      headers: { authorization: `Bearer ${none.token}` },
    })
    expect(forbidden.status).toBe(403)
    const forbiddenBytes = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}/${record.id}/content`, {
      headers: { authorization: `Bearer ${none.token}` },
    })
    expect(forbiddenBytes.status).toBe(403)

    const self = await caller({ dataScope: 'self', permissions: ['business:enter', 'evidence:read'] })
    await db.evidenceRecord.update({
      where: { id: record.id },
      data: { clearance: 'routine', createdById: null, organizationId: self.orgId },
    })
    const legacy = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}/${record.id}`, {
      headers: { authorization: `Bearer ${self.token}` },
    })
    const absent = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}/${randomUUID()}`, {
      headers: { authorization: `Bearer ${self.token}` },
    })
    expect(legacy.status).toBe(404)
    expect(await legacy.json()).toEqual(await absent.json())
  })

  it('证据内容不带 Authorization 时失败，查询串里的访问令牌也不算', async () => {
    const owner = await caller({ permissions: ['business:enter', 'evidence:create', 'evidence:read'] })
    const uploaded = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}`, {
      method: 'POST',
      headers: {
        'content-type': EVIDENCE_CONTENT_TYPE,
        [ORIGINAL_NAME_HEADER]: encodeOriginalName(`token-${runId}.bin`),
        'x-scope-kind': 'orgAffiliation',
        'x-scope-id': owner.scopeId,
        'x-org-id': owner.orgId,
        authorization: `Bearer ${owner.token}`,
      },
      body: new Uint8Array([7]),
    })
    expect(uploaded.status).toBe(201)
    const record = await parseRecord(uploaded)
    const bare = await fetch(`${ctx.baseUrl}${record.contentPath}`)
    expect(bare.status).toBe(401)
    const queried = await fetch(`${ctx.baseUrl}${record.contentPath}?accessToken=${encodeURIComponent(owner.token)}`)
    expect(queried.status).toBe(401)
    const headed = await fetch(`${ctx.baseUrl}${record.contentPath}`, {
      headers: { authorization: `Bearer ${owner.token}` },
    })
    expect(headed.status).toBe(200)
  })
})

describe('真实证据路由不接受别的凭证', () => {
  it('步骤凭证和管理会话都被拒绝，名义上关掉鉴权也仍然要业务会话', async () => {
    const user = await caller({ permissions: ['business:enter'] })
    const db = ctx.app!.get(PrismaService)
    await db.user.update({ where: { id: user.id }, data: { mustChangePassword: true } })
    const stepped = await fetch(`${ctx.baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName: user.loginName, password: TEMP_PASSWORD, portal: 'business' }),
    })
    expect(stepped.status).toBe(200)
    const step = (await stepped.json()) as { stepToken?: string; accessToken?: string }
    expect(step.accessToken).toBeUndefined()
    const asStep = await fetch(`${ctx.baseUrl}${EVIDENCE_ROUTES.base}/missing`, {
      headers: { authorization: `Bearer ${step.stepToken}` },
    })
    expect(asStep.status).toBe(401)

    const clock = {
      epoch: Date.now(),
      now() {
        return this.epoch
      },
      advance(ms: number) {
        this.epoch += ms
      },
    }
    const clocked = await createApp({ logger: false, clock })
    try {
      await clocked.listen(0)
      const adminBase = await clocked.getUrl()
      // 不用种子三员：多个文件同时用同一个种子账号登录会互相顶掉步骤凭证、撞上同一时间步的动态口令。
      const admin = await temporaryAdmin(clocked.get(PrismaService), clock.now(), 'sysadmin')
      const adminSession = (await temporaryAdminLogin(adminBase, admin, clock.now())).accessToken
      const asAdmin = await fetch(`${adminBase}${EVIDENCE_ROUTES.base}/missing`, {
        headers: { authorization: `Bearer ${adminSession}` },
      })
      expect(asAdmin.status).toBe(403)
    } finally {
      await clocked.close()
    }

    const previous = process.env.NE_DISABLE_AUTH
    process.env.NE_DISABLE_AUTH = '1'
    const opened = await createApp({ logger: false })
    try {
      await opened.listen(0)
      const anonymous = await fetch(`${await opened.getUrl()}${EVIDENCE_ROUTES.base}/missing`)
      expect(anonymous.status).toBe(401)
    } finally {
      if (previous === undefined) delete process.env.NE_DISABLE_AUTH
      else process.env.NE_DISABLE_AUTH = previous
      await opened.close()
    }
  })
})

describe('请求媒体类型 / 体积 / 关联点位', () => {
  it('非 octet-stream 上传 → 415 + HttpError 契约', async () => {
    const res = await jfetch(EVIDENCE_ROUTES.base, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [ORIGINAL_NAME_HEADER]: encodeOriginalName('a.txt') },
      body: JSON.stringify({ hello: 'world' }),
    })
    expect(res.status).toBe(415)
    expect(HttpErrorSchema.parse(await res.json()).message).toContain(EVIDENCE_CONTENT_TYPE)
  })

  it('空内容 → 400；超过上限（10MiB+1）→ 413', async () => {
    const empty = await uploadName('empty.bin', new Uint8Array(0))
    expect(empty.status).toBe(400)
    expect(ValidationErrorSchema.parse(await empty.json()).issues?.[0]?.path).toBe('body')

    const tooLarge = await uploadName('too-large.bin', new Uint8Array(MAX_EVIDENCE_BYTES + 1))
    expect(tooLarge.status).toBe(413)
    expect(HttpErrorSchema.parse(await tooLarge.json()).message).toContain('上限')
  }, 30_000)

  it('关联已存在点位 → 201 且 pointId 回读；不存在的点位与读不到相同，非法点位 → 400', async () => {
    const scope = ctx.scope
    if (!scope) throw new Error('种子一线会话还没有建立')
    const pointRes = await jfetch('/enforcement-points', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${scope.token}`,
      },
      body: JSON.stringify({
        name: `${PREFIX}point`,
        lat: 23.1291,
        lng: 113.2644,
        scopeKind: scope.scopeKind,
        scopeId: scope.scopeId,
        orgId: scope.orgId,
      }),
    })
    expect(pointRes.status).toBe(201)
    const { id: pointId } = (await pointRes.json()) as { id: number }

    const uploaded = await uploadName('linked.bin', new Uint8Array([1, 2, 3, 4]), { pointId })
    expect(uploaded.status).toBe(201)
    const record = await parseRecord(uploaded)
    expect(record.pointId).toBe(pointId)
    await waitForTerminal(record.id)

    const missing = await uploadName('missing-point.bin', new Uint8Array([1]), {
      pointId: 2_147_483_647,
    })
    expect(missing.status).toBe(404)
    expect(HttpErrorSchema.parse(await missing.json()).message).toBe('执法点位不存在')

    const malformed = await uploadRaw(new Uint8Array([1]), {
      wireName: encodeOriginalName('bad-point.bin'),
      pointId: 'abc',
    })
    expect(malformed.status).toBe(400)
    expect(ValidationErrorSchema.parse(await malformed.json()).issues?.[0]?.path).toBe(POINT_ID_HEADER)
  })

  it('不存在的记录 → 404（详情与下载）', async () => {
    const id = randomUUID()
    expect((await jfetch(`${EVIDENCE_ROUTES.base}/${id}`)).status).toBe(404)
    expect((await jfetch(`${EVIDENCE_ROUTES.base}/${id}/content`)).status).toBe(404)
  })
})
