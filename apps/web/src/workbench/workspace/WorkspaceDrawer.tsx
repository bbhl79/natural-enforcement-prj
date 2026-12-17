// 办案工作页窄屏模态抽屉（#216 / SPEC §7.3、§7.6、§10.4）：
// - 带遮罩、role="dialog" aria-modal="true"；标题作为可访问名称；
// - 打开时焦点移入标题或首个控件；Tab/Shift+Tab 在抽屉内循环、不逃出；
// - Esc、遮罩或关闭按钮统一走 onClose，由父级决定焦点归还顶部触发入口；
// - 背景 inert 由父级设置；此处只负责抽屉自身语义与焦点陷阱。
import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { FOCUSABLE_SELECTOR, useFocusTrap } from '../focus-trap.js'

export interface WorkspaceDrawerProps {
  readonly side: 'left' | 'right'
  readonly testId: string
  readonly drawerId?: string
  readonly title?: string
  readonly titleId?: string
  readonly titleRef?: RefObject<HTMLHeadingElement | null>
  readonly labelledBy?: string
  readonly initialFocusRef?: RefObject<HTMLElement | null>
  readonly drawerRef?: RefObject<HTMLDivElement | null>
  readonly onClose: () => void
  readonly children: ReactNode
}

export function WorkspaceDrawer({
  side,
  testId,
  drawerId,
  title,
  titleId,
  titleRef,
  labelledBy,
  initialFocusRef,
  drawerRef,
  onClose,
  children,
}: WorkspaceDrawerProps) {
  const internalRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useLayoutEffect(() => {
    if (drawerRef) {
      ;(drawerRef as { current: HTMLDivElement | null }).current = internalRef.current
    }
    const root = internalRef.current
    if (root === null) return undefined
    const target =
      initialFocusRef?.current ??
      titleRef?.current ??
      root.querySelector<HTMLElement>(`h2, h3, ${FOCUSABLE_SELECTOR}`)
    target?.focus()
    return () => {
      if (drawerRef) {
        ;(drawerRef as { current: HTMLDivElement | null }).current = null
      }
    }
  }, [drawerRef, initialFocusRef, titleRef])

  useFocusTrap({
    active: true,
    rootRef: internalRef,
    onEscape: () => onCloseRef.current(),
    restoreFocus: false,
    capture: true,
    requireInside: true,
  })

  return (
    <div
      className={`ne-workbench__drawer-layer ne-workbench__drawer-layer--${side}`}
      data-testid={`${testId}-layer`}
    >
      <div
        className="ne-workbench__drawer-backdrop"
        data-testid={`${testId}-backdrop`}
        aria-hidden="true"
        onClick={() => onCloseRef.current()}
      />
      <div
        ref={internalRef}
        id={drawerId}
        className={`ne-workbench__drawer ne-workbench__drawer--${side}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId ?? labelledBy}
        aria-label={labelledBy === undefined && titleId === undefined ? title : undefined}
        data-testid={testId}
      >
        {title !== undefined ? (
          <div className="ne-workbench__drawer-head">
            <h2
              ref={titleRef}
              id={titleId}
              tabIndex={-1}
              className="ne-workbench__drawer-title"
              data-testid={`${testId}-title`}
            >
              {title}
            </h2>
            <button
              type="button"
              className="ne-workbench__drawer-close"
              onClick={() => onCloseRef.current()}
            >
              关闭
            </button>
          </div>
        ) : null}
        {children}
      </div>
    </div>
  )
}
