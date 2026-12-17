// 对话消息收发/分页/停止/重试契约与确定性脚本/触发常量（#204 / SPEC §4、§8、WB-CONTRACT-04）。
import { describe, expect, it } from 'vitest'
import {
  BOT_IDS,
  ConversationMessagePageSchema,
  ConversationMessagesQuerySchema,
  ConversationMessageSchema,
  SendConversationMessageRequestSchema,
  SendConversationMessageResponseSchema,
  WORKBENCH_API_ROUTES,
  WORKBENCH_CONVERSATION_AUTOSTOP_AFTER_CHUNKS,
  WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES,
  WORKBENCH_CONVERSATION_FAILURE_AFTER_CHUNKS,
  WORKBENCH_CONVERSATION_SCRIPTS,
  WORKBENCH_CONVERSATION_TRIGGERS,
  WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS,
  WORKBENCH_ENDPOINTS,
  WorkbenchMessageParamsSchema,
  WorkbenchWorkspaceBotParamsSchema,
  resolveWorkbenchConversationScript,
  WORKBENCH_BOT_DELIVERABLE_NOTES,
  WORKBENCH_BOT_DELIVERABLE_TARGETS,
  DeliverableContentSchema,
  validateDeliverableContent,
} from './workbench.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

const ID = {
  workspace: 'd0000000-0000-4000-8000-000000000001',
  conversation: 'f0000000-0000-4000-8000-000000000001',
  userMessage: 'f0000000-0000-4000-8000-000000000002',
  assistantMessage: 'f0000000-0000-4000-8000-000000000003',
} as const
const NOW = '2026-03-01T02:00:00.000Z'

const userMessage = {
  id: ID.userMessage,
  conversationId: ID.conversation,
  workspaceId: ID.workspace,
  botId: 'clue-verification' as const,
  role: 'user' as const,
  content: '这条线索需要重点核查哪些要点？',
  card: null,
  replyStatus: null,
  createdAt: NOW,
  completedAt: null,
}

const assistantMessage = {
  id: ID.assistantMessage,
  conversationId: ID.conversation,
  workspaceId: ID.workspace,
  botId: 'clue-verification' as const,
  role: 'assistant' as const,
  content: '',
  card: null,
  replyStatus: 'streaming' as const,
  createdAt: NOW,
  completedAt: null,
}

