// 多标签同步监听逻辑（#215 / WB-STORE-08）：
// - 只接受 ne:workbench-demo: 前缀（不含 actor / backup / 认证键）；
// - 按变更键解析出具体工作区/个人键并比对信封 revision；
// - 输出精准的 RTK Query 标签失效集合，不全局重置。
import { describe, expect, it } from 'vitest'
import {
  classifyWorkbenchStorageEvent,
  parseWorkbenchEnvelopeRevision,
  parseWorkbenchStorageKey,
  workbenchTagsForStorageChange,
} from '../src/workbench/multi-tab-sync.js'
import {
  DEMO_STORAGE_KEYS,
  userDraftsStorageKey,
  userPrefsStorageKey,
  userUnreadStorageKey,
  workspaceStorageKey,
} from '../src/workbench/storage.js'

function envelope(revision: number): string {
  return JSON.stringify({
    schemaVersion: 1,
    revision,
    updatedAt: '2026-12-01T00:00:00.000Z',
    data: {},
  })
}

describe('多标签 storage 事件分类与 revision 比对', () => {
  it('仅接受 ne:workbench-demo: 前缀，忽略 actor、备份、认证与其他键及 null key', () => {
    for (const key of [
      'ne:workbench-demo-actor',
      'ne:workbench-demo-backup:2026-12-01:ne:workbench-demo:v1:records',
      'ne.loginName',
      'ne-refresh-claim-business',
      'ne:auth:return-to:business',
      'other-key',
      null,
    ]) {
      expect(
        classifyWorkbenchStorageEvent({
          key,
          oldValue: envelope(1),
          newValue: envelope(2),
        }),
      ).toBeNull()
    }
    expect(
      classifyWorkbenchStorageEvent({
        key: `${DEMO_STORAGE_KEYS.records}`,
        oldValue: envelope(1),
        newValue: envelope(2),
      }),
    ).not.toBeNull()
  })

  it('解析工作区、记录、meta 与个人 prefs/drafts/unread 键', () => {
    expect(parseWorkbenchStorageKey(DEMO_STORAGE_KEYS.meta)).toMatchObject({
      kind: 'meta',
      key: DEMO_STORAGE_KEYS.meta,
    })
    expect(parseWorkbenchStorageKey(DEMO_STORAGE_KEYS.records)).toMatchObject({
      kind: 'records',
      key: DEMO_STORAGE_KEYS.records,
    })
    const workspaceKey = workspaceStorageKey('d0000000-0000-4000-8000-000000000001')
    expect(parseWorkbenchStorageKey(workspaceKey)).toEqual({
      kind: 'workspace',
      key: workspaceKey,
      workspaceId: 'd0000000-0000-4000-8000-000000000001',
    })
    const userId = 'a0000000-0000-4000-8000-000000000002'
    expect(parseWorkbenchStorageKey(userPrefsStorageKey(userId))).toMatchObject({
      kind: 'user-prefs',
      userId,
    })
    expect(parseWorkbenchStorageKey(userDraftsStorageKey(userId))).toMatchObject({
      kind: 'user-drafts',
      userId,
    })
    expect(parseWorkbenchStorageKey(userUnreadStorageKey(userId))).toMatchObject({
      kind: 'user-unread',
      userId,
    })
    expect(parseWorkbenchStorageKey('ne:workbench-demo:v1:unknown')).toMatchObject({
      kind: 'unknown',
    })
    expect(parseWorkbenchStorageKey('ne:workbench-demo-actor')).toBeNull()
  })

  it('按信封 revision 比对：新 revision 更高或首次出现视为变更，相同/回退视为过期忽略', () => {
    expect(parseWorkbenchEnvelopeRevision(envelope(3))).toBe(3)
    expect(parseWorkbenchEnvelopeRevision('not-json')).toBeNull()
    expect(parseWorkbenchEnvelopeRevision(null)).toBeNull()

    const key = workspaceStorageKey('d0000000-0000-4000-8000-000000000001')
    expect(
      classifyWorkbenchStorageEvent({ key, oldValue: envelope(1), newValue: envelope(2) }),
    ).toMatchObject({ key, oldRevision: 1, newRevision: 2, removed: false })

    expect(
      classifyWorkbenchStorageEvent({ key, oldValue: envelope(2), newValue: envelope(2) }),
    ).toBeNull()
    expect(
      classifyWorkbenchStorageEvent({ key, oldValue: envelope(3), newValue: envelope(2) }),
    ).toBeNull()
    expect(
      classifyWorkbenchStorageEvent({ key, oldValue: null, newValue: envelope(1) }),
    ).toMatchObject({ oldRevision: null, newRevision: 1, removed: false })
    expect(
      classifyWorkbenchStorageEvent({ key, oldValue: envelope(4), newValue: null }),
    ).toMatchObject({ oldRevision: 4, newRevision: null, removed: true })
    expect(classifyWorkbenchStorageEvent({ key, oldValue: null, newValue: null })).toBeNull()
    // 新值损坏无法解析 revision：仍通知刷新以便进入损坏诊断/降级。
    expect(
      classifyWorkbenchStorageEvent({ key, oldValue: envelope(2), newValue: '{bad' }),
    ).toMatchObject({ oldRevision: 2, newRevision: null, removed: false })
  })

  it('sessionStorage 等非 localStorage 事件不处理', () => {
    const key = workspaceStorageKey('d0000000-0000-4000-8000-000000000001')
    expect(
      classifyWorkbenchStorageEvent({
        key,
        oldValue: envelope(1),
        newValue: envelope(2),
        storageArea: window.sessionStorage,
      }),
    ).toBeNull()
  })

  it('按变更键生成精准标签：workspace 只失效该工作区，records 只失效 records，个人键不失效 RTK 缓存', () => {
    const workspaceId = 'd0000000-0000-4000-8000-000000000001'
    const userId = 'a0000000-0000-4000-8000-000000000002'
    const workspaceChange = classifyWorkbenchStorageEvent({
      key: workspaceStorageKey(workspaceId),
      oldValue: envelope(1),
      newValue: envelope(2),
    })!
    expect(workbenchTagsForStorageChange(workspaceChange)).toEqual([
      { type: 'WorkbenchRecords', id: `workspace:${workspaceId}` },
    ])

    const recordsChange = classifyWorkbenchStorageEvent({
      key: DEMO_STORAGE_KEYS.records,
      oldValue: envelope(1),
      newValue: envelope(2),
    })!
    expect(workbenchTagsForStorageChange(recordsChange)).toEqual([
      { type: 'WorkbenchRecords', id: 'records' },
    ])

    const metaChange = classifyWorkbenchStorageEvent({
      key: DEMO_STORAGE_KEYS.meta,
      oldValue: envelope(1),
      newValue: envelope(2),
    })!
    expect(workbenchTagsForStorageChange(metaChange)).toEqual([
      { type: 'WorkbenchRecords' },
    ])

    for (const key of [
      userDraftsStorageKey(userId),
      userPrefsStorageKey(userId),
      userUnreadStorageKey(userId),
      'ne:workbench-demo:v1:unknown',
    ]) {
      const change = classifyWorkbenchStorageEvent({
        key,
        oldValue: envelope(1),
        newValue: envelope(2),
      })!
      expect(workbenchTagsForStorageChange(change)).toEqual([])
    }
  })
})
