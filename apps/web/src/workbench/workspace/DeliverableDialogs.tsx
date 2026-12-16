// 成果弹窗（#206、#207、#208 / SPEC §9.2、§9.4、§10.4）：
// - 新建成果：仅当前承办人可编辑态使用，可选 Markdown 文档或固定列核查要点表（table）、
//   标题去空白 1–50 字；创建 0 版空白成果并直接进入编辑态；
// - 重命名当前成果标题：仅改元数据，不生成版本；携带 expectedRevision；
// - 删除历史版本 / 删除空白成果：二次确认；失败保留弹窗并显示可见错误；Esc/取消不提交。
// 沿用 AntD Modal + Form；标题作为可访问名称；Esc 关闭不提交；校验/失败原因可见。
import { useEffect, useId, useRef, useState } from 'react'
import { Button, ConfigProvider, Form, Input, Modal, Select } from 'antd'
import {
  DELIVERABLE_TITLE_MAX,
  DELIVERABLE_VERSION_LIMIT_MESSAGE,
  type CreateDeliverableRequest,
  type Deliverable,
  type DeliverableVersion,
  type DeliverableVersionDeleted,
} from '@ne/contracts'
import {
  useCreateWorkbenchDeliverableMutation,
  useDeleteWorkbenchDeliverableMutation,
  useDeleteWorkbenchDeliverableVersionMutation,
  useRenameWorkbenchDeliverableMutation,
} from '../../api.js'
import { failureOfError, failureText, type Failure } from '../../session/failure.js'

interface NewDeliverableFormValues {
  title: string
  kind: CreateDeliverableRequest['kind']
}

interface RenameDeliverableFormValues {
  title: string
}

function modalErrorText(error: unknown): string {
  const failure = failureOfError(error)
  return failure.message ?? failureText(failure)
}

const titleRules = [
  { required: true, whitespace: true, message: '请输入成果标题' },
  {
    validator: (_rule: unknown, value: unknown) => {
      const trimmed = typeof value === 'string' ? value.trim() : ''
      if (trimmed.length === 0) return Promise.resolve()
      if (trimmed.length > DELIVERABLE_TITLE_MAX) {
        return Promise.reject(
          new Error(`标题去首尾空白后需为 1–${DELIVERABLE_TITLE_MAX} 字`),
        )
      }
      return Promise.resolve()
    },
  },
]

function useModalLifecycle(open: boolean, reset: () => void, onEscape: () => void, onAfterClose?: () => void): void {
  const resetRef = useRef(reset)
  resetRef.current = reset
  const escapeRef = useRef(onEscape)
  escapeRef.current = onEscape
  const afterCloseRef = useRef(onAfterClose)
  afterCloseRef.current = onAfterClose
  useEffect(() => {
    if (!open) return
    resetRef.current()
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      escapeRef.current()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      afterCloseRef.current?.()
    }
  }, [open])
}

// ---------- 新建成果 ----------

export interface NewDeliverableModalProps {
  readonly open: boolean
  readonly workspaceId: string
  readonly onCancel: () => void
  readonly onCreated: (deliverable: Deliverable) => void
  readonly onAfterClose?: () => void
}

export function NewDeliverableModal({
  open,
  workspaceId,
  onCancel,
  onCreated,
  onAfterClose,
}: NewDeliverableModalProps) {
  const formId = useId()
  const [form] = Form.useForm<NewDeliverableFormValues>()
  const [createDeliverable, { isLoading }] = useCreateWorkbenchDeliverableMutation()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const handleSubmit = async (values: NewDeliverableFormValues): Promise<void> => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitError(null)
    try {
      const created = await createDeliverable({
        workspaceId,
        body: { title: values.title.trim(), kind: values.kind },
      }).unwrap()
      submittingRef.current = false
      onCreated(created)
    } catch (caught) {
      submittingRef.current = false
      setSubmitError(modalErrorText(caught))
    }
  }

  const handleCancel = (): void => {
    if (submittingRef.current) return
    onCancel()
  }

  useModalLifecycle(
    open,
    () => {
      setSubmitError(null)
      submittingRef.current = false
      form.resetFields()
      form.setFieldsValue({ kind: 'markdown', title: '' })
    },
    handleCancel,
    onAfterClose,
  )

  if (!open) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title="新建成果"
        okText="创建"
        cancelText="取消"
        confirmLoading={isLoading}
        onOk={() => form.submit()}
        onCancel={handleCancel}
        okButtonProps={{ autoInsertSpace: false }}
        cancelButtonProps={{ autoInsertSpace: false }}
        width={520}
      >
        <Form
          form={form}
          name={formId}
          layout="vertical"
          initialValues={{ kind: 'markdown', title: '' }}
          onFinish={(values) => void handleSubmit(values)}
          data-testid="deliverable-new-form"
        >
          <Form.Item
            name="kind"
            label="类型"
            rules={[{ required: true, message: '请选择成果类型' }]}
          >
            <Select
              options={[
                { value: 'markdown', label: 'Markdown 文档' },
                { value: 'table', label: '核查要点表（表格）' },
              ]}
              aria-label="成果类型"
            />
          </Form.Item>
          <Form.Item name="title" label="标题" rules={titleRules}>
            <Input placeholder="请输入成果标题" autoComplete="off" />
          </Form.Item>
          {submitError ? (
            <p className="ne-workbench__modal-error" role="alert">
              {submitError}
            </p>
          ) : null}
        </Form>
      </Modal>
    </ConfigProvider>
  )
}

