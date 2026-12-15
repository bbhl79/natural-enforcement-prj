// 用户个人界面偏好（#203 / SPEC §5、§8）：
// 键 `ne:workbench-demo:v1:user:<userId>:prefs`，版本信封；按 userId 隔离。
// 目前记录每工作区最后选中的 Bot 与成果面板状态（#206 使用），读取/写入失败均静默降级。
import { z } from 'zod'
import {
  BOT_IDS,
  DeliverablePanelStateSchema,
  type BotId,
  type DeliverablePanelState,
} from '@ne/contracts'
import {
  readDemoEnvelope,
  userPrefsStorageKey,
  writeDemoEnvelope,
} from './storage.js'

export interface UserPrefsData {
  lastBotByWorkspace: Record<string, BotId>
  deliverablePanelByWorkspace: Record<string, DeliverablePanelState>
}

const StoredUserPrefsSchema = z
  .object({
    lastBotByWorkspace: z.record(z.string(), z.string()),
    deliverablePanelByWorkspace: z.record(z.string(), z.unknown()),
  })
  .strict()

export function emptyUserPrefs(): UserPrefsData {
  return { lastBotByWorkspace: {}, deliverablePanelByWorkspace: {} }
}

function isBotId(value: string): value is BotId {
  return (BOT_IDS as readonly string[]).includes(value)
}

export function readUserPrefs(userId: string, storage?: Storage): UserPrefsData {
  try {
    const options = storage ? { storage } : {}
    const read = readDemoEnvelope(userPrefsStorageKey(userId), StoredUserPrefsSchema, options)
    if (read.status !== 'ok') return emptyUserPrefs()
    const lastBotByWorkspace: Record<string, BotId> = {}
    for (const [workspaceId, botId] of Object.entries(read.envelope.data.lastBotByWorkspace)) {
      if (isBotId(botId)) lastBotByWorkspace[workspaceId] = botId
    }
    const deliverablePanelByWorkspace: Record<string, DeliverablePanelState> = {}
    for (const [workspaceId, raw] of Object.entries(
      read.envelope.data.deliverablePanelByWorkspace,
    )) {
      const parsed = DeliverablePanelStateSchema.safeParse(raw)
      if (parsed.success) deliverablePanelByWorkspace[workspaceId] = parsed.data
    }
    return { lastBotByWorkspace, deliverablePanelByWorkspace }
  } catch {
    return emptyUserPrefs()
  }
}

export function writeUserPrefs(userId: string, data: UserPrefsData, storage?: Storage): void {
  try {
    const options = storage ? { storage } : {}
    writeDemoEnvelope(userPrefsStorageKey(userId), data, options)
  } catch {
    // 界面偏好是便利缓存，存储不可用或配额不足时静默降级，不影响页面。
  }
}

export function readLastSelectedBot(
  userId: string,
  workspaceId: string,
  storage?: Storage,
): BotId | null {
  return readUserPrefs(userId, storage).lastBotByWorkspace[workspaceId] ?? null
}

export function writeLastSelectedBot(
  userId: string,
  workspaceId: string,
  botId: BotId,
  storage?: Storage,
): void {
  if (!isBotId(botId)) return
  const current = readUserPrefs(userId, storage)
  writeUserPrefs(
    userId,
    {
      ...current,
      lastBotByWorkspace: { ...current.lastBotByWorkspace, [workspaceId]: botId },
    },
    storage,
  )
}

export function readDeliverablePanelState(
  userId: string,
  workspaceId: string,
  storage?: Storage,
): DeliverablePanelState | null {
  return readUserPrefs(userId, storage).deliverablePanelByWorkspace[workspaceId] ?? null
}

export function writeDeliverablePanelState(
  userId: string,
  workspaceId: string,
  state: DeliverablePanelState,
  storage?: Storage,
): void {
  const current = readUserPrefs(userId, storage)
  writeUserPrefs(
    userId,
    {
      ...current,
      deliverablePanelByWorkspace: {
        ...current.deliverablePanelByWorkspace,
        [workspaceId]: state,
      },
    },
    storage,
  )
}
