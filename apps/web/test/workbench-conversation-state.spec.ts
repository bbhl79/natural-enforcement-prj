// 对话个人状态本地存储（#205 / SPEC §5、§8）：
// - 对话草稿：按「用户 + 工作区 + Bot」隔离，与成果草稿同键共存，发送成功清空，转派不交接；
// - 未读：按「用户 + 工作区 + Bot」计数与首条未读，个人隔离、刷新保留；
// - 滚动位置：sessionStorage 按用户隔离，记录「工作区 + Bot」滚动位置；
// - 单条损坏不拖垮同键其他条目，信封损坏不静默覆盖。
import { describe, expect, it } from 'vitest'
import {
  ConversationDraftSchema,
  type BotId,
  type ConversationDraft,
  type DeliverableDraft,
} from '@ne/contracts'
import {
  DEMO_STORAGE_PREFIX,
  DemoStorageError,
  readRawValue,
  scrollStorageKey,
  userDraftsStorageKey,
  userUnreadStorageKey,
  writeRawValue,
} from '../src/workbench/storage.js'
import {
  conversationDraftEntryKey,
  deleteConversationDraft,
  readConversationDraft,
  readWorkspaceConversationDrafts,
  writeConversationDraft,
} from '../src/workbench/conversation-drafts.js'
import {
  clearUnread,
  clearConversationReadingState,
  conversationUnreadEntryKey,
  incrementUnread,
  isConversationReadingAtBottom,
  noteAssistantReplyPersisted,
  readUnreadEntry,
  readWorkspaceUnreadCounts,
  readWorkspaceUnreadTotal,
  setConversationReadingState,
  subscribeUnreadChanges,
  writeConversationUnreadEntry,
} from '../src/workbench/conversation-unread.js'
import {
  clearConversationScrollPosition,
  readConversationScrollPosition,
  writeConversationScrollPosition,
} from '../src/workbench/conversation-scroll.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS,
  WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
  WORKBENCH_SEED_D_UNREAD,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import { readDeliverableDraft, writeDeliverableDraft } from '../src/workbench/deliverable-drafts.js'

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

const USER1 = WORKBENCH_ACTOR_IDS.handler1
const USER2 = WORKBENCH_ACTOR_IDS.supervisor
const WS1 = WORKBENCH_WORKSPACE_IDS.d
const WS2 = WORKBENCH_WORKSPACE_IDS.c
const BOT1: BotId = 'document-drafting'
const BOT2: BotId = 'clue-verification'
const NOW = '2026-03-11T02:00:00.000Z'
const MSG1 = 'f4000000-0000-4000-8000-000000000004'
const MSG2 = 'f4000000-0000-4000-8000-000000000099'

function makeDraft(overrides: Partial<ConversationDraft> = {}): ConversationDraft {
  return {
    workspaceId: WS1,
    botId: BOT1,
    content: '帮我补充核查第 3 项要点',
    updatedAt: NOW,
    ...overrides,
  }
}

function makeDeliverableDraft(): DeliverableDraft {
  return {
    workspaceId: WS2,
    deliverableId: 'f1000000-0000-4000-8000-000000000001',
    baseVersionId: null,
    baseVersionNumber: 0,
    content: { kind: 'markdown', markdown: '# 成果草稿' },
    updatedAt: NOW,
  }
}

