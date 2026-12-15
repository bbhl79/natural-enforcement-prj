// 线索/案件/督办/用户记录集合的演示存储读模型（#199）。
// 单条校验边界：信封层只校验聚合形状（四个数组），每条记录独立过契约 schema；
// 单条损坏仅跳过该条并返回 CorruptedItemMarker，不把整个 records 键判为损坏。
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
import {
  DEMO_STORAGE_KEYS,
  readDemoEnvelope,
  validateItemList,
  writeDemoEnvelope,
  type CorruptedItemMarker,
  type DemoEnvelope,
  type DemoReadOptions,
  type DemoWriteOptions,
} from './storage.js'

export interface WorkbenchRecordsData {
  actors: DemoActor[]
  clues: ClueRecord[]
  cases: CaseRecord[]
  supervisions: SupervisionRecord[]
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

  const actors = validateItemList(read.envelope.data.actors, DemoActorSchema, 'actor')
  const clues = validateItemList(read.envelope.data.clues, ClueRecordSchema, 'clue')
  const cases = validateItemList(read.envelope.data.cases, CaseRecordSchema, 'case')
  const supervisions = validateItemList(
    read.envelope.data.supervisions,
    SupervisionRecordSchema,
    'supervision',
  )
  return {
    status: 'ok',
    resetNeeded: false,
    data: {
      actors: actors.items,
      clues: clues.items,
      cases: cases.items,
      supervisions: supervisions.items,
    },
    corrupted: [...actors.corrupted, ...clues.corrupted, ...cases.corrupted, ...supervisions.corrupted],
    backupKey: null,
  }
}

export function writeRecordsStore(
  data: WorkbenchRecordsData,
  options: DemoWriteOptions = {},
): DemoEnvelope<WorkbenchRecordsData> {
  return writeDemoEnvelope(DEMO_STORAGE_KEYS.records, data, options)
}
