// 审计屏（规格 §22）。查询和导出用同一组筛选。导出带页面的访问令牌取回字节后保存。
import { useRef, useState, type FormEvent } from 'react'
import { Button } from 'antd'
import { ADMIN_AUDIT_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { FormField } from '../ui/FormField.js'
import { accessToken } from './memory.js'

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

function filled(filter: AuditFilter): Record<string, string> {
  return Object.fromEntries(Object.entries(filter).filter(([, value]) => value !== ''))
}

export function AuditScreen({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const formRef = useRef<HTMLFormElement>(null)
  const [rows, setRows] = useState<Array<{ eventType: string }>>([])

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

  const query = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const token = accessToken()
    const params = new URLSearchParams(filled(readFilter()))
    const response = await fetchImpl(new URL(`${ADMIN_AUDIT_ROUTES.query}?${params}`, resolveApiBaseUrl()), {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
    if (!response.ok) return
    const body = (await response.json()) as { records?: Array<{ eventType?: string }> }
    setRows((body.records ?? []).map((record) => ({ eventType: record.eventType ?? '' })))
  }

  const exportRecords = async (): Promise<void> => {
    const token = accessToken()
    const response = await fetchImpl(new URL(ADMIN_AUDIT_ROUTES.export, resolveApiBaseUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(filled(readFilter())),
    })
    if (!response.ok) return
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
      <ContentCard
        title="审计筛选"
        description="查询与导出共用这组条件；导出上限以服务端 50k 条为准。"
      >
        <form ref={formRef} data-testid="audit-filter" className="ne-toolbar" onSubmit={(event) => void query(event)}>
          <FormField label="开始时间" htmlFor="audit-from">
            <input
              id="audit-from"
              className="ne-input"
              data-testid="audit-from"
              name="from"
              placeholder="2026-01-01T00:00:00.000Z"
              defaultValue={EMPTY_FILTER.from}
              required
            />
          </FormField>
          <FormField label="结束时间" htmlFor="audit-to">
            <input
              id="audit-to"
              className="ne-input"
              data-testid="audit-to"
              name="to"
              placeholder="2026-01-02T00:00:00.000Z"
              defaultValue={EMPTY_FILTER.to}
              required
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
          <FormField label="结果" htmlFor="audit-success">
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

      <ContentCard title="查询结果" description="按事件类型展示，导出的 JSONL 与筛选条件一致。">
        {rows.length === 0 ? (
          <EmptyState>暂无审计记录</EmptyState>
        ) : (
          <div className="ne-table">
            <div className="ne-table__head">
              <span>事件类型</span>
              <span />
              <span />
              <span />
            </div>
            {rows.map((row, index) => (
              <div
                key={`${row.eventType}-${index}`}
                className="ne-table__row"
                data-testid="audit-row"
                data-event-type={row.eventType}
              >
                <div className="ne-table__primary" data-label="事件类型">{row.eventType}</div>
                <div />
                <div />
                <div />
              </div>
            ))}
          </div>
        )}
      </ContentCard>
    </div>
  )
}