// ---------- 重命名成果 ----------

export interface RenameDeliverableModalProps {
  readonly open: boolean
  readonly deliverableId: string
  readonly currentTitle: string
  readonly expectedRevision: number
  readonly onCancel: () => void
  readonly onRenamed: (deliverable: Deliverable) => void
  readonly onConflict?: (failure: Failure) => void
  readonly onAfterClose?: () => void
}

export function RenameDeliverableModal({
  open,
  deliverableId,
  currentTitle,
  expectedRevision,
  onCancel,
  onRenamed,
  onConflict,
  onAfterClose,
}: RenameDeliverableModalProps) {
  const formId = useId()
  const [form] = Form.useForm<RenameDeliverableFormValues>()
  const [renameDeliverable, { isLoading }] = useRenameWorkbenchDeliverableMutation()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const handleSubmit = async (values: RenameDeliverableFormValues): Promise<void> => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitError(null)
    try {
      const updated = await renameDeliverable({
        deliverableId,
        body: { title: values.title.trim(), expectedRevision },
      }).unwrap()
      submittingRef.current = false
      onRenamed(updated)
    } catch (caught) {
      submittingRef.current = false
      const failure = failureOfError(caught)
      setSubmitError(failure.message ?? failureText(failure))
      if (failure.status === 409 && onConflict) onConflict(failure)
    }
  }

  const handleCancel = (): void => {
    if (submittingRef.current) return
    onCancel()
  }

  useModalLifecycle(
    open,
    () => {
      setSubmitError(null)
      submittingRef.current = false
      form.resetFields()
      form.setFieldsValue({ title: currentTitle })
    },
    handleCancel,
    onAfterClose,
  )

  if (!open) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title="重命名成果"
        okText="保存"
        cancelText="取消"
        confirmLoading={isLoading}
        onOk={() => form.submit()}
        onCancel={handleCancel}
        okButtonProps={{ autoInsertSpace: false }}
        cancelButtonProps={{ autoInsertSpace: false }}
        width={480}
      >
        <Form
          form={form}
          name={formId}
          layout="vertical"
          initialValues={{ title: currentTitle }}
          onFinish={(values) => void handleSubmit(values)}
          data-testid="deliverable-rename-form"
        >
          <Form.Item name="title" label="标题" rules={titleRules}>
            <Input placeholder="请输入成果标题" autoComplete="off" />
          </Form.Item>
          {submitError ? (
            <p className="ne-workbench__modal-error" role="alert">
              {submitError}
            </p>
          ) : null}
        </Form>
      </Modal>
    </ConfigProvider>
  )
}


// ---------- 删除历史版本（二次确认） ----------

export interface DeleteDeliverableVersionModalProps {
  readonly open: boolean
  readonly deliverableId: string
  readonly version: Pick<DeliverableVersion, 'id' | 'versionNumber' | 'note' | 'corrupted'> | null
  readonly expectedRevision: number
  readonly onCancel: () => void
  readonly onDeleted: (result: DeliverableVersionDeleted) => void
  readonly onConflict?: (failure: Failure) => void
  readonly onAfterClose?: () => void
}

