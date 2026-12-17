// 工作台操作弹窗（#202 / SPEC §6.5、§10.4）：
// - 统一 AntD Modal + Form；标题作为可访问名称；表单实例经 useId() 保证 DOM id 唯一；
// - 提交 loading 防重；失败保持弹窗并显示原因；409 状态冲突交父级提示并关闭刷新；
// - Esc 关闭不提交；关闭/确认后由父级把焦点归还触发按钮；
// - 校验信息由 antd Form.Item 以可见文字 + aria-describedby 关联到控件。
import { useEffect, useId, useRef, useState } from 'react'
import { Button, ConfigProvider, Form, Input, Modal, Radio, Select } from 'antd'
import {
  CLUE_CLOSE_DISPOSITION_LABELS,
  CLUE_CLOSE_REASON_LABELS,
  CLUE_SOURCE_LABELS,
  CLUE_SOURCES,
  DEMO_ROLE_LABELS,
  type CaseRecord,
  type ClueCloseDisposition,
  type ClueCloseReason,
  type ClueRecord,
  type CreateClueRequest,
  type DemoActor,
  type SupervisionRecord,
  type SupervisionTargetType,
} from '@ne/contracts'
import {
  useAppendWorkbenchSupervisionMutation,
  useAssignWorkbenchClueMutation,
  useCloseWorkbenchClueMutation,
  useConvertWorkbenchClueToCaseMutation,
  useCreateWorkbenchClueMutation,
  useGetWorkbenchAssignableUsersQuery,
  useGetWorkbenchSupervisionsQuery,
  useReassignWorkbenchCaseMutation,
  useReassignWorkbenchClueMutation,
  useReturnWorkbenchClueToUnassignedMutation,
} from '../api.js'
import { failureOfError, failureText, type Failure } from '../session/failure.js'
import { SupervisionHistoryList } from './SupervisionHistory.js'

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
  /** 转派目标类型：默认线索；案件转派走案件端点 */
  readonly targetType?: 'clue' | 'case'
}

