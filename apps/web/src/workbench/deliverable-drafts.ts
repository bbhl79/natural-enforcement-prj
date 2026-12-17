// 成果草稿本地存储（#206 / SPEC §5、§9）：
// 键 `ne:workbench-demo:v1:user:<userId>:drafts`（版本信封），按「用户 + 工作区 + 成果」隔离；
// 与对话草稿同键共存：只读写 `deliverableDrafts` 字段并保留同键其他字段；
// 单条草稿独立校验，损坏条目丢弃不影响同键其他草稿；损坏信封不静默覆盖，抛结构化 DemoStorageError。
import { z } from 'zod'
import { DeliverableDraftSchema, type DeliverableDraft } from '@ne/contracts'
import {
  DemoStorageError,
  readDemoEnvelope,
  userDraftsStorageKey,
  writeDemoEnvelope,
} from './storage.js'

const StoredDraftsDataSchema = z.record(z.string(), z.unknown())

export function deliverableDraftEntryKey(workspaceId: string, deliverableId: string): string {
  return `${workspaceId}:${deliverableId}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readEnvelopeData(
  userId: string,
  storage?: Storage,
): { readonly data: Record<string, unknown> } | 'missing' {
  const options = storage ? { storage } : {}
  const read = readDemoEnvelope(
    userDraftsStorageKey(userId),
    StoredDraftsDataSchema,
    options,
  )
  if (read.status === 'reset_needed') {
    throw new DemoStorageError('corrupted', read.message)
  }
  if (read.status === 'missing') return 'missing'
  return { data: read.envelope.data }
}

function readDeliverableDraftsMap(data: Record<string, unknown> | null): Record<string, unknown> {
  if (!data) return {}
  const map = data['deliverableDrafts']
  return isRecord(map) ? map : {}
}

function parseDraftFor(
  raw: unknown,
  workspaceId: string,
  deliverableId: string,
): DeliverableDraft | null {
  const parsed = DeliverableDraftSchema.safeParse(raw)
  if (!parsed.success) return null
  if (parsed.data.workspaceId !== workspaceId || parsed.data.deliverableId !== deliverableId) {
    return null
  }
  return parsed.data
}

export type DeliverableDraftReadState =
  | { readonly status: 'ok'; readonly draft: DeliverableDraft }
  | { readonly status: 'missing' }
  | { readonly status: 'corrupted' }

/**
 * 读取单份成果草稿并区分「不存在」与「损坏」：
 * 条目损坏（schema 失败或归属不符）返回 corrupted，供 UI 丢弃该条并提示回退到最新已保存版本。
 */
export function readDeliverableDraftState(
  userId: string,
  workspaceId: string,
  deliverableId: string,
  storage?: Storage,
): DeliverableDraftReadState {
  try {
    const read = readEnvelopeData(userId, storage)
    if (read === 'missing') return { status: 'missing' }
    const map = readDeliverableDraftsMap(read.data)
    const entryKey = deliverableDraftEntryKey(workspaceId, deliverableId)
    if (!(entryKey in map)) return { status: 'missing' }
    const draft = parseDraftFor(map[entryKey], workspaceId, deliverableId)
    return draft === null ? { status: 'corrupted' } : { status: 'ok', draft }
  } catch (error) {
    if (error instanceof DemoStorageError && error.reason === 'corrupted') {
      return { status: 'corrupted' }
    }
    return { status: 'missing' }
  }
}

/** 读取单份成果草稿；不存在或条目损坏返回 null（损坏条目丢弃，不拖垮同键其他草稿）。 */
export function readDeliverableDraft(
  userId: string,
  workspaceId: string,
  deliverableId: string,
  storage?: Storage,
): DeliverableDraft | null {
  const state = readDeliverableDraftState(userId, workspaceId, deliverableId, storage)
  return state.status === 'ok' ? state.draft : null
}

/**
 * 读取某用户在某工作区下的全部合法成果草稿（按 deliverableId 索引）。
 * 单条损坏/归属不符的条目被忽略。
 */
export function readWorkspaceDeliverableDrafts(
  userId: string,
  workspaceId: string,
  storage?: Storage,
): Record<string, DeliverableDraft> {
  const result: Record<string, DeliverableDraft> = {}
  try {
    const read = readEnvelopeData(userId, storage)
    if (read === 'missing') return result
    const map = readDeliverableDraftsMap(read.data)
    for (const [entryKey, raw] of Object.entries(map)) {
      const parsed = DeliverableDraftSchema.safeParse(raw)
      if (!parsed.success) continue
      const draft = parsed.data
      if (draft.workspaceId !== workspaceId) continue
      if (entryKey !== deliverableDraftEntryKey(draft.workspaceId, draft.deliverableId)) continue
      result[draft.deliverableId] = draft
    }
  } catch {
    return {}
  }
  return result
}

/** 写入/覆盖成果草稿；保留同键其他字段与其他草稿；写入失败抛结构化 DemoStorageError。 */
export function writeDeliverableDraft(userId: string, draft: DeliverableDraft, storage?: Storage): void {
  const validated = DeliverableDraftSchema.parse(draft)
  const options = storage ? { storage } : {}
  const read = readEnvelopeData(userId, storage)
  if (read === 'missing') {
    const nextData: Record<string, unknown> = {
      deliverableDrafts: {
        [deliverableDraftEntryKey(validated.workspaceId, validated.deliverableId)]: validated,
      },
    }
    writeDemoEnvelope(userDraftsStorageKey(userId), nextData, options)
    return
  }
  const data = read.data
  const map = readDeliverableDraftsMap(data)
  const nextData: Record<string, unknown> = {
    ...data,
    deliverableDrafts: {
      ...map,
      [deliverableDraftEntryKey(validated.workspaceId, validated.deliverableId)]: validated,
    },
  }
  writeDemoEnvelope(userDraftsStorageKey(userId), nextData, options)
}

/** 删除指定成果草稿；不存在时安全无副作用；保留同键其他字段与其他草稿。 */
export function deleteDeliverableDraft(
  userId: string,
  workspaceId: string,
  deliverableId: string,
  storage?: Storage,
): void {
  const options = storage ? { storage } : {}
  const read = readEnvelopeData(userId, storage)
  if (read === 'missing') return
  const data = read.data
  const map = readDeliverableDraftsMap(data)
  const entryKey = deliverableDraftEntryKey(workspaceId, deliverableId)
  if (!(entryKey in map)) return
  const nextMap = { ...map }
  delete nextMap[entryKey]
  writeDemoEnvelope(
    userDraftsStorageKey(userId),
    { ...data, deliverableDrafts: nextMap },
    options,
  )
}

/**
 * 清除某用户在某工作区下的全部合法成果草稿（#209 放弃草稿并离开 / 后续确认转案、线索结案共用）。
 * 只处理未保存草稿，绝不触碰已保存成果、版本、工作区 ID 或其他工作区/用户草稿。
 * 返回被清除的 deliverableId 列表。
 */
export function discardWorkspaceDeliverableDrafts(
  userId: string,
  workspaceId: string,
  storage?: Storage,
): string[] {
  const drafts = readWorkspaceDeliverableDrafts(userId, workspaceId, storage)
  const discarded: string[] = []
  for (const deliverableId of Object.keys(drafts)) {
    try {
      deleteDeliverableDraft(userId, workspaceId, deliverableId, storage)
      discarded.push(deliverableId)
    } catch {
      // 单条清理失败不阻断离开；损坏/不可用存储由上层按约定降级。
    }
  }
  return discarded
}
