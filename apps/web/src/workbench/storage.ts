// 工作台本地演示存储基础（#196 规格 §5 / §4）：
// - 所有 localStorage 键统一前缀 ne:workbench-demo:v1:；备份命名空间在演示前缀之外；
// - 每个键包一层版本信封 { schemaVersion, revision, updatedAt, data }；
// - 损坏（JSON 解析失败 / 更高未知 schemaVersion / 信封或数据不合法）隔离备份并报告 reset_needed，
//   绝不静默清空原键；读取方按条目独立校验，单条损坏不拖垮同键其余条目；
// - 配额不足 / 存储不可用统一抛 DemoStorageError（结构化 reason），不散落裸异常。
import { z } from 'zod'

export const DEMO_NAMESPACE_PREFIX = 'ne:workbench-demo:'
export const DEMO_STORAGE_PREFIX = `${DEMO_NAMESPACE_PREFIX}v1:`
export const DEMO_BACKUP_PREFIX = 'ne:workbench-demo-backup:'
export const DEMO_ACTOR_KEY = 'ne:workbench-demo-actor'
export const DEMO_SCHEMA_VERSION = 1

export const DEMO_STORAGE_KEYS = {
  meta: `${DEMO_STORAGE_PREFIX}meta`,
  records: `${DEMO_STORAGE_PREFIX}records`,
} as const

export function workspaceStorageKey(workspaceId: string): string {
  return `${DEMO_STORAGE_PREFIX}workspace:${workspaceId}`
}

export function userPrefsStorageKey(userId: string): string {
  return `${DEMO_STORAGE_PREFIX}user:${userId}:prefs`
}

export function userDraftsStorageKey(userId: string): string {
  return `${DEMO_STORAGE_PREFIX}user:${userId}:drafts`
}

export function userUnreadStorageKey(userId: string): string {
  return `${DEMO_STORAGE_PREFIX}user:${userId}:unread`
}

/** 滚动位置在 sessionStorage 中按用户隔离（同前缀便于识别，但不进 localStorage）。 */
export function scrollStorageKey(userId: string): string {
  return `${DEMO_STORAGE_PREFIX}scroll:${userId}`
}

export function backupStorageKey(timestamp: string, originalKey: string): string {
  return `${DEMO_BACKUP_PREFIX}${timestamp}:${originalKey}`
}

export function isWorkbenchDemoStorageKey(key: string): boolean {
  return key.startsWith(DEMO_STORAGE_PREFIX)
}

// ---------- 结构化错误 ----------

export type DemoStorageErrorReason = 'quota_exceeded' | 'unavailable' | 'corrupted'

export class DemoStorageError extends Error {
  readonly reason: DemoStorageErrorReason

  constructor(
    reason: DemoStorageErrorReason,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'DemoStorageError'
    this.reason = reason
  }
}

function isQuotaError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  const record = error as { name?: unknown; code?: unknown }
  return (
    record.name === 'QuotaExceededError' ||
    record.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    record.code === 22 ||
    record.code === 1014
  )
}

function wrapStorageError(error: unknown, operation: 'read' | 'write'): DemoStorageError {
  if (error instanceof DemoStorageError) return error
  if (operation === 'write' && isQuotaError(error)) {
    return new DemoStorageError('quota_exceeded', '本地演示存储空间不足', { cause: error })
  }
  return new DemoStorageError('unavailable', '本地演示存储不可用', { cause: error })
}

export function resolveLocalStorage(): Storage {
  try {
    if (typeof window === 'undefined') throw new Error('no window')
    const storage = window.localStorage
    if (!storage) throw new Error('no localStorage')
    return storage
  } catch (error) {
    throw new DemoStorageError('unavailable', '本地演示存储不可用', { cause: error })
  }
}

export function resolveSessionStorage(): Storage {
  try {
    if (typeof window === 'undefined') throw new Error('no window')
    const storage = window.sessionStorage
    if (!storage) throw new Error('no sessionStorage')
    return storage
  } catch (error) {
    throw new DemoStorageError('unavailable', '浏览器会话存储不可用', { cause: error })
  }
}

// ---------- 原始键读写 ----------

export function readRawValue(key: string, storage?: Storage): string | null {
  const target = storage ?? resolveLocalStorage()
  try {
    return target.getItem(key)
  } catch (error) {
    throw wrapStorageError(error, 'read')
  }
}

