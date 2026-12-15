// Bot 联动成果领域辅助（#209 / SPEC §9.1、§9.5）：
// - 只写入已保存正文并追加版本（保存人显示对应 Bot 名称、kind='bot'，版本说明「Bot 生成 / Bot 更新」）；
// - 绝不读写或覆盖用户未保存草稿（草稿存于按用户隔离的 drafts 键，由 UI 处理共存）；
// - 受每成果 50 版上限约束：达上限阻止追加并返回统一提示「请先导出或删除旧版本」；
// - 不改变主状态、不自动转案、不等于立案；
// - 确定性脚本常量来自 @ne/contracts，供测试与后续 #213 统一断言。
import {
  ConversationMessageCardSchema,
  DELIVERABLE_VERSION_LIMIT_MESSAGE,
  DeliverableSchema,
  DeliverableVersionSchema,
  WORKBENCH_BOT_DELIVERABLE_NOTES,
  type BotDeliverableTemplate,
  type BotId,
  type ConversationMessageCard,
  type Deliverable,
  type DeliverableSummary,
  type DeliverableVersion,
} from '@ne/contracts'
import { findWorkbenchBot } from './bot-catalog.js'
import {
  deliverableVersionLimitIssue,
  nextDeliverableVersionNumber,
} from './deliverable-store.js'
import type { WorkspaceData } from './workspace-store.js'

export type BotDeliverableLinkageAction = 'generate' | 'update'

export interface BotDeliverableLinkageEvent {
  readonly workspaceId: string
  readonly botId: BotId
  readonly deliverableId: string | null
  readonly deliverableTitle: string
  readonly action: BotDeliverableLinkageAction | null
  readonly versionId: string | null
  readonly versionNumber: number | null
  readonly limitReached: boolean
  readonly message: string
  readonly summary: DeliverableSummary | null
}

export interface ApplyBotDeliverableLinkageInput {
  readonly workspaceId: string
  readonly botId: BotId
  readonly linkage: BotDeliverableTemplate
  readonly now: string
  readonly generateId: () => string
}

export interface ApplyBotDeliverableLinkageResult {
  readonly data: WorkspaceData
  readonly card: ConversationMessageCard | null
  readonly event: BotDeliverableLinkageEvent
}

/** 无草稿时提示「Bot 已生成/更新《xxx》至 vN」。 */
export function formatBotDeliverableLinkedNotice(
  action: BotDeliverableLinkageAction,
  title: string,
  versionNumber: number,
): string {
  return action === 'generate'
    ? `Bot 已生成《${title}》至 v${versionNumber}`
    : `Bot 已更新《${title}》至 v${versionNumber}`
}

/** 草稿共存提示「Bot 已更新至 vN，你正在编辑基于 vM 的未保存草稿」。 */
export function formatBotDraftCoexistenceNotice(
  latestVersionNumber: number,
  baseVersionNumber: number,
): string {
  return `Bot 已更新至 v${latestVersionNumber}，你正在编辑基于 v${baseVersionNumber} 的未保存草稿`
}

function summaryOf(deliverable: Deliverable): DeliverableSummary {
  return {
    id: deliverable.id,
    workspaceId: deliverable.workspaceId,
    title: deliverable.title,
    kind: deliverable.kind,
    origin: deliverable.origin,
    latestVersionId: deliverable.latestVersionId,
    latestVersionNumber: deliverable.latestVersionNumber,
    createdAt: deliverable.createdAt,
    updatedAt: deliverable.updatedAt,
    revision: deliverable.revision,
    corrupted: false,
  }
}

function botSavedBy(botId: BotId): { id: string; displayName: string; kind: 'bot' } {
  const bot = findWorkbenchBot(botId)
  return {
    id: botId,
    displayName: bot?.name ?? botId,
    kind: 'bot',
  }
}

/**
 * 应用一次确定性 Bot 成果联动：成果不存在则生成，存在则更新；
 * 返回新工作区数据、可附带在助手消息上的「成果已就绪」卡片与供 UI 提示的事件。
 */
