// 线索/案件/督办/用户记录集合的演示存储读模型（#199）。
// 单条校验边界：信封层只校验聚合形状（四个数组），每条记录独立过契约 schema；
// 单条损坏仅跳过该条并返回 CorruptedItemMarker，不把整个 records 键判为损坏；
// 写回时按原位置并回损坏原始条目（与 workspace-store 同口径），不让单条损坏在下次写入被静默丢弃。
import { z } from 'zod'
import {
  CaseRecordSchema,
  ClueRecordSchema,
  DemoActorSchema,
  SupervisionRecordSchema,
  type CaseRecord,
  type ClueRecord,
  type DemoActor,
  type SupervisionRecord,
} from '@ne/contracts'
import { isUuid } from './identifiers.js'
import {
  DEMO_STORAGE_KEYS,
  mergeOrderedRawItems,
  readDemoEnvelope,
  validateItemList,
  writeDemoEnvelope,
  type CorruptedItemMarker,
  type DemoEnvelope,
  type DemoReadOptions,
  type DemoWriteOptions,
  type OrderedRawItem,
} from './storage.js'

export type RecordsCollection = 'actors' | 'clues' | 'cases' | 'supervisions'

export interface CorruptedRawRecordItem extends OrderedRawItem {
  readonly collection: RecordsCollection
}

export interface WorkbenchRecordsData {
  actors: DemoActor[]
  clues: ClueRecord[]
  cases: CaseRecord[]
  supervisions: SupervisionRecord[]
  /** 仅当某集合存在单条损坏时出现的原始条目（不额外落键；写回时按原位置并回）。 */
  corruptedRawItems?: readonly CorruptedRawRecordItem[]
}

export function emptyRecordsData(): WorkbenchRecordsData {
  return { actors: [], clues: [], cases: [], supervisions: [] }
}

/** 信封层只要求四个集合是数组；逐条合法性由 validateItemList 判定。 */
export const RecordsAggregateSchema = z
  .object({
    actors: z.array(z.unknown()),
    clues: z.array(z.unknown()),
    cases: z.array(z.unknown()),
    supervisions: z.array(z.unknown()),
  })
  .strict()
type RecordsAggregate = z.infer<typeof RecordsAggregateSchema>

export interface RecordsStoreReadResult {
  readonly status: 'ok' | 'missing' | 'reset_needed'
  readonly resetNeeded: boolean
  readonly data: WorkbenchRecordsData
  readonly corrupted: CorruptedItemMarker[]
  readonly backupKey: string | null
}

export function readRecordsStore(options: DemoReadOptions = {}): RecordsStoreReadResult {
  const read = readDemoEnvelope<RecordsAggregate>(
    DEMO_STORAGE_KEYS.records,
    RecordsAggregateSchema,
    options,
  )
  if (read.status === 'missing') {
    return {
      status: 'missing',
      resetNeeded: false,
      data: emptyRecordsData(),
      corrupted: [],
      backupKey: null,
    }
  }
  if (read.status === 'reset_needed') {
    return {
      status: 'reset_needed',
      resetNeeded: true,
      data: emptyRecordsData(),
      corrupted: [],
      backupKey: read.backupKey,
    }
  }

  const raw = read.envelope.data
  const actors = validateItemList(raw.actors, DemoActorSchema, 'actor')
  const clues = validateItemList(raw.clues, ClueRecordSchema, 'clue')
  const cases = validateItemList(raw.cases, CaseRecordSchema, 'case')
  const supervisions = validateItemList(raw.supervisions, SupervisionRecordSchema, 'supervision')
  const corruptedRawItems: CorruptedRawRecordItem[] = [
    ...actors.corrupted.map((marker) => ({
      collection: 'actors' as const,
      order: marker.index,
      raw: raw.actors[marker.index],
    })),
    ...clues.corrupted.map((marker) => ({
      collection: 'clues' as const,
      order: marker.index,
      raw: raw.clues[marker.index],
    })),
    ...cases.corrupted.map((marker) => ({
      collection: 'cases' as const,
      order: marker.index,
      raw: raw.cases[marker.index],
    })),
    ...supervisions.corrupted.map((marker) => ({
      collection: 'supervisions' as const,
      order: marker.index,
      raw: raw.supervisions[marker.index],
    })),
  ]
  return {
    status: 'ok',
    resetNeeded: false,
    data: {
      actors: actors.items,
      clues: clues.items,
      cases: cases.items,
      supervisions: supervisions.items,
      ...(corruptedRawItems.length > 0 ? { corruptedRawItems } : {}),
    },
    corrupted: [...actors.corrupted, ...clues.corrupted, ...cases.corrupted, ...supervisions.corrupted],
    backupKey: null,
  }
}

function rawItemsFor(
  data: WorkbenchRecordsData,
  collection: RecordsCollection,
): OrderedRawItem[] {
  return (data.corruptedRawItems ?? []).filter((item) => item.collection === collection)
}

function persistedRecordsData(data: WorkbenchRecordsData): WorkbenchRecordsData {
  return {
    actors: mergeOrderedRawItems(data.actors, rawItemsFor(data, 'actors')) as DemoActor[],
    clues: mergeOrderedRawItems(data.clues, rawItemsFor(data, 'clues')) as ClueRecord[],
    cases: mergeOrderedRawItems(data.cases, rawItemsFor(data, 'cases')) as CaseRecord[],
    supervisions: mergeOrderedRawItems(
      data.supervisions,
      rawItemsFor(data, 'supervisions'),
    ) as SupervisionRecord[],
  }
}

export function writeRecordsStore(
  data: WorkbenchRecordsData,
  options: DemoWriteOptions = {},
): DemoEnvelope<WorkbenchRecordsData> {
  return writeDemoEnvelope(DEMO_STORAGE_KEYS.records, persistedRecordsData(data), options)
}

// ---------- 记录查找辅助（演示 API 共用） ----------

export function findClueRecord(
  data: Pick<WorkbenchRecordsData, 'clues'>,
  clueId: string,
): ClueRecord | undefined {
  if (!isUuid(clueId)) return undefined
  return data.clues.find((clue) => clue.id === clueId)
}

export function findCaseRecord(
  data: Pick<WorkbenchRecordsData, 'cases'>,
  caseId: string,
): CaseRecord | undefined {
  if (!isUuid(caseId)) return undefined
  return data.cases.find((item) => item.id === caseId)
}

export interface WorkspaceRecordContext {
  readonly clue: ClueRecord
  readonly caseRecord: CaseRecord | null
}

export function findWorkspaceRecordContext(
  data: Pick<WorkbenchRecordsData, 'clues' | 'cases'>,
  workspaceId: string,
): WorkspaceRecordContext | null {
  if (!isUuid(workspaceId)) return null
  const clue = data.clues.find((item) => item.workspaceId === workspaceId)
  if (!clue) return null
  const caseRecord =
    (clue.caseId ? data.cases.find((item) => item.id === clue.caseId) : undefined) ??
    data.cases.find((item) => item.workspaceId === workspaceId) ??
    null
  return { clue, caseRecord }
}