export function writeRawValue(key: string, value: string, storage?: Storage): void {
  const target = storage ?? resolveLocalStorage()
  try {
    target.setItem(key, value)
  } catch (error) {
    throw wrapStorageError(error, 'write')
  }
}

export function removeRawValue(key: string, storage?: Storage): void {
  const target = storage ?? resolveLocalStorage()
  try {
    target.removeItem(key)
  } catch (error) {
    throw wrapStorageError(error, 'read')
  }
}

export function listStorageKeys(storage: Storage): string[] {
  try {
    const keys: string[] = []
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index)
      if (key !== null) keys.push(key)
    }
    return keys
  } catch (error) {
    throw wrapStorageError(error, 'read')
  }
}

/**
 * 把损坏的原键原始内容复制到备份命名空间（位于 ne:workbench-demo: 前缀之外）。
 * 同内容已有备份时复用，不重复堆积；不同内容同毫秒时追加序号避免覆盖。
 */
export function backupRawValue(
  timestamp: string,
  originalKey: string,
  raw: string,
  storage?: Storage,
): string {
  const target = storage ?? resolveLocalStorage()
  const base = backupStorageKey(timestamp, originalKey)
  const marker = `:${originalKey}`
  const forOriginalKey = listStorageKeys(target).filter(
    (key) =>
      key.startsWith(DEMO_BACKUP_PREFIX) &&
      (key.endsWith(marker) || key.includes(`${marker}:`)),
  )
  for (const key of forOriginalKey) {
    if (readRawValue(key, target) === raw) return key
  }
  let candidate = base
  let suffix = 1
  while (readRawValue(candidate, target) !== null) {
    candidate = `${base}:${suffix}`
    suffix += 1
  }
  writeRawValue(candidate, raw, target)
  return candidate
}

// ---------- 版本信封 ----------

export const DemoMetaSchema = z
  .object({
    seedVersion: z.number().int().positive(),
    initializedAt: z.string().datetime(),
  })
  .strict()
export type DemoMeta = z.infer<typeof DemoMetaSchema>

export interface DemoEnvelope<T> {
  readonly schemaVersion: typeof DEMO_SCHEMA_VERSION
  readonly revision: number
  readonly updatedAt: string
  readonly data: T
}

/** 单步迁移：输入 schemaVersion=N 的原始信封，输出 schemaVersion=N+1 的信封。 */
export type DemoEnvelopeMigration = (
  envelope: Record<string, unknown>,
) => Record<string, unknown>

/** 逐版迁移注册表：键为源 schemaVersion，函数负责升级到 N+1；不得跳版。 */
export type DemoMigrationRegistry = Readonly<Record<number, DemoEnvelopeMigration>>

/**
 * 生产逐版迁移表。当前 schemaVersion=1 为初始版本，尚无历史版本需迁移；
 * 每次提升 DEMO_SCHEMA_VERSION 时在此登记对应版本的逐版迁移函数。
 */
export const DEMO_SCHEMA_MIGRATIONS: DemoMigrationRegistry = Object.freeze({})

export interface DemoMigrationOptions {
  /** 目标版本；缺省为当前 DEMO_SCHEMA_VERSION */
  targetVersion?: number
  /** 测试可注入自定义逐版迁移表验证迁移管线 */
  migrations?: DemoMigrationRegistry
}

export type DemoMigrationResult =
  | {
      readonly status: 'ok'
      readonly schemaVersion: number
      readonly envelope: Record<string, unknown>
    }
  | {
      readonly status: 'error'
      readonly reason: 'unsupported_schema_version' | 'invalid_envelope'
      readonly message: string
    }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 按版本顺序逐级执行迁移函数（N → N+1 → … → targetVersion）。
 * - 更高未知版本或缺失迁移步骤 → unsupported_schema_version；
 * - 迁移函数抛错、返回非对象或未推进到恰好下一版本 → invalid_envelope。
 */
