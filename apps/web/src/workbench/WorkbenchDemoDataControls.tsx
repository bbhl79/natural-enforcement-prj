// 演示数据治理产品入口（#213 / SPEC §5、§10）：
// - 顶栏「演示数据」按钮打开产品弹窗：重置演示数据 / 清除我的草稿与界面偏好；
// - 两个动作均二次确认，标题作为可访问名称，Esc 或取消不执行，焦点陷阱与关闭后焦点归还触发按钮；
// - 演示存储损坏/缺失（含缺工作区键、键级解析失败、未知 schemaVersion）时在内容区提示可重置；
// - 操作完成后给出可见的 role="status"/"alert" 反馈，并失效工作台查询缓存。
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Button, ConfigProvider, Modal } from 'antd'
import type { AppDispatch } from '../store.js'
import { resolveDemoActor } from './actor.js'
import { queryFirstFocusable, useFocusTrap } from './focus-trap.js'
import { invalidateWorkbenchCaches } from './actor-session.js'
import {
  DEMO_DATA_CHANGED_EVENT,
  clearWorkbenchPersonalDemoData,
  diagnoseWorkbenchDemoStorage,
  resetWorkbenchDemoData,
  type DemoStorageDiagnosis,
} from './demo-governance.js'

export const WORKBENCH_DEMO_DATA_LABELS = {
  trigger: '演示数据',
  dialogTitle: '演示数据',
  reset: '重置演示数据',
  clearPersonal: '清除我的草稿与界面偏好',
  resetConfirmTitle: '重置演示数据？',
  clearConfirmTitle: '清除我的草稿与界面偏好？',
  confirmReset: '确认重置',
  confirmClear: '确认清除',
  cancel: '取消',
  close: '关闭',
  resetDone: '已重置演示数据',
  clearDone: '已清除我的草稿与界面偏好',
  resetNeeded: '本地演示数据已损坏或缺失，可重置演示数据。',
  dismissFeedback: '关闭提示',
} as const

/** 成功/提示反馈默认自动消失时长；错误提示不自动消失，仅手动关闭。 */
export const WORKBENCH_DEMO_DATA_FEEDBACK_AUTO_DISMISS_MS = 8000

function errorMessageOf(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : '演示数据操作失败'
}

function notifyDemoDataChanged(dispatch?: AppDispatch): void {
  if (dispatch) invalidateWorkbenchCaches(dispatch)
  window.dispatchEvent(new Event(DEMO_DATA_CHANGED_EVENT))
  window.dispatchEvent(new PopStateEvent('popstate'))
}

interface DemoDialogProps {
  readonly open: boolean
  readonly title: string
  readonly onCancel: () => void
  readonly returnFocusTo?: HTMLElement | null
  readonly focusKey?: string
  readonly initialFocusRef?: RefObject<HTMLElement | null>
  readonly children: ReactNode
}

function DemoDialog({
  open,
  title,
  onCancel,
  returnFocusTo = null,
  focusKey = '',
  initialFocusRef,
  children,
}: DemoDialogProps) {
  const contentRef = useRef<HTMLDivElement>(null)

  useFocusTrap({
    active: open,
    rootRef: contentRef,
    onEscape: onCancel,
    returnFocusTo,
  })

  useEffect(() => {
    if (!open) return
    const target = initialFocusRef?.current ?? queryFirstFocusable(contentRef.current)
    target?.focus()
  }, [open, focusKey, initialFocusRef])

  if (!open) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title={title}
        footer={null}
        closable={false}
        keyboard={false}
        maskClosable={false}
        onCancel={onCancel}
        width={480}
      >
        <div ref={contentRef} data-testid="workbench-demo-data-dialog">
          {children}
        </div>
      </Modal>
    </ConfigProvider>
  )
}

type ManagePhase = 'manage' | 'confirm-reset' | 'confirm-clear'

export interface WorkbenchDemoDataControlsProps {
  /** 当前演示用户 ID；缺省从 sessionStorage 解析（默认主管） */
  readonly actorId?: string
  /** 可选 dispatch：操作完成后仅失效工作台相关缓存 */
  readonly dispatch?: AppDispatch
  /** 成功/提示反馈自动消失时长（毫秒）；传入 <= 0 可关闭自动消失；错误提示仅手动关闭 */
  readonly feedbackAutoDismissMs?: number
}

