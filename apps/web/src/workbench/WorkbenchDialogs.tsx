// 工作台操作弹窗（#202 / SPEC §6.5、§10.4）：
// - 统一 AntD Modal + Form；标题作为可访问名称；表单实例经 useId() 保证 DOM id 唯一；
// - 提交 loading 防重；失败保持弹窗并显示原因；409 状态冲突交父级提示并关闭刷新；
// - Esc 关闭不提交；关闭/确认后由父级把焦点归还触发按钮；
// - 校验信息由 antd Form.Item 以可见文字 + aria-describedby 关联到控件。
import { useEffect, useId, useRef, useState } from 'react'
import { Button, ConfigProvider, Form, Input, Modal, Radio, Select } from 'antd'
import {
  CLUE_SOURCE_LABELS,
  CLUE_SOURCES,
  DEMO_ROLE_LABELS,
  type ClueRecord,
  type CreateClueRequest,
  type DemoActor,
} from '@ne/contracts'
import {
  useAssignWorkbenchClueMutation,
  useCreateWorkbenchClueMutation,
  useGetWorkbenchAssignableUsersQuery,
  useReturnWorkbenchClueToUnassignedMutation,
} from '../api.js'
import { failureOfError, failureText, type Failure } from '../session/failure.js'

function modalErrorText(failure: Failure): string {
  if (
    failure.status === 0 ||
    failure.status === 401 ||
    failure.status === 429 ||
    failure.status >= 500
  ) {
    return failureText(failure)
  }
  return failure.message ?? failureText(failure)
}

function isStateConflict(failure: Failure): boolean {
  return failure.status === 409
}

function useModalOpenLifecycle(
  open: boolean,
  reset: () => void,
  onEscape: () => void,
  onAfterClose?: () => void,
): void {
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

// ---------- 模拟接收线索 ----------

interface SimulateReceiveFormValues {
  title: string
  source: CreateClueRequest['source']
  description: string
  region?: string
  sourceDetail?: string
}

export interface SimulateReceiveClueModalProps {
  open: boolean
  onCancel: () => void
  onSuccess: (clue: ClueRecord) => void
  onConflict?: () => void
  onAfterClose?: () => void
}

export function SimulateReceiveClueModal({
  open,
  onCancel,
  onSuccess,
  onConflict,
  onAfterClose,
}: SimulateReceiveClueModalProps) {
  const formId = useId()
  const [form] = Form.useForm<SimulateReceiveFormValues>()
  const [createClue, { isLoading }] = useCreateWorkbenchClueMutation()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const handleSubmit = async (values: SimulateReceiveFormValues): Promise<void> => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitError(null)
    const title = values.title.trim()
    const description = values.description.trim()
    const region = values.region?.trim() ?? ''
    const sourceDetail = values.sourceDetail?.trim() ?? ''
    try {
      const created = await createClue({
        title,
        source: values.source,
        description,
        ...(region.length > 0 ? { region } : {}),
        ...(sourceDetail.length > 0 ? { sourceDetail } : {}),
      }).unwrap()
      submittingRef.current = false
      onSuccess(created)
    } catch (caught) {
      submittingRef.current = false
      const failure = failureOfError(caught)
      if (isStateConflict(failure) && onConflict) {
        onConflict()
        return
      }
      setSubmitError(modalErrorText(failure))
    }
  }

  const handleCancel = (): void => {
    if (submittingRef.current) return
    onCancel()
  }

  useModalOpenLifecycle(
    open,
    () => {
      setSubmitError(null)
      submittingRef.current = false
      form.resetFields()
    },
    handleCancel,
    onAfterClose,
  )

  if (!open) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
    <Modal
      open
      title="模拟接收线索"
      okText="确认接收"
      cancelText="取消"
      confirmLoading={isLoading}
      onOk={() => form.submit()}
      onCancel={handleCancel}
      okButtonProps={{ autoInsertSpace: false }}
      cancelButtonProps={{ autoInsertSpace: false }}
      width={560}
    >
      <Form
        form={form}
        name={formId}
        layout="vertical"
        onFinish={(values) => void handleSubmit(values)}
        data-testid="workbench-simulate-form"
      >
        <Form.Item
          name="title"
          label="标题"
          rules={[
            { required: true, whitespace: true, message: '请输入标题' },
            { max: 200, message: '标题不能超过 200 字' },
          ]}
        >
          <Input placeholder="请输入线索标题" />
        </Form.Item>
        <Form.Item
          name="source"
          label="线索来源"
          rules={[{ required: true, message: '请选择线索来源' }]}
        >
          <Select
            placeholder="请选择"
            options={CLUE_SOURCES.map((source) => ({
              value: source,
              label: CLUE_SOURCE_LABELS[source],
            }))}
          />
        </Form.Item>
        <Form.Item
          name="description"
          label="简要描述"
          rules={[
            { required: true, whitespace: true, message: '请输入简要描述' },
            { max: 2000, message: '简要描述不能超过 2000 字' },
          ]}
        >
          <Input.TextArea rows={4} placeholder="请输入线索简要描述" />
        </Form.Item>
        <Form.Item
          name="region"
          label="涉及区域"
          rules={[{ max: 100, message: '涉及区域不能超过 100 字' }]}
        >
          <Input placeholder="选填，如越秀区" />
        </Form.Item>
        <Form.Item
          name="sourceDetail"
          label="来源说明"
          rules={[{ max: 100, message: '来源说明不能超过 100 字' }]}
        >
          <Input placeholder="选填，来源为「其他」时填写渠道说明" />
        </Form.Item>
      </Form>
      {submitError ? (
        <div className="ne-workbench__modal-error" role="alert">
          {submitError}
        </div>
      ) : null}
    </Modal>
    </ConfigProvider>
  )
}

