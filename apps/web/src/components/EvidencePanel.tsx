// 证据同源往返的 UI（#69）：
// 浏览器原始字节上传 → api 入队 → 后台 worker 回写 sha256/状态 → 前端轮询 pending→ready。
// 下载只经同源 contentPath；UI 不展示/不携带任何内部存储地址或 presigned URL。
import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Descriptions,
  InputNumber,
  Tag,
  Typography,
  Upload,
} from 'antd'
import { InboxOutlined } from '@ant-design/icons'
import type { UploadFile } from 'antd'
import type { CallerScope, EvidenceRecordDto, SecurityMark } from '@ne/contracts'
import { neApi, resolveApiBaseUrl, useAssignEvidenceMarkMutation, useUploadEvidenceMutation } from '../api.js'
import { useAppDispatch } from '../store.js'
import { formatBytes, shortSha } from '../lib/format.js'
import { clearanceLabel } from '../lib/labels.js'
import { canAssignMark } from '../lib/mark-visibility.js'
import { scopeLabel } from '../lib/scope-label.js'
import { authedFetch } from '../session/authed-fetch.js'
import { failureOfError, failureText, NETWORK_TEXT, readFailure } from '../session/failure.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { FormField } from '../ui/FormField.js'
import MarkAssignControl from './MarkAssignControl.js'

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  pending: { color: 'processing', label: '后台处理中' },
  ready: { color: 'success', label: 'ready（sha256 已回写）' },
  failed: { color: 'error', label: 'failed' },
}

/** 取同源字节并由页面保存。被拒或网络异常时返回一句提示，不静默。 */
async function saveEvidenceBytes(record: EvidenceRecordDto): Promise<string | null> {
  let response: Response
  try {
    // 带访问令牌的请求：令牌失效时静默刷新一次；刷新失败由 authedFetch 送回登录页并留下提示。
    response = await authedFetch(fetch, new URL(record.contentPath, resolveApiBaseUrl()))
  } catch {
    return NETWORK_TEXT
  }
  if (!response.ok) return failureText(await readFailure(response))
  const blob = await response.blob()
  const href = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = record.originalName
  anchor.click()
  URL.revokeObjectURL(href)
  return null
}

export function EvidenceDetails({
  record,
  scope,
  onAssignMark,
}: {
  record: EvidenceRecordDto
  scope?: CallerScope
  /** 改标记提交（含所用作用域）；返回 null 表示成功，否则是一句失败原因。 */
  onAssignMark?: (mark: SecurityMark) => Promise<string | null>
}) {
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const tag = STATUS_TAG[record.status] ?? { color: 'default', label: record.status }
  const download = async (): Promise<void> => {
    setDownloadError(null)
    const failed = await saveEvidenceBytes(record)
    if (failed !== null) setDownloadError(failed)
  }
  return (
    <Descriptions className="mt-4" size="small" bordered column={1}>
      <Descriptions.Item label="记录 ID">
        <Typography.Text copyable className="ne-mono">
          {record.id}
        </Typography.Text>
      </Descriptions.Item>
      <Descriptions.Item label="原始文件名">
        <span data-testid="evidence-file-name">{record.originalName}</span>
      </Descriptions.Item>
      <Descriptions.Item label="状态">
        {/* 状态用 data-status 表达，浏览器测试据此判终态，不认这句文案。 */}
        <Tag color={tag.color} data-testid="evidence-status" data-status={record.status}>
          {tag.label}
        </Tag>
      </Descriptions.Item>
      <Descriptions.Item label="字节数">{formatBytes(record.bytes)}</Descriptions.Item>
      <Descriptions.Item label="sha256（worker 回写）">
        <Typography.Text code>{shortSha(record.sha256)}</Typography.Text>
      </Descriptions.Item>
      {canAssignMark(scope, record.mark) && onAssignMark && (
        <Descriptions.Item label="标记">
          <MarkAssignControl testId="evidence-mark" mark={record.mark} onAssign={onAssignMark} />
        </Descriptions.Item>
      )}
      <Descriptions.Item label="同源下载">
        <Button
          data-testid="evidence-download"
          htmlType="button"
          onClick={() => {
            void download()
          }}
        >
          下载
        </Button>
        {downloadError ? <ErrorNotice testId="evidence-download-error">{downloadError}</ErrorNotice> : null}
      </Descriptions.Item>
      {record.error && (
        <Descriptions.Item label="错误">
          <Typography.Text type="danger">{record.error}</Typography.Text>
        </Descriptions.Item>
      )}
    </Descriptions>
  )
}