export function DeleteDeliverableVersionModal({
  open,
  deliverableId,
  version,
  expectedRevision,
  onCancel,
  onDeleted,
  onConflict,
  onAfterClose,
}: DeleteDeliverableVersionModalProps) {
  const [deleteVersion, { isLoading }] = useDeleteWorkbenchDeliverableVersionMutation()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)
  const visible = open && version !== null

  const handleCancel = (): void => {
    if (submittingRef.current) return
    onCancel()
  }

  useModalLifecycle(
    visible,
    () => {
      setSubmitError(null)
      submittingRef.current = false
    },
    handleCancel,
    onAfterClose,
  )

  const handleConfirm = async (): Promise<void> => {
    if (version === null || submittingRef.current) return
    submittingRef.current = true
    setSubmitError(null)
    try {
      const result = await deleteVersion({
        deliverableId,
        versionId: version.id,
        body: { expectedRevision },
      }).unwrap()
      submittingRef.current = false
      onDeleted(result)
    } catch (caught) {
      submittingRef.current = false
      const failure = failureOfError(caught)
      setSubmitError(failure.message ?? failureText(failure))
      if (failure.status === 409 || failure.status === 404 || failure.status === 403) {
        onConflict?.(failure)
      }
    }
  }

  if (!visible) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title="删除历史版本"
        okText="确认删除"
        cancelText="取消"
        confirmLoading={isLoading}
        onOk={() => void handleConfirm()}
        onCancel={handleCancel}
        okButtonProps={{ autoInsertSpace: false, danger: true }}
        cancelButtonProps={{ autoInsertSpace: false }}
        width={460}
      >
        <p className="ne-deliverable-confirm-text">
          {version.corrupted === true
            ? `确认删除已损坏的 v${version.versionNumber}？删除后版本号不会复用，历史版本不可恢复。`
            : `确认删除 v${version.versionNumber}${
                version.note ? `（${version.note}）` : ''
              }？删除后版本号不会复用，历史版本不可恢复。`}
        </p>
        {submitError ? (
          <p className="ne-workbench__modal-error" role="alert" data-testid="delete-version-error">
            {submitError}
          </p>
        ) : null}
      </Modal>
    </ConfigProvider>
  )
}

// ---------- 删除手动新建空白成果（二次确认） ----------

export interface DeleteDeliverableModalProps {
  readonly open: boolean
  readonly deliverableId: string
  readonly title: string
  readonly expectedRevision: number
  readonly onCancel: () => void
  readonly onDeleted: (deliverableId: string) => void
  readonly onConflict?: (failure: Failure) => void
  readonly onAfterClose?: () => void
}

export function DeleteDeliverableModal({
  open,
  deliverableId,
  title,
  expectedRevision,
  onCancel,
  onDeleted,
  onConflict,
  onAfterClose,
}: DeleteDeliverableModalProps) {
  const [deleteDeliverable, { isLoading }] = useDeleteWorkbenchDeliverableMutation()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const handleCancel = (): void => {
    if (submittingRef.current) return
    onCancel()
  }

  useModalLifecycle(
    open,
    () => {
      setSubmitError(null)
      submittingRef.current = false
    },
    handleCancel,
    onAfterClose,
  )

  const handleConfirm = async (): Promise<void> => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitError(null)
    try {
      const result = await deleteDeliverable({
        deliverableId,
        body: { expectedRevision },
      }).unwrap()
      submittingRef.current = false
      onDeleted(result.id)
    } catch (caught) {
      submittingRef.current = false
      const failure = failureOfError(caught)
      setSubmitError(failure.message ?? failureText(failure))
      if (failure.status === 409 || failure.status === 404 || failure.status === 403) {
        onConflict?.(failure)
      }
    }
  }

  if (!open) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title="删除成果"
        okText="确认删除"
        cancelText="取消"
        confirmLoading={isLoading}
        onOk={() => void handleConfirm()}
        onCancel={handleCancel}
        okButtonProps={{ autoInsertSpace: false, danger: true }}
        cancelButtonProps={{ autoInsertSpace: false }}
        width={480}
      >
        <p className="ne-deliverable-confirm-text">
          确认删除空白成果《{title}》？删除后不可恢复，已有版本的成果不可整份删除。
        </p>
        {submitError ? (
          <p className="ne-workbench__modal-error" role="alert" data-testid="delete-deliverable-error">
            {submitError}
          </p>
        ) : null}
      </Modal>
    </ConfigProvider>
  )
}

// ---------- 版本冲突三选一（#215） ----------

export interface VersionConflictModalProps {
  readonly open: boolean
  readonly baseVersionNumber: number
  readonly latestVersionNumber: number
  readonly limitReached: boolean
  readonly saving?: boolean
  readonly error: string | null
  readonly onKeepMineAsNew: () => void
  readonly onDiscardAndLoadLatest: () => void
  readonly onCancel: () => void
  readonly onAfterClose?: () => void
}