export function WorkbenchDemoDataControls({
  actorId,
  dispatch,
  feedbackAutoDismissMs = WORKBENCH_DEMO_DATA_FEEDBACK_AUTO_DISMISS_MS,
}: WorkbenchDemoDataControlsProps) {
  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState<ManagePhase>('manage')
  const [feedback, setFeedback] = useState<{ tone: 'status' | 'alert'; text: string } | null>(null)
  const triggerRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const cancelRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)

  useEffect(() => {
    if (feedback === null || feedback.tone !== 'status') return
    if (!(feedbackAutoDismissMs > 0)) return
    const timer = window.setTimeout(() => {
      setFeedback((current) => (current === feedback ? null : current))
    }, feedbackAutoDismissMs)
    return () => window.clearTimeout(timer)
  }, [feedback, feedbackAutoDismissMs])

  const dismissFeedback = (): void => {
    setFeedback(null)
    const trigger = triggerRef.current
    if (trigger !== null && trigger.isConnected) trigger.focus()
  }

  const openDialog = (): void => {
    setFeedback(null)
    setPhase('manage')
    setOpen(true)
  }

  const closeDialog = (): void => {
    setOpen(false)
    setPhase('manage')
  }

  const confirmCurrent = (): void => {
    try {
      if (phase === 'confirm-reset') {
        resetWorkbenchDemoData()
        notifyDemoDataChanged(dispatch)
        setFeedback({ tone: 'status', text: WORKBENCH_DEMO_DATA_LABELS.resetDone })
      } else if (phase === 'confirm-clear') {
        clearWorkbenchPersonalDemoData(actorId ?? resolveDemoActor().id)
        notifyDemoDataChanged(dispatch)
        setFeedback({ tone: 'status', text: WORKBENCH_DEMO_DATA_LABELS.clearDone })
      }
    } catch (error) {
      setFeedback({ tone: 'alert', text: errorMessageOf(error) })
    } finally {
      setOpen(false)
      setPhase('manage')
    }
  }

  const title =
    phase === 'manage'
      ? WORKBENCH_DEMO_DATA_LABELS.dialogTitle
      : phase === 'confirm-reset'
        ? WORKBENCH_DEMO_DATA_LABELS.resetConfirmTitle
        : WORKBENCH_DEMO_DATA_LABELS.clearConfirmTitle

  return (
    <div className="ne-demo-data" data-testid="workbench-demo-data-controls">
      <Button
        ref={triggerRef}
        data-testid="workbench-demo-data-trigger"
        htmlType="button"
        size="small"
        autoInsertSpace={false}
        onClick={() => {
          if (open) closeDialog()
          else openDialog()
        }}
      >
        {WORKBENCH_DEMO_DATA_LABELS.trigger}
      </Button>
      <DemoDialog
        open={open}
        title={title}
        onCancel={closeDialog}
        returnFocusTo={triggerRef.current}
        focusKey={phase}
        initialFocusRef={phase === 'manage' ? undefined : cancelRef}
      >
        {phase === 'manage' ? (
          <div>
            <p className="ne-workbench__dialog-text">
              演示数据仅保存在当前浏览器。重置会恢复初始种子；清除个人草稿与界面偏好只影响当前演示用户。
            </p>
            <p className="ne-workbench__hint">
              两者都不会删除隔离备份、演示身份、登录状态或认证凭据。
            </p>
            <div className="ne-demo-data__dialog-actions">
              <Button
                htmlType="button"
                autoInsertSpace={false}
                onClick={() => setPhase('confirm-reset')}
              >
                {WORKBENCH_DEMO_DATA_LABELS.reset}
              </Button>
              <Button
                htmlType="button"
                autoInsertSpace={false}
                onClick={() => setPhase('confirm-clear')}
              >
                {WORKBENCH_DEMO_DATA_LABELS.clearPersonal}
              </Button>
              <Button htmlType="button" autoInsertSpace={false} onClick={closeDialog}>
                {WORKBENCH_DEMO_DATA_LABELS.close}
              </Button>
            </div>
          </div>
        ) : phase === 'confirm-reset' ? (
          <div>
            <p className="ne-workbench__dialog-text">
              将删除当前浏览器中的全部演示数据并恢复初始种子（线索、案件、工作区、对话、成果与版本）。备份、演示身份与登录状态不受影响。
            </p>
            <div className="ne-demo-data__dialog-actions">
              <Button
                ref={cancelRef}
                htmlType="button"
                autoInsertSpace={false}
                onClick={closeDialog}
              >
                {WORKBENCH_DEMO_DATA_LABELS.cancel}
              </Button>
              <Button
                htmlType="button"
                autoInsertSpace={false}
                danger
                onClick={confirmCurrent}
              >
                {WORKBENCH_DEMO_DATA_LABELS.confirmReset}
              </Button>
            </div>
          </div>
        ) : (
          <div>
            <p className="ne-workbench__dialog-text">
              将清除当前演示用户的对话草稿、成果草稿、界面偏好、未读与滚动位置；已保存的对话消息、成果正文与历史版本、其他用户数据与登录状态不受影响。
            </p>
            <div className="ne-demo-data__dialog-actions">
              <Button
                ref={cancelRef}
                htmlType="button"
                autoInsertSpace={false}
                onClick={closeDialog}
              >
                {WORKBENCH_DEMO_DATA_LABELS.cancel}
              </Button>
              <Button
                htmlType="button"
                autoInsertSpace={false}
                danger
                onClick={confirmCurrent}
              >
                {WORKBENCH_DEMO_DATA_LABELS.confirmClear}
              </Button>
            </div>
          </div>
        )}
      </DemoDialog>
      {feedback ? (
        <div
          className={
            feedback.tone === 'alert'
              ? 'ne-demo-data__feedback ne-demo-data__feedback--error'
              : 'ne-demo-data__feedback'
          }
          role={feedback.tone === 'alert' ? 'alert' : 'status'}
          data-testid="workbench-demo-data-feedback"
        >
          <span className="ne-demo-data__feedback-text">{feedback.text}</span>
          <Button
            className="ne-demo-data__feedback-close"
            htmlType="button"
            size="small"
            autoInsertSpace={false}
            aria-label={WORKBENCH_DEMO_DATA_LABELS.dismissFeedback}
            data-testid="workbench-demo-data-feedback-close"
            onClick={dismissFeedback}
          >
            {WORKBENCH_DEMO_DATA_LABELS.dismissFeedback}
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export interface WorkbenchDemoStorageAlertProps {
  readonly dispatch?: AppDispatch
  /** 路由变化时复诊（缺省空串即可在挂载时诊断一次） */
  readonly pathname?: string
}

export function WorkbenchDemoStorageAlert({
  dispatch,
  pathname = '',
}: WorkbenchDemoStorageAlertProps) {
  const [diagnosis, setDiagnosis] = useState<DemoStorageDiagnosis | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const alertButtonRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const cancelRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const feedbackRef = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    const refresh = (): void => {
      try {
        setDiagnosis(diagnoseWorkbenchDemoStorage())
      } catch {
        setDiagnosis(null)
      }
    }
    refresh()
    const handleChanged = (): void => refresh()
    window.addEventListener(DEMO_DATA_CHANGED_EVENT, handleChanged)
    window.addEventListener('storage', handleChanged)
    return () => {
      window.removeEventListener(DEMO_DATA_CHANGED_EVENT, handleChanged)
      window.removeEventListener('storage', handleChanged)
    }
  }, [pathname])

  useEffect(() => {
    if (feedback !== null && !diagnosis?.resetNeeded) feedbackRef.current?.focus()
  }, [feedback, diagnosis])

  const refreshDiagnosis = (): void => {
    try {
      setDiagnosis(diagnoseWorkbenchDemoStorage())
    } catch {
      setDiagnosis(null)
    }
  }

  const confirmReset = (): void => {
    try {
      resetWorkbenchDemoData()
      notifyDemoDataChanged(dispatch)
      setConfirmOpen(false)
      setFeedback(WORKBENCH_DEMO_DATA_LABELS.resetDone)
      refreshDiagnosis()
    } catch (error) {
      setConfirmOpen(false)
      setFeedback(errorMessageOf(error))
      refreshDiagnosis()
    }
  }

  return (
    <>
      {diagnosis?.resetNeeded ? (
        <div
          className="ne-demo-storage-alert"
          role="alert"
          data-testid="workbench-demo-storage-alert"
        >
          <span>{WORKBENCH_DEMO_DATA_LABELS.resetNeeded}</span>
          <Button
            ref={alertButtonRef}
            htmlType="button"
            size="small"
            autoInsertSpace={false}
            onClick={() => setConfirmOpen(true)}
          >
            {WORKBENCH_DEMO_DATA_LABELS.reset}
          </Button>
        </div>
      ) : null}
      {feedback !== null && !diagnosis?.resetNeeded ? (
        <p
          ref={feedbackRef}
          tabIndex={-1}
          className="ne-demo-data__status"
          role="status"
          data-testid="workbench-demo-storage-feedback"
        >
          {feedback}
        </p>
      ) : null}
      <DemoDialog
        open={confirmOpen}
        title={WORKBENCH_DEMO_DATA_LABELS.resetConfirmTitle}
        onCancel={() => setConfirmOpen(false)}
        returnFocusTo={alertButtonRef.current}
        focusKey="confirm-reset"
        initialFocusRef={cancelRef}
      >
        <div>
          <p className="ne-workbench__dialog-text">
            将删除当前浏览器中的全部演示数据并恢复初始种子（线索、案件、工作区、对话、成果与版本）。隔离备份、演示身份与登录状态不受影响。
          </p>
          <div className="ne-demo-data__dialog-actions">
            <Button
              ref={cancelRef}
              htmlType="button"
              autoInsertSpace={false}
              onClick={() => setConfirmOpen(false)}
            >
              {WORKBENCH_DEMO_DATA_LABELS.cancel}
            </Button>
            <Button htmlType="button" autoInsertSpace={false} danger onClick={confirmReset}>
              {WORKBENCH_DEMO_DATA_LABELS.confirmReset}
            </Button>
          </div>
        </div>
      </DemoDialog>
    </>
  )
}

export default WorkbenchDemoDataControls
