// 办案工作页窄屏模态抽屉（#216 / SPEC §7.3、§7.6、§10.4）：
// - 带遮罩、role="dialog" aria-modal="true"；标题作为可访问名称；
// - 打开时焦点移入标题或首个控件；Tab/Shift+Tab 在抽屉内循环、不逃出；
// - Esc、遮罩或关闭按钮统一走 onClose，由父级决定焦点归还顶部触发入口；
// - 背景 inert 由父级设置；此处只负责抽屉自身语义与焦点陷阱。
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled]):not([aria-disabled="true"])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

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
      root.querySelector<HTMLElement>(
        'h2, h3, button:not([disabled]), a[href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
    target?.focus()
    return () => {
      if (drawerRef) {
        ;(drawerRef as { current: HTMLDivElement | null }).current = null
      }
    }
  }, [drawerRef, initialFocusRef, titleRef])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      const root = internalRef.current
      if (root === null) return
      const active = document.activeElement
      const activeInside = active !== null && root.contains(active)
      const targetInside =
        event.target instanceof Node ? root.contains(event.target) : false
      if (!activeInside && !targetInside) return

      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      if (focusables.length === 0) {
        event.preventDefault()
        return
      }
      const first = focusables[0]!
      const last = focusables[focusables.length - 1]!
      if (!activeInside) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
        return
      }
      if (event.shiftKey) {
        if (active === first) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [])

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