type ConflictPhase = 'choose' | 'confirm-discard'

export function VersionConflictModal({
  open,
  baseVersionNumber,
  latestVersionNumber,
  limitReached,
  saving = false,
  error,
  onKeepMineAsNew,
  onDiscardAndLoadLatest,
  onCancel,
  onAfterClose,
}: VersionConflictModalProps) {
  const [phase, setPhase] = useState<ConflictPhase>('choose')
  const contentRef = useRef<HTMLDivElement>(null)
  const cancelRef = useRef<HTMLButtonElement | HTMLAnchorElement | null>(null)
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel
  const onAfterCloseRef = useRef(onAfterClose)
  onAfterCloseRef.current = onAfterClose
  const limitReasonId = useId()

  useEffect(() => {
    if (!open) return
    setPhase('choose')
    const fallbackTrigger =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null
    cancelRef.current?.focus()
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCancelRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const root = contentRef.current
      if (root === null) return
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]):not([aria-disabled="true"]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      )
      if (focusables.length === 0) {
        event.preventDefault()
        return
      }
      const first = focusables[0]!
      const last = focusables[focusables.length - 1]!
      const active = document.activeElement
      if (!root.contains(active)) {
        event.preventDefault()
        first.focus()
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
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      onAfterCloseRef.current?.()
      if (fallbackTrigger !== null && fallbackTrigger.isConnected) fallbackTrigger.focus()
    }
  }, [open])

  if (!open) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title="版本冲突"
        footer={null}
        keyboard={false}
        maskClosable={false}
        onCancel={() => onCancelRef.current()}
        width={520}
      >
        <div ref={contentRef} data-testid="deliverable-conflict-dialog">
          {phase === 'choose' ? (
            <>
              <p className="ne-deliverable-confirm-text">
                该成果已在其他标签页更新至 v{latestVersionNumber}（你当前基于 v
                {baseVersionNumber} 编辑）。请选择处理方式，不会自动合并或静默覆盖最新版本。
              </p>
              {limitReached ? (
                <p
                  id={limitReasonId}
                  className="ne-deliverable-save-reason"
                  role="note"
                  data-testid="deliverable-conflict-limit-reason"
                >
                  {DELIVERABLE_VERSION_LIMIT_MESSAGE}
                </p>
              ) : null}
              {error !== null ? (
                <p
                  className="ne-workbench__modal-error"
                  role="alert"
                  data-testid="deliverable-conflict-error"
                >
                  {error}
                </p>
              ) : null}
              <div className="ne-workbench__dialog-actions">
                <Button
                  htmlType="button"
                  autoInsertSpace={false}
                  type="primary"
                  loading={saving}
                  disabled={limitReached || saving}
                  aria-describedby={limitReached ? limitReasonId : undefined}
                  onClick={onKeepMineAsNew}
                >
                  保留我的修改并另存为新版本
                </Button>
                <Button
                  htmlType="button"
                  autoInsertSpace={false}
                  danger
                  disabled={saving}
                  onClick={() => setPhase('confirm-discard')}
                >
                  放弃我的修改并加载最新版本
                </Button>
                <Button
                  htmlType="button"
                  autoInsertSpace={false}
                  ref={cancelRef}
                  disabled={saving}
                  onClick={() => onCancelRef.current()}
                >
                  取消
                </Button>
              </div>
            </>
          ) : (
            <div data-testid="deliverable-conflict-discard-confirm">
              <p className="ne-deliverable-confirm-text">
                确认放弃我的修改并加载最新版本 v{latestVersionNumber}？未保存的修改与本地草稿将被丢弃，最新版本内容将被加载。
              </p>
              {error !== null ? (
                <p
                  className="ne-workbench__modal-error"
                  role="alert"
                  data-testid="deliverable-conflict-error"
                >
                  {error}
                </p>
              ) : null}
              <div className="ne-workbench__dialog-actions">
                <Button
                  htmlType="button"
                  autoInsertSpace={false}
                  danger
                  autoFocus
                  loading={saving}
                  onClick={onDiscardAndLoadLatest}
                >
                  确认放弃并加载最新版本
                </Button>
                <Button
                  htmlType="button"
                  autoInsertSpace={false}
                  disabled={saving}
                  onClick={() => setPhase('choose')}
                >
                  返回
                </Button>
              </div>
            </div>
          )}
        </div>
      </Modal>
    </ConfigProvider>
  )
}