describe('对话草稿存储（WB-BOT-08）', () => {
  it('契约 schema 严格校验：通过合法值，拒绝额外字段与非法 Bot', () => {
    const draft = makeDraft()
    expect(ConversationDraftSchema.parse(draft)).toEqual(draft)
    expect(ConversationDraftSchema.safeParse({ ...draft, extra: true }).success).toBe(false)
    expect(ConversationDraftSchema.safeParse({ ...draft, botId: 'other-bot' }).success).toBe(false)
  })

  it('按「用户 + 工作区 + Bot」隔离读写；写入版本信封并保留成果草稿与其他字段', () => {
    const storage = new MemoryStorage()
    const draft = makeDraft()
    writeConversationDraft(USER1, draft, storage)
    expect(readConversationDraft(USER1, WS1, BOT1, storage)).toEqual(draft)
    expect(readConversationDraft(USER2, WS1, BOT1, storage)).toBeNull()
    expect(readConversationDraft(USER1, WS2, BOT1, storage)).toBeNull()
    expect(readConversationDraft(USER1, WS1, BOT2, storage)).toBeNull()

    const key = userDraftsStorageKey(USER1)
    const raw = JSON.parse(readRawValue(key, storage) ?? '{}') as {
      schemaVersion: number
      revision: number
      data: { conversationDrafts: Record<string, unknown>; deliverableDrafts?: unknown }
    }
    expect(raw.schemaVersion).toBe(1)
    expect(raw.revision).toBe(1)
    expect(Object.keys(raw.data.conversationDrafts)).toEqual([conversationDraftEntryKey(WS1, BOT1)])

    // 同键写入成果草稿不覆盖对话草稿，反之亦保留成果草稿与未知字段
    const deliverable = makeDeliverableDraft()
    writeDeliverableDraft(USER1, deliverable, storage)
    expect(readDeliverableDraft(USER1, WS2, deliverable.deliverableId, storage)).toEqual(deliverable)
    expect(readConversationDraft(USER1, WS1, BOT1, storage)).toEqual(draft)

    const stored = JSON.parse(readRawValue(key, storage) ?? '{}') as {
      data: Record<string, unknown>
    }
    stored.data['futureField'] = { keep: true }
    writeRawValue(key, JSON.stringify(stored), storage)
    const second = makeDraft({ content: '第二轮草稿', updatedAt: '2026-03-12T02:00:00.000Z' })
    writeConversationDraft(USER1, second, storage)
    const after = JSON.parse(readRawValue(key, storage) ?? '{}') as {
      revision: number
      data: Record<string, unknown>
    }
    expect(after.data['futureField']).toEqual({ keep: true })
    expect(readDeliverableDraft(USER1, WS2, deliverable.deliverableId, storage)).toEqual(deliverable)
    expect(readConversationDraft(USER1, WS1, BOT1, storage)).toEqual(second)

    // 同一工作区另一 Bot、另一工作区分别并存
    const otherBot = makeDraft({ botId: BOT2, content: '另一 Bot 草稿' })
    const otherWorkspace = makeDraft({ workspaceId: WS2, content: '另一工作区草稿' })
    writeConversationDraft(USER1, otherBot, storage)
    writeConversationDraft(USER1, otherWorkspace, storage)
    expect(readWorkspaceConversationDrafts(USER1, WS1, storage)).toEqual({
      [BOT1]: second,
      [BOT2]: otherBot,
    })
    expect(readWorkspaceConversationDrafts(USER1, WS2, storage)).toEqual({ [BOT1]: otherWorkspace })
    expect(readWorkspaceConversationDrafts(USER2, WS1, storage)).toEqual({})
  })

  it('删除草稿只删对应键，不影响同用户其他 Bot/工作区、其他用户与成果草稿', () => {
    const storage = new MemoryStorage()
    const draft = makeDraft()
    const other = makeDraft({ botId: BOT2 })
    const otherUser = makeDraft()
    const deliverable = makeDeliverableDraft()
    writeConversationDraft(USER1, draft, storage)
    writeConversationDraft(USER1, other, storage)
    writeConversationDraft(USER2, otherUser, storage)
    writeDeliverableDraft(USER1, deliverable, storage)

    deleteConversationDraft(USER1, WS1, BOT1, storage)
    expect(readConversationDraft(USER1, WS1, BOT1, storage)).toBeNull()
    expect(readConversationDraft(USER1, WS1, BOT2, storage)).toEqual(other)
    expect(readConversationDraft(USER2, WS1, BOT1, storage)).toEqual(otherUser)
    expect(readDeliverableDraft(USER1, WS2, deliverable.deliverableId, storage)).toEqual(deliverable)

    // 删除不存在的草稿安全无副作用
    deleteConversationDraft(USER1, WS1, BOT1, storage)
    expect(readConversationDraft(USER2, WS1, BOT1, storage)).toEqual(otherUser)
  })

  it('单条草稿损坏被丢弃，不影响同键其他草稿；损坏信封不静默覆盖，配额不足抛结构化错误', () => {
    const storage = new MemoryStorage()
    writeConversationDraft(USER1, makeDraft(), storage)
    const key = userDraftsStorageKey(USER1)
    const raw = JSON.parse(readRawValue(key, storage) ?? '{}') as {
      data: { conversationDrafts: Record<string, unknown> }
    }
    raw.data.conversationDrafts[conversationDraftEntryKey(WS1, BOT2)] = {
      workspaceId: WS1,
      botId: BOT2,
      content: 123,
      updatedAt: NOW,
    }
    // 键与条目 workspace/bot 不匹配也应忽略
    raw.data.conversationDrafts[conversationDraftEntryKey(WS2, BOT2)] = makeDraft({
      workspaceId: WS1,
      botId: BOT2,
    })
    writeRawValue(key, JSON.stringify(raw), storage)
    expect(readConversationDraft(USER1, WS1, BOT1, storage)).not.toBeNull()
    expect(readConversationDraft(USER1, WS1, BOT2, storage)).toBeNull()
    expect(Object.keys(readWorkspaceConversationDrafts(USER1, WS1, storage))).toEqual([BOT1])
    expect(readWorkspaceConversationDrafts(USER1, WS2, storage)).toEqual({})

    // 损坏信封：读取降级为空、写入抛 corrupted 且不覆盖原键
    writeRawValue(key, '{broken', storage)
    expect(readConversationDraft(USER1, WS1, BOT1, storage)).toBeNull()
    expect(() => writeConversationDraft(USER1, makeDraft(), storage)).toThrow(DemoStorageError)
    expect(readRawValue(key, storage)).toBe('{broken')

    // 配额不足抛出结构化 DemoStorageError，不写入其他键
    const quotaStorage = new MemoryStorage()
    const originalSetItem = quotaStorage.setItem.bind(quotaStorage)
    quotaStorage.setItem = (keyName: string, value: string) => {
      if (keyName.startsWith(DEMO_STORAGE_PREFIX)) {
        const error = new Error('quota') as Error & { name: string }
        error.name = 'QuotaExceededError'
        throw error
      }
      originalSetItem(keyName, value)
    }
    let caught: unknown
    try {
      writeConversationDraft(USER1, makeDraft(), quotaStorage)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DemoStorageError)
    expect((caught as DemoStorageError).reason).toBe('quota_exceeded')
    expect(quotaStorage.length).toBe(0)
  })
})

