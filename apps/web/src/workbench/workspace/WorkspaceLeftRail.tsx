// 办案工作页左栏（#203 / SPEC §7.4）：
// 上段固定目录顺序 3 个 Bot；下段可访问工作区列表（当前工作区选中 + 未读合计占位）。
// 原生按钮、自然 Tab 顺序，当前项用 aria-current="true"；桌面切换后焦点留在所点按钮。
import type { BotDefinition, BotId } from '@ne/contracts'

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
  readonly unreadTotal: number
  readonly onSelectBot: (botId: BotId) => void
  readonly onSelectWorkspace: (workspaceId: string) => void
}

export function WorkspaceLeftRail({
  bots,
  activeBotId,
  hasSelectedWorkspace,
  currentWorkspaceId,
  workspaces,
  unreadTotal,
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
            return (
              <button
                key={bot.id}
                type="button"
                className="ne-workbench__rail-button ne-workbench__rail-bot"
                aria-current={active ? 'true' : undefined}
                data-testid={`workbench-rail-bot-${bot.id}`}
                title={bot.name}
                onClick={() => onSelectBot(bot.id)}
              >
                <span className="ne-workbench__rail-bot-name">{bot.name}</span>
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
            return (
              <button
                key={item.workspaceId}
                type="button"
                className="ne-workbench__rail-button ne-workbench__rail-workspace"
                aria-current={current ? 'true' : undefined}
                aria-label={`${item.recordNo} ${item.title}`}
                data-testid={`workbench-rail-workspace-${item.workspaceId}`}
                title={`${item.recordNo} ${item.title}`}
                onClick={() => onSelectWorkspace(item.workspaceId)}
              >
                <span className="ne-workbench__rail-workspace-no">{item.recordNo}</span>
                <span className="ne-workbench__rail-workspace-title">{item.title}</span>
                {current ? (
                  <span
                    className="ne-workbench__rail-unread"
                    aria-label={`未读合计：${unreadTotal} 条`}
                    data-testid="workbench-rail-unread"
                  >
                    未读 {unreadTotal}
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
