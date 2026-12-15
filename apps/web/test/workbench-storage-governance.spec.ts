// 演示存储治理（#213 / SPEC §5）：
// - schemaVersion 逐版迁移管线（可注入测试迁移）与未知/更高版本隔离备份；
// - 键级 JSON 解析失败隔离备份、备份复用/追加序号与备份失败不抛错、不静默清空；
// - 初始化只种一次、缺工作区键不覆盖回填且诊断可重置；
// - 产品「重置演示数据」与「清除我的草稿与界面偏好」的作用域隔离；
// - 种子 A–F 经真实初始化入口写入完整固定 ID/时间戳（单一事实源）。
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  DEMO_ACTOR_KEY,
  DEMO_BACKUP_PREFIX,
  DEMO_NAMESPACE_PREFIX,
  DEMO_SCHEMA_MIGRATIONS,
  DEMO_SCHEMA_VERSION,
  DEMO_STORAGE_KEYS,
  DEMO_STORAGE_PREFIX,
  DemoMetaSchema,
  migrateDemoEnvelope,
  readDemoEnvelope,
  readRawValue,
  readWorkspaceStore,
  scrollStorageKey,
  userDraftsStorageKey,
  userPrefsStorageKey,
  userUnreadStorageKey,
  workspaceStorageKey,
  writeRawValue,
  type DemoEnvelopeMigration,
  type DemoMigrationRegistry,
} from '../src/workbench/storage.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import {
  clearWorkbenchPersonalDemoData,
  diagnoseWorkbenchDemoStorage,
  resetWorkbenchDemoData,
} from '../src/workbench/demo-governance.js'
import { readRecordsStore } from '../src/workbench/records-store.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import { readConversationDraft, writeConversationDraft } from '../src/workbench/conversation-drafts.js'
import {
  readUserUnreadMap,
  writeConversationUnreadEntry,
} from '../src/workbench/conversation-unread.js'
import {
  readConversationScrollPosition,
  writeConversationScrollPosition,
} from '../src/workbench/conversation-scroll.js'
import { readDeliverableDraft, writeDeliverableDraft } from '../src/workbench/deliverable-drafts.js'
import { readUserPrefs, writeUserPrefs } from '../src/workbench/user-prefs.js'
import { readWorkbenchListContext, writeWorkbenchListContext } from '../src/workbench/list-context.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CASE_IDS,
  WORKBENCH_CLUE_IDS,
  WORKBENCH_CONVERSATION_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_RECORD_NUMBERS,
  WORKBENCH_SEED_D_AUX_BOT_ID,
  WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS,
  WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS,
  WORKBENCH_SEED_D_UNREAD,
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_SEED_WORKSPACES,
  WORKBENCH_SUPERVISION_IDS,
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

class BackupFailingStorage extends MemoryStorage {
  failBackups = true
  override setItem(key: string, value: string): void {
    if (this.failBackups && key.startsWith(DEMO_BACKUP_PREFIX)) {
      const error = new Error('quota exceeded')
      error.name = 'QuotaExceededError'
      throw error
    }
    super.setItem(key, value)
  }
}

const FixedNumberSchema = z.object({ count: z.number().int().min(0) }).strict()
const NOW = '2026-12-01T00:00:00.000Z'

