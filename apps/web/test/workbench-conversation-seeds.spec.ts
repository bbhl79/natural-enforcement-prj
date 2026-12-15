// 情境 D 预置对话种子（#204 / SPEC §5、§8）：长历史约 60 条 + 另一 Bot stopped / failed 各一。
import { describe, expect, it } from 'vitest'
import { ConversationMessageSchema } from '@ne/contracts'
import {
  WORKBENCH_CONVERSATION_IDS,
  WORKBENCH_SEED_BOTS,
  WORKBENCH_SEED_D_AUX_BOT_ID,
  WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS,
  WORKBENCH_SEED_D_DRAFTING_MESSAGES,
  WORKBENCH_SEED_D_DRAFTING_TIMESTAMPS,
  WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGES,
  WORKBENCH_SEED_D_LONG_HISTORY_TIMESTAMPS,
  WORKBENCH_SEED_WORKSPACES,
  WORKBENCH_WORKSPACE_IDS,
  buildWorkbenchSeedWorkspaces,
} from '../src/workbench/seeds.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'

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

describe('情境 D 对话种子', () => {
  it('长历史 Bot 预置 60 条固定消息：固定 ID/时间戳、时间正序、角色交替、全部通过契约', () => {
    expect(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT).toBe(60)
    expect(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGES).toHaveLength(60)
    expect(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS).toHaveLength(60)
    expect(WORKBENCH_SEED_D_LONG_HISTORY_TIMESTAMPS).toHaveLength(60)
    expect(new Set(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS).size).toBe(60)
    expect(new Set(WORKBENCH_SEED_D_LONG_HISTORY_TIMESTAMPS).size).toBe(60)
    expect([...WORKBENCH_SEED_BOTS.map((bot) => bot.id)]).toContain(
      WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
    )
    const workspaceD = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.d]!
    const conversation = workspaceD.conversations.find(
      (item) => item.botId === WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
    )!
    expect(conversation.id).toBe(WORKBENCH_CONVERSATION_IDS.d.verification)

    let previous = 0
    WORKBENCH_SEED_D_LONG_HISTORY_MESSAGES.forEach((message, index) => {
      expect(ConversationMessageSchema.parse(message)).toEqual(message)
      expect(message.id).toBe(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[index])
      expect(message.createdAt).toBe(WORKBENCH_SEED_D_LONG_HISTORY_TIMESTAMPS[index])
      expect(message.conversationId).toBe(conversation.id)
      expect(message.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.d)
      expect(message.botId).toBe(WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID)
      expect(message.role).toBe(index % 2 === 0 ? 'user' : 'assistant')
      expect(message.card).toBeNull()
      if (message.role === 'user') {
        expect(message.replyStatus).toBeNull()
        expect(message.completedAt).toBeNull()
      } else {
        expect(message.replyStatus).toBe('completed')
        expect(message.completedAt).toBe(message.createdAt)
      }
      expect(message.content.trim().length).toBeGreaterThan(0)
      const created = Date.parse(message.createdAt)
      if (index > 0) expect(created).toBeGreaterThan(previous)
      previous = created
    })
  })

  it('另一 Bot 预置 stopped / failed 回复各一（带部分内容且 latest 为 failed）', () => {
    expect(WORKBENCH_SEED_D_AUX_BOT_ID).toBe('document-drafting')
    expect(WORKBENCH_SEED_D_DRAFTING_MESSAGES).toHaveLength(4)
    const workspaceD = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.d]!
    const conversation = workspaceD.conversations.find(
      (item) => item.botId === WORKBENCH_SEED_D_AUX_BOT_ID,
    )!
    expect(conversation.id).toBe(WORKBENCH_CONVERSATION_IDS.d.drafting)

    const [stoppedUser, stoppedReply, failedUser, failedReply] =
      WORKBENCH_SEED_D_DRAFTING_MESSAGES
    expect(stoppedUser).toMatchObject({
      id: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.stoppedUser,
      role: 'user',
      replyStatus: null,
      createdAt: WORKBENCH_SEED_D_DRAFTING_TIMESTAMPS.stoppedUserAt,
    })
    expect(stoppedReply).toMatchObject({
      id: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.stoppedAssistant,
      role: 'assistant',
      replyStatus: 'stopped',
      createdAt: WORKBENCH_SEED_D_DRAFTING_TIMESTAMPS.stoppedAssistantAt,
      completedAt: WORKBENCH_SEED_D_DRAFTING_TIMESTAMPS.stoppedAssistantAt,
    })
    expect(failedUser).toMatchObject({
      id: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedUser,
      role: 'user',
      replyStatus: null,
      createdAt: WORKBENCH_SEED_D_DRAFTING_TIMESTAMPS.failedUserAt,
    })
    expect(failedReply).toMatchObject({
      id: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
      role: 'assistant',
      replyStatus: 'failed',
      createdAt: WORKBENCH_SEED_D_DRAFTING_TIMESTAMPS.failedAssistantAt,
      completedAt: WORKBENCH_SEED_D_DRAFTING_TIMESTAMPS.failedAssistantAt,
    })
    for (const message of WORKBENCH_SEED_D_DRAFTING_MESSAGES) {
      expect(ConversationMessageSchema.parse(message)).toEqual(message)
      expect(message.conversationId).toBe(conversation.id)
      expect(message.workspaceId).toBe(WORKBENCH_WORKSPACE_IDS.d)
      expect(message.botId).toBe(WORKBENCH_SEED_D_AUX_BOT_ID)
    }
    expect(stoppedReply!.content.trim().length).toBeGreaterThan(0)
    expect(failedReply!.content.trim().length).toBeGreaterThan(0)
  })

  it('种子工作区 D 含上述消息；其余工作区仍为空对话；摘要含 60/4/0 计数与推导状态', () => {
    const workspaceD = WORKBENCH_SEED_WORKSPACES[WORKBENCH_WORKSPACE_IDS.d]!
    expect(workspaceD.messages).toHaveLength(64)
    expect(workspaceD.messages.map((message) => message.id)).toEqual([
      ...WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS,
      ...Object.values(WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS),
    ])
    for (const [workspaceId, data] of Object.entries(WORKBENCH_SEED_WORKSPACES)) {
      if (workspaceId === WORKBENCH_WORKSPACE_IDS.d) continue
      expect(data.messages).toEqual([])
    }

    const storage = new MemoryStorage()
    bootstrapWorkbenchDemoStorage({ storage })
    const read = readWorkspaceData(WORKBENCH_WORKSPACE_IDS.d, { storage })
    expect(read.status).toBe('ok')
    expect(read.conversationSummaries).toEqual([
      expect.objectContaining({
        botId: WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
        generationStatus: 'idle',
        messageCount: 60,
      }),
      expect.objectContaining({
        botId: WORKBENCH_SEED_D_AUX_BOT_ID,
        generationStatus: 'failed',
        messageCount: 4,
      }),
      expect.objectContaining({
        botId: 'regulation-search',
        generationStatus: 'idle',
        messageCount: 0,
        lastMessageAt: null,
      }),
    ])

    const clone = buildWorkbenchSeedWorkspaces()
    clone[WORKBENCH_WORKSPACE_IDS.d]!.messages[0]!.content = '被修改'
    expect(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGES[0]!.content).not.toBe('被修改')
    expect(buildWorkbenchSeedWorkspaces()[WORKBENCH_WORKSPACE_IDS.d]!.messages[0]!.content).toBe(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGES[0]!.content,
    )
  })
})
