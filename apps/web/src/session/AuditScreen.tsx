// 审计屏（规格 §22）。查询和导出用同一组筛选。导出带页面的访问令牌取回字节后保存。
import { useRef, useState, type FormEvent } from 'react'
import { ADMIN_AUDIT_ROUTES } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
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
    <div data-testid="audit-board">
      <form ref={formRef} data-testid="audit-filter" onSubmit={(event) => void query(event)}>
        <input data-testid="audit-from" name="from" defaultValue={EMPTY_FILTER.from} required />
        <input data-testid="audit-to" name="to" defaultValue={EMPTY_FILTER.to} required />
        <input data-testid="audit-operator" name="operator" />
        <input data-testid="audit-target" name="target" />
        <input data-testid="audit-event-type" name="eventType" />
        <select data-testid="audit-success" name="success" defaultValue="">
          <option value="" />
          <option value="true" />
          <option value="false" />
        </select>
        <button data-testid="audit-query" type="submit">
          查询
        </button>
        <button
          data-testid="audit-export"
          type="button"
          onClick={() => void exportRecords()}
        >
          导出
        </button>
      </form>
      <ul>
        {rows.map((row) => (
          <li key={row.eventType} data-testid="audit-row" data-event-type={row.eventType} />
        ))}
      </ul>
    </div>
  )
}
