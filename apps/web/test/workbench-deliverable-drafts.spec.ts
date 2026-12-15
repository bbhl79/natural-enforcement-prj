// 成果草稿本地存储（#206 / SPEC §5、§9）：按「用户 + 工作区 + 成果」隔离，版本信封，
// 单条损坏不拖垮其余；读取/写入不触碰其他键与认证键。
import { describe, expect, it } from 'vitest'
import {
  DEMO_STORAGE_PREFIX,
  DemoStorageError,
  readRawValue,
  userDraftsStorageKey,
  writeRawValue,
} from '../src/workbench/storage.js'
import {
  deleteDeliverableDraft,
  readDeliverableDraft,
  readDeliverableDraftState,
  readWorkspaceDeliverableDrafts,
  writeDeliverableDraft,
} from '../src/workbench/deliverable-drafts.js'
import type { DeliverableDraft } from '@ne/contracts'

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

const USER1 = 'a0000000-0000-4000-8000-000000000002'
const USER2 = 'a0000000-0000-4000-8000-000000000003'
const WS1 = 'd0000000-0000-4000-8000-000000000001'
const WS2 = 'd0000000-0000-4000-8000-000000000002'
const DEL1 = 'f1000000-0000-4000-8000-000000000001'
const DEL2 = 'f1000000-0000-4000-8000-000000000002'
const VER1 = 'f2000000-0000-4000-8000-000000000001'
const NOW = '2026-03-11T02:00:00.000Z'

function makeDraft(overrides: Partial<DeliverableDraft> = {}): DeliverableDraft {
  return {
    workspaceId: WS1,
    deliverableId: DEL1,
    baseVersionId: VER1,
    baseVersionNumber: 1,
    content: { kind: 'markdown', markdown: '# 草稿\n\n未保存内容' },
    updatedAt: NOW,
    ...overrides,
  }
}