export function applyBotDeliverableLinkage(
  data: WorkspaceData,
  input: ApplyBotDeliverableLinkageInput,
): ApplyBotDeliverableLinkageResult {
  const { workspaceId, botId, linkage, now } = input
  const existing = data.deliverables.find(
    (item) => item.title === linkage.title && item.kind === linkage.kind,
  )

  if (existing !== undefined) {
    const limitMessage = deliverableVersionLimitIssue(existing.id, data.versions)
    if (limitMessage !== null) {
      return {
        data,
        card: null,
        event: {
          workspaceId,
          botId,
          deliverableId: existing.id,
          deliverableTitle: existing.title,
          action: null,
          versionId: null,
          versionNumber: null,
          limitReached: true,
          message: DELIVERABLE_VERSION_LIMIT_MESSAGE,
          summary: null,
        },
      }
    }
    const versionNumber = nextDeliverableVersionNumber(existing, data.versions)
    const version: DeliverableVersion = DeliverableVersionSchema.parse({
      id: input.generateId(),
      deliverableId: existing.id,
      workspaceId,
      versionNumber,
      note: WORKBENCH_BOT_DELIVERABLE_NOTES.update,
      content: linkage.updateContent,
      savedBy: botSavedBy(botId),
      createdAt: now,
    })
    const updated: Deliverable = DeliverableSchema.parse({
      ...existing,
      latestVersionId: version.id,
      latestVersionNumber: versionNumber,
      revision: existing.revision + 1,
      updatedAt: now,
    })
    const nextData: WorkspaceData = {
      ...data,
      deliverables: data.deliverables.map((item) => (item.id === updated.id ? updated : item)),
      versions: [...data.versions, version],
    }
    const card: ConversationMessageCard = ConversationMessageCardSchema.parse({
      type: 'deliverable_ready',
      deliverableId: updated.id,
      deliverableTitle: updated.title,
      versionId: version.id,
      versionNumber,
    })
    return {
      data: nextData,
      card,
      event: {
        workspaceId,
        botId,
        deliverableId: updated.id,
        deliverableTitle: updated.title,
        action: 'update',
        versionId: version.id,
        versionNumber,
        limitReached: false,
        message: formatBotDeliverableLinkedNotice('update', updated.title, versionNumber),
        summary: summaryOf(updated),
      },
    }
  }

  const deliverableId = input.generateId()
  const version: DeliverableVersion = DeliverableVersionSchema.parse({
    id: input.generateId(),
    deliverableId,
    workspaceId,
    versionNumber: 1,
    note: WORKBENCH_BOT_DELIVERABLE_NOTES.generate,
    content: linkage.generateContent,
    savedBy: botSavedBy(botId),
    createdAt: now,
  })
  const created: Deliverable = DeliverableSchema.parse({
    id: deliverableId,
    workspaceId,
    title: linkage.title,
    kind: linkage.kind,
    origin: 'bot',
    latestVersionId: version.id,
    latestVersionNumber: 1,
    createdAt: now,
    updatedAt: now,
    revision: 1,
  })
  const nextData: WorkspaceData = {
    ...data,
    deliverables: [...data.deliverables, created],
    versions: [...data.versions, version],
  }
  const card: ConversationMessageCard = ConversationMessageCardSchema.parse({
    type: 'deliverable_ready',
    deliverableId,
    deliverableTitle: created.title,
    versionId: version.id,
    versionNumber: 1,
  })
  return {
    data: nextData,
    card,
    event: {
      workspaceId,
      botId,
      deliverableId,
      deliverableTitle: created.title,
      action: 'generate',
      versionId: version.id,
      versionNumber: 1,
      limitReached: false,
      message: formatBotDeliverableLinkedNotice('generate', created.title, 1),
      summary: summaryOf(created),
    },
  }
}

/** 上限阻止时追加到助手消息正文末尾的可见提示（确定性常量）。 */
export function botDeliverableLimitSuffix(message: string): string {
  return `\n\n提示：${message}`
}