describe('未读存储与个人阅读状态（WB-BOT-09、WB-A11Y-10）', () => {
  it('按「用户 + 工作区 + Bot」累加未读并记录首条未读；清除只影响该条目', () => {
    const storage = new MemoryStorage()
    expect(readUnreadEntry(USER1, WS1, BOT1, storage)).toBeNull()

    const first = incrementUnread(USER1, WS1, BOT1, MSG1, { storage, now: NOW })
    expect(first).toMatchObject({
      workspaceId: WS1,
      botId: BOT1,
      count: 1,
      firstUnreadMessageId: MSG1,
      updatedAt: NOW,
    })
    const second = incrementUnread(USER1, WS1, BOT1, MSG2, {
      storage,
      now: '2026-03-11T03:00:00.000Z',
    })
    expect(second).toMatchObject({ count: 2, firstUnreadMessageId: MSG1 })
    expect(readUnreadEntry(USER1, WS1, BOT1, storage)).toMatchObject({ count: 2 })
    expect(readUnreadEntry(USER2, WS1, BOT1, storage)).toBeNull()
    expect(readUnreadEntry(USER1, WS2, BOT1, storage)).toBeNull()
    expect(readUnreadEntry(USER1, WS1, BOT2, storage)).toBeNull()

    // 跨工作区/Bot 并存与聚合
    incrementUnread(USER1, WS1, BOT2, MSG1, { storage, now: NOW })
    incrementUnread(USER1, WS2, BOT1, MSG1, { storage, now: NOW })
    expect(readWorkspaceUnreadCounts(USER1, WS1, storage)).toEqual({ [BOT1]: 2, [BOT2]: 1 })
    expect(readWorkspaceUnreadTotal(USER1, WS1, storage)).toBe(3)
    expect(readWorkspaceUnreadTotal(USER2, WS1, storage)).toBe(0)

    // 清除只删当前用户 + 工作区 + Bot
    clearUnread(USER1, WS1, BOT1, storage)
    expect(readUnreadEntry(USER1, WS1, BOT1, storage)).toBeNull()
    expect(readUnreadEntry(USER1, WS1, BOT2, storage)).toMatchObject({ count: 1 })
    expect(readUnreadEntry(USER1, WS2, BOT1, storage)).toMatchObject({ count: 1 })

    // 信封为版本信封且键名正确
    const raw = JSON.parse(readRawValue(userUnreadStorageKey(USER1), storage) ?? '{}') as {
      schemaVersion: number
      revision: number
      data: { unreadByConversation: Record<string, unknown> }
    }
    expect(raw.schemaVersion).toBe(1)
    expect(raw.revision).toBeGreaterThanOrEqual(1)
    expect(Object.keys(raw.data.unreadByConversation).sort()).toEqual(
      [
        conversationUnreadEntryKey(WS1, BOT2),
        conversationUnreadEntryKey(WS2, BOT1),
      ].sort(),
    )
  })

  it('未读变化通知订阅按来源触发；取消订阅后不再收到', () => {
    const storage = new MemoryStorage()
    const events: Array<{ userId: string; workspaceId: string; botId: BotId }> = []
    const unsubscribe = subscribeUnreadChanges((event) => events.push(event))
    incrementUnread(USER1, WS1, BOT1, MSG1, { storage, now: NOW })
    clearUnread(USER1, WS1, BOT1, storage)
    unsubscribe()
    incrementUnread(USER1, WS1, BOT1, MSG2, { storage, now: NOW })
    expect(events).toEqual([
      { userId: USER1, workspaceId: WS1, botId: BOT1 },
      { userId: USER1, workspaceId: WS1, botId: BOT1 },
    ])
  })

  it('仅当当前用户未停留在该对话底部时，Bot 回复完成/失败落盘才计未读', () => {
    const storage = new MemoryStorage()
    // 未注册阅读状态视为未停留底部
    noteAssistantReplyPersisted({
      userId: USER1,
      workspaceId: WS1,
      botId: BOT1,
      messageId: MSG1,
      storage,
      now: NOW,
    })
    expect(readUnreadEntry(USER1, WS1, BOT1, storage)).toMatchObject({ count: 1 })

    // 正在查看且处于底部：不计未读
    setConversationReadingState(USER1, WS1, BOT1, true)
    expect(isConversationReadingAtBottom(USER1, WS1, BOT1)).toBe(true)
    noteAssistantReplyPersisted({
      userId: USER1,
      workspaceId: WS1,
      botId: BOT1,
      messageId: MSG2,
      storage,
      now: NOW,
    })
    expect(readUnreadEntry(USER1, WS1, BOT1, storage)).toMatchObject({ count: 1 })

    // 查看中但视口不在底部：计未读
    setConversationReadingState(USER1, WS1, BOT1, false)
    noteAssistantReplyPersisted({
      userId: USER1,
      workspaceId: WS1,
      botId: BOT1,
      messageId: MSG2,
      storage,
      now: NOW,
    })
    expect(readUnreadEntry(USER1, WS1, BOT1, storage)).toMatchObject({
      count: 2,
      firstUnreadMessageId: MSG1,
    })

    // 其他用户/其他对话的阅读状态互不影响；缺失 userId 不写未读
    setConversationReadingState(USER2, WS1, BOT1, true)
    setConversationReadingState(USER1, WS2, BOT1, true)
    expect(isConversationReadingAtBottom(USER1, WS1, BOT1)).toBe(false)
    noteAssistantReplyPersisted({
      userId: USER1,
      workspaceId: WS1,
      botId: BOT1,
      messageId: MSG2,
      storage,
      now: NOW,
    })
    expect(readUnreadEntry(USER1, WS1, BOT1, storage)).toMatchObject({ count: 3 })
    noteAssistantReplyPersisted({
      workspaceId: WS1,
      botId: BOT1,
      messageId: MSG2,
      storage,
      now: NOW,
    })
    expect(readUnreadEntry(USER1, WS1, BOT1, storage)).toMatchObject({ count: 3 })

    clearConversationReadingState(USER1, WS1, BOT1)
    expect(isConversationReadingAtBottom(USER1, WS1, BOT1)).toBe(false)
  })

  it('种子 D 为承办人预置另一 Bot 未读基线；bootstrap 只在首次初始化写入', () => {
    expect(WORKBENCH_SEED_D_UNREAD).toMatchObject({
      userId: USER1,
      workspaceId: WS1,
      botId: 'document-drafting',
      firstUnreadMessageId: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
    })
    expect(WORKBENCH_SEED_D_UNREAD.count).toBeGreaterThan(0)

    const storage = new MemoryStorage()
    const result = bootstrapWorkbenchDemoStorage({ storage, now: '2026-12-01T00:00:00.000Z' })
    expect(result.status).toBe('seeded')
    expect(readUnreadEntry(USER1, WS1, 'document-drafting', storage)).toMatchObject({
      count: WORKBENCH_SEED_D_UNREAD.count,
      firstUnreadMessageId: WORKBENCH_SEED_D_UNREAD.firstUnreadMessageId,
    })
    expect(readUnreadEntry(USER2, WS1, 'document-drafting', storage)).toBeNull()
    expect(
      readUnreadEntry(USER1, WS1, WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID, storage),
    ).toBeNull()

    // 清除后再次 bootstrap 不覆盖用户操作
    clearUnread(USER1, WS1, 'document-drafting', storage)
    bootstrapWorkbenchDemoStorage({ storage, now: '2026-12-02T00:00:00.000Z' })
    expect(readUnreadEntry(USER1, WS1, 'document-drafting', storage)).toBeNull()
  })

  it('显式写入未读条目可超过 99（供 99+ 展示）并保留同键其他条目', () => {
    const storage = new MemoryStorage()
    writeConversationUnreadEntry(
      USER1,
      {
        workspaceId: WS1,
        botId: BOT1,
        count: 120,
        firstUnreadMessageId: MSG1,
        updatedAt: NOW,
      },
      { storage },
    )
    writeConversationUnreadEntry(
      USER1,
      {
        workspaceId: WS1,
        botId: BOT2,
        count: 2,
        firstUnreadMessageId: MSG2,
        updatedAt: NOW,
      },
      { storage },
    )
    expect(readUnreadEntry(USER1, WS1, BOT1, storage)?.count).toBe(120)
    expect(readWorkspaceUnreadTotal(USER1, WS1, storage)).toBe(122)
  })
})