describe('成果草稿存储', () => {
  it('按用户 + 工作区 + 成果隔离读写，写入版本信封且保留其他字段', () => {
    const storage = new MemoryStorage()
    const draft = makeDraft()
    writeDeliverableDraft(USER1, draft, storage)
    expect(readDeliverableDraft(USER1, WS1, DEL1, storage)).toEqual(draft)
    expect(readDeliverableDraft(USER2, WS1, DEL1, storage)).toBeNull()
    expect(readDeliverableDraft(USER1, WS2, DEL1, storage)).toBeNull()
    expect(readDeliverableDraft(USER1, WS1, DEL2, storage)).toBeNull()

    const key = userDraftsStorageKey(USER1)
    const raw = JSON.parse(readRawValue(key, storage) ?? '{}') as {
      schemaVersion: number
      revision: number
      data: { deliverableDrafts: Record<string, unknown>; conversationDrafts?: unknown }
    }
    expect(raw.schemaVersion).toBe(1)
    expect(raw.revision).toBe(1)
    expect(Object.keys(raw.data.deliverableDrafts)).toEqual([`${WS1}:${DEL1}`])

    // 预置其他字段（如对话草稿），写入成果草稿不覆盖
    raw.data.conversationDrafts = { 'ws:bot': { text: '保留我' } }
    writeRawValue(key, JSON.stringify(raw), storage)
    const second = makeDraft({ content: { kind: 'markdown', markdown: '第二轮' }, updatedAt: '2026-03-12T02:00:00.000Z' })
    writeDeliverableDraft(USER1, second, storage)
    const after = JSON.parse(readRawValue(key, storage) ?? '{}') as {
      revision: number
      data: { deliverableDrafts: Record<string, unknown>; conversationDrafts?: unknown }
    }
    expect(after.revision).toBe(2)
    expect(after.data.conversationDrafts).toEqual({ 'ws:bot': { text: '保留我' } })
    expect(readDeliverableDraft(USER1, WS1, DEL1, storage)).toEqual(second)

    // 另一份成果草稿并存，按工作区读取映射
    const other = makeDraft({
      workspaceId: WS2,
      deliverableId: DEL2,
      baseVersionId: null,
      baseVersionNumber: 0,
      content: { kind: 'table', template: 'verification_points', rows: [] },
    })
    writeDeliverableDraft(USER1, other, storage)
    expect(Object.keys(readWorkspaceDeliverableDrafts(USER1, WS1, storage))).toEqual([DEL1])
    expect(Object.keys(readWorkspaceDeliverableDrafts(USER1, WS2, storage))).toEqual([DEL2])
  })

  it('删除草稿只删对应条目，不影响同用户其他成果与其他用户', () => {
    const storage = new MemoryStorage()
    const draft = makeDraft()
    const other = makeDraft({
      workspaceId: WS2,
      deliverableId: DEL2,
      baseVersionId: null,
      baseVersionNumber: 0,
    })
    const otherUser = makeDraft()
    writeDeliverableDraft(USER1, draft, storage)
    writeDeliverableDraft(USER1, other, storage)
    writeDeliverableDraft(USER2, otherUser, storage)

    deleteDeliverableDraft(USER1, WS1, DEL1, storage)
    expect(readDeliverableDraft(USER1, WS1, DEL1, storage)).toBeNull()
    expect(readDeliverableDraft(USER1, WS2, DEL2, storage)).toEqual(other)
    expect(readDeliverableDraft(USER2, WS1, DEL1, storage)).toEqual(otherUser)

    // 删除不存在的草稿安全无副作用
    deleteDeliverableDraft(USER1, WS1, DEL1, storage)
    expect(readDeliverableDraft(USER2, WS1, DEL1, storage)).toEqual(otherUser)
  })

  it('单条草稿损坏被丢弃，不影响同键其他草稿；损坏信封不静默覆盖', () => {
    const storage = new MemoryStorage()
    writeDeliverableDraft(USER1, makeDraft(), storage)
    const key = userDraftsStorageKey(USER1)
    const raw = JSON.parse(readRawValue(key, storage) ?? '{}') as {
      data: { deliverableDrafts: Record<string, unknown> }
    }
    raw.data.deliverableDrafts[`${WS2}:${DEL2}`] = {
      workspaceId: WS2,
      deliverableId: DEL2,
      baseVersionId: null,
      baseVersionNumber: 0,
      content: { kind: 'markdown', markdown: 123 },
      updatedAt: NOW,
    }
    writeRawValue(key, JSON.stringify(raw), storage)
    expect(readDeliverableDraft(USER1, WS1, DEL1, storage)).not.toBeNull()
    expect(readDeliverableDraft(USER1, WS2, DEL2, storage)).toBeNull()
    expect(readDeliverableDraftState(USER1, WS1, DEL1, storage).status).toBe('ok')
    expect(readDeliverableDraftState(USER1, WS2, DEL2, storage).status).toBe('corrupted')
    expect(readDeliverableDraftState(USER1, WS1, DEL2, storage).status).toBe('missing')
    expect(Object.keys(readWorkspaceDeliverableDrafts(USER1, WS1, storage))).toEqual([DEL1])
    expect(readWorkspaceDeliverableDrafts(USER1, WS2, storage)).toEqual({})

    // 信封本身损坏时读取降级为空、写入抛结构化 corrupted，不覆盖原键
    writeRawValue(key, '{broken', storage)
    expect(readDeliverableDraft(USER1, WS1, DEL1, storage)).toBeNull()
    expect(() => writeDeliverableDraft(USER1, makeDraft(), storage)).toThrow(DemoStorageError)
    expect(readRawValue(key, storage)).toBe('{broken')
  })

  it('配额不足写入抛出结构化 DemoStorageError，不写入任何其他键', () => {
    const storage = new MemoryStorage()
    const originalSetItem = storage.setItem.bind(storage)
    storage.setItem = (key: string, value: string) => {
      if (key.startsWith(DEMO_STORAGE_PREFIX)) {
        const error = new Error('quota') as Error & { name: string }
        error.name = 'QuotaExceededError'
        throw error
      }
      originalSetItem(key, value)
    }
    let caught: unknown
    try {
      writeDeliverableDraft(USER1, makeDraft(), storage)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DemoStorageError)
    expect((caught as DemoStorageError).reason).toBe('quota_exceeded')
    expect(storage.length).toBe(0)
  })
})