describe('schemaVersion 逐版迁移管线', () => {
  it('按版本顺序逐级执行迁移函数，每级输出作为下一级输入', () => {
    const calls: number[] = []
    const migrations: DemoMigrationRegistry = {
      0: (envelope) => {
        calls.push(0)
        const data = envelope['data'] as Record<string, unknown>
        return { ...envelope, schemaVersion: 1, data: { ...data, steps: ['v1'] } }
      },
      1: (envelope) => {
        calls.push(1)
        const data = envelope['data'] as Record<string, unknown>
        return { ...envelope, schemaVersion: 2, data: { ...data, steps: ['v1', 'v2'] } }
      },
    }
    const result = migrateDemoEnvelope(
      { schemaVersion: 0, revision: 3, updatedAt: NOW, data: { count: 5 } },
      { targetVersion: 2, migrations },
    )
    expect(result).toEqual({
      status: 'ok',
      schemaVersion: 2,
      envelope: {
        schemaVersion: 2,
        revision: 3,
        updatedAt: NOW,
        data: { count: 5, steps: ['v1', 'v2'] },
      },
    })
    expect(calls).toEqual([0, 1])
  })

  it('默认目标版本为当前 schemaVersion；生产迁移表是导出的只读注册表', () => {
    expect(DEMO_SCHEMA_MIGRATIONS).toBeTypeOf('object')
    expect(DEMO_SCHEMA_VERSION).toBe(1)
    const result = migrateDemoEnvelope({
      schemaVersion: DEMO_SCHEMA_VERSION,
      revision: 1,
      updatedAt: NOW,
      data: { count: 1 },
    })
    expect(result).toEqual({
      status: 'ok',
      schemaVersion: DEMO_SCHEMA_VERSION,
      envelope: {
        schemaVersion: DEMO_SCHEMA_VERSION,
        revision: 1,
        updatedAt: NOW,
        data: { count: 1 },
      },
    })
  })

  it('更高未知版本、缺失迁移步骤、迁移抛错或输出不是下一版本均失败', () => {
    expect(
      migrateDemoEnvelope(
        { schemaVersion: 2, revision: 1, updatedAt: NOW, data: {} },
        { targetVersion: 1 },
      ),
    ).toMatchObject({ status: 'error', reason: 'unsupported_schema_version' })

    expect(
      migrateDemoEnvelope(
        { schemaVersion: 0, revision: 1, updatedAt: NOW, data: {} },
        { targetVersion: 2, migrations: { 0: (env) => ({ ...env, schemaVersion: 1 }) } },
      ),
    ).toMatchObject({ status: 'error', reason: 'unsupported_schema_version' })

    const throwing: DemoEnvelopeMigration = () => {
      throw new Error('boom')
    }
    expect(
      migrateDemoEnvelope(
        { schemaVersion: 0, revision: 1, updatedAt: NOW, data: {} },
        { targetVersion: 1, migrations: { 0: throwing } },
      ),
    ).toMatchObject({ status: 'error', reason: 'invalid_envelope' })

    const wrongVersion: DemoEnvelopeMigration = (env) => ({ ...env, schemaVersion: 2 })
    expect(
      migrateDemoEnvelope(
        { schemaVersion: 0, revision: 1, updatedAt: NOW, data: {} },
        { targetVersion: 2, migrations: { 0: wrongVersion } },
      ),
    ).toMatchObject({ status: 'error', reason: 'invalid_envelope' })

    expect(migrateDemoEnvelope(null)).toMatchObject({
      status: 'error',
      reason: 'invalid_envelope',
    })
    expect(migrateDemoEnvelope({ schemaVersion: '1' })).toMatchObject({
      status: 'error',
      reason: 'invalid_envelope',
    })
  })

  it('读取低版本信封经注入迁移升到当前版本并写回存储；迁移后仍按数据 schema 校验', () => {
    const storage = new MemoryStorage()
    const legacyRaw = JSON.stringify({
      schemaVersion: 0,
      revision: 4,
      updatedAt: NOW,
      data: { count: 2 },
    })
    storage.setItem('legacy', legacyRaw)
    const migrations: DemoMigrationRegistry = {
      0: (env) => ({ ...env, schemaVersion: 1 }),
    }
    const read = readDemoEnvelope('legacy', FixedNumberSchema, { storage, now: NOW, migrations })
    expect(read.status).toBe('ok')
    if (read.status !== 'ok') throw new Error('expected ok')
    expect(read.envelope).toEqual({
      schemaVersion: 1,
      revision: 4,
      updatedAt: NOW,
      data: { count: 2 },
    })
    expect(read.migratedFrom).toBe(0)
    expect(JSON.parse(storage.getItem('legacy') ?? 'null')).toEqual(read.envelope)

    // 无迁移函数或迁移后数据不合法：隔离备份原键，不静默清空
    storage.setItem('legacy-missing', legacyRaw)
    const missing = readDemoEnvelope('legacy-missing', FixedNumberSchema, { storage, now: NOW })
    expect(missing.status).toBe('reset_needed')
    if (missing.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(missing.reason).toBe('unsupported_schema_version')
    expect(missing.backupKey?.startsWith(`${DEMO_BACKUP_PREFIX}${NOW}:`)).toBe(true)
    expect(storage.getItem(missing.backupKey ?? '')).toBe(legacyRaw)
    expect(storage.getItem('legacy-missing')).toBe(legacyRaw)

    const badDataRaw = JSON.stringify({
      schemaVersion: 0,
      revision: 1,
      updatedAt: NOW,
      data: { count: -1 },
    })
    storage.setItem('legacy-bad-data', badDataRaw)
    const badData = readDemoEnvelope('legacy-bad-data', FixedNumberSchema, {
      storage,
      now: NOW,
      migrations,
    })
    expect(badData.status).toBe('reset_needed')
    if (badData.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(badData.reason).toBe('invalid_data')
    expect(storage.getItem(badData.backupKey ?? '')).toBe(badDataRaw)
  })
})

describe('隔离备份与不静默清空', () => {
  it('备份失败时原键保留、不抛错，报告 reset_needed 且 backupKey 为 null', () => {
    const storage = new BackupFailingStorage()
    const raw = '{broken-json'
    storage.setItem(DEMO_STORAGE_KEYS.records, raw)
    const read = readDemoEnvelope(DEMO_STORAGE_KEYS.records, FixedNumberSchema, {
      storage,
      now: NOW,
    })
    expect(read.status).toBe('reset_needed')
    if (read.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(read.reason).toBe('invalid_json')
    expect(read.resetNeeded).toBe(true)
    expect(read.backupKey).toBeNull()
    expect(storage.getItem(DEMO_STORAGE_KEYS.records)).toBe(raw)
  })

  it('同内容复用已有备份；同毫秒不同内容追加序号不覆盖已有备份', () => {
    const storage = new MemoryStorage()
    const key = 'k'
    const firstRaw = '{first'
    storage.setItem(key, firstRaw)
    const first = readDemoEnvelope(key, FixedNumberSchema, { storage, now: NOW })
    if (first.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(first.backupKey).toBe(`${DEMO_BACKUP_PREFIX}${NOW}:${key}`)
    expect(storage.getItem(first.backupKey ?? '')).toBe(firstRaw)

    const again = readDemoEnvelope(key, FixedNumberSchema, {
      storage,
      now: '2026-12-02T00:00:00.000Z',
    })
    if (again.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(again.backupKey).toBe(first.backupKey)
    expect(
      Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? '').filter((item) =>
        item.startsWith(DEMO_BACKUP_PREFIX),
      ),
    ).toHaveLength(1)

    const secondRaw = '{second'
    storage.setItem(key, secondRaw)
    const second = readDemoEnvelope(key, FixedNumberSchema, { storage, now: NOW })
    if (second.status !== 'reset_needed') throw new Error('expected reset_needed')
    expect(second.backupKey).toBe(`${DEMO_BACKUP_PREFIX}${NOW}:${key}:1`)
    expect(storage.getItem(second.backupKey ?? '')).toBe(secondRaw)
    expect(storage.getItem(first.backupKey ?? '')).toBe(firstRaw)
    expect(storage.getItem(key)).toBe(secondRaw)
  })

  it('演示命名空间常量与 v1 键前缀分离，备份键在命名空间之外', () => {
    expect(DEMO_NAMESPACE_PREFIX).toBe('ne:workbench-demo:')
    expect(DEMO_STORAGE_PREFIX).toBe('ne:workbench-demo:v1:')
    expect(DEMO_BACKUP_PREFIX.startsWith(DEMO_NAMESPACE_PREFIX)).toBe(false)
  })
})

function listKeys(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '')
}

function seedBaseline(): MemoryStorage {
  const storage = new MemoryStorage()
  bootstrapWorkbenchDemoStorage({ storage, now: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt })
  return storage
}

const D_WORKSPACE = WORKBENCH_WORKSPACE_IDS.d
const D_DELIVERABLE = WORKBENCH_DELIVERABLE_IDS.d.material
const D_VERSION = WORKBENCH_VERSION_IDS.d.materialV3
const BOT_VERIFY = 'clue-verification' as const
const BOT_DRAFTING = 'document-drafting' as const

describe('种子 A–F 经真实初始化入口完整写入', () => {
  it('固定 ID、编号、时间戳来自导出常量，覆盖工作区、对话、成果、版本、督办与结案字段', () => {
    const storage = seedBaseline()
    const meta = readDemoEnvelope(DEMO_STORAGE_KEYS.meta, DemoMetaSchema, { storage })
    expect(meta.status).toBe('ok')
    if (meta.status !== 'ok') throw new Error('expected meta ok')
    expect(meta.envelope).toEqual({
      schemaVersion: 1,
      revision: 1,
      updatedAt: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt,
      data: {
        seedVersion: 1,
        initializedAt: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt,
      },
    })

    const records = readRecordsStore({ storage })
    expect(records.status).toBe('ok')
    expect(records.corrupted).toEqual([])
    expect(records.data).toEqual(WORKBENCH_SEED_RECORDS)
    expect(records.data.actors.map((actor) => actor.id)).toEqual(
      Object.values(WORKBENCH_ACTOR_IDS),
    )
    expect(records.data.clues.map((clue) => clue.id)).toEqual(Object.values(WORKBENCH_CLUE_IDS))
    expect(records.data.clues.map((clue) => clue.clueNo)).toEqual(
      Object.values(WORKBENCH_RECORD_NUMBERS.clues),
    )
    expect(records.data.cases.map((item) => item.id)).toEqual([WORKBENCH_CASE_IDS.e])
    expect(records.data.cases.map((item) => item.caseNo)).toEqual([
      WORKBENCH_RECORD_NUMBERS.cases.e,
    ])
    expect(records.data.supervisions.map((item) => item.id)).toEqual(
      Object.values(WORKBENCH_SUPERVISION_IDS),
    )

    const clueA = records.data.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.a)!
    expect(clueA).toMatchObject({
      status: 'unassigned',
      assigneeId: null,
      workspaceId: null,
      receivedAt: WORKBENCH_SEED_TIMESTAMPS.aReceivedAt,
    })
    const clueB = records.data.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.b)!
    expect(clueB).toMatchObject({
      status: 'assigned',
      assigneeId: WORKBENCH_ACTOR_IDS.handler1,
      workspaceId: null,
      updatedAt: WORKBENCH_SEED_TIMESTAMPS.bUpdatedAt,
    })
    const clueC = records.data.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.c)!
    expect(clueC).toMatchObject({
      status: 'verifying',
      workspaceId: WORKBENCH_WORKSPACE_IDS.c,
    })
    const clueD = records.data.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.d)!
    expect(clueD).toMatchObject({
      status: 'verifying',
      workspaceId: WORKBENCH_WORKSPACE_IDS.d,
      updatedAt: WORKBENCH_SEED_TIMESTAMPS.dSupervision2At,
    })
    const clueE = records.data.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.e)!
    const caseE = records.data.cases.find((item) => item.id === WORKBENCH_CASE_IDS.e)!
    expect(clueE).toMatchObject({
      status: 'converted',
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
      caseId: WORKBENCH_CASE_IDS.e,
      updatedAt: WORKBENCH_SEED_TIMESTAMPS.eClueUpdatedAt,
    })
    expect(caseE).toMatchObject({
      status: 'in_progress',
      workspaceId: WORKBENCH_WORKSPACE_IDS.e,
      sourceClueId: WORKBENCH_CLUE_IDS.e,
      convertedAt: WORKBENCH_SEED_TIMESTAMPS.eConvertedAt,
      updatedAt: WORKBENCH_SEED_TIMESTAMPS.eCaseUpdatedAt,
    })
    const f1 = records.data.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.f1)!
    expect(f1).toMatchObject({
      status: 'closed',
      workspaceId: null,
      closedAt: WORKBENCH_SEED_TIMESTAMPS.f1ClosedAt,
      closedBy: WORKBENCH_ACTOR_IDS.supervisor,
      closeReason: { kind: 'duplicate', note: null },
      closeDisposition: { kind: 'merged', detail: expect.any(String) },
    })
    const f2 = records.data.clues.find((item) => item.id === WORKBENCH_CLUE_IDS.f2)!
    expect(f2).toMatchObject({
      status: 'closed',
      workspaceId: WORKBENCH_WORKSPACE_IDS.f2,
      closedAt: WORKBENCH_SEED_TIMESTAMPS.f2ClosedAt,
      closedBy: WORKBENCH_ACTOR_IDS.supervisor,
      closeReason: { kind: 'other', note: expect.any(String) },
      closeDisposition: { kind: 'transferred', detail: expect.any(String) },
    })
    expect(records.data.cases.some((item) => item.status === 'closed')).toBe(false)

    expect(Object.keys(WORKBENCH_SEED_WORKSPACES).sort()).toEqual(
      [
        WORKBENCH_WORKSPACE_IDS.c,
        WORKBENCH_WORKSPACE_IDS.d,
        WORKBENCH_WORKSPACE_IDS.e,
        WORKBENCH_WORKSPACE_IDS.f2,
      ].sort(),
    )
    for (const [workspaceId, seed] of Object.entries(WORKBENCH_SEED_WORKSPACES)) {
      expect(storage.getItem(workspaceStorageKey(workspaceId))).not.toBeNull()
      const workspace = readWorkspaceData(workspaceId, { storage })
      expect(workspace.status).toBe('ok')
      expect(workspace.corrupted).toEqual([])
      expect(workspace.data).toEqual(seed)
    }

    const workspaceC = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.c]!
    expect(workspaceC.conversations.map((item) => item.id)).toEqual(
      Object.values(WORKBENCH_CONVERSATION_IDS.c),
    )
    expect(workspaceC.conversations.every((item) => item.botId.length > 0)).toBe(true)
    expect(workspaceC.messages).toEqual([])
    expect(workspaceC.deliverables.map((item) => item.id)).toEqual([
      WORKBENCH_DELIVERABLE_IDS.c.material,
    ])
    expect(workspaceC.versions.map((item) => item.id)).toEqual([
      WORKBENCH_VERSION_IDS.c.materialV1,
    ])

    const workspaceD = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.d]!
    expect(workspaceD.workspace.createdAt).toBe(WORKBENCH_SEED_TIMESTAMPS.dWorkspaceCreatedAt)
    const longHistoryMessages = workspaceD.messages.filter(
      (message) => message.botId === WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
    )
    expect(longHistoryMessages).toHaveLength(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT)
    expect(longHistoryMessages.map((message) => message.id)).toEqual([
      ...WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS,
    ])
    expect(
      workspaceD.messages
        .filter((message) => message.botId === WORKBENCH_SEED_D_AUX_BOT_ID)
        .map((message) => message.id),
    ).toEqual(Object.values(WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS))
    expect(
      workspaceD.messages.find(
        (message) => message.id === WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.stoppedAssistant,
      )?.replyStatus,
    ).toBe('stopped')
    expect(
      workspaceD.messages.find(
        (message) => message.id === WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
      )?.replyStatus,
    ).toBe('failed')
    expect(workspaceD.messages.some((message) => message.replyStatus === 'streaming')).toBe(false)
    expect(workspaceD.deliverables.map((item) => item.id)).toEqual([
      WORKBENCH_DELIVERABLE_IDS.d.material,
      WORKBENCH_DELIVERABLE_IDS.d.points,
      WORKBENCH_DELIVERABLE_IDS.d.filingForm,
    ])
    expect(workspaceD.versions.map((version) => version.id)).toEqual([
      WORKBENCH_VERSION_IDS.d.materialV1,
      WORKBENCH_VERSION_IDS.d.materialV2,
      WORKBENCH_VERSION_IDS.d.materialV3,
      WORKBENCH_VERSION_IDS.d.pointsV1,
      WORKBENCH_VERSION_IDS.d.pointsV2,
      WORKBENCH_VERSION_IDS.d.filingFormV1,
      WORKBENCH_VERSION_IDS.d.filingFormV2,
    ])
    expect(
      workspaceD.versions.find((version) => version.id === WORKBENCH_VERSION_IDS.d.materialV3)
        ?.note,
    ).toBe('恢复自 v1')
    expect(
      workspaceD.deliverables.find((item) => item.id === WORKBENCH_DELIVERABLE_IDS.d.material)
        ?.updatedAt,
    ).toBe(WORKBENCH_SEED_TIMESTAMPS.dMaterialV3At)

    const workspaceE = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.e]!
    expect(workspaceE.workspace.caseId).toBe(WORKBENCH_CASE_IDS.e)
    expect(workspaceE.workspace.originClueId).toBe(WORKBENCH_CLUE_IDS.e)
    expect(workspaceE.deliverables.map((item) => item.id)).toEqual([
      WORKBENCH_DELIVERABLE_IDS.e.material,
    ])
    const workspaceF2 = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.f2]!
    expect(workspaceF2.workspace.originClueId).toBe(WORKBENCH_CLUE_IDS.f2)
    expect(workspaceF2.deliverables.map((item) => item.id)).toEqual([
      WORKBENCH_DELIVERABLE_IDS.f2.material,
    ])

    const unread = readUserUnreadMap(WORKBENCH_SEED_D_UNREAD.userId, storage)
    expect(unread[`${WORKBENCH_SEED_D_UNREAD.workspaceId}:${WORKBENCH_SEED_D_UNREAD.botId}`]).toMatchObject({
      count: WORKBENCH_SEED_D_UNREAD.count,
      firstUnreadMessageId: WORKBENCH_SEED_D_UNREAD.firstUnreadMessageId,
      updatedAt: WORKBENCH_SEED_D_UNREAD.updatedAt,
    })

    expect(listKeys(storage).every((key) => key.startsWith(DEMO_STORAGE_PREFIX))).toBe(true)
    expect(listKeys(storage).some((key) => key.startsWith(DEMO_BACKUP_PREFIX))).toBe(false)
  })

  it('已初始化且版本一致时再次 bootstrap 不覆盖用户操作与未读；缺工作区键不回填且诊断可重置', () => {
    const storage = seedBaseline()
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    writeUserPrefs(supervisor, { lastBotByWorkspace: { [D_WORKSPACE]: BOT_DRAFTING }, deliverablePanelByWorkspace: {} }, storage)
    writeConversationUnreadEntry(
      WORKBENCH_SEED_D_UNREAD.userId,
      {
        workspaceId: WORKBENCH_SEED_D_UNREAD.workspaceId,
        botId: WORKBENCH_SEED_D_UNREAD.botId,
        count: 4,
        firstUnreadMessageId: WORKBENCH_SEED_D_UNREAD.firstUnreadMessageId,
        updatedAt: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt,
      },
      { storage },
    )
    const snapshot = new Map(listKeys(storage).map((key) => [key, storage.getItem(key)]))
    const again = bootstrapWorkbenchDemoStorage({ storage })
    expect(again).toEqual({ status: 'initialized', seeded: false, resetNeeded: false, backupKey: null })
    for (const [key, value] of snapshot) expect(storage.getItem(key)).toBe(value)

    // 删除一个已初始化的工作区键：不重跑种子回填
    storage.removeItem(workspaceStorageKey(WORKBENCH_WORKSPACE_IDS.c))
    const recordsBefore = storage.getItem(DEMO_STORAGE_KEYS.records)
    const afterMissing = bootstrapWorkbenchDemoStorage({ storage })
    expect(afterMissing.status).toBe('initialized')
    expect(afterMissing.seeded).toBe(false)
    expect(storage.getItem(workspaceStorageKey(WORKBENCH_WORKSPACE_IDS.c))).toBeNull()
    expect(storage.getItem(DEMO_STORAGE_KEYS.records)).toBe(recordsBefore)
    const workspace = readWorkspaceStore(WORKBENCH_WORKSPACE_IDS.c, z.unknown(), { storage })
    expect(workspace.status).toBe('missing')
    expect(workspace.resetNeeded).toBe(true)

    const diagnosis = diagnoseWorkbenchDemoStorage({ storage })
    expect(diagnosis.initialized).toBe(true)
    expect(diagnosis.resetNeeded).toBe(true)
    expect(diagnosis.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: workspaceStorageKey(WORKBENCH_WORKSPACE_IDS.c),
          kind: 'missing',
        }),
      ]),
    )
  })
})