const MAX_PENDING_POLLS = 40
const DEFAULT_POLL_INTERVAL_MS = 1500

export interface EvidencePanelProps {
  /** 组件测试缩短间隔。页面默认 1.5 秒。 */
  pollIntervalMs?: number
  scopes?: readonly CallerScope[]
}

function only(values: readonly string[]): string {
  return values.length === 1 ? values[0]! : ''
}

export default function EvidencePanel({
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  scopes,
}: EvidencePanelProps) {
  const scopeList = scopes ?? []
  const evidenceScopes = scopeList.filter((scope) =>
    scope.roles.some((role) => role.permissions.includes('evidence:create')),
  )
  const [scopeId, setScopeId] = useState('')
  const [chosen, setChosen] = useState(false)
  const soleScope = only(evidenceScopes.map((scope) => scope.scopeId))
  useEffect(() => {
    if (!chosen && soleScope) setScopeId(soleScope)
  }, [chosen, soleScope])
  const markScope = scopeList.find((scope) => scope.scopeId === scopeId)
  const selectedScope = evidenceScopes.find((scope) => scope.scopeId === scopeId)
  const orgs = selectedScope?.orgs ?? []
  const [orgByScope, setOrgByScope] = useState<Record<string, string>>({})
  const orgId = orgByScope[scopeId] ?? only(orgs.map((org) => org.orgId))
  const canMark = selectedScope?.roles.some((role) => role.permissions.includes('mark:assign')) ?? false
  const [markClearance, setMarkClearance] = useState<'' | 'routine' | 'restricted' | 'controlled'>('')
  const { message } = AntApp.useApp()
  const dispatch = useAppDispatch()
  const [fileList, setFileList] = useState<UploadFile[]>([])
  const [pointId, setPointId] = useState<number | null>(null)
  const [recordId, setRecordId] = useState<string | null>(null)
  const [polling, setPolling] = useState(false)
  const [record, setRecord] = useState<EvidenceRecordDto | null>(null)
  const polls = useRef(0)
  const pageHidden = useRef(document.hidden)
  const [uploadEvidence, { isLoading: uploading, error: uploadError }] = useUploadEvidenceMutation()
  const [assignEvidenceMark] = useAssignEvidenceMarkMutation()

  // 改标记（规格 §22）：用面板当前选中的那份作用域提交；成功后就地刷新本地记录。
  const assignMark = async (mark: SecurityMark): Promise<string | null> => {
    if (!record || !markScope) return '证据还没就绪'
    try {
      const result = await assignEvidenceMark({
        id: record.id,
        body: { scopeKind: markScope.scopeKind, scopeId: markScope.scopeId, mark },
      }).unwrap()
      setRecord({ ...record, mark: result.mark })
      return null
    } catch (caught) {
      return failureText(failureOfError(caught))
    }
  }

  useEffect(() => {
    const sync = (): void => {
      pageHidden.current = document.hidden
    }
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])

  // pending 期间最多 40 次，间隔 1.5 秒。终态、页面隐藏或满 40 次即停。
  useEffect(() => {
    if (!recordId || !polling) return
    let stopped = false
    const read = (): void => {
      if (stopped || pageHidden.current || polls.current >= MAX_PENDING_POLLS) return
      polls.current += 1
      dispatch(neApi.util.resetApiState())
      const request = dispatch(neApi.endpoints.getEvidence.initiate(recordId, { subscribe: false }))
      void request.then((next) => {
        if (stopped || !next.data) return
        setRecord(next.data)
        if (next.data.status !== 'pending') setPolling(false)
      })
    }
    const timer = window.setInterval(read, pollIntervalMs)
    read()
    return () => {
      stopped = true
      window.clearInterval(timer)
    }
  }, [dispatch, pollIntervalMs, polling, recordId])

  const file = fileList[0]?.originFileObj

  const upload = async (): Promise<void> => {
    if (!file) return
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const started = await uploadEvidence({
        name: file.name,
        pointId,
        bytes,
        scopeKind: selectedScope?.scopeKind,
        scopeId: scopeId || undefined,
        orgId: orgId || undefined,
        ...(markClearance !== '' && markClearance !== 'routine'
          ? { mark: { clearance: markClearance, categories: [] } }
          : {}),
      }).unwrap()
      setPolling(true)
      setRecordId(started.id)
      message.success(`已上传并入队：${started.originalName}`)
    } catch {
      // 失败态由下方 Alert 统一展示（包含契约错误/网络错误）；避免未处理的 rejection
    }
  }

  // 作用域还没取回时 scopes 是空数组，权限未知：先不渲染建立区，
  // 否则没有 evidence:create 的调用方会先看到一次没有权限依据的证据面板。
  // 不传 scopes（组件独立渲染）时没有权限上下文，照旧渲染面板本身。
  if (scopes !== undefined && evidenceScopes.length === 0) return null

  return (
    <Card size="small" title="证据文件（原始字节 → 后台 worker → sha256 回写；下载同源）">
      {evidenceScopes.length > 0 && (
        <form className="ne-form ne-form--narrow" data-testid="evidence-create-form">
          <FormField label="作用域" htmlFor="evidence-scope">
            <select
              id="evidence-scope"
              className="ne-input ne-input--auto"
              data-testid="evidence-scope"
              value={scopeId}
              onChange={(event) => {
                setChosen(true)
                setScopeId(event.target.value)
              }}
            >
              <option value="" />
              {evidenceScopes.map((scope) => (
                <option key={scope.scopeId} value={scope.scopeId}>
                  {scopeLabel(scope)}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="所属组织" htmlFor="evidence-org">
            <select
              id="evidence-org"
              className="ne-input ne-input--auto"
              data-testid="evidence-org"
              value={orgId}
              onChange={(event) => setOrgByScope((current) => ({ ...current, [scopeId]: event.target.value }))}
            >
              <option value="" />
              {orgs.map((org) => (
                <option key={org.orgId} value={org.orgId}>
                  {org.displayName}
                </option>
              ))}
            </select>
          </FormField>
          {canMark && (
            <FormField label="标记密级" htmlFor="evidence-create-mark">
              <select
                id="evidence-create-mark"
                className="ne-input ne-input--auto"
                data-testid="evidence-create-mark"
                value={markClearance}
                onChange={(event) =>
                  setMarkClearance(event.target.value as '' | 'routine' | 'restricted' | 'controlled')
                }
              >
                <option value="" />
                <option value="routine">{clearanceLabel('routine')}</option>
                <option value="restricted">{clearanceLabel('restricted')}</option>
                <option value="controlled">{clearanceLabel('controlled')}</option>
              </select>
            </FormField>
          )}
        </form>
      )}
      <Upload.Dragger
        maxCount={1}
        // 文件输入框在 antd 的 Upload 里是隐藏的原生 input：data-testid 由 Upload 透传到它身上，
        // 浏览器测试据此定位文件选择，不去猜 input[type=file]。
        data-testid="evidence-file-input"
        beforeUpload={(f) => {
          // 阻止 antd 自动上传；保留 originFileObj 供手工构造原始字节请求
          setFileList([{ uid: f.uid, name: f.name, originFileObj: f }])
          return false
        }}
        onRemove={() => setFileList([])}
        fileList={fileList}
      >
        <p className="text-2xl">
          <InboxOutlined />
        </p>
        <p>点击或拖入文件（任意类型/unicode 文件名，原始字节上传）</p>
      </Upload.Dragger>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <FormField label="关联点位 ID（可选）" htmlFor="evidence-point-id">
          <InputNumber
            id="evidence-point-id"
            className="ne-number-input"
            placeholder="点位 ID"
            min={1}
            value={pointId ?? undefined}
            onChange={(value) => setPointId(typeof value === 'number' ? value : null)}
          />
        </FormField>
        <Button data-testid="evidence-upload" type="primary" disabled={!file} loading={uploading} onClick={upload}>
          上传并入队
        </Button>
        {record?.status === 'pending' && <span className="text-xs opacity-60">轮询处理状态…</span>}
      </div>

      {uploadError && (
        <Alert
          className="mt-3"
          type="error"
          showIcon
          message={`上传失败：${JSON.stringify((uploadError as { data?: unknown }).data ?? uploadError)}`}
        />
      )}

      {record && <EvidenceDetails record={record} scope={markScope} onAssignMark={assignMark} />}
    </Card>
  )
}