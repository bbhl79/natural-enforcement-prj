// 演示存储初始化（#199 / 规格 §5）：
// 仅当 ne:workbench-demo:v1:meta 不存在时写入种子；meta 已存在时绝不覆盖用户操作/重新回填，
// 缺失或损坏只报告 reset_needed，由产品「重置演示数据」流程处理（#213）。
import {
  DEMO_STORAGE_KEYS,
  DemoMetaSchema,
  readDemoEnvelope,
  readRawValue,
  resolveLocalStorage,
  writeDemoEnvelope,
  writeWorkspaceStore,
  type DemoMeta,
  type DemoReadOptions,
} from './storage.js'
import { writeRecordsStore } from './records-store.js'
import { writeConversationUnreadEntry } from './conversation-unread.js'
import {
  buildWorkbenchSeedRecords,
  buildWorkbenchSeedWorkspaces,
  WORKBENCH_SEED_D_UNREAD,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_SEED_VERSION,
} from './seeds.js'

export interface BootstrapOptions extends DemoReadOptions {
  localStorage?: Storage
}

export interface SeedDemoStorageOptions {
  storage?: Storage
}

export interface BootstrapResult {
  readonly status: 'seeded' | 'initialized' | 'reset_needed'
  readonly seeded: boolean
  readonly resetNeeded: boolean
  readonly backupKey: string | null
}

function seedMeta(): DemoMeta {
  return {
    seedVersion: WORKBENCH_SEED_VERSION,
    initializedAt: WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt,
  }
}

/**
 * 写入完整演示种子（meta、records、C/D/E/F2 工作区、情境 D 未读基线）。
 * 供首次初始化与产品「重置演示数据」共用，固定 ID/时间戳全部来自种子常量。
 */
export function seedWorkbenchDemoStorage(options: SeedDemoStorageOptions = {}): void {
  const storage = options.storage ?? resolveLocalStorage()
  const seedTime = WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt
  writeDemoEnvelope(DEMO_STORAGE_KEYS.meta, seedMeta(), {
    storage,
    now: seedTime,
    revision: 1,
  })
  writeRecordsStore(buildWorkbenchSeedRecords(), { storage, now: seedTime, revision: 1 })
  for (const [workspaceId, data] of Object.entries(buildWorkbenchSeedWorkspaces())) {
    writeWorkspaceStore(workspaceId, data, { storage, now: seedTime, revision: 1 })
  }
  // 个人未读基线：仅初始化/重置种子时写入；meta 已存在时绝不覆盖用户已读状态。
  writeConversationUnreadEntry(
    WORKBENCH_SEED_D_UNREAD.userId,
    {
      workspaceId: WORKBENCH_SEED_D_UNREAD.workspaceId,
      botId: WORKBENCH_SEED_D_UNREAD.botId,
      count: WORKBENCH_SEED_D_UNREAD.count,
      firstUnreadMessageId: WORKBENCH_SEED_D_UNREAD.firstUnreadMessageId,
      updatedAt: WORKBENCH_SEED_D_UNREAD.updatedAt,
    },
    { storage, now: seedTime, revision: 1 },
  )
}

/**
 * 首次进入演示命名空间时写入 meta 与 records 种子。
 * - meta 缺失 → 写入（records 种子固定时间戳、revision 1），返回 seeded；
 * - meta 合法但 records 缺失 → 不回填、不覆盖，报告 reset_needed；
 * - meta 损坏 / 更高版本 → 隔离备份并报告 reset_needed，不覆写种子。
 */
export function bootstrapWorkbenchDemoStorage(options: BootstrapOptions = {}): BootstrapResult {
  const storage = options.localStorage ?? options.storage ?? resolveLocalStorage()
  const readOptions = {
    storage,
    now: options.now,
    ...(options.migrations ? { migrations: options.migrations } : {}),
  }
  const metaRead = readDemoEnvelope(DEMO_STORAGE_KEYS.meta, DemoMetaSchema, readOptions)

  if (metaRead.status === 'reset_needed') {
    return {
      status: 'reset_needed',
      seeded: false,
      resetNeeded: true,
      backupKey: metaRead.backupKey,
    }
  }

  if (metaRead.status === 'ok') {
    // 已初始化：只检查数据键存在性；缺失也不重新种子回填。
    const recordsExists = readRawValue(DEMO_STORAGE_KEYS.records, storage) !== null
    if (!recordsExists) {
      return { status: 'reset_needed', seeded: false, resetNeeded: true, backupKey: null }
    }
    return { status: 'initialized', seeded: false, resetNeeded: false, backupKey: null }
  }

  // meta 缺失：首次初始化写入固定种子（时间戳、revision 均来自种子常量）。
  seedWorkbenchDemoStorage({ storage })
  return { status: 'seeded', seeded: true, resetNeeded: false, backupKey: null }
}
