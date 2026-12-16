// 未保存成果草稿离开确认弹窗（#209 / SPEC §9.3、§10.4，供 #211/#212 复用）：
// - 三选一：保留草稿并离开 / 放弃草稿并离开 / 取消；
// - 标题作为可访问名称；Esc 等同取消不提交；Tab 焦点陷阱在弹窗按钮内循环；
// - 关闭/确认后由 returnFocusTo 把焦点归还触发按钮（未提供时退回弹出前焦点）。
import { useEffect, useRef } from 'react'
import { Button, ConfigProvider, Modal } from 'antd'
import { useFocusTrap } from '../focus-trap.js'

export const UNSAVED_DRAFTS_LEAVE_LABELS = {
  title: '离开确认',
  keep: '保留草稿并离开',
  discard: '放弃草稿并离开',
  cancel: '取消',
} as const

export interface UnsavedDraftsLeaveModalProps {
  readonly open: boolean
  readonly onKeep: () => void
  readonly onDiscard: () => void
  readonly onCancel: () => void
  readonly onAfterClose?: () => void
  readonly returnFocusTo?: HTMLElement | null
}

export function UnsavedDraftsLeaveModal({
  open,
  onKeep,
  onDiscard,
  onCancel,
  onAfterClose,
  returnFocusTo = null,
}: UnsavedDraftsLeaveModalProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const keepCallbackRef = useRef(onKeep)
  keepCallbackRef.current = onKeep
  const discardRef = useRef(onDiscard)
  discardRef.current = onDiscard
  const cancelCallbackRef = useRef(onCancel)
  cancelCallbackRef.current = onCancel
  useFocusTrap({
    active: open,
    rootRef: contentRef,
    onEscape: () => cancelCallbackRef.current(),
    onAfterClose,
    returnFocusTo,
  })

  useEffect(() => {
    if (!open) return
    cancelRef.current?.focus()
  }, [open])

  if (!open) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title={UNSAVED_DRAFTS_LEAVE_LABELS.title}
        footer={null}
        keyboard={false}
        maskClosable={false}
        onCancel={() => cancelCallbackRef.current()}
        width={480}
      >
        <div ref={contentRef} data-testid="unsaved-drafts-leave-dialog">
          <p className="ne-workbench__dialog-text">
            当前工作区存在未保存的成果草稿，请选择离开方式。
          </p>
          <p className="ne-workbench__hint">
            「保留草稿并离开」不会删除草稿；「放弃草稿并离开」会清除当前工作区未保存的成果草稿，已保存的成果与版本不受影响。
          </p>
          <div className="ne-workbench__dialog-actions">
            <Button
              htmlType="button"
              autoInsertSpace={false}
              onClick={() => keepCallbackRef.current()}
            >
              {UNSAVED_DRAFTS_LEAVE_LABELS.keep}
            </Button>
            <Button
              htmlType="button"
              autoInsertSpace={false}
              danger
              onClick={() => discardRef.current()}
            >
              {UNSAVED_DRAFTS_LEAVE_LABELS.discard}
            </Button>
            <Button
              htmlType="button"
              autoInsertSpace={false}
              ref={cancelRef}
              onClick={() => cancelCallbackRef.current()}
            >
              {UNSAVED_DRAFTS_LEAVE_LABELS.cancel}
            </Button>
          </div>
        </div>
      </Modal>
    </ConfigProvider>
  )
}