export function migrateDemoEnvelope(
  parsed: unknown,
  options: DemoMigrationOptions = {},
): DemoMigrationResult {
  if (!isPlainObject(parsed)) {
    return { status: 'error', reason: 'invalid_envelope', message: '本地演示数据信封损坏，可重置演示数据' }
  }
  const targetVersion = options.targetVersion ?? DEMO_SCHEMA_VERSION
  const migrations = options.migrations ?? DEMO_SCHEMA_MIGRATIONS
  const rawVersion = parsed['schemaVersion']
  if (
    typeof rawVersion !== 'number' ||
    !Number.isInteger(rawVersion) ||
    rawVersion < 0
  ) {
    return { status: 'error', reason: 'invalid_envelope', message: '本地演示数据信封损坏，可重置演示数据' }
  }
  let current = parsed
  let version = rawVersion
  if (version > targetVersion) {
    return {
      status: 'error',
      reason: 'unsupported_schema_version',
      message: `本地演示数据版本（${version}）不受当前版本（${targetVersion}）支持，已隔离备份，可重置演示数据`,
    }
  }
  while (version < targetVersion) {
    const migration = migrations[version]
    if (typeof migration !== 'function') {
      return {
        status: 'error',
        reason: 'unsupported_schema_version',
        message: `本地演示数据版本（${version}）不受当前版本（${targetVersion}）支持，已隔离备份，可重置演示数据`,
      }
    }
    let next: unknown
    try {
      next = migration(current)
    } catch {
      return { status: 'error', reason: 'invalid_envelope', message: '本地演示数据版本迁移失败，已隔离备份，可重置演示数据' }
    }
    if (!isPlainObject(next) || next['schemaVersion'] !== version + 1) {
      return { status: 'error', reason: 'invalid_envelope', message: '本地演示数据版本迁移失败，已隔离备份，可重置演示数据' }
    }
    current = next
    version += 1
  }
  return { status: 'ok', schemaVersion: version, envelope: current }
}

export interface DemoReadOptions {
  storage?: Storage
  /** 备份键使用的时间戳（缺省当前时间）；测试可注入固定值 */
  now?: string
  /** 逐版迁移表覆盖（缺省生产注册表）；测试注入用 */
  migrations?: DemoMigrationRegistry
}

export interface DemoWriteOptions {
  storage?: Storage
  now?: string
  revision?: number
}

export type DemoEnvelopeCorruptionReason =
  | 'invalid_json'
  | 'unsupported_schema_version'
  | 'invalid_envelope'
  | 'invalid_data'

export type DemoEnvelopeReadResult<T> =
  | {
      readonly status: 'ok'
      readonly key: string
      readonly envelope: DemoEnvelope<T>
      /** 若本次读取经逐版迁移升级，记录原 schemaVersion */
      readonly migratedFrom?: number
    }
  | { readonly status: 'missing'; readonly key: string }
  | {
      readonly status: 'reset_needed'
      readonly key: string
      readonly resetNeeded: true
      readonly reason: DemoEnvelopeCorruptionReason
      /** 隔离备份键；备份写入失败时为 null（原键仍保留） */
      readonly backupKey: string | null
      readonly message: string
    }

const EnvelopeShapeSchema = z
  .object({
    schemaVersion: z.literal(DEMO_SCHEMA_VERSION),
    revision: z.number().int().positive(),
    updatedAt: z.string().datetime(),
    data: z.unknown(),
  })
  .strict()

function quarantine<T>(
  key: string,
  raw: string,
  reason: DemoEnvelopeCorruptionReason,
  message: string,
  storage: Storage,
  options: DemoReadOptions,
): DemoEnvelopeReadResult<T> {
  let backupKey: string | null
  try {
    backupKey = backupRawValue(options.now ?? new Date().toISOString(), key, raw, storage)
  } catch {
    // 原键保持原样不清空；备份失败时仅报告 reset_needed。
    backupKey = null
  }
  return { status: 'reset_needed', key, resetNeeded: true, reason, backupKey, message }
}

/**
 * 读取版本信封并校验数据：
 * - 缺键 → missing；
 * - JSON 解析失败 / 更高未知 schemaVersion / 信封或数据不合法 → 备份原键并返回 reset_needed；
 * - 合法 → ok（返回 data 的 schema 校验结果）。
 */
