// 专班屏幕（规格 §22）。列表一进来就渲染，哪怕响应不是列表。
// 收到 STEP_UP_REQUIRED 时停在 /admin/taskforces，不把人带去别处。
import { useEffect, useState, type FormEvent } from 'react'
import { Button } from 'antd'
import {
  ADMIN_TASKFORCE_ROUTES,
  ADMIN_USER_ROUTES,
  AdminUserListSchema,
  ORGANIZATION_ROUTES,
  OrganizationListSchema,
  TaskforceListSchema,
  type AdminUserList,
  type OrganizationNode,
  type TaskforceList,
} from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { FormField } from '../ui/FormField.js'
import { StatusTag } from '../ui/StatusTag.js'
import { accessToken } from './memory.js'
import { orgOptions } from './org-options.js'

export function TaskforceScreen({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const [taskforces, setTaskforces] = useState<TaskforceList['taskforces']>([])
  const [organizations, setOrganizations] = useState<readonly OrganizationNode[]>([])
  const [users, setUsers] = useState<AdminUserList['users']>([])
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

  const loadOptions = (): void => {
    const token = accessToken()
    const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {}
    void fetchImpl(new URL(ORGANIZATION_ROUTES.base, resolveApiBaseUrl()), { headers })
      .then(async (response) => {
        if (!response.ok) return
        const parsed = OrganizationListSchema.safeParse(await response.json())
        if (parsed.success) setOrganizations(parsed.data.organizations)
      })
      .catch(() => undefined)
    void fetchImpl(new URL(ADMIN_USER_ROUTES.list, resolveApiBaseUrl()), { headers })
      .then(async (response) => {
        if (!response.ok) return
        const parsed = AdminUserListSchema.safeParse(await response.json())
        if (parsed.success) setUsers(parsed.data.users)
      })
      .catch(() => undefined)
  }

  useEffect(() => {
    load()
    loadOptions()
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
            <FormField label="牵头组织" htmlFor="taskforce-lead">
              <select
                id="taskforce-lead"
                className="ne-input"
                data-testid="taskforce-lead"
                value={leadOrganizationId}
                onChange={(event) => setLeadOrganizationId(event.target.value)}
              >
                <option value="">选择牵头组织</option>
                {orgOptions(organizations).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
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
            <FormField label="成员" htmlFor="taskforce-user" help="按显示名与登录名选择要编入的成员。">
              <select
                id="taskforce-user"
                className="ne-input"
                data-testid="taskforce-user"
                value={userId}
                onChange={(event) => setUserId(event.target.value)}
              >
                <option value="">选择成员</option>
                {users.map((user) => (
                  <option key={user.id} value={user.id}>
                    {user.displayName}（{user.loginName}）
                  </option>
                ))}
              </select>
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
              <span>成员</span>
              <span />
            </div>
            {taskforces.map((taskforce) => (
              <div key={taskforce.id} className="ne-table__row" data-testid={`taskforce-row-${taskforce.id}`}>
                <div data-label="专班">
                  <div className="ne-table__primary">{taskforce.displayName}</div>
                  <div className="ne-table__secondary">
                    {taskforce.organizations.length === 0
                      ? '未指定组织'
                      : taskforce.organizations
                          .map((org) => `${org.lead ? '牵头' : '协作'}：${org.displayName}`)
                          .join('　')}
                  </div>
                </div>
                <div data-label="状态">
                  <StatusTag tone={taskforce.status === 'active' ? 'success' : 'neutral'}>
                    <span data-testid={`taskforce-status-${taskforce.id}`} data-status={taskforce.status}>
                      {taskforce.status === 'active' ? '进行中' : '已归档'}
                    </span>
                  </StatusTag>
                </div>
                <div data-label="成员">
                  <div className="ne-table__primary">{taskforce.members.length} 人</div>
                  {taskforce.members.length > 0 ? (
                    <div className="ne-table__secondary">
                      {taskforce.members.map((member) => member.displayName).join('、')}
                    </div>
                  ) : null}
                </div>
                <div />
              </div>
            ))}
          </div>
        )}
      </ContentCard>
    </div>
  )
}