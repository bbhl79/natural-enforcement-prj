// 工作台弹窗/抽屉共享焦点陷阱（#196）：统一可聚焦元素选择器、Tab 循环与 Esc 关闭/焦点归还，
// 避免四个组件各自复制选择器与键盘处理；各调用方通过选项保持既有差异行为。
import { useEffect, useRef, type RefObject } from 'react'

export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled]):not([aria-disabled="true"])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

export function focusablesWithin(root: ParentNode | null): HTMLElement[] {
  if (root === null) return []
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
}

export function queryFirstFocusable(root: ParentNode | null): HTMLElement | null {
  if (root === null) return null
  return root.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
}

export const MODAL_LAYER_SELECTOR = [
  '[role="dialog"][aria-modal="true"]',
  '[role="alertdialog"][aria-modal="true"]',
  '.ant-modal',
  '.ant-modal-wrap',
].join(', ')

function isModalLayerVisible(layer: HTMLElement): boolean {
  let node: HTMLElement | null = layer
  while (node !== null) {
    if (node.hidden) return false
    if (node.getAttribute('aria-hidden') === 'true') return false
    if (
      node.style &&
      (node.style.display === 'none' ||
        node.style.visibility === 'hidden' ||
        node.style.visibility === 'collapse')
    ) {
      return false
    }
    node = node.parentElement
  }
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    const style = window.getComputedStyle(layer)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    ) {
      return false
    }
  }
  return true
}

/**
 * 是否存在叠在 root 所属模态层之上的可见模态弹窗（如 AntD Modal / role=dialog aria-modal）。
 * 只比较不同层的模态容器：自身及其祖先/后代容器不算更高层；按文档顺序判断绘制的先后。
 */
export function hasHigherModalLayer(root: HTMLElement | null): boolean {
  if (root === null) return false
  const ownLayer = root.closest(MODAL_LAYER_SELECTOR) ?? root
  if (typeof document === 'undefined') return false
  const layers = Array.from(document.querySelectorAll<HTMLElement>(MODAL_LAYER_SELECTOR))
  for (const layer of layers) {
    if (layer === ownLayer) continue
    if (ownLayer.contains(layer) || layer.contains(ownLayer)) continue
    if (!isModalLayerVisible(layer)) continue
    const position = ownLayer.compareDocumentPosition(layer)
    if ((position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) return true
  }
  return false
}

export interface FocusTrapTabOptions {
  /** 仅当 activeElement 或事件 target 在 root 内时处理（抽屉用）；缺省始终把焦点拉回 root。 */
  readonly requireInside?: boolean
}

/** 处理 Tab/Shift+Tab 循环：焦点不在 root 内时移入首/尾（requireInside 时按 Shift 反向）。 */
export function handleFocusTrapTab(
  event: KeyboardEvent,
  root: HTMLElement | null,
  options: FocusTrapTabOptions = {},
): void {
  if (event.key !== 'Tab' || root === null) return
  const active = document.activeElement
  const activeInside = active !== null && root.contains(active)
  if (options.requireInside) {
    const targetInside = event.target instanceof Node ? root.contains(event.target) : false
    if (!activeInside && !targetInside) return
  }
  const focusables = focusablesWithin(root)
  if (focusables.length === 0) {
    event.preventDefault()
    return
  }
  const first = focusables[0]!
  const last = focusables[focusables.length - 1]!
  if (!activeInside) {
    event.preventDefault()
    if (options.requireInside && event.shiftKey) last.focus()
    else first.focus()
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

export interface FocusTrapOptions {
  readonly active: boolean
  readonly rootRef: RefObject<HTMLElement | null>
  readonly onEscape: () => void
  readonly onAfterClose?: () => void
  /** 显式归还焦点目标；缺省捕获打开时的 activeElement。 */
  readonly returnFocusTo?: HTMLElement | null
  /** 是否在关闭后归还焦点（抽屉由父级按焦点位置决定，设为 false）。 */
  readonly restoreFocus?: boolean
  /** 使用捕获阶段监听（抽屉需要先于内部控件处理 Esc/Tab）。 */
  readonly capture?: boolean
  /** 仅在焦点/事件位于 root 内时处理（抽屉用）。 */
  readonly requireInside?: boolean
}

/** 弹窗/抽屉共用焦点陷阱副作用：Esc 回调、Tab 循环与关闭后焦点归还。 */
export function useFocusTrap({
  active,
  rootRef,
  onEscape,
  onAfterClose,
  returnFocusTo = null,
  restoreFocus = true,
  capture = false,
  requireInside = false,
}: FocusTrapOptions): void {
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape
  const onAfterCloseRef = useRef(onAfterClose)
  onAfterCloseRef.current = onAfterClose

  useEffect(() => {
    if (!active) return
    const fallbackTrigger = restoreFocus
      ? (returnFocusTo ??
        (document.activeElement instanceof HTMLElement && document.activeElement !== document.body
          ? document.activeElement
          : null))
      : null
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        // Esc 只由最顶层可关闭层处理：更高层模态弹窗（如抽屉上的确认弹窗）存在时让位。
        if (hasHigherModalLayer(rootRef.current)) return
        event.preventDefault()
        event.stopPropagation()
        onEscapeRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const root = rootRef.current
      if (root === null) return
      handleFocusTrapTab(event, root, { requireInside })
    }
    window.addEventListener('keydown', handleKeyDown, capture)
    return () => {
      window.removeEventListener('keydown', handleKeyDown, capture)
      onAfterCloseRef.current?.()
      if (fallbackTrigger !== null && fallbackTrigger.isConnected) fallbackTrigger.focus()
    }
  }, [active, rootRef, returnFocusTo, restoreFocus, capture, requireInside])
}
