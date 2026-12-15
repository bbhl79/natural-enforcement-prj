// 成果弹窗（#206、#207、#208 / SPEC §9.2、§9.4、§10.4）：
// - 新建成果：仅当前承办人可编辑态使用，可选 Markdown 文档或固定列核查要点表（table）、
//   标题去空白 1–50 字；创建 0 版空白成果并直接进入编辑态；
// - 重命名当前成果标题：仅改元数据，不生成版本；携带 expectedRevision；
// - 删除历史版本 / 删除空白成果：二次确认；失败保留弹窗并显示可见错误；Esc/取消不提交。
// 沿用 AntD Modal + Form；标题作为可访问名称；Esc 关闭不提交；校验/失败原因可见。
import { useEffect, useId, useRef, useState } from 'react'
import { ConfigProvider, Form, Input, Modal, Select } from 'antd'
import {
  DELIVERABLE_TITLE_MAX,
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
import { failureOfError, failureText } from '../../session/failure.js'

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
  readonly onConflict?: () => void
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
      if (failure.status === 409 && onConflict) onConflict()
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
  readonly onConflict?: () => void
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
        onConflict?.()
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
  readonly onConflict?: () => void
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
        onConflict?.()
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