describe('存储健康诊断（损坏/缺键可重置提示的数据面）', () => {
  it('健康基线无需重置；未初始化时启动前不误报', () => {
    const empty = new MemoryStorage()
    expect(diagnoseWorkbenchDemoStorage({ storage: empty })).toEqual({
      initialized: false,
      resetNeeded: false,
      issues: [],
    })
    const storage = seedBaseline()
    expect(diagnoseWorkbenchDemoStorage({ storage })).toEqual({
      initialized: true,
      resetNeeded: false,
      issues: [],
    })
  })

  it('键级 JSON 解析失败与更高未知 schemaVersion：诊断报告可重置并隔离备份原键', () => {
    const storage = seedBaseline()
    writeRawValue(workspaceStorageKey(WORKBENCH_WORKSPACE_IDS.c), '{broken', storage)
    const diagnosis = diagnoseWorkbenchDemoStorage({ storage, now: NOW })
    expect(diagnosis.resetNeeded).toBe(true)
    expect(
      diagnosis.issues.find((issue) => issue.key === workspaceStorageKey(WORKBENCH_WORKSPACE_IDS.c)),
    ).toMatchObject({ kind: 'corrupted' })
    const backupKeys = listKeys(storage).filter((key) => key.startsWith(DEMO_BACKUP_PREFIX))
    expect(backupKeys.length).toBeGreaterThanOrEqual(1)
    expect(backupKeys.some((key) => storage.getItem(key) === '{broken')).toBe(true)
    expect(storage.getItem(workspaceStorageKey(WORKBENCH_WORKSPACE_IDS.c))).toBe('{broken')

    const storage2 = seedBaseline()
    const rawRecords = readRawValue(DEMO_STORAGE_KEYS.records, storage2) ?? ''
    storage2.setItem(
      DEMO_STORAGE_KEYS.records,
      JSON.stringify({ ...JSON.parse(rawRecords), schemaVersion: 99 }),
    )
    const futureDiagnosis = diagnoseWorkbenchDemoStorage({ storage: storage2, now: NOW })
    expect(futureDiagnosis.resetNeeded).toBe(true)
    expect(futureDiagnosis.issues.some((issue) => issue.key === DEMO_STORAGE_KEYS.records)).toBe(true)
    expect(
      listKeys(storage2).some(
        (key) =>
          key.startsWith(DEMO_BACKUP_PREFIX) &&
          (storage2.getItem(key) ?? '').includes('"schemaVersion":99'),
      ),
    ).toBe(true)

    // 个人键的键级 JSON 解析失败同样纳入诊断并备份
    const storage3 = seedBaseline()
    storage3.setItem(userDraftsStorageKey(WORKBENCH_ACTOR_IDS.handler1), '{bad-drafts')
    const personalDiagnosis = diagnoseWorkbenchDemoStorage({ storage: storage3, now: NOW })
    expect(personalDiagnosis.resetNeeded).toBe(true)
    expect(
      personalDiagnosis.issues.some(
        (issue) => issue.key === userDraftsStorageKey(WORKBENCH_ACTOR_IDS.handler1),
      ),
    ).toBe(true)
    expect(
      listKeys(storage3).some(
        (key) =>
          key.startsWith(DEMO_BACKUP_PREFIX) &&
          storage3.getItem(key) === '{bad-drafts',
      ),
    ).toBe(true)
  })

  it('单条记录损坏只降级该条，不把整体判成需要重置', () => {
    const storage = seedBaseline()
    const raw = JSON.parse(readRawValue(DEMO_STORAGE_KEYS.records, storage) ?? '{}') as {
      data: { clues: Array<Record<string, unknown>> }
    }
    raw.data.clues[0] = { ...raw.data.clues[0], title: '' }
    storage.setItem(DEMO_STORAGE_KEYS.records, JSON.stringify(raw))
    const records = readRecordsStore({ storage })
    expect(records.status).toBe('ok')
    expect(records.corrupted.length).toBe(1)
    const diagnosis = diagnoseWorkbenchDemoStorage({ storage })
    expect(diagnosis.resetNeeded).toBe(false)
    expect(diagnosis.issues).toEqual([])
  })
})

