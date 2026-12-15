// 独立对话演示端点与无头运行时（#204 / SPEC §4、§8 / WB-BOT-04/05/06、WB-CONTRACT-04）：
// - GET messages 游标分页（时间正序、最近 20、nextCursor/hasMore）
// - POST messages 即时落盘 + streaming 占位，同一对话 streaming 409，不同 Bot 可并行
// - 切片定时器确定性推进（假定时器 + 导出间隔常量），停止保留部分内容，确定性失败 + 原位重试
// - 刷新中断 streaming -> stopped；backToLogin/forgetAccessToken 停止后台推进；只读与越权
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ConversationMessageSchema,
  ConversationMessagePageSchema,
  SendConversationMessageResponseSchema,
  WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES,
  WORKBENCH_CONVERSATION_FAILURE_AFTER_CHUNKS,
  WORKBENCH_CONVERSATION_SCRIPTS,
  WORKBENCH_CONVERSATION_TRIGGERS,
  WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS,
  WORKBENCH_ERROR_CODES,
  WorkbenchErrorSchema,
  ValidationErrorSchema,
  type BotId,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_CONVERSATION_IDS,
  WORKBENCH_SEED_D_AUX_BOT_ID,
  WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS,
  WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT,
  WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'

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

const TOKEN = 'conversation-api-token'
const FIXED_NOW = '2026-12-01T00:00:00.000Z'
const INTERVAL = WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS
const C_WORKSPACE = WORKBENCH_WORKSPACE_IDS.c
const D_WORKSPACE = WORKBENCH_WORKSPACE_IDS.d
const F2_WORKSPACE = WORKBENCH_WORKSPACE_IDS.f2