describe('滚动位置存储（WB-BOT-09）', () => {
  it('sessionStorage 按用户 + 工作区 + Bot 保存/恢复滚动位置；用户之间与标签页之间隔离', () => {
    const tabA = new MemoryStorage()
    const tabB = new MemoryStorage()
    const key = scrollStorageKey(USER1)
    expect(key).toBe(`ne:workbench-demo:v1:scroll:${USER1}`)
    expect(readConversationScrollPosition(USER1, WS1, BOT1, tabA)).toBeNull()

    writeConversationScrollPosition(USER1, WS1, BOT1, 360, tabA)
    expect(readConversationScrollPosition(USER1, WS1, BOT1, tabA)).toBe(360)
    expect(readConversationScrollPosition(USER1, WS1, BOT2, tabA)).toBeNull()
    expect(readConversationScrollPosition(USER1, WS2, BOT1, tabA)).toBeNull()
    expect(readConversationScrollPosition(USER2, WS1, BOT1, tabA)).toBeNull()
    // 不同标签页（不同 sessionStorage）互不抢夺
    expect(readConversationScrollPosition(USER1, WS1, BOT1, tabB)).toBeNull()

    // 写入另一条目保留原有条目；版本信封结构
    writeConversationScrollPosition(USER1, WS1, BOT2, 80, tabA)
    expect(readConversationScrollPosition(USER1, WS1, BOT1, tabA)).toBe(360)
    expect(readConversationScrollPosition(USER1, WS1, BOT2, tabA)).toBe(80)
    expect(readConversationScrollPosition(USER1, WS2, BOT1, tabA)).toBeNull()
    const raw = JSON.parse(readRawValue(key, tabA) ?? '{}') as {
      schemaVersion: number
      revision: number
      data: { positions: Record<string, unknown> }
    }
    expect(raw.schemaVersion).toBe(1)
    expect(raw.revision).toBe(2)
    expect(Object.keys(raw.data.positions).sort()).toEqual(
      [`${WS1}:${BOT1}`, `${WS1}:${BOT2}`].sort(),
    )

    // 清除单个位置与非法数值处理
    clearConversationScrollPosition(USER1, WS1, BOT1, tabA)
    expect(readConversationScrollPosition(USER1, WS1, BOT1, tabA)).toBeNull()
    expect(readConversationScrollPosition(USER1, WS1, BOT2, tabA)).toBe(80)
    writeConversationScrollPosition(USER1, WS1, BOT1, -12, tabA)
    expect(readConversationScrollPosition(USER1, WS1, BOT1, tabA)).toBe(0)
    writeConversationScrollPosition(USER1, WS1, BOT1, Number.NaN, tabA)
    expect(readConversationScrollPosition(USER1, WS1, BOT1, tabA)).toBe(0)
  })

  it('损坏的滚动信封读取降级为空且写入不抛错、不破坏其他键', () => {
    const session = new MemoryStorage()
    session.setItem('unrelated', 'keep')
    const key = scrollStorageKey(USER1)
    writeRawValue(key, '{broken', session)
    expect(readConversationScrollPosition(USER1, WS1, BOT1, session)).toBeNull()
    expect(() => writeConversationScrollPosition(USER1, WS1, BOT1, 100, session)).not.toThrow()
    expect(readConversationScrollPosition(USER1, WS1, BOT1, session)).toBeNull()
    expect(session.getItem('unrelated')).toBe('keep')
  })
})