describe('产品「重置演示数据」命名空间边界', () => {
  it('仅删除 ne:workbench-demo: 前缀键（local/session）并重新注入种子，不删备份/actor/return-to/认证键', () => {
    const local = seedBaseline()
    const session = new MemoryStorage()
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    const handler1 = WORKBENCH_ACTOR_IDS.handler1

    writeUserPrefs(supervisor, { lastBotByWorkspace: {}, deliverablePanelByWorkspace: {} }, local)
    writeConversationDraft(
      supervisor,
      { workspaceId: D_WORKSPACE, botId: BOT_VERIFY, content: '未发送草稿', updatedAt: NOW },
      local,
    )
    writeConversationUnreadEntry(
      supervisor,
      {
        workspaceId: D_WORKSPACE,
        botId: BOT_DRAFTING,
        count: 2,
        firstUnreadMessageId: null,
        updatedAt: NOW,
      },
      { storage: local },
    )
    writeRawValue(`${DEMO_NAMESPACE_PREFIX}custom`, 'custom-value', local)
    writeRawValue(`${DEMO_NAMESPACE_PREFIX}v2:legacy`, 'legacy-value', local)
    const backupKey = `${DEMO_BACKUP_PREFIX}${NOW}:${DEMO_STORAGE_KEYS.records}`
    writeRawValue(backupKey, 'backup-content', local)
    local.setItem('ne.loginName', '13900001111')
    local.setItem('ne-refresh-claim-1', 'refresh-claim')
    local.setItem('ne.auth.refresh', 'opaque-refresh')
    local.setItem('unrelated-local', 'keep')

    writeConversationScrollPosition(supervisor, D_WORKSPACE, BOT_VERIFY, 160, session)
    writeWorkbenchListContext(supervisor, '/workbench?page=2', session)
    session.setItem(DEMO_ACTOR_KEY, handler1)
    session.setItem('ne:auth:return-to:business', '/workbench?q=x')
    session.setItem('unrelated-session', 'keep')

    const expectedSeed = seedBaseline()
    const result = resetWorkbenchDemoData({ localStorage: local, sessionStorage: session })
    expect(result.status).toBe('reset')
    expect(result.seeded).toBe(true)
    expect(result.removedKeys).toEqual(
      expect.arrayContaining([
        DEMO_STORAGE_KEYS.meta,
        DEMO_STORAGE_KEYS.records,
        workspaceStorageKey(WORKBENCH_WORKSPACE_IDS.c),
        `${DEMO_NAMESPACE_PREFIX}custom`,
        `${DEMO_NAMESPACE_PREFIX}v2:legacy`,
        userPrefsStorageKey(supervisor),
        userDraftsStorageKey(supervisor),
        userUnreadStorageKey(supervisor),
        scrollStorageKey(supervisor),
        `ne:workbench-demo:v1:list-context:${supervisor}`,
      ]),
    )

    // sessionStorage 中所有演示命名空间键都被清除；actor 与 return-to 保留
    expect(listKeys(session).filter((key) => key.startsWith(DEMO_NAMESPACE_PREFIX))).toEqual([])
    expect(session.getItem(DEMO_ACTOR_KEY)).toBe(handler1)
    expect(session.getItem('ne:auth:return-to:business')).toBe('/workbench?q=x')
    expect(session.getItem('unrelated-session')).toBe('keep')

    // localStorage 中旧演示键与自定义键清除；种子键与干净初始化完全一致
    expect(local.getItem(`${DEMO_NAMESPACE_PREFIX}custom`)).toBeNull()
    expect(local.getItem(`${DEMO_NAMESPACE_PREFIX}v2:legacy`)).toBeNull()
    expect(local.getItem(userPrefsStorageKey(supervisor))).toBeNull()
    expect(local.getItem(userDraftsStorageKey(supervisor))).toBeNull()
    expect(local.getItem(userUnreadStorageKey(supervisor))).toBeNull()
    for (const key of listKeys(expectedSeed)) {
      expect(local.getItem(key)).toBe(expectedSeed.getItem(key))
    }
    const expectedKeys = new Set(listKeys(expectedSeed))
    const remainingDemoKeys = listKeys(local).filter((key) => key.startsWith(DEMO_NAMESPACE_PREFIX))
    expect(remainingDemoKeys.sort()).toEqual([...expectedKeys].sort())

    // 备份、认证相关键与无关键均不受影响
    expect(local.getItem(backupKey)).toBe('backup-content')
    expect(local.getItem('ne.loginName')).toBe('13900001111')
    expect(local.getItem('ne-refresh-claim-1')).toBe('refresh-claim')
    expect(local.getItem('ne.auth.refresh')).toBe('opaque-refresh')
    expect(local.getItem('unrelated-local')).toBe('keep')
  })

  it('产品重置保留备份/actor/return-to；测试清理可按 #194 约定另行删除它们', () => {
    const local = seedBaseline()
    const session = new MemoryStorage()
    local.setItem('ne.loginName', '13900001111')
    const backupKey = `${DEMO_BACKUP_PREFIX}${NOW}:${DEMO_STORAGE_KEYS.records}`
    local.setItem(backupKey, 'backup')
    session.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.handler1)
    session.setItem('ne:auth:return-to:business', '/workbench?page=2')

    resetWorkbenchDemoData({ localStorage: local, sessionStorage: session })
    expect(local.getItem(backupKey)).toBe('backup')
    expect(session.getItem(DEMO_ACTOR_KEY)).toBe(WORKBENCH_ACTOR_IDS.handler1)
    expect(session.getItem('ne:auth:return-to:business')).toBe('/workbench?page=2')
    expect(local.getItem('ne.loginName')).toBe('13900001111')

    // 测试清理语义（#194 §2.1）：测试可直接删备份、actor 键与 return-to；认证键仍不触碰。
    local.removeItem(backupKey)
    local.removeItem('ne.loginName')
    session.removeItem(DEMO_ACTOR_KEY)
    session.removeItem('ne:auth:return-to:business')
    expect(local.getItem(backupKey)).toBeNull()
    expect(session.getItem(DEMO_ACTOR_KEY)).toBeNull()
    expect(session.getItem('ne:auth:return-to:business')).toBeNull()
    expect(local.getItem('ne.loginName')).toBeNull()
  })
})

