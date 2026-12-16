// 工作台页面共用的状态展示口径（#196）：状态标签色调与 409 状态冲突统一提示语。
import type { CaseStatus, ClueStatus } from '@ne/contracts'
import type { StatusTone } from '../ui/StatusTag.js'

export const WORKBENCH_STATE_CONFLICT_TEXT = '记录状态已变更，请刷新后重试'

export function workbenchStatusTone(status: ClueStatus | CaseStatus): StatusTone {
  switch (status) {
    case 'closed':
      return 'success'
    case 'unassigned':
      return 'warning'
    case 'converted':
      return 'neutral'
    default:
      return 'brand'
  }
}
