// 工作台列表上下文补充（#200）：最近查看记录按 userId 隔离存 sessionStorage，
// 清理列表上下文时一并清理；返回工作台地址来自已记录列表地址或回退 /workbench。
import { describe, expect, it } from 'vitest'
import { WORKBENCH_ACTOR_IDS } from '../src/workbench/seeds.js'
import {
  clearAllWorkbenchListContexts,
  clearWorkbenchListContext,
  readRecentViewedRecord,
  readWorkbenchListContext,
  recentViewedStorageKey,
  resolveWorkbenchBackPath,
  writeRecentViewedRecord,
  writeWorkbenchListContext,
} from '../src/workbench/list-context.js'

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

const VIEWED = {
  recordType: 'clue' as const,
  id: 'b0000000-0000-4000-8000-000000000004',
  workspaceId: 'd0000000-0000-4000-8000-000000000002',
}

describe('最近查看记录与列表上下文清理', () => {
  it('按 userId 隔离读写最近查看；同前缀键由 clearAll 清理', () => {
    const session = new MemoryStorage()
    writeRecentViewedRecord(WORKBENCH_ACTOR_IDS.supervisor, VIEWED, session)
    expect(readRecentViewedRecord(WORKBENCH_ACTOR_IDS.supervisor, session)).toEqual(VIEWED)
    expect(readRecentViewedRecord(WORKBENCH_ACTOR_IDS.handler1, session)).toBeNull()
    expect(recentViewedStorageKey(WORKBENCH_ACTOR_IDS.supervisor)).toBe(
      `ne:workbench-demo:v1:list-context:${WORKBENCH_ACTOR_IDS.supervisor}:recent-viewed`,
    )
    session.setItem('unrelated', 'keep')
    clearAllWorkbenchListContexts(session)
    expect(readRecentViewedRecord(WORKBENCH_ACTOR_IDS.supervisor, session)).toBeNull()
    expect(session.getItem('unrelated')).toBe('keep')
  })

  it('clearWorkbenchListContext 同时清掉该用户的最近查看，不影响其他用户', () => {
    const session = new MemoryStorage()
    writeWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, '/workbench?view=all', session)
    writeRecentViewedRecord(WORKBENCH_ACTOR_IDS.supervisor, VIEWED, session)
    writeRecentViewedRecord(WORKBENCH_ACTOR_IDS.handler1, { ...VIEWED, recordType: 'case' }, session)

    clearWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, session)
    expect(readWorkbenchListContext(WORKBENCH_ACTOR_IDS.supervisor, session)).toBeNull()
    expect(readRecentViewedRecord(WORKBENCH_ACTOR_IDS.supervisor, session)).toBeNull()
    expect(readRecentViewedRecord(WORKBENCH_ACTOR_IDS.handler1, session)).toMatchObject({
      recordType: 'case',
    })
  })

  it('损坏的最近查看 JSON 静默视为无记录，不抛错', () => {
    const session = new MemoryStorage()
    session.setItem(recentViewedStorageKey(WORKBENCH_ACTOR_IDS.supervisor), '{bad json')
    expect(readRecentViewedRecord(WORKBENCH_ACTOR_IDS.supervisor, session)).toBeNull()
    session.setItem(
      recentViewedStorageKey(WORKBENCH_ACTOR_IDS.supervisor),
      JSON.stringify({ recordType: 'nope', id: 1 }),
    )
    expect(readRecentViewedRecord(WORKBENCH_ACTOR_IDS.supervisor, session)).toBeNull()
  })
})

describe('返回工作台地址', () => {
  it('有合法列表上下文时返回记录地址；无记录或非法值回退 /workbench', () => {
    const session = new MemoryStorage()
    expect(resolveWorkbenchBackPath(WORKBENCH_ACTOR_IDS.supervisor, session)).toBe('/workbench')

    writeWorkbenchListContext(
      WORKBENCH_ACTOR_IDS.supervisor,
      '/workbench?view=all&q=x&page=2',
      session,
    )
    expect(resolveWorkbenchBackPath(WORKBENCH_ACTOR_IDS.supervisor, session)).toBe(
      '/workbench?view=all&q=x&page=2',
    )
    // 其他用户无记录
    expect(resolveWorkbenchBackPath(WORKBENCH_ACTOR_IDS.handler1, session)).toBe('/workbench')

    session.setItem(
      `ne:workbench-demo:v1:list-context:${WORKBENCH_ACTOR_IDS.supervisor}`,
      'https://evil.example/workbench',
    )
    expect(resolveWorkbenchBackPath(WORKBENCH_ACTOR_IDS.supervisor, session)).toBe('/workbench')
  })
})
