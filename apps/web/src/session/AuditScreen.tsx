// 审计屏（规格 §22）。查询和导出用同一组筛选。导出带页面的访问令牌取回字节后保存。
// 查询结果按契约逐条显示：时间、事件类型、是否成功、操作者、目标、来源，快照展开看。
// 时间用本机时区的日期时间控件选，提交前换算成接口要的 ISO 串；格式不合法不发请求，先给提示。
// 接口单页最多 AUDIT_PAGE_LIMIT 条、没有分页：结果达到上限时明说只显示最早的这些。
import { useRef, useState, type FormEvent } from 'react'
import { Button } from 'antd'
import {
  ADMIN_AUDIT_ROUTES,
  AUDIT_PAGE_LIMIT,
  AuditQueryResultSchema,
  type AuditQueryResult,
} from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { formatLocalTime } from '../lib/format.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { FormField } from '../ui/FormField.js'
import { StatusTag } from '../ui/StatusTag.js'
import { authedFetch } from './authed-fetch.js'
import { STEP_UP_REQUIRED_TEXT, UNAVAILABLE_TEXT } from './failure.js'
import { useRejection } from './use-rejection.js'

const JSON_HEADERS = { 'content-type': 'application/json' }
const TIME_REQUIRED = '请填写开始时间和结束时间。'
const TIME_INVALID = '开始时间或结束时间格式不正确，请重新选择。'
const TIME_ORDERED = '开始时间不能晚于结束时间。'
const LIMIT_NOTICE = `仅显示最早的 ${AUDIT_PAGE_LIMIT} 条，请缩小时间范围。`

interface AuditFilter {
  from: string
  to: string
  operator: string
  target: string
  eventType: string
  success: string
}

const EMPTY_FILTER: AuditFilter = {
  from: '',
  to: '',
  operator: '',
  target: '',
  eventType: '',
  success: '',
}

function filled(filter: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== ''))
}

/** 日期时间控件的值（没有时区，按本机时区理解）换算成接口要的 ISO 串；空或不合法返回 null。 */
function toIso(local: string): string | null {
  if (local === '') return null
  const at = new Date(local)
  return Number.isNaN(at.getTime()) ? null : at.toISOString()
}

/** 筛选换算成接口参数。时间没填、格式不对、起止颠倒时返回一句提示，请求不发出去。 */
function toQuery(filter: AuditFilter): { params: Record<string, string> } | { problem: string } {
  const { from, to, ...rest } = filter
  if (from === '' || to === '') return { problem: TIME_REQUIRED }
  const start = toIso(from)
  const end = toIso(to)
  if (start === null || end === null) return { problem: TIME_INVALID }
  if (Date.parse(start) > Date.parse(end)) return { problem: TIME_ORDERED }
  return { params: { from: start, to: end, ...filled(rest) } }
}

/** 当时的显示名与登录名：两者都有就并排显示，都没有的记录（比如主机离线运维）显示占位。 */
function person(display: string | null, login: string | null): string {
  if (display && login) return `${display}（${login}）`
  return display ?? login ?? '—'
}

function snapshotText(snapshot: Record<string, unknown> | null): string {
  return snapshot === null ? '无' : JSON.stringify(snapshot, null, 2)
}

