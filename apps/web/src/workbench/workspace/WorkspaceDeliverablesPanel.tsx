// 办案工作页右栏成果面板（#206 / SPEC §7.6、§9）：
// - 桌面内嵌右栏；成果切换器（非横向 Tab）显示当前标题/类型徽标 + 下拉项（标题、类型、版本、更新时间、未保存）；
// - 列表按创建时间正序固定；无成果显示空态，可编辑用户有新建成果与 Bot 提示，只读仅空态；
// - 可编辑用户新建 Markdown 空白成果（标题 1–50 字）后直接进入编辑态并聚焦右栏标题；
// - 固定展示轻量演示边界说明；只读场景不加载遗留草稿、不显示写入口。
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
} from 'react'
import { Button } from 'antd'
import {
  DELIVERABLE_KIND_LABELS,
  type Deliverable,
  type DeliverableSummary,
} from '@ne/contracts'
import { formatLocalTime } from '../../lib/format.js'
import { EmptyState } from '../../ui/EmptyState.js'
import { readWorkspaceDeliverableDrafts } from '../deliverable-drafts.js'
import { NewDeliverableModal } from './DeliverableDialogs.js'
import { DeliverableView } from './DeliverableView.js'

export const DELIVERABLE_DEMO_BOUNDARY_NOTE =
  '演示成果仅保存在当前浏览器，清除缓存或更换设备后丢失，不代表服务端归档。'

export interface WorkspaceDeliverablesPanelProps {
  readonly panelId: string
  readonly workspaceId: string
  readonly userId: string
  readonly deliverables: readonly DeliverableSummary[]
  readonly selectedDeliverableId: string | null
  readonly editable: boolean
  readonly headingRef?: RefObject<HTMLHeadingElement | null>
  readonly onSelectDeliverable: (deliverableId: string) => void
  readonly onDeliverableCreated: (deliverable: Deliverable) => void
  readonly onSummaryUpdated: (summary: DeliverableSummary) => void
  readonly onDeliverableDeleted?: (deliverableId: string) => void
  readonly onClose: () => void
}

function versionLabelOf(item: Pick<DeliverableSummary, 'latestVersionNumber'>): string {
  return item.latestVersionNumber > 0 ? `v${item.latestVersionNumber}` : '0 版'
}

