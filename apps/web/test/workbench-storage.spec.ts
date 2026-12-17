// 本地演示存储基础（#199 / 规格 §5、§4）：
// 命名空间与键名、版本信封、逐项校验边界、损坏隔离备份与不静默清空、
// 仅首次初始化与缺键不覆盖、配额/不可用结构化错误、与认证键隔离。
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  DEMO_ACTOR_KEY,
  DEMO_BACKUP_PREFIX,
  DEMO_SCHEMA_VERSION,
  DEMO_STORAGE_KEYS,
  DEMO_STORAGE_PREFIX,
  DemoMetaSchema,
  DemoStorageError,
  backupStorageKey,
  isWorkbenchDemoStorageKey,
  readDemoEnvelope,
  readRawValue,
  readWorkspaceStore,
  scrollStorageKey,
  updateDemoEnvelope,
  userDraftsStorageKey,
  userPrefsStorageKey,
  userUnreadStorageKey,
  workspaceStorageKey,
  writeDemoEnvelope,
  writeWorkspaceStore,
} from '../src/workbench/storage.js'
import {
  readRecordsStore,
  writeRecordsStore,
  type WorkbenchRecordsData,
} from '../src/workbench/records-store.js'
import {
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_SEED_VERSION,
} from '../src/workbench/seeds.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'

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
  entries(): Array<[string, string]> {
    return Array.from(this.map.entries())
  }
}

class QuotaStorage extends MemoryStorage {
  constructor(private readonly blockedKey: string) {
    super()
  }
  override setItem(key: string, value: string): void {
    if (key === this.blockedKey) {
      const error = new Error('quota exceeded')
      error.name = 'QuotaExceededError'
      throw error
    }
    super.setItem(key, value)
  }
}

class ToggleQuotaStorage extends MemoryStorage {
  quotaEnabled = false
  override setItem(key: string, value: string): void {
    if (this.quotaEnabled) {
      const error = new Error('quota exceeded')
      error.name = 'QuotaExceededError'
      throw error
    }
    super.setItem(key, value)
  }
}

class BrokenStorage extends MemoryStorage {
  override getItem(): string | null {
    throw new Error('storage disabled')
  }
  override setItem(): void {
    throw new Error('storage disabled')
  }
}

const FixedNumberSchema = z.object({ count: z.number().int().min(0) }).strict()
const NOW = '2026-12-01T00:00:00.000Z'

function rawEnvelope(data: unknown, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    schemaVersion: DEMO_SCHEMA_VERSION,
    revision: 1,
    updatedAt: NOW,
    data,
    ...overrides,
  })
}

describe('演示存储命名空间与键名', () => {
  it('统一前缀与各键名固定；备份前缀在演示前缀之外，actor 键在 sessionStorage 命名空间', () => {
    expect(DEMO_STORAGE_PREFIX).toBe('ne:workbench-demo:v1:')
    expect(DEMO_BACKUP_PREFIX).toBe('ne:workbench-demo-backup:')
    expect(DEMO_ACTOR_KEY).toBe('ne:workbench-demo-actor')
    expect(DEMO_SCHEMA_VERSION).toBe(1)
    expect(DEMO_STORAGE_KEYS).toEqual({
      meta: 'ne:workbench-demo:v1:meta',
      records: 'ne:workbench-demo:v1:records',
    })
    expect(workspaceStorageKey('ws-1')).toBe('ne:workbench-demo:v1:workspace:ws-1')
    expect(userPrefsStorageKey('user-1')).toBe('ne:workbench-demo:v1:user:user-1:prefs')
    expect(userDraftsStorageKey('user-1')).toBe('ne:workbench-demo:v1:user:user-1:drafts')
    expect(userUnreadStorageKey('user-1')).toBe('ne:workbench-demo:v1:user:user-1:unread')
    expect(scrollStorageKey('user-1')).toBe('ne:workbench-demo:v1:scroll:user-1')
    expect(backupStorageKey('2026-12-01T00:00:00.000Z', DEMO_STORAGE_KEYS.records)).toBe(
      'ne:workbench-demo-backup:2026-12-01T00:00:00.000Z:ne:workbench-demo:v1:records',
    )
    expect(backupStorageKey('t', DEMO_STORAGE_KEYS.records).startsWith(DEMO_STORAGE_PREFIX)).toBe(false)
    expect(isWorkbenchDemoStorageKey('ne:workbench-demo:v1:meta')).toBe(true)
    expect(isWorkbenchDemoStorageKey('ne:workbench-demo-actor')).toBe(false)
    expect(isWorkbenchDemoStorageKey('ne:workbench-demo-backup:t:ne:workbench-demo:v1:meta')).toBe(false)
    expect(isWorkbenchDemoStorageKey('ne.loginName')).toBe(false)
  })
})

