// 办案工作页右栏成果面板（#206 / SPEC §7.6、§9）：
// - 桌面内嵌右栏；成果切换器（非横向 Tab）显示当前标题/类型徽标 + 下拉项（标题、类型、版本、更新时间、未保存）；
//   触发器支持 Enter/Space/ArrowDown 打开并聚焦当前项，列表方向键/Home/End/Enter/Space/Esc 与 roving tabindex，点外关闭；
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
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react'
import { Button } from 'antd'
import {
  DELIVERABLE_KIND_LABELS,
  type Deliverable,
  type DeliverableDraft,
  type DeliverableSummary,
} from '@ne/contracts'
import { formatLocalTime } from '../../lib/format.js'
import { EmptyState } from '../../ui/EmptyState.js'
import {
  deleteDeliverableDraft,
  readDeliverableDraft,
  readWorkspaceDeliverableDrafts,
} from '../deliverable-drafts.js'
import { subscribeWorkbenchStorageChanges } from '../multi-tab-sync.js'
import {
  formatBotDraftCoexistenceNotice,
  type BotDeliverableLinkageEvent,
} from '../bot-deliverable-linkage.js'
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
  readonly botLinkage?: BotDeliverableLinkageEvent | null
  readonly headingRef?: RefObject<HTMLHeadingElement | null>
  readonly onSelectDeliverable: (deliverableId: string) => void
  readonly onDeliverableCreated: (deliverable: Deliverable) => void
  readonly onSummaryUpdated: (summary: DeliverableSummary) => void
  readonly onDeliverableDeleted?: (deliverableId: string) => void
  readonly onPermissionRejected?: (message: string) => void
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
  botLinkage = null,
  headingRef,
  onSelectDeliverable,
  onDeliverableCreated,
  onSummaryUpdated,
  onDeliverableDeleted,
  onPermissionRejected,
  onClose,
}: WorkspaceDeliverablesPanelProps) {
  const switcherListId = useId()
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const [switcherActiveIndex, setSwitcherActiveIndex] = useState(0)
  const switcherRef = useRef<HTMLDivElement>(null)
  const switcherTriggerRef = useRef<HTMLButtonElement | null>(null)
  const switcherOptionRefs = useRef(new Map<string, HTMLLIElement>())
  const pendingSwitcherFocusRef = useRef(false)
  const [newOpen, setNewOpen] = useState(false)
  const [autoEditId, setAutoEditId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, DeliverableDraft>>({})
  const [dismissedLinkageKeys, setDismissedLinkageKeys] = useState<readonly string[]>([])
  const [reloadTokens, setReloadTokens] = useState<Record<string, number>>({})
  const [deletedFeedback, setDeletedFeedback] = useState<string | null>(null)
  const [pendingDeletedId, setPendingDeletedId] = useState<string | null>(null)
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

  const selectedIndex =
    selected === null
      ? 0
      : Math.max(
          0,
          deliverables.findIndex((item) => item.id === selected.id),
        )

  // 打开后聚焦当前选中项（键盘/鼠标打开统一由 pending 标记触发一次）。
  useEffect(() => {
    if (!switcherOpen || !pendingSwitcherFocusRef.current) return
    pendingSwitcherFocusRef.current = false
    const targetId = deliverables[switcherActiveIndex]?.id ?? selected?.id
    if (targetId !== undefined) switcherOptionRefs.current.get(targetId)?.focus()
  }, [switcherOpen, switcherActiveIndex, deliverables, selected])

  // 点击组件外部关闭切换器（不抢点击目标的焦点）。
  useEffect(() => {
    if (!switcherOpen) return
    const handleOutside = (event: Event): void => {
      const root = switcherRef.current
      if (root === null) return
      if (event.target instanceof Node && root.contains(event.target)) return
      setSwitcherOpen(false)
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('pointerdown', handleOutside)
    document.addEventListener('touchstart', handleOutside)
    document.addEventListener('click', handleOutside)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('pointerdown', handleOutside)
      document.removeEventListener('touchstart', handleOutside)
      document.removeEventListener('click', handleOutside)
    }
  }, [switcherOpen])

  // 可编辑用户：读取当前用户 + 工作区下已存在的成果草稿，用于列表/标题「未保存」标记
  // 与 Bot 联动共存提示；只读场景不读取、不展示遗留草稿。
  useEffect(() => {
    if (!editable) {
      setDrafts({})
      return
    }
    setDrafts(readWorkspaceDeliverableDrafts(userId, workspaceId))
  }, [
    editable,
    userId,
    workspaceId,
    deliverables,
    botLinkage?.deliverableId,
    botLinkage?.versionId,
  ])

  // 多标签同步（#215）：其他标签更新当前用户草稿时刷新未保存标记；只读不读取/展示遗留草稿。
  useEffect(() => {
    return subscribeWorkbenchStorageChanges((change) => {
      if (!editable) return
      const descriptor = change.descriptor
      const matches =
        (descriptor.kind === 'user-drafts' && descriptor.userId === userId) ||
        descriptor.kind === 'meta'
      if (!matches) return
      setDrafts(readWorkspaceDeliverableDrafts(userId, workspaceId))
    })
  }, [editable, userId, workspaceId])

  // 新的 Bot 联动版本到达时恢复提示可见性（用户曾对旧版本选择继续编辑）。
  useEffect(() => {
    setDismissedLinkageKeys([])
  }, [botLinkage?.deliverableId, botLinkage?.versionId])

  // 新建成功后让对应 DeliverableView 仅首次以编辑态挂载。
  useEffect(() => {
    if (autoEditId !== null && autoEditId === effectiveSelectedId) {
      setAutoEditId(null)
    }
  }, [autoEditId, effectiveSelectedId])

  const handleDraftPresenceChange = useCallback(
    (deliverableId: string, hasDraft: boolean) => {
      setDrafts((previous) => {
        if (!hasDraft) {
          if (!(deliverableId in previous)) return previous
          const next = { ...previous }
          delete next[deliverableId]
          return next
        }
        const draft = readDeliverableDraft(userId, workspaceId, deliverableId)
        if (draft === null) return previous
        return { ...previous, [deliverableId]: draft }
      })
    },
    [userId, workspaceId],
  )

  const isItemUnsaved = (item: DeliverableSummary): boolean =>
    editable &&
    !item.corrupted &&
    (drafts[item.id] !== undefined || item.latestVersionNumber === 0)

  const openNew = (event: MouseEvent<HTMLElement>): void => {
    newTriggerRef.current = event.currentTarget as HTMLButtonElement | HTMLAnchorElement
    createdThisOpenRef.current = false
    setDeletedFeedback(null)
    setPendingDeletedId(null)
    setNewOpen(true)
  }

  const handleCreated = (created: Deliverable): void => {
    createdThisOpenRef.current = true
    setNewOpen(false)
    setAutoEditId(created.id)
    setSwitcherOpen(false)
    setDeletedFeedback(null)
    setPendingDeletedId(null)
    onDeliverableCreated(created)
  }

  const handleDeliverableDeleted = (deliverableId: string): void => {
    setSwitcherOpen(false)
    setDeletedFeedback('已删除成果')
    setPendingDeletedId(deliverableId)
    onDeliverableDeleted?.(deliverableId)
  }

  // 删除成功后待父级列表移除旧成果：回退到剩余成果后把焦点放到新选择入口/标题，避免焦点丢失。
  useEffect(() => {
    if (pendingDeletedId === null) return
    if (deliverables.some((item) => item.id === pendingDeletedId)) return
    setPendingDeletedId(null)
    const target =
      switcherTriggerRef.current ??
      (newTriggerRef.current?.isConnected ? newTriggerRef.current : null) ??
      headingRef?.current ??
      null
    if (target !== null && target.isConnected) target.focus()
  }, [pendingDeletedId, deliverables, headingRef])

  const handleNewAfterClose = (): void => {
    if (createdThisOpenRef.current) {
      createdThisOpenRef.current = false
      return
    }
    const trigger = newTriggerRef.current
    if (trigger !== null && trigger.isConnected) trigger.focus()
  }

  const openSwitcher = (): void => {
    setSwitcherActiveIndex(selectedIndex)
    pendingSwitcherFocusRef.current = true
    setSwitcherOpen(true)
  }

  const closeSwitcher = (restoreFocus: boolean): void => {
    setSwitcherOpen(false)
    if (restoreFocus) switcherTriggerRef.current?.focus()
  }

  const focusSwitcherOption = (index: number): void => {
    const total = deliverables.length
    if (total === 0) return
    const nextIndex = ((index % total) + total) % total
    setSwitcherActiveIndex(nextIndex)
    const item = deliverables[nextIndex]
    if (item !== undefined) switcherOptionRefs.current.get(item.id)?.focus()
  }

  const chooseDeliverable = (deliverableId: string): void => {
    setSwitcherOpen(false)
    setDeletedFeedback(null)
    setPendingDeletedId(null)
    if (deliverableId !== effectiveSelectedId) onSelectDeliverable(deliverableId)
    switcherTriggerRef.current?.focus()
  }

  const handleSwitcherTriggerKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ): void => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      event.preventDefault()
      if (!switcherOpen) openSwitcher()
      else if (event.key === 'ArrowDown') focusSwitcherOption(switcherActiveIndex + 1)
      return
    }
    if (event.key === 'Escape' && switcherOpen) {
      event.preventDefault()
      event.stopPropagation()
      closeSwitcher(true)
    }
  }

  const handleSwitcherListKeyDown = (
    event: ReactKeyboardEvent<HTMLUListElement>,
  ): void => {
    const total = deliverables.length
    if (total === 0) return
    const targetEl =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[role="option"]')
        : null
    const optionId = targetEl?.dataset.deliverableId ?? null
    const focusedIndex =
      optionId === null
        ? switcherActiveIndex
        : deliverables.findIndex((item) => item.id === optionId)
    const currentIndex = focusedIndex >= 0 ? focusedIndex : switcherActiveIndex
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusSwitcherOption(currentIndex + 1)
        break
      case 'ArrowUp':
        event.preventDefault()
        focusSwitcherOption(currentIndex - 1)
        break
      case 'Home':
        event.preventDefault()
        focusSwitcherOption(0)
        break
      case 'End':
        event.preventDefault()
        focusSwitcherOption(total - 1)
        break
      case 'Enter':
      case ' ':
        event.preventDefault()
        if (optionId !== null) chooseDeliverable(optionId)
        else {
          const item = deliverables[currentIndex]
          if (item !== undefined) chooseDeliverable(item.id)
        }
        break
      case 'Escape':
        event.preventDefault()
        event.stopPropagation()
        closeSwitcher(true)
        break
      default:
        break
    }
  }

  const selectedUnsaved = selected !== null ? isItemUnsaved(selected) : false
  const selectedDraft = selected !== null ? drafts[selected.id] : undefined

  const matchingLinkage =
    botLinkage !== null &&
    selected !== null &&
    botLinkage.deliverableId === selected.id
      ? botLinkage
      : null
  const matchingLinkageKey =
    matchingLinkage === null
      ? null
      : `${matchingLinkage.deliverableId}:${matchingLinkage.versionId ?? 'limit'}`
  const visibleLinkage =
    matchingLinkage !== null &&
    matchingLinkageKey !== null &&
    !dismissedLinkageKeys.includes(matchingLinkageKey)
      ? matchingLinkage
      : null
  const coexistenceLinkage =
    visibleLinkage !== null &&
    editable &&
    !visibleLinkage.limitReached &&
    selectedDraft !== undefined &&
    visibleLinkage.versionNumber !== null &&
    selectedDraft.baseVersionNumber < visibleLinkage.versionNumber
      ? visibleLinkage
      : null

  const dismissLinkageNotice = (): void => {
    if (matchingLinkageKey === null) return
    setDismissedLinkageKeys((previous) =>
      previous.includes(matchingLinkageKey) ? previous : [...previous, matchingLinkageKey],
    )
  }

  const handleDiscardDraftForLatest = (): void => {
    if (selected === null || coexistenceLinkage === null) return
    const deliverableId = selected.id
    try {
      deleteDeliverableDraft(userId, workspaceId, deliverableId)
    } catch {
      // 破坏/不可用存储下仍尝试展示新版；删除失败不阻断界面切换。
    }
    setDrafts((previous) => {
      if (!(deliverableId in previous)) return previous
      const next = { ...previous }
      delete next[deliverableId]
      return next
    })
    dismissLinkageNotice()
    setReloadTokens((previous) => ({
      ...previous,
      [deliverableId]: (previous[deliverableId] ?? 0) + 1,
    }))
  }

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
          id={`${panelId}-title`}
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

      {deletedFeedback !== null ? (
        <p
          className="ne-deliverable-saved"
          role="status"
          data-testid="deliverable-deleted-feedback"
        >
          {deletedFeedback}
        </p>
      ) : null}

      {visibleLinkage?.limitReached ? (
        <div
          className="ne-workbench__deliverable-linkage ne-workbench__deliverable-linkage--limit"
          role="alert"
          data-testid="bot-linkage-limit-notice"
        >
          {visibleLinkage.message}
        </div>
      ) : coexistenceLinkage !== null && selectedDraft !== undefined ? (
        <div
          className="ne-workbench__deliverable-linkage ne-workbench__deliverable-linkage--draft"
          role="status"
          data-testid="bot-linkage-draft-notice"
        >
          <p className="ne-workbench__deliverable-linkage-text">
            {formatBotDraftCoexistenceNotice(
              coexistenceLinkage.versionNumber ?? 0,
              selectedDraft.baseVersionNumber,
            )}
          </p>
          <div className="ne-workbench__deliverable-linkage-actions">
            <Button
              htmlType="button"
              autoInsertSpace={false}
              size="small"
              data-testid="bot-linkage-continue-edit"
              onClick={dismissLinkageNotice}
            >
              继续编辑
            </Button>
            <Button
              htmlType="button"
              autoInsertSpace={false}
              size="small"
              data-testid="bot-linkage-discard-draft"
              onClick={handleDiscardDraftForLatest}
            >
              放弃草稿查看新版
            </Button>
          </div>
        </div>
      ) : visibleLinkage !== null ? (
        <p
          className="ne-workbench__deliverable-linkage ne-workbench__deliverable-linkage--ready"
          role="status"
          data-testid="bot-linkage-ready-notice"
        >
          {visibleLinkage.message}
        </p>
      ) : null}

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
            <div className="ne-deliverable-switcher" ref={switcherRef}>
              <button
                ref={switcherTriggerRef}
                type="button"
                className="ne-deliverable-switcher__trigger"
                data-testid="deliverable-switcher-trigger"
                aria-haspopup="listbox"
                aria-expanded={switcherOpen}
                aria-controls={switcherOpen ? switcherListId : undefined}
                onClick={() => {
                  if (switcherOpen) closeSwitcher(true)
                  else openSwitcher()
                }}
                onKeyDown={handleSwitcherTriggerKeyDown}
              >
                <span className="ne-deliverable-switcher__title">{selected.title}</span>
                <span className="ne-tag">{DELIVERABLE_KIND_LABELS[selected.kind]}</span>
                {selected.corrupted ? (
                  <span
                    className="ne-tag ne-tag--warning"
                    data-testid="deliverable-corrupted-badge"
                  >
                    已损坏
                  </span>
                ) : null}
                <span className="ne-deliverable-switcher__meta">
                  {versionLabelOf(selected)}
                  {selectedUnsaved ? ' · 未保存' : ''}
                </span>
                <span
                  className="ne-deliverable-switcher__caret"
                  aria-hidden="true"
                  data-testid="deliverable-switcher-caret"
                >
                  ▾
                </span>
              </button>
              {switcherOpen ? (
                <ul
                  id={switcherListId}
                  role="listbox"
                  aria-label="成果切换器"
                  className="ne-deliverable-switcher__list"
                  data-testid="deliverable-switcher-list"
                  onKeyDown={handleSwitcherListKeyDown}
                >
                  {deliverables.map((item, index) => {
                    const unsaved = isItemUnsaved(item)
                    const isSelected = item.id === selected.id
                    return (
                      <li
                        key={item.id}
                        ref={(node) => {
                          if (node) switcherOptionRefs.current.set(item.id, node)
                          else switcherOptionRefs.current.delete(item.id)
                        }}
                        role="option"
                        aria-selected={isSelected}
                        tabIndex={index === switcherActiveIndex ? 0 : -1}
                        className={
                          isSelected
                            ? 'ne-deliverable-switcher__option ne-deliverable-switcher__option--selected'
                            : 'ne-deliverable-switcher__option'
                        }
                        data-testid={`deliverable-option-${item.id}`}
                        data-deliverable-id={item.id}
                        onFocus={() => setSwitcherActiveIndex(index)}
                        onClick={() => chooseDeliverable(item.id)}
                      >
                        <span className="ne-deliverable-option__title">{item.title}</span>
                        <span className="ne-tag">{DELIVERABLE_KIND_LABELS[item.kind]}</span>
                        <span className="ne-deliverable-option__version">
                          {versionLabelOf(item)}
                        </span>
                        <span className="ne-deliverable-option__time">
                          {formatLocalTime(item.updatedAt)}
                        </span>
                        {item.corrupted ? (
                          <span className="ne-tag ne-tag--warning">已损坏</span>
                        ) : null}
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
              key={`${selected.id}:${reloadTokens[selected.id] ?? 0}`}
              workspaceId={workspaceId}
              userId={userId}
              deliverableId={selected.id}
              editable={editable}
              initialEdit={autoEditId === selected.id}
              forceTableCards
              botLinkageVersionId={
                botLinkage !== null &&
                !botLinkage.limitReached &&
                botLinkage.deliverableId === selected.id
                  ? botLinkage.versionId
                  : null
              }
              onDraftPresenceChange={handleDraftPresenceChange}
              onSummaryUpdated={onSummaryUpdated}
              onDeliverableDeleted={handleDeliverableDeleted}
              onPermissionRejected={onPermissionRejected}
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