export function AuditScreen({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const formRef = useRef<HTMLFormElement>(null)
  const [rows, setRows] = useState<AuditQueryResult['records']>([])
  const { error, stepUp, attempt, fail } = useRejection()

  const readFilter = (): AuditFilter => {
    const data = new FormData(formRef.current ?? undefined)
    return {
      from: String(data.get('from') ?? ''),
      to: String(data.get('to') ?? ''),
      operator: String(data.get('operator') ?? ''),
      target: String(data.get('target') ?? ''),
      eventType: String(data.get('eventType') ?? ''),
      success: String(data.get('success') ?? ''),
    }
  }

  // 查询被拒时保留上一轮的结果：操作者还能对着旧表核对筛选条件。
  const query = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const checked = toQuery(readFilter())
    if ('problem' in checked) {
      fail(checked.problem)
      return
    }
    const params = new URLSearchParams(checked.params)
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(`${ADMIN_AUDIT_ROUTES.query}?${params}`, resolveApiBaseUrl())),
    )
    if (!response) return
    const parsed = AuditQueryResultSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setRows(parsed.data.records)
  }

  const exportRecords = async (): Promise<void> => {
    const checked = toQuery(readFilter())
    if ('problem' in checked) {
      fail(checked.problem)
      return
    }
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(ADMIN_AUDIT_ROUTES.export, resolveApiBaseUrl()), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(checked.params),
      }),
    )
    if (!response) return
    const blob = await response.blob()
    const href = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = href
    anchor.download = 'audit.jsonl'
    anchor.click()
    URL.revokeObjectURL(href)
  }

  return (
    <div data-testid="audit-board" className="ne-stack">
      {stepUp ? (
        <div data-testid="audit-step-up-required" className="ne-card ne-empty">
          {STEP_UP_REQUIRED_TEXT}
        </div>
      ) : null}
      {error ? <ErrorNotice testId="audit-error">{error}</ErrorNotice> : null}
      <ContentCard
        title="审计筛选"
        description="查询与导出共用这组条件；导出上限以服务端 50k 条为准。"
      >
        <form ref={formRef} data-testid="audit-filter" className="ne-toolbar" onSubmit={(event) => void query(event)}>
          <FormField label="开始时间" htmlFor="audit-from" help="按本机时区，精确到分钟">
            <input
              id="audit-from"
              className="ne-input"
              data-testid="audit-from"
              name="from"
              type="datetime-local"
              aria-required="true"
              defaultValue={EMPTY_FILTER.from}
            />
          </FormField>
          <FormField label="结束时间" htmlFor="audit-to" help="按本机时区，精确到分钟">
            <input
              id="audit-to"
              className="ne-input"
              data-testid="audit-to"
              name="to"
              type="datetime-local"
              aria-required="true"
              defaultValue={EMPTY_FILTER.to}
            />
          </FormField>
          <FormField label="操作人" htmlFor="audit-operator">
            <input
              id="audit-operator"
              className="ne-input"
              data-testid="audit-operator"
              name="operator"
              placeholder="登录名"
            />
          </FormField>
          <FormField label="对象" htmlFor="audit-target">
            <input
              id="audit-target"
              className="ne-input"
              data-testid="audit-target"
              name="target"
              placeholder="对象标识"
            />
          </FormField>
          <FormField label="事件类型" htmlFor="audit-event-type">
            <input
              id="audit-event-type"
              className="ne-input"
              data-testid="audit-event-type"
              name="eventType"
              placeholder="例如 login.succeeded"
            />
          </FormField>
          <FormField label="是否成功" htmlFor="audit-success">
            <select id="audit-success" className="ne-input" data-testid="audit-success" name="success" defaultValue="">
              <option value="" />
              <option value="true">成功</option>
              <option value="false">失败</option>
            </select>
          </FormField>
          <div className="ne-row">
            <Button data-testid="audit-query" htmlType="submit" type="primary">
              查询
            </Button>
            <Button data-testid="audit-export" htmlType="button" onClick={() => void exportRecords()}>
              导出
            </Button>
          </div>
        </form>
      </ContentCard>

      <ContentCard
        title="查询结果"
        description={`按发生时间升序，单页最多 ${AUDIT_PAGE_LIMIT} 条；导出的 JSONL 与筛选条件一致。`}
        extra={<span className="ne-muted">共 {rows.length} 条</span>}
      >
        {rows.length >= AUDIT_PAGE_LIMIT ? (
          <p data-testid="audit-limit-notice" role="status">
            <StatusTag tone="warning">{LIMIT_NOTICE}</StatusTag>
          </p>
        ) : null}
        {rows.length === 0 ? (
          <EmptyState>暂无审计记录</EmptyState>
        ) : (
          <div className="ne-table ne-table--audit" data-testid="audit-result">
            <div className="ne-table__head">
              <span>发生时间</span>
              <span>事件类型</span>
              <span>是否成功</span>
              <span>操作者</span>
              <span>目标</span>
              <span>来源</span>
            </div>
            {rows.map((row, index) => (
              <div
                key={`${row.occurredAt}-${row.eventType}-${index}`}
                className="ne-table__row"
                data-testid="audit-row"
                data-event-type={row.eventType}
              >
                <div className="ne-table__primary" data-label="发生时间">
                  {formatLocalTime(row.occurredAt)}
                </div>
                <div data-label="事件类型">{row.eventType}</div>
                <div data-label="是否成功">
                  <StatusTag tone={row.success ? 'success' : 'danger'}>{row.success ? '成功' : '失败'}</StatusTag>
                </div>
                <div data-label="操作者">{person(row.actorDisplay, row.actorLogin)}</div>
                <div data-label="目标">{person(row.targetDisplay, row.targetLogin)}</div>
                <div data-label="来源">{row.sourceNote ?? '—'}</div>
                <details className="ne-audit__snapshot">
                  <summary>快照</summary>
                  <div className="ne-audit__snapshot-body">
                    <span className="ne-muted">变更前</span>
                    <pre className="ne-mono">{snapshotText(row.beforeSnapshot)}</pre>
                    <span className="ne-muted">变更后</span>
                    <pre className="ne-mono">{snapshotText(row.afterSnapshot)}</pre>
                  </div>
                </details>
              </div>
            ))}
          </div>
        )}
      </ContentCard>
    </div>
  )
}