export interface AssignClueModalProps {
  open: boolean
  clue: AssignClueModalTarget | null
  /** 转派模式展示转派说明；分派/转派共用同一承办人目录与单选控件 */
  mode?: 'assign' | 'reassign'
  onCancel: () => void
  onSuccess: (clue: ClueRecord | CaseRecord, assignee: DemoActor) => void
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
  const [assignClue, { isLoading: assigning }] = useAssignWorkbenchClueMutation()
  const [reassignClue, { isLoading: reassigningClue }] = useReassignWorkbenchClueMutation()
  const [reassignCase, { isLoading: reassigningCase }] = useReassignWorkbenchCaseMutation()
  const usersQuery = useGetWorkbenchAssignableUsersQuery(undefined, { skip: !open })
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const users = usersQuery.data ?? []
  const targetType = clue?.targetType ?? 'clue'
  const title =
    mode === 'reassign' ? (targetType === 'case' ? '转派案件' : '转派线索') : '分派线索'
  const isLoading = assigning || reassigningClue || reassigningCase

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
    const body = { assigneeId: values.assigneeId, expectedRevision: clue.revision }
    try {
      let updated: ClueRecord | CaseRecord
      if (mode === 'reassign') {
        updated =
          targetType === 'case'
            ? await reassignCase({ caseId: clue.id, body }).unwrap()
            : await reassignClue({ clueId: clue.id, body }).unwrap()
      } else {
        updated = await assignClue({ clueId: clue.id, body }).unwrap()
      }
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

// ---------- 确认转案（仅主管、仅 verifying） ----------

/** 已锁定的确认转案说明：转案 ≠ 正式立案，不表示立案审批已通过。 */
export const CONVERT_TO_CASE_NOTICE =
  '转案不等于正式立案，不表示立案审批已通过；将在当前工作区创建案件，默认沿用原承办人'

export interface ConvertClueToCaseModalTarget {
  readonly id: string
  readonly clueNo: string
  readonly title: string
  readonly revision: number
}

export interface ConvertClueToCaseModalProps {
  open: boolean
  clue: ConvertClueToCaseModalTarget | null
  onCancel: () => void
  onSuccess: (caseRecord: CaseRecord) => void
  /** 409 状态冲突；记录已转案时携带既有案件标识，未转案为 null */
  onConflict: (caseId: string | null) => void
  onAfterClose?: () => void
}

function conflictCaseIdOf(caught: unknown): string | null {
  if (typeof caught !== 'object' || caught === null) return null
  const data = (caught as { data?: unknown }).data
  if (typeof data !== 'object' || data === null) return null
  const caseId = (data as { caseId?: unknown }).caseId
  return typeof caseId === 'string' && caseId.length > 0 ? caseId : null
}

export function ConvertToCaseModal({
  open,
  clue,
  onCancel,
  onSuccess,
  onConflict,
  onAfterClose,
}: ConvertClueToCaseModalProps) {
  const [convertToCase, { isLoading }] = useConvertWorkbenchClueToCaseMutation()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const handleSubmit = async (): Promise<void> => {
    if (submittingRef.current || !clue) return
    submittingRef.current = true
    setSubmitError(null)
    try {
      const created = await convertToCase({
        clueId: clue.id,
        body: { expectedRevision: clue.revision },
      }).unwrap()
      submittingRef.current = false
      onSuccess(created)
    } catch (caught) {
      submittingRef.current = false
      const failure = failureOfError(caught)
      if (isStateConflict(failure)) {
        onConflict(conflictCaseIdOf(caught))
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

  if (!open || !clue) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title="确认转案"
        okText="确认转案"
        cancelText="取消"
        confirmLoading={isLoading}
        onOk={() => void handleSubmit()}
        onCancel={handleCancel}
        okButtonProps={{ autoInsertSpace: false }}
        cancelButtonProps={{ autoInsertSpace: false }}
        width={520}
      >
        <p className="ne-workbench__modal-target">
          {clue.clueNo} {clue.title}
        </p>
        <p className="ne-workbench__modal-confirm-text">
          确认将线索 {clue.clueNo}「{clue.title}」转为案件？
        </p>
        <p className="ne-workbench__modal-confirm-text">{CONVERT_TO_CASE_NOTICE}</p>
        <p className="ne-workbench__hint">
          工作区编号、全部对话、成果与历史版本将原样沿用，不复制、不换 ID。
        </p>
        {submitError ? (
          <div className="ne-workbench__modal-error" role="alert">
            {submitError}
          </div>
        ) : null}
      </Modal>
    </ConfigProvider>
  )
}

// ---------- 线索结案（理由 + 去向联动校验） ----------

export const CLUE_CLOSE_CONFIRM_TEXT_WITH_WORKSPACE =
  '结案后工作区、对话与成果转为只读，不可再督办、转派或转案'
export const CLUE_CLOSE_CONFIRM_TEXT_WITHOUT_WORKSPACE =
  '结案后详情只读，不可再分派、转派或督办'

export interface CloseClueModalTarget {
  readonly id: string
  readonly clueNo: string
  readonly title: string
  readonly revision: number
  readonly hasWorkspace: boolean
}

export interface CloseClueModalProps {
  open: boolean
  clue: CloseClueModalTarget | null
  onCancel: () => void
  onSuccess: (clue: ClueRecord) => void
  onConflict: () => void
  onAfterClose?: () => void
}

interface CloseClueFormValues {
  reasonKind: ClueCloseReason['kind']
  reasonNote?: string
  dispositionKind: ClueCloseDisposition['kind']
  transferredDetail?: string
  mergedDetail?: string
}

export function CloseClueModal({
  open,
  clue,
  onCancel,
  onSuccess,
  onConflict,
  onAfterClose,
}: CloseClueModalProps) {
  const formId = useId()
  const [form] = Form.useForm<CloseClueFormValues>()
  const reasonKind = Form.useWatch('reasonKind', form)
  const dispositionKind = Form.useWatch('dispositionKind', form)
  const [closeClue, { isLoading }] = useCloseWorkbenchClueMutation()
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)

  const handleSubmit = async (values: CloseClueFormValues): Promise<void> => {
    if (submittingRef.current || !clue) return
    const reason: ClueCloseReason =
      values.reasonKind === 'other'
        ? { kind: 'other', note: (values.reasonNote ?? '').trim() }
        : { kind: values.reasonKind, note: null }
    let disposition: ClueCloseDisposition
    if (values.dispositionKind === 'transferred') {
      disposition = {
        kind: 'transferred',
        detail: (values.transferredDetail ?? '').trim(),
      }
    } else if (values.dispositionKind === 'merged') {
      const detail = (values.mergedDetail ?? '').trim()
      disposition = { kind: 'merged', detail: detail.length > 0 ? detail : null }
    } else {
      disposition = { kind: values.dispositionKind, detail: null }
    }
    if (reason.kind === 'other' && (reason.note === null || reason.note.length === 0)) return
    if (
      disposition.kind === 'transferred' &&
      (disposition.detail === null || disposition.detail.length === 0)
    ) {
      return
    }
    submittingRef.current = true
    setSubmitError(null)
    try {
      const updated = await closeClue({
        clueId: clue.id,
        body: { reason, disposition, expectedRevision: clue.revision },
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
      form.resetFields()
    },
    handleCancel,
    onAfterClose,
  )

  if (!open || !clue) return null

  const confirmText = clue.hasWorkspace
    ? CLUE_CLOSE_CONFIRM_TEXT_WITH_WORKSPACE
    : CLUE_CLOSE_CONFIRM_TEXT_WITHOUT_WORKSPACE

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title="线索结案"
        okText="确认结案"
        cancelText="取消"
        confirmLoading={isLoading}
        onOk={() => form.submit()}
        onCancel={handleCancel}
        okButtonProps={{ autoInsertSpace: false, danger: true }}
        cancelButtonProps={{ autoInsertSpace: false }}
        width={560}
      >
        <p className="ne-workbench__modal-target">
          {clue.clueNo} {clue.title}
        </p>
        <p
          className="ne-workbench__modal-confirm-text"
          data-testid="clue-close-confirm-text"
        >
          {confirmText}
        </p>
        <Form
          form={form}
          name={formId}
          layout="vertical"
          onFinish={(values) => void handleSubmit(values)}
          data-testid="workbench-clue-close-form"
        >
          <Form.Item
            name="reasonKind"
            label="结案理由"
            rules={[{ required: true, message: '请选择结案理由' }]}
          >
            <Radio.Group className="ne-workbench__assignee-options">
              {(['invalid', 'duplicate', 'other'] as const).map((kind) => (
                <Radio key={kind} value={kind}>
                  {CLUE_CLOSE_REASON_LABELS[kind]}
                </Radio>
              ))}
            </Radio.Group>
          </Form.Item>
          {reasonKind === 'other' ? (
            <Form.Item
              name="reasonNote"
              label="补充说明"
              required
              rules={[
                {
                  validator: async (_rule, value: unknown) => {
                    const trimmed = typeof value === 'string' ? value.trim() : ''
                    if (trimmed.length === 0) throw new Error('请输入补充说明')
                    if (trimmed.length > 500) throw new Error('补充说明不能超过 500 字')
                  },
                },
              ]}
            >
              <Input.TextArea rows={3} placeholder="请输入补充说明（1–500 字）" />
            </Form.Item>
          ) : null}
          <Form.Item
            name="dispositionKind"
            label="结案去向"
            rules={[{ required: true, message: '请选择结案去向' }]}
          >
            <Radio.Group className="ne-workbench__assignee-options">
              {(['transferred', 'archived', 'merged', 'none'] as const).map((kind) => (
                <Radio key={kind} value={kind}>
                  {CLUE_CLOSE_DISPOSITION_LABELS[kind]}
                </Radio>
              ))}
            </Radio.Group>
          </Form.Item>
          {dispositionKind === 'transferred' ? (
            <Form.Item
              name="transferredDetail"
              label="渠道说明"
              required
              rules={[
                {
                  validator: async (_rule, value: unknown) => {
                    const trimmed = typeof value === 'string' ? value.trim() : ''
                    if (trimmed.length === 0) throw new Error('请输入渠道说明')
                    if (trimmed.length > 500) throw new Error('渠道说明不能超过 500 字')
                  },
                },
              ]}
            >
              <Input.TextArea rows={3} placeholder="请输入渠道说明（1–500 字）" />
            </Form.Item>
          ) : null}
          {dispositionKind === 'merged' ? (
            <>
              <Form.Item
                name="mergedDetail"
                label="目标编号或说明"
                rules={[
                  {
                    validator: async (_rule, value: unknown) => {
                      const trimmed = typeof value === 'string' ? value.trim() : ''
                      if (trimmed.length > 500) throw new Error('目标编号或说明不能超过 500 字')
                    },
                  },
                ]}
              >
                <Input.TextArea rows={3} placeholder="选填，请输入目标编号或说明（不超过 500 字）" />
              </Form.Item>
              <p className="ne-workbench__hint">并入其他线索或案件时不合并双方工作区、对话与成果。</p>
            </>
          ) : null}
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

// ---------- 督办（历史只读 + 追加要求） ----------

export interface SupervisionModalTarget {
  readonly targetType: SupervisionTargetType
  readonly targetId: string
  readonly recordNo: string
  readonly title: string
  readonly revision: number
}

export interface SupervisionModalProps {
  open: boolean
  target: SupervisionModalTarget | null
  onCancel: () => void
  onSuccess: (supervision: SupervisionRecord) => void
  onConflict: () => void
  onAfterClose?: () => void
}

interface SupervisionFormValues {
  requirement: string
}

export function SupervisionModal({
  open,
  target,
  onCancel,
  onSuccess,
  onConflict,
  onAfterClose,
}: SupervisionModalProps) {
  const formId = useId()
  const [form] = Form.useForm<SupervisionFormValues>()
  const [appendSupervision, { isLoading }] = useAppendWorkbenchSupervisionMutation()
  const historyQuery = useGetWorkbenchSupervisionsQuery(
    {
      targetType: target?.targetType ?? 'clue',
      targetId: target?.targetId ?? '',
    },
    { skip: !open || !target },
  )
  const [submitError, setSubmitError] = useState<string | null>(null)
  const submittingRef = useRef(false)
  const targetType = target?.targetType ?? 'clue'
  const title = targetType === 'case' ? '督办案件' : '督办线索'

  const handleSubmit = async (values: SupervisionFormValues): Promise<void> => {
    if (submittingRef.current || !target) return
    const requirement = values.requirement.trim()
    if (requirement.length === 0 || requirement.length > 500) return
    submittingRef.current = true
    setSubmitError(null)
    try {
      const created = await appendSupervision({
        targetType: target.targetType,
        targetId: target.targetId,
        body: { requirement, expectedRevision: target.revision },
      }).unwrap()
      submittingRef.current = false
      onSuccess(created)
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

  if (!open || !target) return null

  return (
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Modal
        open
        title={title}
        okText="确认督办"
        cancelText="取消"
        confirmLoading={isLoading}
        onOk={() => form.submit()}
        onCancel={handleCancel}
        okButtonProps={{ autoInsertSpace: false }}
        cancelButtonProps={{ autoInsertSpace: false }}
        width={560}
      >
        <p className="ne-workbench__modal-target">
          {target.recordNo} {target.title}
        </p>
        <section className="ne-workbench__supervision-history" aria-label="历史督办记录">
          <h3 className="ne-workbench__supervision-heading">历史督办记录</h3>
          <SupervisionHistoryList
            records={historyQuery.data ?? []}
            loading={historyQuery.isFetching && historyQuery.data === undefined}
            error={historyQuery.isError}
            onRetry={() => void historyQuery.refetch()}
          />
        </section>
        <Form
          form={form}
          name={formId}
          layout="vertical"
          onFinish={(values) => void handleSubmit(values)}
          data-testid="workbench-supervision-form"
        >
          <Form.Item
            name="requirement"
            label="督办要求"
            required
            rules={[
              {
                validator: async (_rule, value: unknown) => {
                  const trimmed = typeof value === 'string' ? value.trim() : ''
                  if (trimmed.length === 0) throw new Error('请输入督办要求')
                  if (trimmed.length > 500) throw new Error('督办要求不能超过 500 字')
                },
              },
            ]}
          >
            <Input.TextArea rows={4} placeholder="请输入督办要求（1–500 字）" />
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