describe('版本信封读写与更新', () => {
  it('写入携带 schemaVersion / revision / updatedAt / data，再写递增 revision，更新器读到当前值', () => {
    const storage = new MemoryStorage()
    const first = writeDemoEnvelope('k', { count: 1 }, { storage, now: NOW })
    expect(first).toEqual({ schemaVersion: 1, revision: 1, updatedAt: NOW, data: { count: 1 } })
    expect(JSON.parse(readRawValue('k', storage) ?? 'null')).toEqual(first)

    const read = readDemoEnvelope('k', FixedNumberSchema, { storage })
    expect(read.status).toBe('ok')
    if (read.status !== 'ok') throw new Error('expected ok')
    expect(read.envelope).toEqual(first)

    const second = writeDemoEnvelope('k', { count: 2 }, { storage, now: '2026-12-02T00:00:00.000Z' })
    expect(second.revision).toBe(2)
    expect(second.updatedAt).toBe('2026-12-02T00:00:00.000Z')

    const updated = updateDemoEnvelope(
      'k',
      FixedNumberSchema,
      (current) => {
        expect(current).toEqual({ count: 2 })
        return { count: (current?.count ?? 0) + 5 }
      },
      { storage, now: '2026-12-03T00:00:00.000Z' },
    )
    expect(updated).toEqual({
      schemaVersion: 1,
      revision: 3,
      updatedAt: '2026-12-03T00:00:00.000Z',
      data: { count: 7 },
    })
  })

  it('update 在键缺失时从 null 开始并写入 revision 1', () => {
    const storage = new MemoryStorage()
    const envelope = updateDemoEnvelope('fresh', FixedNumberSchema, (current) => {
      expect(current).toBeNull()
      return { count: 3 }
    }, { storage, now: NOW })
    expect(envelope.revision).toBe(1)
    expect(readDemoEnvelope('fresh', FixedNumberSchema, { storage })).toMatchObject({
      status: 'ok',
      envelope: { data: { count: 3 } },
    })
  })

  it('信封与数据 schema 严格：未知字段或错误类型判为损坏并隔离备份', () => {
    const storage = new MemoryStorage()
    const raw = rawEnvelope({ count: 1 }, { extra: true })
    storage.setItem('strict', raw)
    const read = readDemoEnvelope('strict', FixedNumberSchema, { storage, now: NOW })
    expect(read.status).toBe('reset_needed')
    if (read.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(read.resetNeeded).toBe(true)
    expect(read.reason).toBe('invalid_envelope')
    expect(read.backupKey).toMatch(new RegExp(`^${DEMO_BACKUP_PREFIX}${NOW}:strict`))
    expect(storage.getItem(read.backupKey ?? '')).toBe(raw)
    expect(storage.getItem('strict')).toBe(raw)
  })
})

describe('损坏隔离与备份（不静默清空）', () => {
  it('JSON 解析失败：原键保留并备份到演示前缀外，报告 reset_needed', () => {
    const storage = new MemoryStorage()
    const raw = '{not-json'
    storage.setItem(DEMO_STORAGE_KEYS.records, raw)
    const read = readDemoEnvelope(DEMO_STORAGE_KEYS.records, FixedNumberSchema, { storage, now: NOW })
    expect(read.status).toBe('reset_needed')
    if (read.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(read.reason).toBe('invalid_json')
    expect(read.resetNeeded).toBe(true)
    expect(read.backupKey?.startsWith(`${DEMO_BACKUP_PREFIX}${NOW}:`)).toBe(true)
    const backupKey = read.backupKey ?? ''
    expect(storage.getItem(backupKey)).toBe(raw)
    expect(storage.getItem(DEMO_STORAGE_KEYS.records)).toBe(raw)
    expect(isWorkbenchDemoStorageKey(backupKey)).toBe(false)
  })

  it('更高未知 schemaVersion：隔离备份并报告 reset_needed，不清空原键', () => {
    const storage = new MemoryStorage()
    const raw = rawEnvelope({ count: 9 }, { schemaVersion: 2 })
    storage.setItem('future', raw)
    const read = readDemoEnvelope('future', FixedNumberSchema, { storage, now: NOW })
    expect(read.status).toBe('reset_needed')
    if (read.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(read.reason).toBe('unsupported_schema_version')
    expect(read.backupKey?.startsWith(DEMO_BACKUP_PREFIX)).toBe(true)
    expect(storage.getItem(read.backupKey ?? '')).toBe(raw)
    expect(storage.getItem('future')).toBe(raw)
    // 同内容重复读取不重复堆积备份键
    const again = readDemoEnvelope('future', FixedNumberSchema, { storage, now: '2026-12-02T00:00:00.000Z' })
    expect(again.status).toBe('reset_needed')
    if (again.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(again.backupKey).toBe(read.backupKey)
    expect(storage.entries().filter(([key]) => key.startsWith(DEMO_BACKUP_PREFIX))).toHaveLength(1)
  })

  it('数据 schema 不匹配：备份原值并报告 reset_needed', () => {
    const storage = new MemoryStorage()
    const raw = rawEnvelope({ count: -1 })
    storage.setItem('bad-data', raw)
    const read = readDemoEnvelope('bad-data', FixedNumberSchema, { storage, now: NOW })
    expect(read.status).toBe('reset_needed')
    if (read.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(read.reason).toBe('invalid_data')
    expect(storage.getItem(read.backupKey ?? '')).toBe(raw)
  })
})

describe('逐项校验边界（单条损坏不拖垮同键其余条目）', () => {
  it('线索/案件/督办/用户逐条独立校验：健康条目全部返回，损坏项进入诊断标记', () => {
    const storage = new MemoryStorage()
    const seed = WORKBENCH_SEED_RECORDS
    const corruptedClue = { ...seed.clues[0], title: '' }
    const corruptedCase = { ...seed.cases[0], status: 'bogus' }
    const corruptedSupervision = { ...seed.supervisions[0], requirement: '' }
    const corruptedActor = { ...seed.actors[0], demoRole: 'admin' }
    const rawData = {
      actors: [seed.actors[1], corruptedActor],
      clues: [seed.clues[1], corruptedClue, seed.clues[2]],
      cases: [corruptedCase, seed.cases[0]],
      supervisions: [seed.supervisions[0], corruptedSupervision],
    }
    storage.setItem(DEMO_STORAGE_KEYS.records, rawEnvelope(rawData))

    const result = readRecordsStore({ storage, now: NOW })
    expect(result.status).toBe('ok')
    expect(result.resetNeeded).toBe(false)
    expect(result.data.actors).toEqual([seed.actors[1]])
    expect(result.data.clues).toEqual([seed.clues[1], seed.clues[2]])
    expect(result.data.cases).toEqual([seed.cases[0]])
    expect(result.data.supervisions).toEqual([seed.supervisions[0]])
    expect(result.corrupted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'actor', index: 1, id: seed.actors[0]!.id }),
        expect.objectContaining({ kind: 'clue', index: 1, id: seed.clues[0]!.id }),
        expect.objectContaining({ kind: 'case', index: 0, id: seed.cases[0]!.id }),
        expect.objectContaining({ kind: 'supervision', index: 1, id: seed.supervisions[0]!.id }),
      ]),
    )
    expect(result.corrupted).toHaveLength(4)
    for (const marker of result.corrupted) {
      expect(marker.issues.length).toBeGreaterThan(0)
    }
    // 结构仍健康的原始键未被改写
    expect(readRawValue(DEMO_STORAGE_KEYS.records, storage)).toBe(rawEnvelope(rawData))
  })

  it('写入 records 时保留单条损坏原始条目与原位置，不因下一次写操作被永久丢弃', () => {
    const storage = new MemoryStorage()
    const seed = WORKBENCH_SEED_RECORDS
    const corruptedClue = { ...seed.clues[0]!, title: '' }
    const corruptedCase = { ...seed.cases[0]!, status: 'bogus' }
    const rawData = {
      actors: [...seed.actors],
      clues: [seed.clues[1], corruptedClue, seed.clues[2]],
      cases: [corruptedCase, seed.cases[0]],
      supervisions: [...seed.supervisions],
    }
    storage.setItem(DEMO_STORAGE_KEYS.records, rawEnvelope(rawData))

    const read = readRecordsStore({ storage, now: NOW })
    expect(read.status).toBe('ok')
    const updatedClue = {
      ...seed.clues[1]!,
      revision: seed.clues[1]!.revision + 1,
      updatedAt: NOW,
    }
    const appendedClue = { ...seed.clues[3]! }
    writeRecordsStore(
      {
        ...read.data,
        clues: [updatedClue, ...read.data.clues.slice(1), appendedClue],
      },
      { storage, now: NOW },
    )

    const persisted = JSON.parse(
      readRawValue(DEMO_STORAGE_KEYS.records, storage) ?? 'null',
    ) as { data: { clues: unknown[]; cases: unknown[] } }
    expect(persisted.data.clues).toEqual([
      updatedClue,
      corruptedClue,
      seed.clues[2],
      appendedClue,
    ])
    expect(persisted.data.cases).toEqual([corruptedCase, seed.cases[0]])
    const reread = readRecordsStore({ storage, now: NOW })
    expect(reread.corrupted.map((marker) => marker.kind)).toEqual(['clue', 'case'])
    expect(reread.data.clues).toEqual([updatedClue, seed.clues[2], appendedClue])
  })

  it('键级 JSON 损坏：readRecordsStore 返回 reset_needed 与备份，不抛异常', () => {
    const storage = new MemoryStorage()
    const raw = '{broken'
    storage.setItem(DEMO_STORAGE_KEYS.records, raw)
    const result = readRecordsStore({ storage, now: NOW })
    expect(result.status).toBe('reset_needed')
    expect(result.resetNeeded).toBe(true)
    expect(result.data).toEqual({ actors: [], clues: [], cases: [], supervisions: [] })
    expect(result.backupKey?.startsWith(DEMO_BACKUP_PREFIX)).toBe(true)
    expect(storage.getItem(result.backupKey ?? '')).toBe(raw)
  })

  it('键缺失返回 missing 且空记录，不写回种子', () => {
    const storage = new MemoryStorage()
    const result = readRecordsStore({ storage })
    expect(result.status).toBe('missing')
    expect(result.resetNeeded).toBe(false)
    expect(result.data.clues).toEqual([])
    expect(storage.length).toBe(0)
  })
})

describe('初始化（bootstrap）只种一次且缺键不覆盖', () => {
  it('meta 不存在时写入 meta 与 records 种子，时间戳与种子常量一致', () => {
    const storage = new MemoryStorage()
    const result = bootstrapWorkbenchDemoStorage({ storage, now: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt })
    expect(result).toEqual({ status: 'seeded', seeded: true, resetNeeded: false, backupKey: null })

    const metaRaw = readRawValue(DEMO_STORAGE_KEYS.meta, storage)
    expect(metaRaw).not.toBeNull()
    const metaRead = readDemoEnvelope(DEMO_STORAGE_KEYS.meta, DemoMetaSchema, { storage })
    expect(metaRead.status).toBe('ok')
    if (metaRead.status !== 'ok') throw new Error('expected meta ok')
    expect(metaRead.envelope).toEqual({
      schemaVersion: 1,
      revision: 1,
      updatedAt: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt,
      data: {
        seedVersion: WORKBENCH_SEED_VERSION,
        initializedAt: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt,
      },
    })

    const records = readRecordsStore({ storage })
    expect(records.status).toBe('ok')
    expect(records.resetNeeded).toBe(false)
    expect(records.corrupted).toEqual([])
    expect(records.data).toEqual(WORKBENCH_SEED_RECORDS)
    expect(records.data.clues).toHaveLength(WORKBENCH_SEED_RECORDS.clues.length)
    expect(records.data.cases).toHaveLength(WORKBENCH_SEED_RECORDS.cases.length)
    // 只写演示命名空间下的键
    expect(
      Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '').every((key) =>
        key.startsWith(DEMO_STORAGE_PREFIX),
      ),
    ).toBe(true)
  })

  it('meta 已存在时再次 bootstrap 不覆盖用户操作（不重写 seeds）', () => {
    const storage = new MemoryStorage()
    bootstrapWorkbenchDemoStorage({ storage, now: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt })
    const modified: WorkbenchRecordsData = {
      ...WORKBENCH_SEED_RECORDS,
      clues: WORKBENCH_SEED_RECORDS.clues.slice(1),
    }
    const written = writeRecordsStore(modified, { storage, now: '2026-12-05T00:00:00.000Z' })
    expect(written.revision).toBe(2)
    const rawBefore = readRawValue(DEMO_STORAGE_KEYS.records, storage)
    const metaBefore = readRawValue(DEMO_STORAGE_KEYS.meta, storage)

    const again = bootstrapWorkbenchDemoStorage({ storage, now: '2026-12-06T00:00:00.000Z' })
    expect(again).toEqual({ status: 'initialized', seeded: false, resetNeeded: false, backupKey: null })
    expect(readRawValue(DEMO_STORAGE_KEYS.records, storage)).toBe(rawBefore)
    expect(readRawValue(DEMO_STORAGE_KEYS.meta, storage)).toBe(metaBefore)
    expect(readRecordsStore({ storage }).data.clues).toHaveLength(
      WORKBENCH_SEED_RECORDS.clues.length - 1,
    )
  })

  it('meta 存在但 records 键缺失：不重跑种子覆盖回填，报告 reset_needed', () => {
    const storage = new MemoryStorage()
    bootstrapWorkbenchDemoStorage({ storage, now: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt })
    storage.removeItem(DEMO_STORAGE_KEYS.records)
    const before = storage.entries()
    const result = bootstrapWorkbenchDemoStorage({ storage })
    expect(result.status).toBe('reset_needed')
    expect(result.seeded).toBe(false)
    expect(result.resetNeeded).toBe(true)
    expect(storage.getItem(DEMO_STORAGE_KEYS.records)).toBeNull()
    expect(storage.entries()).toEqual(before)
  })

  it('meta 存在但工作区键缺失：不重跑种子，工作区读取报告缺失待重置', () => {
    const storage = new MemoryStorage()
    bootstrapWorkbenchDemoStorage({ storage, now: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt })
    const workspaceKey = workspaceStorageKey('missing-workspace')
    expect(storage.getItem(workspaceKey)).toBeNull()
    const before = readRawValue(DEMO_STORAGE_KEYS.records, storage)

    const again = bootstrapWorkbenchDemoStorage({ storage })
    expect(again.seeded).toBe(false)
    expect(storage.getItem(workspaceKey)).toBeNull()
    expect(readRawValue(DEMO_STORAGE_KEYS.records, storage)).toBe(before)

    const workspace = readWorkspaceStore('missing-workspace', FixedNumberSchema, { storage })
    expect(workspace.status).toBe('missing')
    expect(workspace.resetNeeded).toBe(true)
    expect(workspace.backupKey).toBeNull()
  })

  it('meta 损坏（非法 JSON 或更高版本）时隔离备份并报告 reset_needed，不覆写种子', () => {
    const storage = new MemoryStorage()
    const raw = rawEnvelope({ seedVersion: 1, initializedAt: NOW }, { schemaVersion: 99 })
    storage.setItem(DEMO_STORAGE_KEYS.meta, raw)
    const result = bootstrapWorkbenchDemoStorage({ storage, now: '2026-12-07T00:00:00.000Z' })
    expect(result.seeded).toBe(false)
    expect(result.resetNeeded).toBe(true)
    expect(result.status).toBe('reset_needed')
    expect(result.backupKey?.startsWith(DEMO_BACKUP_PREFIX)).toBe(true)
    expect(storage.getItem(DEMO_STORAGE_KEYS.meta)).toBe(raw)
    expect(storage.getItem(DEMO_STORAGE_KEYS.records)).toBeNull()
  })
})

