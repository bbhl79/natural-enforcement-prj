// 专班屏幕（规格 §22）。列表一进来就渲染，哪怕响应不是列表。
// 收到 STEP_UP_REQUIRED 时停在 /admin/taskforces，不把人带去别处。
// 写动作被拒时给一句中文提示（#152），成功才重新拉列表。
import { useCallback, useEffect, useState, type FormEvent } from 'react'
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
import { ConfirmAction } from '../ui/ConfirmAction.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { FormField } from '../ui/FormField.js'
import { StatusTag } from '../ui/StatusTag.js'
import { authedFetch } from './authed-fetch.js'
import { STEP_UP_REQUIRED_TEXT, UNAVAILABLE_TEXT } from './failure.js'
import { orgOptions } from './org-options.js'
import { useRejection } from './use-rejection.js'

const JSON_HEADERS = { 'content-type': 'application/json' }

export function TaskforceScreen({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const [taskforces, setTaskforces] = useState<TaskforceList['taskforces']>([])
  const [organizations, setOrganizations] = useState<readonly OrganizationNode[]>([])
  const [users, setUsers] = useState<AdminUserList['users']>([])
  const [displayName, setDisplayName] = useState('')
  const [leadOrganizationId, setLeadOrganizationId] = useState('')
  const [userId, setUserId] = useState('')
  const { error, stepUp, attempt, fail } = useRejection()

  const load = useCallback(async (): Promise<void> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(ADMIN_TASKFORCE_ROUTES.list, resolveApiBaseUrl())),
    )
    if (!response) return
    const parsed = TaskforceListSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setTaskforces(parsed.data.taskforces)
  }, [attempt, fail, fetchImpl])

  const loadOptions = useCallback(async (): Promise<void> => {
    const orgs = await attempt(() =>
      authedFetch(fetchImpl, new URL(ORGANIZATION_ROUTES.base, resolveApiBaseUrl())),
    )
    if (orgs) {
      const parsed = OrganizationListSchema.safeParse(await orgs.json().catch(() => null))
      if (parsed.success) setOrganizations(parsed.data.organizations)
      else fail(UNAVAILABLE_TEXT)
    }
    const listed = await attempt(() =>
      authedFetch(fetchImpl, new URL(ADMIN_USER_ROUTES.list, resolveApiBaseUrl())),
    )
    if (listed) {
      const parsed = AdminUserListSchema.safeParse(await listed.json().catch(() => null))
      if (parsed.success) setUsers(parsed.data.users)
      else fail(UNAVAILABLE_TEXT)
    }
  }, [attempt, fail, fetchImpl])

  useEffect(() => {
    void load()
    void loadOptions()
  }, [load, loadOptions])

  const send = async (path: string, method: string, body: unknown): Promise<boolean> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(path, resolveApiBaseUrl()), {
        method,
        ...(body === null ? {} : { headers: JSON_HEADERS, body: JSON.stringify(body) }),
      }),
    )
    if (!response) return false
    await load()
    return true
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
      {stepUp ? (
        <div data-testid="taskforce-step-up-required" className="ne-card ne-empty">
          {STEP_UP_REQUIRED_TEXT}
        </div>
      ) : null}
      {error ? <ErrorNotice testId="taskforce-error">{error}</ErrorNotice> : null}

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
              <ConfirmAction
                testId="taskforce-archive"
                okText="归档"
                title={`归档「${first?.displayName ?? ''}」？`}
                description="归档后不能再打开，该专班上的全部成员授予立即失效。"
                onConfirm={() => {
                  if (!first) return
                  void send(ADMIN_TASKFORCE_ROUTES.archive.replace(':id', first.id), 'POST', null)
                }}
              >
                <Button
                  data-testid="taskforce-archive"
                  htmlType="button"
                  danger
                  autoInsertSpace={false}
                  disabled={!first}
                >
                  归档
                </Button>
              </ConfirmAction>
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