afterEach(() => {
  forgetAccessToken()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

interface HarnessOptions {
  actorId?: string
  local?: MemoryStorage
  conversationExceptionSwitches?: readonly (typeof WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES)[keyof typeof WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES][]
}

function makeHarness(options: HarnessOptions = {}) {
  rememberAccessToken(TOKEN)
  const local = options.local ?? new MemoryStorage()
  const session = new MemoryStorage()
  if (options.actorId) session.setItem(DEMO_ACTOR_KEY, options.actorId)
  const realFetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(new Request(input).url).pathname
    if (path === '/auth/me') {
      return new Response(JSON.stringify({ message: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ message: '不应触达真实 fetch' }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  })
  const fetchImpl = createWorkbenchDemoFetch({
    realFetch: realFetch as unknown as typeof fetch,
    localStorage: local,
    sessionStorage: session,
    now: () => FIXED_NOW,
    conversationExceptionSwitches: options.conversationExceptionSwitches,
  })
  return { fetch: fetchImpl, local, session }
}

async function request(
  fetchImpl: typeof fetch,
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ res: Response; body: unknown }> {
  const res = await fetchImpl(`http://localhost${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(init.body !== undefined
      ? { body: typeof init.body === 'string' ? init.body : JSON.stringify(init.body) }
      : {}),
  })
  const body: unknown = await res.json()
  return { res, body }
}

function messagesPath(workspaceId: string, botId: BotId, query = ''): string {
  return `/api/workbench/workspaces/${workspaceId}/bots/${botId}/messages${query}`
}

async function sendMessage(
  fetchImpl: typeof fetch,
  workspaceId: string,
  botId: BotId,
  content: string,
) {
  const result = await request(fetchImpl, messagesPath(workspaceId, botId), {
    method: 'POST',
    body: { content },
  })
  return {
    res: result.res,
    body: SendConversationMessageResponseSchema.parse(result.body),
  }
}

async function readMessages(
  fetchImpl: typeof fetch,
  workspaceId: string,
  botId: BotId,
  query = '',
) {
  const result = await request(fetchImpl, messagesPath(workspaceId, botId, query))
  return {
    res: result.res,
    body: ConversationMessagePageSchema.parse(result.body),
  }
}

async function workspaceSummary(
  fetchImpl: typeof fetch,
  workspaceId: string,
  botId: BotId,
) {
  const result = await request(fetchImpl, `/api/workbench/workspaces/${workspaceId}`)
  expect(result.res.status).toBe(200)
  const body = result.body as {
    conversations: Array<{ botId: BotId; generationStatus: string; messageCount: number }>
  }
  return body.conversations.find((item) => item.botId === botId)!
}

function currentScript(botId: BotId, index = 0) {
  return WORKBENCH_CONVERSATION_SCRIPTS[botId][index]!
}

describe('GET messages 游标分页与种子 D 长历史', () => {
  it('初始返回最近 20 条（时间正序），nextCursor 指向本页最早一条；连续向前翻完 60 条', async () => {
    const { fetch: fetchImpl } = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler1 })
    const first = await readMessages(
      fetchImpl,
      D_WORKSPACE,
      WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
    )
    expect(first.res.status).toBe(200)
    expect(first.body.items).toHaveLength(20)
    expect(first.body.hasMore).toBe(true)
    expect(first.body.nextCursor).toBe(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[40])
    expect(first.body.items.map((item) => item.createdAt)).toEqual(
      [...first.body.items.map((item) => item.createdAt)].sort(),
    )
    expect(first.body.items[0]!.id).toBe(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[40])
    expect(first.body.items[19]!.id).toBe(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[59])

    const second = await readMessages(
      fetchImpl,
      D_WORKSPACE,
      WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
      `?before=${first.body.nextCursor}&limit=20`,
    )
    expect(second.body.items.map((item) => item.id)).toEqual(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS.slice(20, 40),
    )
    expect(second.body.hasMore).toBe(true)
    expect(second.body.nextCursor).toBe(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS[20])

    const third = await readMessages(
      fetchImpl,
      D_WORKSPACE,
      WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID,
      `?before=${second.body.nextCursor}&limit=20`,
    )
    expect(third.body.items.map((item) => item.id)).toEqual(
      WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_IDS.slice(0, 20),
    )
    expect(third.body.hasMore).toBe(false)
    expect(third.body.nextCursor).toBeNull()
    expect(
      first.body.items.length + second.body.items.length + third.body.items.length,
    ).toBe(WORKBENCH_SEED_D_LONG_HISTORY_MESSAGE_COUNT)
  }, 20_000)

  it('分页 query 校验、未知 Bot/工作区与越权访问返回 404；只读监督者可读', async () => {
    const { fetch: fetchImpl } = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.supervisor })
    const badLimit = await request(
      fetchImpl,
      messagesPath(D_WORKSPACE, WORKBENCH_SEED_D_LONG_HISTORY_BOT_ID, '?limit=101'),
    )
    expect(badLimit.res.status).toBe(400)
    expect(ValidationErrorSchema.parse(badLimit.body).statusCode).toBe(400)

    const unknownBot = await request(
      fetchImpl,
      messagesPath(D_WORKSPACE, 'not-a-bot' as BotId),
    )
    expect(unknownBot.res.status).toBe(404)
    expect(WorkbenchErrorSchema.parse(unknownBot.body).code).toBe(
      WORKBENCH_ERROR_CODES.NOT_FOUND_OR_FORBIDDEN,
    )

    const unknownWs = await request(
      fetchImpl,
      messagesPath('00000000-0000-4000-8000-0000000000ff', 'clue-verification'),
    )
    expect(unknownWs.res.status).toBe(404)

    // 主管不是 C 的承办人但可见：可读消息（只读）
    const supervisorRead = await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')
    expect(supervisorRead.res.status).toBe(200)
    expect(supervisorRead.body.items).toEqual([])

    const otherHandler = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler1 })
    const forbidden = await request(
      otherHandler.fetch,
      messagesPath(C_WORKSPACE, 'clue-verification'),
    )
    expect(forbidden.res.status).toBe(404)

    const aux = await readMessages(fetchImpl, D_WORKSPACE, WORKBENCH_SEED_D_AUX_BOT_ID)
    expect(aux.body.items).toHaveLength(4)
    const last = aux.body.items[3]!
    expect(last.id).toBe(WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant)
    expect(last.replyStatus).toBe('failed')
    expect(
      (await workspaceSummary(fetchImpl, D_WORKSPACE, WORKBENCH_SEED_D_AUX_BOT_ID))
        .generationStatus,
    ).toBe('failed')
  }, 20_000)
})

describe('发送消息、切片流式、跨 Bot 并发与停止', () => {
  it('发送即时落盘用户消息与 streaming 占位；按脚本切片推进到 completed 并同步摘要', async () => {
    vi.useFakeTimers()
    const { fetch: fetchImpl, local } = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler2 })
    const script = currentScript('clue-verification', 0)
    const prompt = `请说明${script.keywords[0]}`
    const sent = await sendMessage(fetchImpl, C_WORKSPACE, 'clue-verification', prompt)
    expect(sent.res.status).toBe(201)
    expect(sent.body.userMessage).toMatchObject({
      role: 'user',
      content: prompt,
      replyStatus: null,
      card: null,
      workspaceId: C_WORKSPACE,
      botId: 'clue-verification',
      conversationId: WORKBENCH_CONVERSATION_IDS.c.verification,
    })
    expect(sent.body.assistantMessage).toMatchObject({
      role: 'assistant',
      content: '',
      replyStatus: 'streaming',
      card: null,
      completedAt: null,
    })
    expect(sent.body.userMessage.id).not.toBe(sent.body.assistantMessage.id)
    expect(Date.parse(sent.body.userMessage.createdAt)).toBeLessThan(
      Date.parse(sent.body.assistantMessage.createdAt),
    )

    // 用户消息与助手占位即时写入存储
    const stored = readWorkspaceData(C_WORKSPACE, { storage: local }).data!
    expect(stored.messages.map((item) => item.id)).toEqual([
      sent.body.userMessage.id,
      sent.body.assistantMessage.id,
    ])
    expect(
      (await workspaceSummary(fetchImpl, C_WORKSPACE, 'clue-verification')).generationStatus,
    ).toBe('streaming')
    expect(
      (await workspaceSummary(fetchImpl, C_WORKSPACE, 'clue-verification')).messageCount,
    ).toBe(2)

    // 同一对话 streaming 时不可再发送或排队
    const conflict = await request(fetchImpl, messagesPath(C_WORKSPACE, 'clue-verification'), {
      method: 'POST',
      body: { content: '排队一条' },
    })
    expect(conflict.res.status).toBe(409)
    expect(WorkbenchErrorSchema.parse(conflict.body).code).toBe(
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
    )

    // 第一个切片
    await vi.advanceTimersByTimeAsync(INTERVAL)
    const afterFirst = await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')
    expect(afterFirst.body.items[1]).toMatchObject({
      id: sent.body.assistantMessage.id,
      content: script.chunks[0],
      replyStatus: 'streaming',
      completedAt: null,
    })

    // 推进到全部切片完成
    await vi.advanceTimersByTimeAsync(INTERVAL * (script.chunks.length + 2))
    const done = await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')
    expect(done.body.items).toHaveLength(2)
    const reply = done.body.items[1]!
    expect(reply.content).toBe(script.chunks.join(''))
    expect(reply.replyStatus).toBe('completed')
    expect(reply.completedAt).not.toBeNull()
    expect(ConversationMessageSchema.parse(reply)).toEqual(reply)
    expect(
      (await workspaceSummary(fetchImpl, C_WORKSPACE, 'clue-verification')).generationStatus,
    ).toBe('idle')

    // 完成后可继续发送；无关键字按轮次取模选下一条脚本
    const next = await sendMessage(fetchImpl, C_WORKSPACE, 'clue-verification', '继续补充说明')
    expect(next.res.status).toBe(201)
    const nextScript = currentScript('clue-verification', 1)
    await vi.advanceTimersByTimeAsync(INTERVAL * (nextScript.chunks.length + 2))
    const finalMessages = await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')
    expect(finalMessages.body.items).toHaveLength(4)
    expect(finalMessages.body.items[3]!.content).toBe(nextScript.chunks.join(''))
    expect(finalMessages.body.items[3]!.replyStatus).toBe('completed')
  }, 20_000)

  it('不同 Bot 可并行 streaming、各自后台推进；停止保留已输出部分并转 stopped；停止后可再发送', async () => {
    vi.useFakeTimers()
    const { fetch: fetchImpl } = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler2 })
    const verifyScript = currentScript('clue-verification', 0)
    const draftScript = currentScript('document-drafting', 0)

    const first = await sendMessage(
      fetchImpl,
      C_WORKSPACE,
      'clue-verification',
      `请说明${verifyScript.keywords[0]}`,
    )
    const second = await sendMessage(
      fetchImpl,
      C_WORKSPACE,
      'document-drafting',
      `请帮我${draftScript.keywords[0]}`,
    )
    expect(first.res.status).toBe(201)
    expect(second.res.status).toBe(201)
    expect(
      (await workspaceSummary(fetchImpl, C_WORKSPACE, 'clue-verification')).generationStatus,
    ).toBe('streaming')
    expect(
      (await workspaceSummary(fetchImpl, C_WORKSPACE, 'document-drafting')).generationStatus,
    ).toBe('streaming')

    await vi.advanceTimersByTimeAsync(INTERVAL)
    const verifyAfterOne = await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')
    const draftAfterOne = await readMessages(fetchImpl, C_WORKSPACE, 'document-drafting')
    expect(verifyAfterOne.body.items[1]!.content).toBe(verifyScript.chunks[0])
    expect(draftAfterOne.body.items[1]!.content).toBe(draftScript.chunks[0])
    expect(verifyAfterOne.body.items[1]!.replyStatus).toBe('streaming')
    expect(draftAfterOne.body.items[1]!.replyStatus).toBe('streaming')

    // 停止第一个对话：保留首个切片，转 stopped；第二个对话不受影响
    const stop = await request(
      fetchImpl,
      `/api/workbench/messages/${first.body.assistantMessage.id}/stop`,
      { method: 'POST' },
    )
    expect(stop.res.status).toBe(200)
    const stoppedMessage = ConversationMessageSchema.parse(stop.body)
    expect(stoppedMessage).toMatchObject({
      id: first.body.assistantMessage.id,
      content: verifyScript.chunks[0],
      replyStatus: 'stopped',
    })
    expect(stoppedMessage.completedAt).not.toBeNull()

    // 再推进：停止的消息不再变化，另一个 Bot 继续到完成
    await vi.advanceTimersByTimeAsync(INTERVAL * (draftScript.chunks.length + 2))
    const verifyFinal = await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')
    expect(verifyFinal.body.items[1]!.content).toBe(verifyScript.chunks[0])
    expect(verifyFinal.body.items[1]!.replyStatus).toBe('stopped')
    expect(
      (await workspaceSummary(fetchImpl, C_WORKSPACE, 'clue-verification')).generationStatus,
    ).toBe('stopped')
    const draftFinal = await readMessages(fetchImpl, C_WORKSPACE, 'document-drafting')
    expect(draftFinal.body.items[1]!.content).toBe(draftScript.chunks.join(''))
    expect(draftFinal.body.items[1]!.replyStatus).toBe('completed')
    expect(
      (await workspaceSummary(fetchImpl, C_WORKSPACE, 'document-drafting')).generationStatus,
    ).toBe('idle')

    // 停止非 streaming 消息 409
    const stopAgain = await request(
      fetchImpl,
      `/api/workbench/messages/${first.body.assistantMessage.id}/stop`,
      { method: 'POST' },
    )
    expect(stopAgain.res.status).toBe(409)

    // 停止后对话恢复可发送；旧 stopped 回复不再提供重试
    const next = await sendMessage(fetchImpl, C_WORKSPACE, 'clue-verification', '重新提问')
    expect(next.res.status).toBe(201)
    const retryOld = await request(
      fetchImpl,
      `/api/workbench/messages/${first.body.assistantMessage.id}/retry`,
      { method: 'POST' },
    )
    expect(retryOld.res.status).toBe(409)
  }, 20_000)
})

describe('确定性失败、触发停止与原位重试', () => {
  it('触发失败保留已输出部分并转 failed；原位重试不重复插入用户消息并完整重新生成', async () => {
    vi.useFakeTimers()
    const { fetch: fetchImpl } = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler2 })
    const script = currentScript('clue-verification', 0)
    const sent = await sendMessage(
      fetchImpl,
      C_WORKSPACE,
      'clue-verification',
      `请说明${script.keywords[0]}，${WORKBENCH_CONVERSATION_TRIGGERS.fail}`,
    )
    expect(sent.res.status).toBe(201)

    // 到达失败切片数后确定性失败，保留已输出部分
    await vi.advanceTimersByTimeAsync(INTERVAL * WORKBENCH_CONVERSATION_FAILURE_AFTER_CHUNKS)
    const failed = await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')
    expect(failed.body.items).toHaveLength(2)
    expect(failed.body.items[1]).toMatchObject({
      id: sent.body.assistantMessage.id,
      content: script.chunks.slice(0, WORKBENCH_CONVERSATION_FAILURE_AFTER_CHUNKS).join(''),
      replyStatus: 'failed',
    })
    expect(failed.body.items[1]!.completedAt).not.toBeNull()
    expect(
      (await workspaceSummary(fetchImpl, C_WORKSPACE, 'clue-verification')).generationStatus,
    ).toBe('failed')
    // 失败后不会继续推进
    await vi.advanceTimersByTimeAsync(INTERVAL * 10)
    const stillFailed = await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')
    expect(stillFailed.body.items[1]!.content).toBe(failed.body.items[1]!.content)
    expect(stillFailed.body.items[1]!.replyStatus).toBe('failed')

    // 原位重试：同一气泡、同一条用户消息，不新增气泡
    const retry = await request(
      fetchImpl,
      `/api/workbench/messages/${sent.body.assistantMessage.id}/retry`,
      { method: 'POST' },
    )
    expect(retry.res.status).toBe(200)
    const retried = ConversationMessageSchema.parse(retry.body)
    expect(retried).toMatchObject({
      id: sent.body.assistantMessage.id,
      content: '',
      replyStatus: 'streaming',
      completedAt: null,
    })
    expect(
      (await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')).body.items,
    ).toHaveLength(2)

    // 重试期间 streaming 不能再重试或发送
    const retryWhileStreaming = await request(
      fetchImpl,
      `/api/workbench/messages/${sent.body.assistantMessage.id}/retry`,
      { method: 'POST' },
    )
    expect(retryWhileStreaming.res.status).toBe(409)
    const sendWhileStreaming = await request(
      fetchImpl,
      messagesPath(C_WORKSPACE, 'clue-verification'),
      { method: 'POST', body: { content: '不应发送' } },
    )
    expect(sendWhileStreaming.res.status).toBe(409)

    await vi.advanceTimersByTimeAsync(INTERVAL * (script.chunks.length + 2))
    const completed = await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')
    expect(completed.body.items).toHaveLength(2)
    expect(completed.body.items[1]).toMatchObject({
      id: sent.body.assistantMessage.id,
      content: script.chunks.join(''),
      replyStatus: 'completed',
    })
    expect(completed.body.items[1]!.completedAt).not.toBeNull()

    // completed 回复不允许再重试
    const retryCompleted = await request(
      fetchImpl,
      `/api/workbench/messages/${sent.body.assistantMessage.id}/retry`,
      { method: 'POST' },
    )
    expect(retryCompleted.res.status).toBe(409)
  }, 20_000)

  it('触发停止词自动停止并保留部分内容，重试可完整生成；异常开关确定性失败一次', async () => {
    vi.useFakeTimers()
    const { fetch: fetchImpl } = makeHarness({
      actorId: WORKBENCH_ACTOR_IDS.handler2,
      conversationExceptionSwitches: [
        WORKBENCH_CONVERSATION_EXCEPTION_SWITCHES.FAIL_NEXT_REPLY,
      ],
    })
    const script = currentScript('regulation-search', 0)
    // 异常开关：下一条回复确定性失败一次，重试可完成
    const first = await sendMessage(
      fetchImpl,
      C_WORKSPACE,
      'regulation-search',
      `请说明${script.keywords[0]}`,
    )
    expect(first.res.status).toBe(201)
    await vi.advanceTimersByTimeAsync(INTERVAL)
    const failed = await readMessages(fetchImpl, C_WORKSPACE, 'regulation-search')
    expect(failed.body.items[1]).toMatchObject({
      content: script.chunks[0],
      replyStatus: 'failed',
    })
    const retry = await request(
      fetchImpl,
      `/api/workbench/messages/${first.body.assistantMessage.id}/retry`,
      { method: 'POST' },
    )
    expect(retry.res.status).toBe(200)
    await vi.advanceTimersByTimeAsync(INTERVAL * (script.chunks.length + 2))
    const recovered = await readMessages(fetchImpl, C_WORKSPACE, 'regulation-search')
    expect(recovered.body.items[1]).toMatchObject({
      content: script.chunks.join(''),
      replyStatus: 'completed',
    })

    // 触发词自动停止：输出首个切片后 stopped，重试完整生成
    const autoStop = await sendMessage(
      fetchImpl,
      C_WORKSPACE,
      'regulation-search',
      `请说明${script.keywords[0]}，${WORKBENCH_CONVERSATION_TRIGGERS.autoStop}`,
    )
    await vi.advanceTimersByTimeAsync(INTERVAL)
    const stopped = await readMessages(fetchImpl, C_WORKSPACE, 'regulation-search')
    expect(stopped.body.items[3]).toMatchObject({
      id: autoStop.body.assistantMessage.id,
      replyStatus: 'stopped',
      content: script.chunks[0],
    })
    const retryStopped = await request(
      fetchImpl,
      `/api/workbench/messages/${autoStop.body.assistantMessage.id}/retry`,
      { method: 'POST' },
    )
    expect(retryStopped.res.status).toBe(200)
    await vi.advanceTimersByTimeAsync(INTERVAL * (script.chunks.length + 2))
    const final = await readMessages(fetchImpl, C_WORKSPACE, 'regulation-search')
    expect(final.body.items).toHaveLength(4)
    expect(final.body.items[3]).toMatchObject({
      id: autoStop.body.assistantMessage.id,
      replyStatus: 'completed',
      content: script.chunks.join(''),
    })
  }, 20_000)
})

describe('刷新中断与后台停止', () => {
  it('新运行时首次请求把遗留 streaming 转为 stopped 并保留内容；可原位重试且旧定时器不覆盖', async () => {
    vi.useFakeTimers()
    const local = new MemoryStorage()
    const firstHarness = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler2, local })
    const script = currentScript('clue-verification', 0)
    const sent = await sendMessage(
      firstHarness.fetch,
      C_WORKSPACE,
      'clue-verification',
      `请说明${script.keywords[0]}`,
    )
    await vi.advanceTimersByTimeAsync(INTERVAL)
    const beforeReload = await readMessages(firstHarness.fetch, C_WORKSPACE, 'clue-verification')
    expect(beforeReload.body.items[1]).toMatchObject({
      content: script.chunks[0],
      replyStatus: 'streaming',
    })

    // 模拟刷新：新建 demo fetch 引擎，共享本地存储
    const reloaded = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler2, local })
    const afterReload = await readMessages(reloaded.fetch, C_WORKSPACE, 'clue-verification')
    expect(afterReload.body.items[1]).toMatchObject({
      id: sent.body.assistantMessage.id,
      content: script.chunks[0],
      replyStatus: 'stopped',
    })
    expect(afterReload.body.items[1]!.completedAt).not.toBeNull()
    expect(
      (await workspaceSummary(reloaded.fetch, C_WORKSPACE, 'clue-verification')).generationStatus,
    ).toBe('stopped')

    // 刷新中断后的最新未完成回复可原位重试；旧运行时不再推进/覆盖
    const retry = await request(
      reloaded.fetch,
      `/api/workbench/messages/${sent.body.assistantMessage.id}/retry`,
      { method: 'POST' },
    )
    expect(retry.res.status).toBe(200)
    await vi.advanceTimersByTimeAsync(INTERVAL * (script.chunks.length + 2))
    const completed = await readMessages(reloaded.fetch, C_WORKSPACE, 'clue-verification')
    expect(completed.body.items[1]).toMatchObject({
      id: sent.body.assistantMessage.id,
      replyStatus: 'completed',
      content: script.chunks.join(''),
    })

    // 同一新运行时内后续发送正常流式，不会被误判为刷新遗留
    const next = await sendMessage(
      reloaded.fetch,
      C_WORKSPACE,
      'clue-verification',
      `请再次说明${script.keywords[0]}`,
    )
    await vi.advanceTimersByTimeAsync(INTERVAL)
    const mid = await readMessages(reloaded.fetch, C_WORKSPACE, 'clue-verification')
    expect(mid.body.items[3]).toMatchObject({
      id: next.body.assistantMessage.id,
      content: script.chunks[0],
      replyStatus: 'streaming',
    })
  }, 20_000)

  it('忘记访问令牌（backToLogin/登出）停止后台推进并保留已输出部分', async () => {
    vi.useFakeTimers()
    const { fetch: fetchImpl, local } = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler2 })
    const script = currentScript('clue-verification', 0)
    const sent = await sendMessage(
      fetchImpl,
      C_WORKSPACE,
      'clue-verification',
      `请说明${script.keywords[0]}`,
    )
    await vi.advanceTimersByTimeAsync(INTERVAL)
    expect(
      (await readMessages(fetchImpl, C_WORKSPACE, 'clue-verification')).body.items[1]!.content,
    ).toBe(script.chunks[0])

    forgetAccessToken()
    const stoppedAtLogout = readWorkspaceData(C_WORKSPACE, { storage: local }).data!.messages.find(
      (item) => item.id === sent.body.assistantMessage.id,
    )!
    expect(stoppedAtLogout.replyStatus).toBe('stopped')
    expect(stoppedAtLogout.content).toBe(script.chunks[0])

    await vi.advanceTimersByTimeAsync(INTERVAL * 20)
    const after = readWorkspaceData(C_WORKSPACE, { storage: local }).data!.messages.find(
      (item) => item.id === sent.body.assistantMessage.id,
    )!
    expect(after.content).toBe(script.chunks[0])
    expect(after.replyStatus).toBe('stopped')
  }, 20_000)
})

describe('对话读写权限与参数校验', () => {
  it('非承办主管只读：可读不可发送/停止/重试；已结案工作区只读；参数校验 400', async () => {
    vi.useFakeTimers()
    const supervisor = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.supervisor })
    const forbiddenSend = await request(
      supervisor.fetch,
      messagesPath(C_WORKSPACE, 'clue-verification'),
      { method: 'POST', body: { content: '主管不能代替承办人发' } },
    )
    expect(forbiddenSend.res.status).toBe(403)
    expect(WorkbenchErrorSchema.parse(forbiddenSend.body).code).toBe(
      WORKBENCH_ERROR_CODES.FORBIDDEN,
    )

    // 已结案工作区 F2：承办人也不可写
    const owner = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler1 })
    const closedSend = await request(owner.fetch, messagesPath(F2_WORKSPACE, 'clue-verification'), {
      method: 'POST',
      body: { content: '已结案不可发送' },
    })
    expect(closedSend.res.status).toBe(409)
    expect(WorkbenchErrorSchema.parse(closedSend.body).code).toBe(
      WORKBENCH_ERROR_CODES.STATE_CONFLICT,
    )

    // 参数校验：空白 content、未知字段、非法 JSON
    const empty = await request(owner.fetch, messagesPath(D_WORKSPACE, 'clue-verification'), {
      method: 'POST',
      body: { content: '   ' },
    })
    expect(empty.res.status).toBe(400)
    expect(ValidationErrorSchema.parse(empty.body).statusCode).toBe(400)
    const extra = await request(owner.fetch, messagesPath(D_WORKSPACE, 'clue-verification'), {
      method: 'POST',
      body: { content: '问题', actorId: WORKBENCH_ACTOR_IDS.supervisor },
    })
    expect(extra.res.status).toBe(400)

    // 只读监督者/已结案者不能停止或重试
    const stopForbidden = await request(
      supervisor.fetch,
      `/api/workbench/messages/${WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant}/stop`,
      { method: 'POST' },
    )
    expect(stopForbidden.res.status).toBe(403)
    const retryForbidden = await request(
      supervisor.fetch,
      `/api/workbench/messages/${WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant}/retry`,
      { method: 'POST' },
    )
    expect(retryForbidden.res.status).toBe(403)
    const unknownMessage = await request(
      owner.fetch,
      '/api/workbench/messages/00000000-0000-4000-8000-0000000000ff/stop',
      { method: 'POST' },
    )
    expect(unknownMessage.res.status).toBe(404)

    // 重试仅针对最新未完成回复：D 中较早的 stopped 回复因之后有新用户消息不可重试
    const retryOlder = await request(
      owner.fetch,
      `/api/workbench/messages/${WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.stoppedAssistant}/retry`,
      { method: 'POST' },
    )
    expect(retryOlder.res.status).toBe(409)
  }, 20_000)
})