// ---------- 分派 / 转派共用单人候选弹窗 ----------

export interface AssignClueModalTarget {
  readonly id: string
  readonly clueNo: string
  readonly title: string
  readonly revision: number
  readonly currentAssigneeId?: string | null
}

export interface AssignClueModalProps {
  open: boolean
  clue: AssignClueModalTarget | null
  /** 转派模式展示转派说明；分派/转派共用同一承办人目录与单选控件 */
  mode?: 'assign' | 'reassign'
  onCancel: () => void
  onSuccess: (clue: ClueRecord, assignee: DemoActor) => void
  onConflict: () => void
  onAfterClose?: () => void
}

interface AssignFormValues {
  assigneeId: string
}

export function AssignClueModal({
  open,
  clue,
  mode = 'assign',
  onCancel,
  onSuccess,
  onConflict,
  onAfterClose,
}: AssignClueModalProps) {
  const formId = useId()
  const [form] = Form.useForm<AssignFormValues>()
  const [assignClue, { isLoading }] = useAssignWorkbenchClueMutation()
  const usersQuery = useGetWorkbenchAssignableUsersQuery(undefined, { skip: !open })
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const users = usersQuery.data ?? []
  const title = mode === 'reassign' ? '转派线索' : '分派线索'

  const handleSubmit = async (values: AssignFormValues): Promise<void> => {
    if (submittingRef.current || !clue) return
    submittingRef.current = true
    setSubmitError(null)
    const selected = users.find((actor) => actor.id === values.assigneeId)
    if (!selected) {
      submittingRef.current = false
      setSubmitError('请选择有效承办人')
      return
    }
    try {
      const updated = await assignClue({
        clueId: clue.id,
        body: { assigneeId: values.assigneeId, expectedRevision: clue.revision },
      }).unwrap()
      submittingRef.current = false
      onSuccess(updated, selected)
    } catch (caught) {
      submittingRef.current = false
      const failure = failureOfError(caught)
      if (isStateConflict(failure)) {
        onConflict()
        return
      }
      setSubmitError(modalErrorText(failure))
    }
  }

  const handleCancel = (): void => {
    if (submittingRef.current) return
    onCancel()
  }

  useModalOpenLifecycle(
    open,
    () => {
      setSubmitError(null)
      submittingRef.current = false
      form.resetFields()
    },
    handleCancel,
    onAfterClose,
  )

  if (!open) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
    <Modal
      open
      title={title}
      okText={mode === 'reassign' ? '确认转派' : '确认分派'}
      cancelText="取消"
      confirmLoading={isLoading}
      onOk={() => form.submit()}
      onCancel={handleCancel}
      okButtonProps={{ autoInsertSpace: false }}
      cancelButtonProps={{ autoInsertSpace: false }}
      width={520}
    >
      {mode === 'reassign' ? (
        <p className="ne-workbench__hint">
          转派后原承办人立即失去访问权，已保存对话与成果随工作区交接，未保存草稿不交接。
        </p>
      ) : null}
      {clue ? (
        <p className="ne-workbench__modal-target">
          {clue.clueNo} {clue.title}
        </p>
      ) : null}
      <Form
        form={form}
        name={formId}
        layout="vertical"
        onFinish={(values) => void handleSubmit(values)}
        data-testid="workbench-assign-form"
      >
        <Form.Item
          name="assigneeId"
          label="承办人"
          rules={[{ required: true, message: '请选择承办人' }]}
        >
          <Radio.Group className="ne-workbench__assignee-options">
            {users.map((actor) => {
              const isCurrent =
                clue?.currentAssigneeId !== undefined &&
                clue.currentAssigneeId !== null &&
                actor.id === clue.currentAssigneeId
              return (
                <Radio key={actor.id} value={actor.id} disabled={isCurrent}>
                  {actor.displayName}（{DEMO_ROLE_LABELS[actor.demoRole]}）
                  {isCurrent ? '（当前承办人）' : ''}
                </Radio>
              )
            })}
          </Radio.Group>
        </Form.Item>
      </Form>
      {usersQuery.isFetching ? (
        <p className="ne-workbench__hint" role="status">
          正在加载承办人目录…
        </p>
      ) : null}
      {usersQuery.isError ? (
        <div className="ne-workbench__modal-error" role="alert">
          承办人目录加载失败，请稍后重试。
          <Button
            htmlType="button"
            size="small"
            autoInsertSpace={false}
            onClick={() => void usersQuery.refetch()}
          >
            重试
          </Button>
        </div>
      ) : null}
      {submitError ? (
        <div className="ne-workbench__modal-error" role="alert">
          {submitError}
        </div>
      ) : null}
    </Modal>
    </ConfigProvider>
  )
}

