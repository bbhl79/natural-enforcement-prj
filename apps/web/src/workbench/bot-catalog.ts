// Bot 固定目录纯辅助（#203 / SPEC §8）：
// 3 个 Bot 按 sortOrder 固定顺序；默认 Bot = 用户+工作区上次选中（若合法）否则目录第一个。
import type { BotDefinition, BotId } from '@ne/contracts'
import { WORKBENCH_SEED_BOTS } from './seeds.js'
import { readLastSelectedBot } from './user-prefs.js'

export const WORKBENCH_BOT_CATALOG: readonly BotDefinition[] = [...WORKBENCH_SEED_BOTS].sort(
  (a, b) => a.sortOrder - b.sortOrder,
)

export const DEFAULT_WORKBENCH_BOT_ID: BotId = WORKBENCH_BOT_CATALOG[0]!.id

export function isWorkbenchBotId(value: string | null | undefined): value is BotId {
  if (value === null || value === undefined) return false
  return WORKBENCH_BOT_CATALOG.some((bot) => bot.id === value)
}

export function findWorkbenchBot(botId: BotId): BotDefinition | undefined {
  return WORKBENCH_BOT_CATALOG.find((bot) => bot.id === botId)
}

export function resolveDefaultWorkbenchBotId(
  userId: string,
  workspaceId: string,
  storage?: Storage,
): BotId {
  const remembered = readLastSelectedBot(userId, workspaceId, storage)
  if (remembered !== null && isWorkbenchBotId(remembered)) return remembered
  return DEFAULT_WORKBENCH_BOT_ID
}
