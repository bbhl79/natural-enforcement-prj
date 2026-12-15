// 办案工作页中栏对话占位（#203 / SPEC §7、§8）：
// h2 为当前 Bot 分区标题；只读场景显示只读提示，不渲染任何对话写操作（#204 接管）。
import type { BotDefinition } from '@ne/contracts'

export interface WorkspaceConversationPanelProps {
  readonly bot: BotDefinition
  /** 只读提示文案；可编辑场景为 null */
  readonly readonlyText: string | null
  readonly loading?: boolean
  /** 「成果已就绪」卡片联动入口（#206 预留；卡片由 #209 接入）：打开右栏并选中对应成果。 */
  readonly onOpenDeliverableReady?: (deliverableId: string) => void
}

export function WorkspaceConversationPanel({
  bot,
  readonlyText,
  loading = false,
}: WorkspaceConversationPanelProps) {
  return (
    <div className="ne-workbench__conversation" data-testid="workbench-conversation">
      <h2 className="ne-workbench__conversation-title">{bot.name}</h2>
      <p className="ne-workbench__conversation-intro">{bot.intro}</p>
      {loading ? (
        <p className="ne-workbench__placeholder" role="status">
          正在加载对话…
        </p>
      ) : (
        <p className="ne-workbench__placeholder">对话区占位：后续版本将在此展开与当前 Bot 的独立对话。</p>
      )}
      {readonlyText ? (
        <div className="ne-workbench__readonly" role="note" data-testid="workbench-readonly-notice">
          {readonlyText}
        </div>
      ) : null}
    </div>
  )
}
