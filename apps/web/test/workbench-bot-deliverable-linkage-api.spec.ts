// Bot 联动成果与「成果已就绪」卡片演示端点（#209 / WB-BOT-10、WB-DELIV-07）：
// Bot 脚本确定性生成/更新 Markdown 与核查要点表，保存人显示 Bot、版本说明标 Bot 生成/更新；
// 只写入已保存正文、不改变主状态、不自动转案；50 版上限阻止追加。
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ConversationMessageCardSchema,
  DeliverableDetailSchema,
  DeliverableSummaryListSchema,
  SendConversationMessageResponseSchema,
  WORKBENCH_BOT_DELIVERABLE_NOTES,
  WORKBENCH_CONVERSATION_SCRIPTS,
  WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS,
  WorkspaceDetailSchema,
  type BotId,
  type ConversationMessage,
} from '@ne/contracts'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import { readWorkspaceData, writeWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_SEED_BOTS,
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

const TOKEN = 'bot-linkage-api-token'
const FIXED_NOW = '2026-12-01T00:00:00.000Z'
const INTERVAL = WORKBENCH_CONVERSATION_WRITE_INTERVAL_MS
const C_WORKSPACE = WORKBENCH_WORKSPACE_IDS.c

afterEach(() => {
  forgetAccessToken()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function makeHarness(options: { actorId?: string } = {}) {
  rememberAccessToken(TOKEN)
  const local = new MemoryStorage()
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

function messagesPath(workspaceId: string, botId: BotId): string {
  return `/api/workbench/workspaces/${workspaceId}/bots/${botId}/messages`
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
  expect(result.res.status).toBe(201)
  return SendConversationMessageResponseSchema.parse(result.body)
}

async function readMessages(fetchImpl: typeof fetch, workspaceId: string, botId: BotId) {
  const result = await request(fetchImpl, messagesPath(workspaceId, botId))
  expect(result.res.status).toBe(200)
  return result.body as { items: ConversationMessage[] }
}

async function completeNextReply(
  fetchImpl: typeof fetch,
  workspaceId: string,
  botId: BotId,
  content: string,
  scriptIndex = 0,
) {
  vi.useFakeTimers()
  const sent = await sendMessage(fetchImpl, workspaceId, botId, content)
  const script = WORKBENCH_CONVERSATION_SCRIPTS[botId][scriptIndex]!
  await vi.advanceTimersByTimeAsync(INTERVAL * (script.chunks.length + 2))
  const page = await readMessages(fetchImpl, workspaceId, botId)
  const assistant = page.items.find((item) => item.id === sent.assistantMessage.id)!
  vi.useRealTimers()
  return { sent, assistant, script }
}

async function listDeliverables(fetchImpl: typeof fetch, workspaceId: string) {
  const result = await request(fetchImpl, `/api/workbench/workspaces/${workspaceId}/deliverables`)
  expect(result.res.status).toBe(200)
  return DeliverableSummaryListSchema.parse(result.body)
}

async function getDeliverable(fetchImpl: typeof fetch, deliverableId: string) {
  const result = await request(fetchImpl, `/api/workbench/deliverables/${deliverableId}`)
  expect(result.res.status).toBe(200)
  return DeliverableDetailSchema.parse(result.body)
}

async function getVersions(fetchImpl: typeof fetch, deliverableId: string) {
  const result = await request(fetchImpl, `/api/workbench/deliverables/${deliverableId}/versions`)
  expect(result.res.status).toBe(200)
  return result.body as Array<{
    id: string
    versionNumber: number
    note: string | null
    content: unknown
    savedBy: { id: string; displayName: string; kind: string }
  }>
}

describe('Bot 联动成果生成与更新（WB-BOT-10、WB-DELIV-07）', () => {
  it('线索核查 Bot 生成核查要点表 v1（保存人 Bot、说明 Bot 生成）并在消息附带成果已就绪卡片；不改变主状态不转案', async () => {
    const { fetch: fetchImpl, local } = makeHarness({
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    const script = WORKBENCH_CONVERSATION_SCRIPTS['clue-verification'][0]!
    const linkage = script.deliverable!
    expect(linkage.kind).toBe('table')
    const prompt = `请说明${script.keywords[0]}`
    const { assistant } = await completeNextReply(
      fetchImpl,
      C_WORKSPACE,
      'clue-verification',
      prompt,
    )
    expect(assistant.replyStatus).toBe('completed')
    const card = ConversationMessageCardSchema.parse(assistant.card)
    expect(card).toMatchObject({
      type: 'deliverable_ready',
      deliverableTitle: linkage.title,
      versionNumber: 1,
    })

    const summaries = await listDeliverables(fetchImpl, C_WORKSPACE)
    const created = summaries.find((item) => item.title === linkage.title)
    expect(created).toMatchObject({
      id: card.deliverableId,
      kind: 'table',
      origin: 'bot',
      latestVersionId: card.versionId,
      latestVersionNumber: 1,
      corrupted: false,
    })

    const detail = await getDeliverable(fetchImpl, card.deliverableId)
    expect(detail.latestVersion).toMatchObject({
      id: card.versionId,
      versionNumber: 1,
      note: WORKBENCH_BOT_DELIVERABLE_NOTES.generate,
      content: linkage.generateContent,
      savedBy: {
        id: 'clue-verification',
        displayName: WORKBENCH_SEED_BOTS[0]!.name,
        kind: 'bot',
      },
    })

    // 主状态保持核查中，未自动转案，不新增案件/工作区
    const workspaceResult = await request(fetchImpl, `/api/workbench/workspaces/${C_WORKSPACE}`)
    const workspaceDetail = WorkspaceDetailSchema.parse(workspaceResult.body)
    expect(workspaceDetail.record).toMatchObject({
      recordType: 'clue',
      status: 'verifying',
    })
    const stored = readWorkspaceData(C_WORKSPACE, { storage: local }).data!
    expect(stored.workspace.caseId).toBeNull()
  }, 20_000)

  it('再次命中同一脚本更新已有成果为 v2（说明 Bot 更新），内容仍为已保存正文并返回新卡片', async () => {
    const { fetch: fetchImpl } = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler2 })
    const script = WORKBENCH_CONVERSATION_SCRIPTS['clue-verification'][0]!
    const linkage = script.deliverable!
    const prompt = `请说明${script.keywords[0]}`
    const first = await completeNextReply(fetchImpl, C_WORKSPACE, 'clue-verification', prompt)
    const second = await completeNextReply(fetchImpl, C_WORKSPACE, 'clue-verification', prompt)
    const firstCard = ConversationMessageCardSchema.parse(first.assistant.card)
    const secondCard = ConversationMessageCardSchema.parse(second.assistant.card)
    expect(secondCard.deliverableId).toBe(firstCard.deliverableId)
    expect(secondCard.versionNumber).toBe(2)
    expect(secondCard.versionId).not.toBe(firstCard.versionId)

    const detail = await getDeliverable(fetchImpl, secondCard.deliverableId)
    expect(detail.latestVersionNumber).toBe(2)
    expect(detail.latestVersion).toMatchObject({
      id: secondCard.versionId,
      versionNumber: 2,
      note: WORKBENCH_BOT_DELIVERABLE_NOTES.update,
      content: linkage.updateContent,
      savedBy: {
        id: 'clue-verification',
        displayName: WORKBENCH_SEED_BOTS[0]!.name,
        kind: 'bot',
      },
    })
    const versions = await getVersions(fetchImpl, secondCard.deliverableId)
    expect(versions.filter((item) => item.versionNumber === 1)).toHaveLength(1)
    expect(versions.filter((item) => item.versionNumber === 2)).toHaveLength(1)
    const summaries = await listDeliverables(fetchImpl, C_WORKSPACE)
    expect(summaries.filter((item) => item.title === linkage.title)).toHaveLength(1)
  }, 20_000)

  it('文书起草 Bot 生成并更新 Markdown 立案呈批表草稿（Bot 生成 → Bot 更新）', async () => {
    const { fetch: fetchImpl } = makeHarness({ actorId: WORKBENCH_ACTOR_IDS.handler2 })
    const script = WORKBENCH_CONVERSATION_SCRIPTS['document-drafting'][1]!
    const linkage = script.deliverable!
    expect(linkage.kind).toBe('markdown')
    // 两个脚本关键字命中第二条脚本：先按关键字命中；第二轮同关键字仍命中同一脚本
    const keyword = script.keywords[0]!
    const first = await completeNextReply(
      fetchImpl,
      C_WORKSPACE,
      'document-drafting',
      `请补充${keyword}`,
      1,
    )
    const firstCard = ConversationMessageCardSchema.parse(first.assistant.card)
    expect(firstCard).toMatchObject({
      type: 'deliverable_ready',
      deliverableTitle: linkage.title,
      versionNumber: 1,
    })
    let detail = await getDeliverable(fetchImpl, firstCard.deliverableId)
    expect(detail.kind).toBe('markdown')
    expect(detail.latestVersion).toMatchObject({
      note: WORKBENCH_BOT_DELIVERABLE_NOTES.generate,
      content: linkage.generateContent,
      savedBy: {
        id: 'document-drafting',
        displayName: WORKBENCH_SEED_BOTS[1]!.name,
        kind: 'bot',
      },
    })

    const second = await completeNextReply(
      fetchImpl,
      C_WORKSPACE,
      'document-drafting',
      `请补充${keyword}`,
      1,
    )
    const secondCard = ConversationMessageCardSchema.parse(second.assistant.card)
    expect(secondCard).toMatchObject({
      deliverableId: firstCard.deliverableId,
      versionNumber: 2,
    })
    detail = await getDeliverable(fetchImpl, firstCard.deliverableId)
    expect(detail.latestVersionNumber).toBe(2)
    expect(detail.latestVersion).toMatchObject({
      note: WORKBENCH_BOT_DELIVERABLE_NOTES.update,
      content: linkage.updateContent,
    })
  }, 20_000)

  it('达到 50 版上限时阻止 Bot 追加版本并提示「请先导出或删除旧版本」，不静默覆盖旧版本', async () => {
    const { fetch: fetchImpl, local } = makeHarness({
      actorId: WORKBENCH_ACTOR_IDS.handler2,
    })
    const script = WORKBENCH_CONVERSATION_SCRIPTS['clue-verification'][0]!
    const prompt = `请说明${script.keywords[0]}`
    const first = await completeNextReply(fetchImpl, C_WORKSPACE, 'clue-verification', prompt)
    const card = ConversationMessageCardSchema.parse(first.assistant.card)
    // 直接向存储补齐到 50 个版本，模拟已满上限
    const stored = readWorkspaceData(C_WORKSPACE, { storage: local }).data!
    const baseVersion = stored.versions.find((item) => item.id === card.versionId)!
    const extraVersions = Array.from({ length: 49 }, (_, index) => ({
      ...baseVersion,
      id: `f6000000-0000-4000-8000-${String(index + 2).padStart(12, '0')}`,
      versionNumber: index + 2,
      note: '手工历史版本',
      createdAt: new Date(Date.parse(baseVersion.createdAt) + (index + 1) * 1000).toISOString(),
    }))
    const allVersions = [baseVersion, ...extraVersions]
    const latest = allVersions[allVersions.length - 1]!
    const target = stored.deliverables.find((item) => item.id === card.deliverableId)!
    writeWorkspaceData(
      C_WORKSPACE,
      {
        ...stored,
        deliverables: stored.deliverables.map((item) =>
          item.id === target.id
            ? {
                ...item,
                latestVersionId: latest.id,
                latestVersionNumber: 50,
                revision: item.revision + 49,
                updatedAt: latest.createdAt,
              }
            : item,
        ),
        versions: [
          ...stored.versions.filter((item) => item.deliverableId !== target.id),
          ...allVersions,
        ],
      },
      { storage: local },
    )
    const beforeDetail = await getDeliverable(fetchImpl, target.id)

    const second = await completeNextReply(fetchImpl, C_WORKSPACE, 'clue-verification', prompt)
    expect(second.assistant.replyStatus).toBe('completed')
    expect(second.assistant.card).toBeNull()
    expect(second.assistant.content).toContain('请先导出或删除旧版本')
    const afterVersions = await getVersions(fetchImpl, target.id)
    expect(afterVersions).toHaveLength(50)
    const afterDetail = await getDeliverable(fetchImpl, target.id)
    expect(afterDetail.latestVersionNumber).toBe(50)
    expect(afterDetail.latestVersion?.id).toBe(beforeDetail.latestVersion?.id)
    expect(afterDetail.latestVersion?.content).toEqual(beforeDetail.latestVersion?.content)
    expect(afterDetail.revision).toBe(beforeDetail.revision)
  }, 20_000)
})
