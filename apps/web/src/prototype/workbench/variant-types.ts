// PROTOTYPE(#188) — 三个布局变体的输入契约。
import type {
  BotId,
  ConversationState,
  PrototypeState,
  WorkbenchRecord,
  WorkspaceState,
} from './prototype-data.js'

export interface WorkspaceVariantProps {
  state: PrototypeState
  workspace: WorkspaceState
  record: WorkbenchRecord
  botId: BotId
  botConv: ConversationState
  writable: boolean
  readOnly: boolean
  leftCollapsed: boolean
  onToggleLeft: () => void
  onBack: () => void
  onSelectBot: (botId: BotId) => void
  onSelectWorkspace: (workspaceId: string) => void
  onTogglePanel: () => void
  onOpenDeliverable: (deliverableId: string) => void
  onLoadEarlier: () => void
  onStop: () => void
  onRetry: (messageId: string) => void
  onSend: (text: string) => void
  onDraftChange: (text: string) => void
  onSelectDeliverable: (id: string) => void
  onNewDeliverable: (title: string, kind: 'markdown' | 'table') => void
  onChangeDraft: (deliverableId: string, text: string) => void
  onSaveVersion: (deliverableId: string, note: string) => void
  onRestoreVersion: (deliverableId: string, version: number) => void
  onDeleteVersion: (deliverableId: string, version: number) => void
  onRenameDeliverable: (deliverableId: string, title: string) => void
  onConfirmConvert: () => void
  onSupervise: () => void
  onCloseClue: () => void
  onOpenSourceClue: () => void
}
