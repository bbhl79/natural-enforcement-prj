// 专班屏幕（规格 §22）。列表一进来就渲染，哪怕响应不是列表。
// 收到 STEP_UP_REQUIRED 时停在 /admin/taskforces，不把人带去别处。
import { useEffect, useState, type FormEvent } from 'react'
import { Button } from 'antd'
import { ADMIN_TASKFORCE_ROUTES, TaskforceListSchema, type TaskforceList } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { FormField } from '../ui/FormField.js'
import { StatusTag } from '../ui/StatusTag.js'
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
    <div data-testid="taskforce-list" className="ne-stack">
      {stepUpRequired ? (
        <div data-testid="taskforce-step-up-required" className="ne-card ne-empty">
          此操作需要先打开免问窗口，请在上方会话条完成二次验证。
        </div>
      ) : null}

      <div className="ne-grid-2">
        <ContentCard title="建立专班" description="指定牵头组织；协作组织与成员可在建立后维护。">
          <form className="ne-form" onSubmit={create}>
            <FormField label="专班名称" htmlFor="taskforce-name">
              <input
                id="taskforce-name"
                className="ne-input"
                data-testid="taskforce-name"
                placeholder="例如 专项行动专班"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </FormField>
            <FormField label="牵头组织标识" htmlFor="taskforce-lead">
              <input
                id="taskforce-lead"
                className="ne-input"
                data-testid="taskforce-lead"
                placeholder="组织标识"
                value={leadOrganizationId}
                onChange={(event) => setLeadOrganizationId(event.target.value)}
              />
            </FormField>
            <Button data-testid="taskforce-create" htmlType="submit" type="primary" autoInsertSpace={false}>
              建立
            </Button>
          </form>
        </ContentCard>

        <ContentCard
          title="成员与归档"
          description={first ? `当前专班：${first.displayName}` : '列表中还没有专班。'}
        >
          <div className="ne-form">
            <FormField label="用户标识" htmlFor="taskforce-user" help="编入成员按用户标识添加。">
              <input
                id="taskforce-user"
                className="ne-input"
                data-testid="taskforce-user"
                placeholder="用户标识"
                value={userId}
                onChange={(event) => setUserId(event.target.value)}
              />
            </FormField>
            <div className="ne-row">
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
                danger
                autoInsertSpace={false}
                onClick={() => {
                  if (!first) return
                  void send(ADMIN_TASKFORCE_ROUTES.archive.replace(':id', first.id), 'POST', null)
                }}
              >
                归档
              </Button>
            </div>
          </div>
        </ContentCard>
      </div>

      <ContentCard
        title="专班列表"
        description="归档后的专班不再接收新成员。"
        extra={<span className="ne-muted">共 {taskforces.length} 个</span>}
      >
        {taskforces.length === 0 ? (
          <EmptyState>暂无专班</EmptyState>
        ) : (
          <div className="ne-table">
            <div className="ne-table__head">
              <span>专班</span>
              <span>状态</span>
              <span />
              <span />
            </div>
            {taskforces.map((taskforce) => (
              <div key={taskforce.id} className="ne-table__row" data-testid={`taskforce-row-${taskforce.id}`}>
                <div className="ne-table__primary">{taskforce.displayName}</div>
                <div>
                  <StatusTag tone={taskforce.status === 'active' ? 'success' : 'neutral'}>
                    <span data-testid={`taskforce-status-${taskforce.id}`}>{taskforce.status}</span>
                  </StatusTag>
                </div>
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