export function readDemoEnvelope<T>(
  key: string,
  dataSchema: z.ZodType<T>,
  options: DemoReadOptions = {},
): DemoEnvelopeReadResult<T> {
  const storage = options.storage ?? resolveLocalStorage()
  const raw = readRawValue(key, storage)
  if (raw === null) return { status: 'missing', key }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return quarantine(key, raw, 'invalid_json', '本地演示数据不是合法 JSON，已隔离备份，可重置演示数据', storage, options)
  }

  let migratedFrom: number | undefined
  if (isPlainObject(parsed)) {
    const version = parsed['schemaVersion']
    if (typeof version === 'number' && version !== DEMO_SCHEMA_VERSION) {
      if (version > DEMO_SCHEMA_VERSION) {
        return quarantine(
          key,
          raw,
          'unsupported_schema_version',
          `本地演示数据版本（${version}）不受当前版本（${DEMO_SCHEMA_VERSION}）支持，已隔离备份，可重置演示数据`,
          storage,
          options,
        )
      }
      const migrated = migrateDemoEnvelope(parsed, {
        targetVersion: DEMO_SCHEMA_VERSION,
        ...(options.migrations ? { migrations: options.migrations } : {}),
      })
      if (migrated.status !== 'ok') {
        return quarantine(key, raw, migrated.reason, migrated.message, storage, options)
      }
      migratedFrom = version
      parsed = migrated.envelope
    }
  }

  const shape = EnvelopeShapeSchema.safeParse(parsed)
  if (!shape.success) {
    return quarantine(key, raw, 'invalid_envelope', '本地演示数据信封损坏，已隔离备份，可重置演示数据', storage, options)
  }

  const data = dataSchema.safeParse(shape.data.data)
  if (!data.success) {
    return quarantine(key, raw, 'invalid_data', '本地演示数据校验失败，已隔离备份，可重置演示数据', storage, options)
  }

  const envelope: DemoEnvelope<T> = {
    schemaVersion: DEMO_SCHEMA_VERSION,
    revision: shape.data.revision,
    updatedAt: shape.data.updatedAt,
    data: data.data,
  }
  if (migratedFrom !== undefined) {
    // 迁移成功后回写当前版本信封，保留 revision/updatedAt；回写失败不阻断本次读取。
    try {
      writeRawValue(key, JSON.stringify(envelope), storage)
    } catch {
      // 存储不可用或配额不足时保留原键，下次读取再迁移。
    }
  }
  return migratedFrom === undefined
    ? { status: 'ok', key, envelope }
    : { status: 'ok', key, envelope, migratedFrom }
}

function peekRevision(storage: Storage, key: string): number | null {
  let raw: string | null
  try {
    raw = readRawValue(key, storage)
  } catch {
    return null
  }
  if (raw === null) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    const version = (parsed as Record<string, unknown> | null)?.['schemaVersion']
    const revision = (parsed as Record<string, unknown> | null)?.['revision']
    if (
      typeof version === 'number' &&
      Number.isInteger(version) &&
      version >= 0 &&
      version <= DEMO_SCHEMA_VERSION &&
      typeof revision === 'number' &&
      Number.isInteger(revision) &&
      revision > 0
    ) {
      return revision
    }
    return null
  } catch {
    return null
  }
}

/** 写入版本信封；未显式给 revision 时在现有合法信封基础上 +1（新键从 1 开始）。 */
export function writeDemoEnvelope<T>(
  key: string,
  data: T,
  options: DemoWriteOptions = {},
): DemoEnvelope<T> {
  const storage = options.storage ?? resolveLocalStorage()
  const updatedAt = options.now ?? new Date().toISOString()
  const revision = options.revision ?? (peekRevision(storage, key) ?? 0) + 1
  const envelope: DemoEnvelope<T> = {
    schemaVersion: DEMO_SCHEMA_VERSION,
    revision,
    updatedAt,
    data,
  }
  writeRawValue(key, JSON.stringify(envelope), storage)
  return envelope
}

/**
 * 读取 → 更新 → 写入（revision +1）。损坏键不静默覆盖，抛 DemoStorageError('corrupted')；
 * schema 校验失败抛 zod 错误（调用方 bug，不是存储损坏）。
 */
export function updateDemoEnvelope<T>(
  key: string,
  dataSchema: z.ZodType<T>,
  updater: (current: T | null) => T,
  options: DemoWriteOptions = {},
): DemoEnvelope<T> {
  const storage = options.storage ?? resolveLocalStorage()
  const read = readDemoEnvelope(key, dataSchema, { storage, now: options.now })
  if (read.status === 'reset_needed') {
    throw new DemoStorageError('corrupted', read.message)
  }
  const current = read.status === 'ok' ? read.envelope.data : null
  const currentRevision = read.status === 'ok' ? read.envelope.revision : 0
  const next = dataSchema.parse(updater(current))
  return writeDemoEnvelope(key, next, {
    storage,
    now: options.now,
    revision: options.revision ?? currentRevision + 1,
  })
}

// ---------- 逐项校验边界 ----------