describe('发送消息、分页、停止与重试契约', () => {
  it('发送请求只接收非空 content 且拒绝未知字段；响应含用户消息与 streaming 助手占位', () => {
    expect(SendConversationMessageRequestSchema.parse({ content: '需要核查哪些要点？' })).toEqual({
      content: '需要核查哪些要点？',
    })
    expect(SendConversationMessageRequestSchema.safeParse({ content: '' }).success).toBe(false)
    expect(SendConversationMessageRequestSchema.safeParse({ content: '   ' }).success).toBe(false)
    expect(
      SendConversationMessageRequestSchema.safeParse({ content: 'x'.repeat(2001) }).success,
    ).toBe(false)
    expect(
      SendConversationMessageRequestSchema.safeParse({ content: '问题', actorId: ID.userMessage })
        .success,
    ).toBe(false)

    const response = {
      userMessage,
      assistantMessage: { ...assistantMessage, replyStatus: 'streaming' as const },
    }
    expect(SendConversationMessageResponseSchema.parse(response)).toEqual(response)
    expect(
      SendConversationMessageResponseSchema.safeParse({ ...response, extra: true }).success,
    ).toBe(false)
  })

  it('消息分页 query/响应复用游标语义（before、limit 默认 20、items 时间正序、nextCursor/hasMore）', () => {
    expect(ConversationMessagesQuerySchema.parse({})).toEqual({ limit: 20 })
    expect(ConversationMessagesQuerySchema.parse({ before: ID.userMessage, limit: 20 })).toEqual({
      before: ID.userMessage,
      limit: 20,
    })
    expect(ConversationMessagesQuerySchema.safeParse({ limit: 101 }).success).toBe(false)

    const page = { items: [userMessage, assistantMessage], nextCursor: ID.userMessage, hasMore: true }
    expect(ConversationMessagePageSchema.parse(page)).toEqual(page)
    expect(ConversationMessagePageSchema.parse({ items: [], nextCursor: null, hasMore: false })).toEqual({
      items: [],
      nextCursor: null,
      hasMore: false,
    })
    expect(
      ConversationMessagePageSchema.safeParse({ ...page, nextCursor: '' }).success,
    ).toBe(false)
    expect(ConversationMessageSchema.parse(assistantMessage)).toEqual(assistantMessage)
  })

  it('路径参数契约：workspaceId/botId 与 messageId 非空；停止/重试响应为消息实体', () => {
    expect(
      WorkbenchWorkspaceBotParamsSchema.parse({
        workspaceId: ID.workspace,
        botId: 'clue-verification',
      }),
    ).toEqual({ workspaceId: ID.workspace, botId: 'clue-verification' })
    expect(WorkbenchWorkspaceBotParamsSchema.safeParse({ workspaceId: ID.workspace }).success).toBe(
      false,
    )
    expect(WorkbenchWorkspaceBotParamsSchema.safeParse({ workspaceId: '', botId: 'x' }).success).toBe(
      false,
    )
    expect(WorkbenchMessageParamsSchema.parse({ messageId: ID.assistantMessage })).toEqual({
      messageId: ID.assistantMessage,
    })
    expect(WorkbenchMessageParamsSchema.safeParse({ messageId: '' }).success).toBe(false)
  })

  it('WORKBENCH_ENDPOINTS 登记对话消息 GET/POST、stop 与 retry', () => {
    const messages = WORKBENCH_API_ROUTES.workspaceMessages
    const getMessages = WORKBENCH_ENDPOINTS.find(
      (ep) => ep.method === 'get' && ep.path === messages,
    )
    expect(getMessages?.query).toBe(ConversationMessagesQuerySchema)
    expect(getMessages?.pathParams).toBe(WorkbenchWorkspaceBotParamsSchema)
    expect(getMessages?.responses[200]).toBe(ConversationMessagePageSchema)
    expect(getMessages?.responses[401]).toBe(HttpErrorSchema)
    expect(getMessages?.responses[404]).toBeDefined()

    const postMessages = WORKBENCH_ENDPOINTS.find(
      (ep) => ep.method === 'post' && ep.path === messages,
    )
    expect(postMessages?.requestBody).toBe(SendConversationMessageRequestSchema)
    expect(postMessages?.pathParams).toBe(WorkbenchWorkspaceBotParamsSchema)
    expect(postMessages?.responses[201]).toBe(SendConversationMessageResponseSchema)
    expect(postMessages?.responses[400]).toBe(ValidationErrorSchema)
    expect(postMessages?.responses[403]).toBeDefined()
    expect(postMessages?.responses[404]).toBeDefined()
    expect(postMessages?.responses[409]).toBeDefined()

    const stop = WORKBENCH_ENDPOINTS.find(
      (ep) => ep.method === 'post' && ep.path === WORKBENCH_API_ROUTES.messageStop,
    )
    expect(stop?.pathParams).toBe(WorkbenchMessageParamsSchema)
    expect(stop?.responses[200]).toBe(ConversationMessageSchema)
    expect(stop?.responses[400]).toBeUndefined()
    expect(stop?.responses[401]).toBe(HttpErrorSchema)
    expect(stop?.responses[403]).toBeDefined()
    expect(stop?.responses[404]).toBeDefined()
    expect(stop?.responses[409]).toBeDefined()

    const retry = WORKBENCH_ENDPOINTS.find(
      (ep) => ep.method === 'post' && ep.path === WORKBENCH_API_ROUTES.messageRetry,
    )
    expect(retry?.pathParams).toBe(WorkbenchMessageParamsSchema)
    expect(retry?.responses[200]).toBe(ConversationMessageSchema)
    expect(retry?.responses[401]).toBe(HttpErrorSchema)
    expect(retry?.responses[403]).toBeDefined()
    expect(retry?.responses[404]).toBeDefined()
    expect(retry?.responses[409]).toBeDefined()
  })
})