// ---------- 退回未分派 ----------

export interface ReturnToUnassignedModalTarget {
  readonly id: string
  readonly clueNo: string
  readonly title: string
  readonly revision: number
}

export interface ReturnToUnassignedModalProps {
  open: boolean
  clue: ReturnToUnassignedModalTarget | null
  onCancel: () => void
  onSuccess: (clue: ClueRecord) => void
  onConflict: () => void
  onAfterClose?: () => void
}

export function ReturnToUnassignedModal({
  open,
  clue,
  onCancel,
  onSuccess,
  onConflict,
  onAfterClose,
}: ReturnToUnassignedModalProps) {
  const formId = useId()
  const [form] = Form.useForm<Record<string, never>>()
  const [returnToUnassigned, { isLoading }] = useReturnWorkbenchClueToUnassignedMutation()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const handleSubmit = async (): Promise<void> => {
    if (submittingRef.current || !clue) return
    submittingRef.current = true
    setSubmitError(null)
    try {
      const updated = await returnToUnassigned({
        clueId: clue.id,
        body: { expectedRevision: clue.revision },
      }).unwrap()
      submittingRef.current = false
      onSuccess(updated)
    } catch (caught) {
      submittingRef.current = false
      const failure = failureOfError(caught)
      if (isStateConflict(failure)) {
        onConflict()
        return
      }
      setSubmitError(modalErrorText(failure))
    }
  }

  const handleCancel = (): void => {
    if (submittingRef.current) return
    onCancel()
  }

  useModalOpenLifecycle(
    open,
    () => {
      setSubmitError(null)
      submittingRef.current = false
    },
    handleCancel,
    onAfterClose,
  )

  if (!open) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
    <Modal
      open
      title="退回未分派"
      okText="确认退回"
      cancelText="取消"
      confirmLoading={isLoading}
      onOk={() => form.submit()}
      onCancel={handleCancel}
      okButtonProps={{ autoInsertSpace: false, danger: true }}
      cancelButtonProps={{ autoInsertSpace: false }}
      width={480}
    >
      <Form
        form={form}
        name={formId}
        layout="vertical"
        onFinish={() => void handleSubmit()}
        data-testid="workbench-return-form"
      >
        <p className="ne-workbench__modal-confirm-text">
          确认将线索 {clue?.clueNo}「{clue?.title}」退回未分派？退回后将清空承办人，恢复为仅主管可见，原承办人将失去访问权。
        </p>
      </Form>
      {submitError ? (
        <div className="ne-workbench__modal-error" role="alert">
          {submitError}
        </div>
      ) : null}
    </Modal>
    </ConfigProvider>
  )
}