export interface CorruptedItemMarker {
  readonly kind: string
  readonly index: number
  readonly id: string | null
  readonly issues: readonly string[]
}

/** 损坏条目的原始值与在原聚合数组中的位置（写回时按原位合并，不让损坏条目被静默丢弃）。 */
export interface OrderedRawItem {
  readonly order: number
  readonly raw: unknown
}

/**
 * 将损坏原始条目按原位置并回健康条目数组：
 * healthy 只包含合法条目且保持原相对顺序，追加的新条目位于末尾；
 * 按 order 升序插入后，原数组中的每条损坏项回到原位，健康条目顺序不变。
 */
export function mergeOrderedRawItems<T>(
  healthy: readonly T[],
  corrupted: readonly OrderedRawItem[] | undefined,
): unknown[] {
  if (corrupted === undefined || corrupted.length === 0) return [...healthy]
  const merged: unknown[] = [...healthy]
  const ordered = [...corrupted].sort((a, b) => a.order - b.order)
  for (const item of ordered) {
    const at = Math.min(Math.max(0, item.order), merged.length)
    merged.splice(at, 0, item.raw)
  }
  return merged
}

/**
 * 逐条校验集合：健康条目照常返回，损坏条目只进入诊断标记（标记 corrupted/跳过），
 * 不把整个键判为损坏。供 records 以及后续工作区聚合（对话/成果）共用。
 */
export function validateItemList<T>(
  rawItems: readonly unknown[],
  itemSchema: z.ZodType<T>,
  kind: string,
): { items: T[]; corrupted: CorruptedItemMarker[] } {
  const items: T[] = []
  const corrupted: CorruptedItemMarker[] = []
  rawItems.forEach((raw, index) => {
    const parsed = itemSchema.safeParse(raw)
    if (parsed.success) {
      items.push(parsed.data)
      return
    }
    const rawId =
      typeof raw === 'object' && raw !== null && typeof (raw as { id?: unknown }).id === 'string'
        ? (raw as { id: string }).id
        : null
    corrupted.push({
      kind,
      index,
      id: rawId,
      issues: parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    })
  })
  return { items, corrupted }
}

// ---------- 工作区键 ----------

export type WorkspaceStoreReadResult<T> =
  | {
      readonly status: 'ok'
      readonly resetNeeded: false
      readonly envelope: DemoEnvelope<T>
      readonly backupKey: null
    }
  | {
      readonly status: 'missing'
      readonly resetNeeded: boolean
      readonly envelope: null
      readonly backupKey: null
    }
  | {
      readonly status: 'reset_needed'
      readonly resetNeeded: true
      readonly envelope: null
      readonly backupKey: string | null
      readonly reason: DemoEnvelopeCorruptionReason
      readonly message: string
    }

/**
 * 读取工作区聚合键：缺键时若 meta 已存在，按工作区损坏报告 resetNeeded（不触发重新种子）；
 * 工作区聚合种子由后续票补齐，基础票保证「不覆盖回填」。
 */
export function readWorkspaceStore<T>(
  workspaceId: string,
  dataSchema: z.ZodType<T>,
  options: DemoReadOptions = {},
): WorkspaceStoreReadResult<T> {
  const storage = options.storage ?? resolveLocalStorage()
  const key = workspaceStorageKey(workspaceId)
  const read = readDemoEnvelope(key, dataSchema, options)
  if (read.status === 'ok') {
    return { status: 'ok', resetNeeded: false, envelope: read.envelope, backupKey: null }
  }
  if (read.status === 'missing') {
    const initialized = readRawValue(DEMO_STORAGE_KEYS.meta, storage) !== null
    return { status: 'missing', resetNeeded: initialized, envelope: null, backupKey: null }
  }
  return {
    status: 'reset_needed',
    resetNeeded: true,
    envelope: null,
    backupKey: read.backupKey,
    reason: read.reason,
    message: read.message,
  }
}

export function writeWorkspaceStore<T>(
  workspaceId: string,
  data: T,
  options: DemoWriteOptions = {},
): DemoEnvelope<T> {
  return writeDemoEnvelope(workspaceStorageKey(workspaceId), data, options)
}

export function updateWorkspaceStore<T>(
  workspaceId: string,
  dataSchema: z.ZodType<T>,
  updater: (current: T | null) => T,
  options: DemoWriteOptions = {},
): DemoEnvelope<T> {
  return updateDemoEnvelope(workspaceStorageKey(workspaceId), dataSchema, updater, options)
}