describe('确定性脚本、触发词与异常开关常量', () => {
  it('触发词与异常开关为非空固定常量；失败/自动停止在首个切片后确定性发生', () => {
    expect(WORKBENCH_CONVERSATION_TRIGGERS.fail.trim().length).toBeGreaterThan(0)
    expect(WORKBENCH_CONVERSATION_TRIGGERS.autoStop.trim().length).toBeGreaterThan(0)
    expect(WORKBENCH_CONVERSATION_TRIGGERS.fail).not.toBe(
      WORKBENCH_CONVERSATION_TRIGGERS.autoStop,
    )
    expect(Object.values(WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES).length).toBeGreaterThan(0)
    for (const value of Object.values(WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES)) {
      expect(typeof value).toBe('string')
      expect(value.length).toBeGreaterThan(0)
    }
    expect(WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS).toBeGreaterThan(0)
    expect(WORKBENCH_CONVERSATION_FAILURE_AFTER_CHUNKS).toBeGreaterThanOrEqual(1)
    expect(WORKBENCH_CONVERSATION_AUTOSTOP_AFTER_CHUNKS).toBeGreaterThanOrEqual(1)
  })

  it('3 个 Bot 均有确定性脚本：每条含关键字与至少多段切片；无随机字段', () => {
    for (const botId of BOT_IDS) {
      const scripts = WORKBENCH_CONVERSATION_SCRIPTS[botId]
      expect(scripts.length).toBeGreaterThanOrEqual(3)
      for (const script of scripts) {
        expect(script.id.length).toBeGreaterThan(0)
        expect(script.chunks.length).toBeGreaterThanOrEqual(2)
        expect(script.chunks.join('').trim().length).toBeGreaterThan(0)
        expect(script.keywords.length).toBeGreaterThan(0)
        expect(script.keywords.every((keyword) => keyword.trim().length > 0)).toBe(true)
      }
      expect(new Set(scripts.map((script) => script.id)).size).toBe(scripts.length)
    }
  })

  it('脚本选择按关键字确定性命中，无关键字按轮次取模；同输入重复调用结果一致', () => {
    for (const botId of BOT_IDS) {
      const scripts = WORKBENCH_CONVERSATION_SCRIPTS[botId]
      const withKeyword = scripts.find((script) => script.keywords.length > 0)!
      const hit = resolveWorkbenchConversationScript(
        botId,
        `请围绕${withKeyword.keywords[0]}说明一下`,
        1,
      )
      expect(hit).toBe(withKeyword)
      expect(
        resolveWorkbenchConversationScript(botId, `请围绕${withKeyword.keywords[0]}说明一下`, 1),
      ).toBe(hit)

      const first = resolveWorkbenchConversationScript(botId, '完全没有命中关键字的问题', 0)
      expect(first).toBe(scripts[0])
      const second = resolveWorkbenchConversationScript(botId, '完全没有命中关键字的问题', 1)
      expect(second).toBe(scripts[1 % scripts.length])
      expect(
        resolveWorkbenchConversationScript(botId, '完全没有命中关键字的问题', scripts.length),
      ).toBe(scripts[0])
    }
  })
})

describe('Bot 联动成果脚本常量（#209 / WB-BOT-10、WB-DELIV-07、WB-CONTRACT-04）', () => {
  it('导出确定性版本说明与目标成果常量；至少一个 Markdown 与一个表格联动脚本', () => {
    expect(WORKBENCH_BOT_DELIVERABLE_NOTES.generate.trim().length).toBeGreaterThan(0)
    expect(WORKBENCH_BOT_DELIVERABLE_NOTES.update.trim().length).toBeGreaterThan(0)
    expect(WORKBENCH_BOT_DELIVERABLE_NOTES.generate).not.toBe(
      WORKBENCH_BOT_DELIVERABLE_NOTES.update,
    )
    expect(WORKBENCH_BOT_DELIVERABLE_TARGETS.verificationPoints.kind).toBe('table')
    expect(WORKBENCH_BOT_DELIVERABLE_TARGETS.filingForm.kind).toBe('markdown')

    const linked = BOT_IDS.flatMap((botId) => WORKBENCH_CONVERSATION_SCRIPTS[botId])
      .map((script) => script.deliverable)
      .filter((item): item is NonNullable<typeof item> => item !== undefined)
    expect(linked.length).toBeGreaterThanOrEqual(2)
    expect(new Set(linked.map((item) => item.kind))).toEqual(new Set(['markdown', 'table']))
    for (const linkage of linked) {
      expect(linkage.title.length).toBeGreaterThan(0)
      expect(linkage.title.length).toBeLessThanOrEqual(50)
      expect(linkage.key.trim().length).toBeGreaterThan(0)
      expect(DeliverableContentSchema.parse(linkage.generateContent)).toEqual(
        linkage.generateContent,
      )
      expect(DeliverableContentSchema.parse(linkage.updateContent)).toEqual(
        linkage.updateContent,
      )
      expect(validateDeliverableContent(linkage.generateContent)).toBeNull()
      expect(validateDeliverableContent(linkage.updateContent)).toBeNull()
    }
  })
})