describe('存储异常结构化错误（配额不足 / 不可用 / 损坏）', () => {
  it('setItem 配额异常抛出 DemoStorageError(quota_exceeded)', () => {
    const storage = new QuotaStorage('blocked')
    try {
      writeDemoEnvelope('blocked', { count: 1 }, { storage, now: NOW })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(DemoStorageError)
      expect((error as DemoStorageError).reason).toBe('quota_exceeded')
    }
  })

  it('update 写入配额不足也抛出结构化错误且不破坏原有值', () => {
    const storage = new ToggleQuotaStorage()
    writeDemoEnvelope('stable', { count: 1 }, { storage, now: NOW })
    const before = storage.getItem('stable')
    storage.quotaEnabled = true
    try {
      updateDemoEnvelope('stable', FixedNumberSchema, () => ({ count: 2 }), { storage, now: NOW })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(DemoStorageError)
      expect((error as DemoStorageError).reason).toBe('quota_exceeded')
    }
    expect(storage.getItem('stable')).toBe(before)
  })

  it('storage 读取/写入不可用抛出 DemoStorageError(unavailable)；读取信封会向上抛出', () => {
    const storage = new BrokenStorage()
    expect(() => readDemoEnvelope('any', FixedNumberSchema, { storage })).toThrowError(DemoStorageError)
    try {
      readDemoEnvelope('any', FixedNumberSchema, { storage })
    } catch (error) {
      expect((error as DemoStorageError).reason).toBe('unavailable')
    }
    try {
      writeDemoEnvelope('any', { count: 1 }, { storage, now: NOW })
    } catch (error) {
      expect((error as DemoStorageError).reason).toBe('unavailable')
    }
  })

  it('损坏键上执行 update 不静默覆盖，抛出 corrupted', () => {
    const storage = new MemoryStorage()
    storage.setItem('bad', '{oops')
    try {
      updateDemoEnvelope('bad', FixedNumberSchema, () => ({ count: 1 }), { storage, now: NOW })
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(DemoStorageError)
      expect((error as DemoStorageError).reason).toBe('corrupted')
    }
    expect(storage.getItem('bad')).toBe('{oops')
  })
})

