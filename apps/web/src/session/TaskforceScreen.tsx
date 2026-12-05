// 专班屏幕（规格 §22）。列表一进来就渲染，哪怕响应不是列表。
// 收到 STEP_UP_REQUIRED 时停在 /admin/taskforces，不把人带去别处。
import { useEffect, useState, type FormEvent } from 'react'
import { Button } from 'antd'
import {
  ADMIN_TASKFORCE_ROUTES,
  TaskforceListSchema,
  type TaskforceList,
} from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { accessToken } from './memory.js'

export function TaskforceScreen({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const [taskforces, setTaskforces] = useState<TaskforceList['taskforces']>([])
  const [displayName, setDisplayName] = useState('')
  const [leadOrganizationId, setLeadOrganizationId] = useState('')
  const [userId, setUserId] = useState('')
  const [stepUpRequired, setStepUpRequired] = useState(false)

  const load = (): void => {
    const token = accessToken()
    void fetchImpl(new URL(ADMIN_TASKFORCE_ROUTES.list, resolveApiBaseUrl()), {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
      .then(async (response) => {
        if (!response.ok) return
        const parsed = TaskforceListSchema.safeParse(await response.json())
        if (!parsed.success) return
        setTaskforces(parsed.data.taskforces)
      })
      .catch(() => undefined)
  }

  useEffect(() => {
    load()
  }, [fetchImpl])

  const send = async (path: string, method: string, body: unknown): Promise<boolean> => {
    const token = accessToken()
    const response = await fetchImpl(new URL(path, resolveApiBaseUrl()), {
      method,
      headers: {
        ...(body === null ? {} : { 'content-type': 'application/json' }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    })
    if (response.ok) {
      setStepUpRequired(false)
      load()
      return true
    }
    const payload = (await response.json().catch(() => null)) as { code?: string } | null
    if (response.status === 403 && payload?.code === 'STEP_UP_REQUIRED') setStepUpRequired(true)
    return false
  }

  const create = (event: FormEvent): void => {
    event.preventDefault()
    void send(ADMIN_TASKFORCE_ROUTES.create, 'POST', {
      displayName,
      leadOrganizationId,
      cooperatingOrganizationIds: [],
    })
  }

  const first = taskforces[0]

  return (
    <div data-testid="taskforce-list">
      {stepUpRequired ? <div data-testid="taskforce-step-up-required" /> : null}
      <form onSubmit={create}>
        <input
          data-testid="taskforce-name"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
        />
        <input
          data-testid="taskforce-lead"
          value={leadOrganizationId}
          onChange={(event) => setLeadOrganizationId(event.target.value)}
        />
        <Button data-testid="taskforce-create" htmlType="submit" autoInsertSpace={false}>
          建立
        </Button>
      </form>
      <input data-testid="taskforce-user" value={userId} onChange={(event) => setUserId(event.target.value)} />
      <Button
        data-testid="taskforce-members"
        htmlType="button"
        autoInsertSpace={false}
        onClick={() => {
          if (!first || !userId) return
          void send(ADMIN_TASKFORCE_ROUTES.members.replace(':id', first.id), 'POST', { userId })
        }}
      >
        编入
      </Button>
      <Button
        data-testid="taskforce-archive"
        htmlType="button"
        autoInsertSpace={false}
        onClick={() => {
          if (!first) return
          void send(ADMIN_TASKFORCE_ROUTES.archive.replace(':id', first.id), 'POST', null)
        }}
      >
        归档
      </Button>
      {taskforces.map((taskforce) => (
        <div key={taskforce.id} data-testid={`taskforce-row-${taskforce.id}`}>
          <span>{taskforce.displayName}</span>
          <span data-testid={`taskforce-status-${taskforce.id}`}>{taskforce.status}</span>
        </div>
      ))}
    </div>
  )
}
