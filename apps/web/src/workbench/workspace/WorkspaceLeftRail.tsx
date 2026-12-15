// 办案工作页左栏（#203 / SPEC §7.4；#204 补充对话生成状态；#205 主标识优先级/未读/草稿）：
// 上段固定目录顺序 3 个 Bot；下段可访问工作区列表（当前工作区选中 + 未读合计聚合）。
// 同一 Bot 项多个标识并存按「生成中 > 失败警示 > 未读条数（99+）> 草稿」只显示一个主标识；
// 原生按钮、自然 Tab 顺序，当前项用 aria-current="true"；桌面切换后焦点留在所点按钮。
import type { BotDefinition, BotId, ConversationGenerationStatus } from '@ne/contracts'
import {
  formatUnreadAriaLabel,
  formatUnreadCount,
} from '../conversation-unread.js'

export interface WorkspaceRailEntry {
  readonly workspaceId: string
  readonly recordNo: string
  readonly title: string
}

export interface WorkspaceLeftRailProps {
  readonly bots: readonly BotDefinition[]
  readonly activeBotId: BotId | null
  /** 未选中工作区（例如未受理线索详情）时不展示 Bot 选中态 */
  readonly hasSelectedWorkspace: boolean
  readonly currentWorkspaceId: string | null
  readonly workspaces: readonly WorkspaceRailEntry[]
  /** 当前工作区未读合计（兼容旧调用；缺省回退到 unreadTotalsByWorkspace） */
  readonly unreadTotal?: number
  /** 当前选中工作区下各 Bot 的对话级生成状态 */
  readonly botStatuses?: Readonly<Partial<Record<BotId, ConversationGenerationStatus>>>
  /** 当前选中工作区下各 Bot 的未读条数 */
  readonly unreadByBot?: Readonly<Partial<Record<BotId, number>>>
  /** 当前选中工作区下各 Bot 是否存在未发送对话草稿 */
  readonly draftBots?: Readonly<Partial<Record<BotId, boolean>>>
  /** 各工作区未读合计（按 workspaceId 索引；用于左栏工作区项聚合显示） */
  readonly unreadTotalsByWorkspace?: Readonly<Record<string, number>>
  readonly onSelectBot: (botId: BotId) => void
  readonly onSelectWorkspace: (workspaceId: string, trigger?: HTMLElement | null) => void
}

function workspaceUnreadLabel(total: number): string {
  return total > 99 ? '未读合计：超过 99 条未读' : `未读合计：${total} 条`
}

export function WorkspaceLeftRail({
  bots,
  activeBotId,
  hasSelectedWorkspace,
  currentWorkspaceId,
  workspaces,
  unreadTotal,
  botStatuses,
  unreadByBot,
  draftBots,
  unreadTotalsByWorkspace,
  onSelectBot,
  onSelectWorkspace,
}: WorkspaceLeftRailProps) {
  return (
    <aside className="ne-workbench__rail" aria-label="Bot 与工作区" data-testid="workbench-rail">
      <nav className="ne-workbench__rail-section" aria-label="Bot 目录">
        <div className="ne-workbench__rail-heading">Bot</div>
        <div className="ne-workbench__rail-list">
          {bots.map((bot) => {
            const active = hasSelectedWorkspace && activeBotId === bot.id
            const status = hasSelectedWorkspace ? botStatuses?.[bot.id] : undefined
            const unreadCount = hasSelectedWorkspace ? (unreadByBot?.[bot.id] ?? 0) : 0
            const hasDraft = hasSelectedWorkspace && draftBots?.[bot.id] === true
            const badge =
              status === 'streaming' ? (
                <span
                  className="ne-workbench__rail-bot-status"
                  data-badge="streaming"
                  data-status="streaming"
                  data-testid={`workbench-rail-bot-status-${bot.id}`}
                >
                  生成中
                </span>
              ) : status === 'failed' ? (
                <span
                  className="ne-workbench__rail-bot-status ne-workbench__rail-bot-status--failed"
                  data-badge="failed"
                  data-status="failed"
                  data-testid={`workbench-rail-bot-status-${bot.id}`}
                  aria-label={`${bot.name}：回复生成失败`}
                >
                  失败
                </span>
              ) : unreadCount > 0 ? (
                <span
                  className="ne-workbench__rail-bot-status ne-workbench__rail-bot-status--unread"
                  data-badge="unread"
                  data-status="unread"
                  data-testid={`workbench-rail-bot-status-${bot.id}`}
                  aria-label={formatUnreadAriaLabel(unreadCount)}
                  data-unread-count={unreadCount}
                >
                  {formatUnreadCount(unreadCount)}
                </span>
              ) : hasDraft ? (
                <span
                  className="ne-workbench__rail-bot-status ne-workbench__rail-bot-status--draft"
                  data-badge="draft"
                  data-status="draft"
                  data-testid={`workbench-rail-bot-status-${bot.id}`}
                >
                  草稿
                </span>
              ) : null
            return (
              <button
                key={bot.id}
                type="button"
                className="ne-workbench__rail-button ne-workbench__rail-bot"
                aria-current={active ? 'true' : undefined}
                data-testid={`workbench-rail-bot-${bot.id}`}
                data-generation-status={status}
                title={bot.name}
                onClick={() => onSelectBot(bot.id)}
              >
                <span className="ne-workbench__rail-bot-name">{bot.name}</span>
                {badge}
              </button>
            )
          })}
        </div>
      </nav>
      <nav className="ne-workbench__rail-section" aria-label="可访问工作区">
        <div className="ne-workbench__rail-heading">工作区</div>
        <div className="ne-workbench__rail-list">
          {workspaces.map((item) => {
            const current = item.workspaceId === currentWorkspaceId
            const total =
              unreadTotalsByWorkspace?.[item.workspaceId] ??
              (current ? (unreadTotal ?? 0) : 0)
            const showUnread = current || total > 0
            return (
              <button
                key={item.workspaceId}
                type="button"
                className="ne-workbench__rail-button ne-workbench__rail-workspace"
                aria-current={current ? 'true' : undefined}
                aria-label={`${item.recordNo} ${item.title}`}
                data-testid={`workbench-rail-workspace-${item.workspaceId}`}
                title={`${item.recordNo} ${item.title}`}
                onClick={(event) => onSelectWorkspace(item.workspaceId, event.currentTarget)}
              >
                <span className="ne-workbench__rail-workspace-no">{item.recordNo}</span>
                <span className="ne-workbench__rail-workspace-title">{item.title}</span>
                {showUnread ? (
                  <span
                    className="ne-workbench__rail-unread"
                    aria-label={workspaceUnreadLabel(total)}
                    data-testid={
                      current
                        ? 'workbench-rail-unread'
                        : `workbench-rail-unread-${item.workspaceId}`
                    }
                    data-unread-count={total}
                  >
                    未读 {formatUnreadCount(total)}
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      </nav>
    </aside>
  )
}