export function WorkspaceDeliverablesPanel({
  panelId,
  workspaceId,
  userId,
  deliverables,
  selectedDeliverableId,
  editable,
  headingRef,
  onSelectDeliverable,
  onDeliverableCreated,
  onSummaryUpdated,
  onDeliverableDeleted,
  onClose,
}: WorkspaceDeliverablesPanelProps) {
  const switcherListId = useId()
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [autoEditId, setAutoEditId] = useState<string | null>(null)
  const [draftPresence, setDraftPresence] = useState<Record<string, boolean>>({})
  const newTriggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const createdThisOpenRef = useRef(false)

  const effectiveSelectedId = useMemo(() => {
    if (
      selectedDeliverableId !== null &&
      deliverables.some((item) => item.id === selectedDeliverableId)
    ) {
      return selectedDeliverableId
    }
    return deliverables[0]?.id ?? null
  }, [selectedDeliverableId, deliverables])

  const selected = useMemo(
    () => deliverables.find((item) => item.id === effectiveSelectedId) ?? null,
    [deliverables, effectiveSelectedId],
  )

  // 可编辑用户：读取当前用户 + 工作区下已存在的成果草稿，用于列表/标题「未保存」标记。
  // 只读场景不读取、不展示遗留草稿。
  useEffect(() => {
    if (!editable) {
      setDraftPresence({})
      return
    }
    const drafts = readWorkspaceDeliverableDrafts(userId, workspaceId)
    const presence: Record<string, boolean> = {}
    for (const deliverableId of Object.keys(drafts)) presence[deliverableId] = true
    setDraftPresence(presence)
  }, [editable, userId, workspaceId, deliverables])

  // 新建成功后让对应 DeliverableView 仅首次以编辑态挂载。
  useEffect(() => {
    if (autoEditId !== null && autoEditId === effectiveSelectedId) {
      setAutoEditId(null)
    }
  }, [autoEditId, effectiveSelectedId])

  const handleDraftPresenceChange = useCallback((deliverableId: string, hasDraft: boolean) => {
    setDraftPresence((previous) => {
      const currently = previous[deliverableId] === true
      if (currently === hasDraft) return previous
      const next = { ...previous }
      if (hasDraft) next[deliverableId] = true
      else delete next[deliverableId]
      return next
    })
  }, [])

  const isItemUnsaved = (item: DeliverableSummary): boolean =>
    editable && (draftPresence[item.id] === true || item.latestVersionNumber === 0)

  const openNew = (event: MouseEvent<HTMLElement>): void => {
    newTriggerRef.current = event.currentTarget as HTMLButtonElement | HTMLAnchorElement
    createdThisOpenRef.current = false
    setNewOpen(true)
  }

  const handleCreated = (created: Deliverable): void => {
    createdThisOpenRef.current = true
    setNewOpen(false)
    setAutoEditId(created.id)
    setSwitcherOpen(false)
    onDeliverableCreated(created)
  }

  const handleNewAfterClose = (): void => {
    if (createdThisOpenRef.current) {
      createdThisOpenRef.current = false
      return
    }
    const trigger = newTriggerRef.current
    if (trigger !== null && trigger.isConnected) trigger.focus()
  }

  const chooseDeliverable = (deliverableId: string): void => {
    setSwitcherOpen(false)
    if (deliverableId !== effectiveSelectedId) onSelectDeliverable(deliverableId)
  }

  const selectedUnsaved = selected !== null ? isItemUnsaved(selected) : false

  return (
    <aside
      className="ne-workbench__deliverables"
      id={panelId}
      aria-label="成果"
      data-testid="workbench-deliverables"
    >
      <div className="ne-workbench__deliverables-head">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="ne-workbench__deliverables-title"
          data-testid="workbench-deliverables-title"
        >
          成果
        </h2>
        <button type="button" className="ne-workbench__deliverables-close" onClick={onClose}>
          关闭
        </button>
      </div>

      <p
        className="ne-workbench__hint ne-deliverables-boundary"
        role="note"
        data-testid="workbench-deliverables-boundary"
      >
        {DELIVERABLE_DEMO_BOUNDARY_NOTE}
      </p>

      {deliverables.length === 0 ? (
        <div className="ne-workbench__deliverables-empty" data-testid="deliverables-empty">
          <EmptyState>暂无成果</EmptyState>
          {editable ? (
            <>
              <Button
                htmlType="button"
                autoInsertSpace={false}
                data-testid="deliverable-new-empty"
                onClick={openNew}
              >
                新建成果
              </Button>
              <p className="ne-workbench__hint" data-testid="deliverables-bot-hint">
                也可通过 Bot 对话生成
              </p>
            </>
          ) : null}
        </div>
      ) : (
        <>
          {selected !== null ? (
            <div className="ne-deliverable-switcher">
              <button
                type="button"
                className="ne-deliverable-switcher__trigger"
                data-testid="deliverable-switcher-trigger"
                aria-haspopup="listbox"
                aria-expanded={switcherOpen}
                aria-controls={switcherOpen ? switcherListId : undefined}
                onClick={() => setSwitcherOpen((open) => !open)}
              >
                <span className="ne-deliverable-switcher__title">{selected.title}</span>
                <span className="ne-tag">{DELIVERABLE_KIND_LABELS[selected.kind]}</span>
                <span className="ne-deliverable-switcher__meta">
                  {versionLabelOf(selected)}
                  {selectedUnsaved ? ' · 未保存' : ''}
                </span>
              </button>
              {switcherOpen ? (
                <ul
                  id={switcherListId}
                  role="listbox"
                  aria-label="成果切换器"
                  className="ne-deliverable-switcher__list"
                  data-testid="deliverable-switcher-list"
                >
                  {deliverables.map((item) => {
                    const unsaved = isItemUnsaved(item)
                    const isSelected = item.id === selected.id
                    return (
                      <li
                        key={item.id}
                        role="option"
                        aria-selected={isSelected}
                        tabIndex={0}
                        className={
                          isSelected
                            ? 'ne-deliverable-switcher__option ne-deliverable-switcher__option--selected'
                            : 'ne-deliverable-switcher__option'
                        }
                        data-testid={`deliverable-option-${item.id}`}
                        onClick={() => chooseDeliverable(item.id)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            chooseDeliverable(item.id)
                          }
                        }}
                      >
                        <span className="ne-deliverable-option__title">{item.title}</span>
                        <span className="ne-tag">{DELIVERABLE_KIND_LABELS[item.kind]}</span>
                        <span className="ne-deliverable-option__version">
                          {versionLabelOf(item)}
                        </span>
                        <span className="ne-deliverable-option__time">
                          {formatLocalTime(item.updatedAt)}
                        </span>
                        {unsaved ? (
                          <span className="ne-tag ne-tag--warning">未保存</span>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              ) : null}
            </div>
          ) : null}

          {editable ? (
            <div className="ne-deliverable-toolbar">
              <Button
                htmlType="button"
                autoInsertSpace={false}
                data-testid="deliverable-new-button"
                onClick={openNew}
              >
                新建成果
              </Button>
            </div>
          ) : null}

          {selected !== null ? (
            <DeliverableView
              key={selected.id}
              workspaceId={workspaceId}
              userId={userId}
              deliverableId={selected.id}
              editable={editable}
              initialEdit={autoEditId === selected.id}
              forceTableCards
              onDraftPresenceChange={handleDraftPresenceChange}
              onSummaryUpdated={onSummaryUpdated}
              onDeliverableDeleted={onDeliverableDeleted}
            />
          ) : null}
        </>
      )}

      <NewDeliverableModal
        open={newOpen}
        workspaceId={workspaceId}
        onCancel={() => setNewOpen(false)}
        onCreated={handleCreated}
        onAfterClose={handleNewAfterClose}
      />
    </aside>
  )
}
