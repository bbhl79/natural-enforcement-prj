// 督办历史只读列表（#210 / SPEC §6.5、§7）：弹窗上半部、线索详情与工作区共用。
// 展示每条督办记录的时间、主管与要求；无记录显示空态；加载/失败状态可读。
import { Button } from 'antd'
import type { SupervisionRecord } from '@ne/contracts'
import { formatLocalTime } from '../lib/format.js'

export interface SupervisionHistoryListProps {
  readonly records: readonly SupervisionRecord[]
  readonly loading?: boolean
  readonly error?: boolean
  readonly onRetry?: () => void
  readonly emptyText?: string
}

export function SupervisionHistoryList({
  records,
  loading = false,
  error = false,
  onRetry,
  emptyText = '暂无督办记录',
}: SupervisionHistoryListProps) {
  if (loading) {
    return (
      <p className="ne-workbench__hint" role="status" data-testid="workbench-supervision-loading">
        正在加载督办记录…
      </p>
    )
  }
  if (error) {
    return (
      <div className="ne-workbench__modal-error" role="alert" data-testid="workbench-supervision-error">
        督办记录加载失败，请稍后重试。
        {onRetry ? (
          <Button htmlType="button" size="small" autoInsertSpace={false} onClick={onRetry}>
            重试
          </Button>
        ) : null}
      </div>
    )
  }
  if (records.length === 0) {
    return (
      <p className="ne-workbench__hint" data-testid="workbench-supervision-empty">
        {emptyText}
      </p>
    )
  }
  return (
    <ul className="ne-workbench__supervision-list" data-testid="workbench-supervision-history">
      {records.map((record) => (
        <li key={record.id} className="ne-workbench__supervision-item" data-supervision-id={record.id}>
          <div className="ne-workbench__supervision-meta">
            <span className="ne-workbench__supervision-time">{formatLocalTime(record.createdAt)}</span>
            <span className="ne-workbench__supervision-supervisor">主管：{record.supervisorName}</span>
          </div>
          <p className="ne-workbench__supervision-requirement">{record.requirement}</p>
        </li>
      ))}
    </ul>
  )
}
