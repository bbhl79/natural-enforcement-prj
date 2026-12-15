// 办案工作页右栏成果占位（#203 / SPEC §7.6）：默认关闭；打开后显示成果摘要，
// 预览/编辑/版本写操作由 #206 接管。
import type { DeliverableSummary } from '@ne/contracts'

export interface WorkspaceDeliverablesPanelProps {
  readonly panelId: string
  readonly deliverables: readonly DeliverableSummary[]
  readonly onClose: () => void
}

export function WorkspaceDeliverablesPanel({
  panelId,
  deliverables,
  onClose,
}: WorkspaceDeliverablesPanelProps) {
  return (
    <aside
      className="ne-workbench__deliverables"
      id={panelId}
      aria-label="成果"
      data-testid="workbench-deliverables"
    >
      <div className="ne-workbench__deliverables-head">
        <h2>成果</h2>
        <button type="button" className="ne-workbench__deliverables-close" onClick={onClose}>
          关闭
        </button>
      </div>
      {deliverables.length === 0 ? (
        <p className="ne-workbench__placeholder">暂无成果</p>
      ) : (
        <ul className="ne-workbench__deliverables-list">
          {deliverables.map((item) => (
            <li key={item.id} className="ne-workbench__deliverables-item">
              <span className="ne-workbench__deliverables-title">{item.title}</span>
              <span className="ne-workbench__deliverables-meta">
                {item.latestVersionNumber > 0 ? `v${item.latestVersionNumber}` : '未保存'}
                {item.corrupted ? ' · 已损坏' : ''}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="ne-workbench__hint">演示成果仅保存在当前浏览器，不代表服务端归档；预览与编辑由后续版本提供。</p>
    </aside>
  )
}