describe('与认证键和其他本地键隔离', () => {
  it('bootstrap / 读取 / 损坏备份不触碰 ne.loginName 等认证键，也不写入令牌', () => {
    const storage = new MemoryStorage()
    storage.setItem('ne.loginName', '13900001111')
    storage.setItem('ne.auth.refresh', 'opaque-refresh-token')
    storage.setItem('ne:auth:return-to:business', '/workbench')
    storage.setItem('unrelated', 'keep')
    bootstrapWorkbenchDemoStorage({ storage, now: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt })
    const values = storage.entries().filter(([key]) => isWorkbenchDemoStorageKey(key))
    expect(values.length).toBeGreaterThan(0)
    for (const [, value] of values) {
      expect(value).not.toContain('opaque-refresh-token')
      expect(value).not.toContain('accessToken')
      expect(value).not.toContain('refreshToken')
    }
    storage.setItem(DEMO_STORAGE_KEYS.records, '{corrupt')
    readRecordsStore({ storage, now: NOW })
    expect(storage.getItem('ne.loginName')).toBe('13900001111')
    expect(storage.getItem('ne.auth.refresh')).toBe('opaque-refresh-token')
    expect(storage.getItem('ne:auth:return-to:business')).toBe('/workbench')
    expect(storage.getItem('unrelated')).toBe('keep')
    expect(DEMO_STORAGE_KEYS.records.startsWith('ne.loginName')).toBe(false)
    expect(DEMO_ACTOR_KEY).not.toContain(DEMO_STORAGE_PREFIX)
  })

  it('工作区信封可写入/读取，备份键仍落在备份命名空间', () => {
    const storage = new MemoryStorage()
    const key = workspaceStorageKey('ws-1')
    const written = writeWorkspaceStore('ws-1', { count: 2 }, { storage, now: NOW })
    expect(written.revision).toBe(1)
    const read = readWorkspaceStore('ws-1', FixedNumberSchema, { storage })
    expect(read.status).toBe('ok')
    if (read.status !== 'ok') throw new Error('expected ok')
    expect(read.envelope.data).toEqual({ count: 2 })
    storage.setItem(key, '{bad')
    const corrupt = readWorkspaceStore('ws-1', FixedNumberSchema, { storage, now: NOW })
    expect(corrupt.status).toBe('reset_needed')
    expect(corrupt.resetNeeded).toBe(true)
    expect(corrupt.backupKey?.startsWith(DEMO_BACKUP_PREFIX)).toBe(true)
  })
})
