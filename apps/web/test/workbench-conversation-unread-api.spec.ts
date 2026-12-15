// 无头运行时未读落盘（#205 / SPEC §8.5）：Bot 回复完成或失败落盘时，
// 当前用户未停留在该对话底部才计 1 条未读；发送/停止不计；正在查看底部不计。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WORKBENCH_CONVERSATION_SCRIPTS,
  WORKBENCH_CONVERSATION_TRIGGERS,
  WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS,
  SendConversationMessageResponseSchema,
  type BotId,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import {
  clearConversationReadingState,
  readUnreadEntry,
  setConversationReadingState,
} from '../src/workbench/conversation-unread.js'
import {
  WORKBENCH_ACTOR_IDS,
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

const TOKEN = 'unread-api-token'
const INTERVAL = WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS
const C_WORKSPACE = WORKBENCH_WORKSPACE_IDS.c
const BOT: BotId = 'clue-verification'
const USER = WORKBENCH_ACTOR_IDS.handler2

afterEach(() => {
  clearConversationReadingState(USER, C_WORKSPACE, BOT)
  forgetAccessToken()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function makeHarness() {
  rememberAccessToken(TOKEN)
  const local = new MemoryStorage()
  const session = new MemoryStorage()
  session.setItem(DEMO_ACTOR_KEY, USER)
  const realFetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(new Request(input).url).pathname
    if (path === '/auth/me') {
      return new Response(JSON.stringify({ message: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })
  })
  const fetchImpl = createWorkbenchDemoFetch({
    realFetch: realFetch as unknown as typeof fetch,
    localStorage: local,
    sessionStorage: session,
    now: () => '2026-12-01T00:00:00.000Z',
  })
  async function send(content: string) {
    const res = await fetchImpl(
      `http://localhost/api/workbench/workspaces/${C_WORKSPACE}/bots/${BOT}/messages`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify({ content }),
      },
    )
    expect(res.status).toBe(201)
    return SendConversationMessageResponseSchema.parse(await res.json())
  }
  return { fetchImpl, local, send }
}

describe('Bot 回复完成/失败落盘未读', () => {
  it('未停留（未挂载阅读态）完成计 1 条；用户发送本身不计；正在底部查看不计', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { local, send } = makeHarness()
    const script = WORKBENCH_CONVERSATION_SCRIPTS[BOT][0]!
    await send(`请说明${script.keywords[0]}`)
    // 用户消息发送后不立即计未读
    expect(readUnreadEntry(USER, C_WORKSPACE, BOT, local)).toBeNull()

    await vi.advanceTimersByTimeAsync(INTERVAL * (script.chunks.length + 2))
    const entry = readUnreadEntry(USER, C_WORKSPACE, BOT, local)
    expect(entry).toMatchObject({ count: 1 })
    expect(entry?.firstUnreadMessageId).toBeTruthy()

    // 正在查看且处于底部：完成不计
    setConversationReadingState(USER, C_WORKSPACE, BOT, true)
    const script2 = WORKBENCH_CONVERSATION_SCRIPTS[BOT][1]!
    await send(`请说明${script2.keywords[0]}`)
    await vi.advanceTimersByTimeAsync(INTERVAL * (script2.chunks.length + 2))
    expect(readUnreadEntry(USER, C_WORKSPACE, BOT, local)).toMatchObject({ count: 1 })

    // 正在查看但视口在上方（不在底部）：完成仍计 1 条
    setConversationReadingState(USER, C_WORKSPACE, BOT, false)
    const script3 = WORKBENCH_CONVERSATION_SCRIPTS[BOT][0]!
    await send(`请说明${script3.keywords[0]}`)
    await vi.advanceTimersByTimeAsync(INTERVAL * (script3.chunks.length + 2))
    expect(readUnreadEntry(USER, C_WORKSPACE, BOT, local)).toMatchObject({ count: 2 })
  }, 20_000)

  it('确定性失败落盘计 1 条未读；触发停止不计未读', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { local, send } = makeHarness()
    const script = WORKBENCH_CONVERSATION_SCRIPTS[BOT][0]!
    await send(`请说明${script.keywords[0]} ${WORKBENCH_CONVERSATION_TRIGGERS.fail}`)
    await vi.advanceTimersByTimeAsync(INTERVAL * 2)
    const afterFail = readUnreadEntry(USER, C_WORKSPACE, BOT, local)
    expect(afterFail).toMatchObject({ count: 1 })

    await send(`请说明${script.keywords[0]} ${WORKBENCH_CONVERSATION_TRIGGERS.autoStop}`)
    await vi.advanceTimersByTimeAsync(INTERVAL * 2)
    expect(readUnreadEntry(USER, C_WORKSPACE, BOT, local)).toMatchObject({ count: 1 })
  }, 20_000)
})