describe('产品「清除我的草稿与界面偏好」个人范围隔离', () => {
  it('只清当前 userId 的 prefs/drafts/unread 与 sessionStorage 滚动位置，不动已保存内容、其他用户和认证键', () => {
    const local = seedBaseline()
    const session = new MemoryStorage()
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    const handler1 = WORKBENCH_ACTOR_IDS.handler1

    writeUserPrefs(
      supervisor,
      {
        lastBotByWorkspace: { [D_WORKSPACE]: BOT_DRAFTING },
        deliverablePanelByWorkspace: {
          [D_WORKSPACE]: { isOpen: true, selectedDeliverableId: D_DELIVERABLE },
        },
      },
      local,
    )
    writeConversationDraft(
      supervisor,
      { workspaceId: D_WORKSPACE, botId: BOT_VERIFY, content: '对话草稿', updatedAt: NOW },
      local,
    )
    writeDeliverableDraft(
      supervisor,
      {
        workspaceId: D_WORKSPACE,
        deliverableId: D_DELIVERABLE,
        baseVersionId: D_VERSION,
        baseVersionNumber: 3,
        content: { kind: 'markdown', markdown: '# 成果草稿' },
        updatedAt: NOW,
      },
      local,
    )
    writeConversationUnreadEntry(
      supervisor,
      {
        workspaceId: D_WORKSPACE,
        botId: BOT_DRAFTING,
        count: 3,
        firstUnreadMessageId: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
        updatedAt: NOW,
      },
      { storage: local },
    )
    writeConversationScrollPosition(supervisor, D_WORKSPACE, BOT_VERIFY, 180, session)
    writeWorkbenchListContext(supervisor, '/workbench?page=2', session)

    writeUserPrefs(
      handler1,
      { lastBotByWorkspace: { [D_WORKSPACE]: BOT_VERIFY }, deliverablePanelByWorkspace: {} },
      local,
    )
    writeConversationDraft(
      handler1,
      { workspaceId: D_WORKSPACE, botId: BOT_VERIFY, content: '周敏草稿', updatedAt: NOW },
      local,
    )
    writeConversationUnreadEntry(
      handler1,
      {
        workspaceId: D_WORKSPACE,
        botId: BOT_DRAFTING,
        count: 1,
        firstUnreadMessageId: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
        updatedAt: NOW,
      },
      { storage: local },
    )
    writeConversationScrollPosition(handler1, D_WORKSPACE, BOT_VERIFY, 44, session)

    local.setItem('ne.loginName', '13900001111')
    local.setItem('ne-refresh-claim-abc', 'claim-abc')
    local.setItem('ne.auth.refresh', 'opaque-refresh')
    const backupKey = `${DEMO_BACKUP_PREFIX}${NOW}:${DEMO_STORAGE_KEYS.records}`
    local.setItem(backupKey, 'backup')
    session.setItem(DEMO_ACTOR_KEY, supervisor)
    session.setItem('ne:auth:return-to:business', '/workbench?page=2')

    const recordsBefore = readRawValue(DEMO_STORAGE_KEYS.records, local)
    const workspacesBefore = new Map(
      Object.values(WORKBENCH_WORKSPACE_IDS).map((workspaceId) => [
        workspaceId,
        readRawValue(workspaceStorageKey(workspaceId), local),
      ]),
    )

    const result = clearWorkbenchPersonalDemoData(supervisor, {
      localStorage: local,
      sessionStorage: session,
    })
    expect(result.userId).toBe(supervisor)
    expect(result.removedKeys).toEqual(
      expect.arrayContaining([
        userPrefsStorageKey(supervisor),
        userDraftsStorageKey(supervisor),
        userUnreadStorageKey(supervisor),
        scrollStorageKey(supervisor),
      ]),
    )

    expect(local.getItem(userPrefsStorageKey(supervisor))).toBeNull()
    expect(local.getItem(userDraftsStorageKey(supervisor))).toBeNull()
    expect(local.getItem(userUnreadStorageKey(supervisor))).toBeNull()
    expect(session.getItem(scrollStorageKey(supervisor))).toBeNull()

    expect(readUserPrefs(supervisor, local)).toEqual({
      lastBotByWorkspace: {},
      deliverablePanelByWorkspace: {},
    })
    expect(readConversationDraft(supervisor, D_WORKSPACE, BOT_VERIFY, local)).toBeNull()
    expect(readDeliverableDraft(supervisor, D_WORKSPACE, D_DELIVERABLE, local)).toBeNull()
    expect(readUserUnreadMap(supervisor, local)).toEqual({})
    expect(
      readConversationScrollPosition(supervisor, D_WORKSPACE, BOT_VERIFY, session),
    ).toBeNull()

    // 其他用户键不受影响
    expect(readUserPrefs(handler1, local).lastBotByWorkspace[D_WORKSPACE]).toBe(BOT_VERIFY)
    expect(readConversationDraft(handler1, D_WORKSPACE, BOT_VERIFY, local)?.content).toBe(
      '周敏草稿',
    )
    expect(readUserUnreadMap(handler1, local)[`${D_WORKSPACE}:${BOT_DRAFTING}`]?.count).toBe(1)
    expect(
      readConversationScrollPosition(handler1, D_WORKSPACE, BOT_VERIFY, session),
    ).toBe(44)

    // 已保存内容（records/workspace 对话消息、成果正文与历史版本）逐字节不变
    expect(readRawValue(DEMO_STORAGE_KEYS.records, local)).toBe(recordsBefore)
    for (const [workspaceId, before] of workspacesBefore) {
      expect(readRawValue(workspaceStorageKey(workspaceId), local)).toBe(before)
    }
    const workspaceD = readWorkspaceData(D_WORKSPACE, { storage: local })
    expect(workspaceD.status).toBe('ok')
    expect(workspaceD.data?.deliverables).toHaveLength(3)
    expect(workspaceD.data?.versions).toHaveLength(7)
    expect(workspaceD.data?.messages).toHaveLength(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT +
        Object.keys(WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS).length,
    )

    // 列表上下文不在个人草稿与界面偏好清理范围内（SPEC §5.4 只列 prefs/drafts/unread + scroll）
    expect(readWorkbenchListContext(supervisor, session)).toBe('/workbench?page=2')

    // 不触碰认证键、备份、actor 与回跳记录
    expect(local.getItem('ne.loginName')).toBe('13900001111')
    expect(local.getItem('ne-refresh-claim-abc')).toBe('claim-abc')
    expect(local.getItem('ne.auth.refresh')).toBe('opaque-refresh')
    expect(local.getItem(backupKey)).toBe('backup')
    expect(session.getItem(DEMO_ACTOR_KEY)).toBe(supervisor)
    expect(session.getItem('ne:auth:return-to:business')).toBe('/workbench?page=2')

    // 重复清理幂等无副作用
    expect(
      clearWorkbenchPersonalDemoData(supervisor, {
        localStorage: local,
        sessionStorage: session,
      }).removedKeys,
    ).toEqual([])
  })
})
