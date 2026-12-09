// 授权屏幕（规格 §22）。先选用户，再列出归属。挡路关系不自动删除。
// 收到 STEP_UP_REQUIRED 时停在本屏；其余拒绝给一句中文提示（#152）。
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Button } from 'antd'
import {
  ADMIN_AFFILIATION_ROUTES,
  ADMIN_TASKFORCE_ROUTES,
  ADMIN_USER_ROUTES,
  AdminUserListSchema,
  AffiliationListSchema,
  DATA_SCOPES,
  ORGANIZATION_ROUTES,
  OrganizationListSchema,
  TaskforceListSchema,
  type AdminUserList,
  type AffiliationList,
  type DataScope,
  type OrganizationNode,
} from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { dataScopeLabel } from '../lib/scope-label.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { FormField } from '../ui/FormField.js'
import { StatusTag } from '../ui/StatusTag.js'
import { authedFetch } from './authed-fetch.js'
import { NETWORK_TEXT, STEP_UP_REQUIRED_TEXT, UNAVAILABLE_TEXT } from './failure.js'
import { orgName, orgOptions } from './org-options.js'
import { useRejection } from './use-rejection.js'

const JSON_HEADERS = { 'content-type': 'application/json' }
const AFFILIATION_BLOCKER_HINT = '这条挡路关系来自组织归属授予，请在归属列表里解除该角色后再重新授予。'

type Blocker = { kind: string; loginName: string; organizationName?: string }

export function GrantBoard({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const [users, setUsers] = useState<AdminUserList['users']>([])
  const [userId, setUserId] = useState('')
  const [affiliations, setAffiliations] = useState<AffiliationList['affiliations']>([])
  const [organizations, setOrganizations] = useState<readonly OrganizationNode[]>([])
  const [organizationId, setOrganizationId] = useState('')
  const [dataScope, setDataScope] = useState<DataScope>('org')
  const [roleCode, setRoleCode] = useState('')
  const [blockers, setBlockers] = useState<Blocker[]>([])
  const [listed, setListed] = useState(0)
  const { error, stepUp, clear, fail, reject, attempt } = useRejection()

  const loadUsers = useCallback(async (): Promise<void> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(ADMIN_USER_ROUTES.list, resolveApiBaseUrl())),
    )
    if (!response) return
    const parsed = AdminUserListSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setUsers(parsed.data.users)
  }, [attempt, fail, fetchImpl])

  const loadOrganizations = useCallback(async (): Promise<void> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(ORGANIZATION_ROUTES.base, resolveApiBaseUrl())),
    )
    if (!response) return
    const parsed = OrganizationListSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setOrganizations(parsed.data.organizations)
  }, [attempt, fail, fetchImpl])

  const loadAffiliations = useCallback(async (): Promise<void> => {
    if (!userId) {
      setAffiliations([])
      return
    }
    const url = new URL(ADMIN_AFFILIATION_ROUTES.list, resolveApiBaseUrl())
    url.searchParams.set('userId', userId)
    const response = await attempt(() => authedFetch(fetchImpl, url))
    if (!response) return
    const parsed = AffiliationListSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setAffiliations(parsed.data.affiliations)
  }, [attempt, fail, fetchImpl, userId])

  useEffect(() => {
    void loadUsers()
    void loadOrganizations()
  }, [loadUsers, loadOrganizations])

  useEffect(() => {
    void loadAffiliations()
  }, [loadAffiliations, listed])

  const selected = affiliations[0]

  // 被拒时列表保持原样：挡路关系要列出来给人看，不能顺手把归属清掉。
  const send = async (path: string, method: string, body: unknown): Promise<void> => {
    clear()
    let response: Response
    try {
      response = await authedFetch(fetchImpl, new URL(path, resolveApiBaseUrl()), {
        method,
        ...(body === null ? {} : { headers: JSON_HEADERS, body: JSON.stringify(body) }),
      })
    } catch {
      fail(NETWORK_TEXT)
      return
    }
    if (response.ok) {
      setBlockers([])
      setListed((value) => value + 1)
      return
    }
    const failure = await reject(response)
    setBlockers(failure.grants.map((grant) => ({ ...grant })))
  }

  const create = (event: FormEvent): void => {
    event.preventDefault()
    if (!userId) return
    void send(ADMIN_AFFILIATION_ROUTES.create, 'POST', {
      userId,
      organizationId,
      dataScope,
      roleCodes: roleCode ? [roleCode] : [],
    })
  }

  /** 专班挡路关系经专班接口解除。点下去才删，拒绝授予时不自己删。 */
  const removeTaskforceBlocker = async (loginName: string): Promise<boolean> => {
    const listedTaskforces = await attempt(() =>
      authedFetch(fetchImpl, new URL(ADMIN_TASKFORCE_ROUTES.list, resolveApiBaseUrl())),
    )
    if (!listedTaskforces) return false
    const parsed = TaskforceListSchema.safeParse(await listedTaskforces.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return false
    }
    const hit = parsed.data.taskforces
      .filter((taskforce) => taskforce.status === 'active')
      .flatMap((taskforce) =>
        taskforce.members
          .filter((member) => member.loginName === loginName)
          .map((member) => ({ taskforceId: taskforce.id, membershipId: member.id })),
      )[0]
    if (!hit) {
      fail('没有找到这条专班成员关系，可能已被他人解除，请刷新后重试。')
      return false
    }
    const removed = await attempt(() =>
      authedFetch(
        fetchImpl,
        new URL(
          ADMIN_TASKFORCE_ROUTES.member.replace(':id', hit.taskforceId).replace(':membershipId', hit.membershipId),
          resolveApiBaseUrl(),
        ),
        { method: 'DELETE' },
      ),
    )
    return removed !== null
  }

  return (
    <div data-testid="grant-board" className="ne-stack">
      {stepUp ? (
        <div data-testid="grant-step-up-required" className="ne-card ne-empty">
          {STEP_UP_REQUIRED_TEXT}
        </div>
      ) : null}
      {error ? <ErrorNotice testId="grant-error">{error}</ErrorNotice> : null}

      <ContentCard title="选择用户" description="授权按用户组织归属生效，先选择要查看的用户。">
        <FormField label="用户" htmlFor="grant-user">
          <select
            id="grant-user"
            className="ne-input"
            data-testid="grant-user"
            value={userId}
            onChange={(event) => setUserId(event.target.value)}
          >
            <option value="">选择用户</option>
            {users.map((user) => (
              <option key={user.id} value={user.id}>
                {user.loginName}
              </option>
            ))}
          </select>
        </FormField>
      </ContentCard>

      <div className="ne-grid-2">
        <ContentCard title="建立组织归属" description="归属把用户、组织、数据范围与角色绑在一起。">
          <form className="ne-form" onSubmit={create}>
            <FormField label="组织" htmlFor="affiliation-organization">
              <select
                id="affiliation-organization"
                className="ne-input"
                data-testid="affiliation-organization"
                value={organizationId}
                onChange={(event) => setOrganizationId(event.target.value)}
              >
                <option value="">选择组织</option>
                {orgOptions(organizations).map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="数据范围" htmlFor="affiliation-scope">
              <select
                id="affiliation-scope"
                className="ne-input"
                data-testid="affiliation-scope"
                value={dataScope}
                onChange={(event) => setDataScope(event.target.value as DataScope)}
              >
                {DATA_SCOPES.map((scope) => (
                  <option key={scope} value={scope}>
                    {dataScopeLabel(scope)}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="角色标识" htmlFor="affiliation-role" help="留空表示只建立归属，不授予角色。">
              <input
                id="affiliation-role"
                className="ne-input"
                data-testid="affiliation-role"
                placeholder="例如 field-view"
                value={roleCode}
                onChange={(event) => setRoleCode(event.target.value)}
              />
            </FormField>
            <Button data-testid="affiliation-create" htmlType="submit" type="primary" autoInsertSpace={false}>
              建立
            </Button>
          </form>
        </ContentCard>

        <ContentCard
          title="范围与角色动作"
          description={
            selected
              ? `当前归属：${orgName(organizations, selected.organizationId)}`
              : '选择用户后，作用于第一条归属。'
          }
        >
          <div className="ne-row">
            <Button
              data-testid="affiliation-remove"
              htmlType="button"
              danger
              autoInsertSpace={false}
              onClick={() => {
                if (selected) void send(ADMIN_AFFILIATION_ROUTES.remove.replace(':id', selected.id), 'DELETE', null)
              }}
            >
              解除
            </Button>
            <Button
              data-testid="scope-narrow"
              htmlType="button"
              autoInsertSpace={false}
              onClick={() => {
                if (!selected) return
                const next = narrower(selected.dataScope)
                void send(ADMIN_AFFILIATION_ROUTES.scope.replace(':id', selected.id), 'POST', { dataScope: next })
              }}
            >
              改窄
            </Button>
            <Button
              data-testid="scope-widen"
              htmlType="button"
              autoInsertSpace={false}
              onClick={() => {
                if (!selected) return
                const next = wider(selected.dataScope)
                void send(ADMIN_AFFILIATION_ROUTES.scope.replace(':id', selected.id), 'POST', { dataScope: next })
              }}
            >
              改宽
            </Button>
            <Button
              data-testid="role-grant"
              htmlType="button"
              autoInsertSpace={false}
              onClick={() => {
                if (!selected) return
                void send(ADMIN_AFFILIATION_ROUTES.grant.replace(':id', selected.id), 'POST', { roleCode })
              }}
            >
              授予
            </Button>
            <Button
              data-testid="role-revoke"
              htmlType="button"
              autoInsertSpace={false}
              onClick={() => {
                const role = selected?.roles[0]
                if (!selected || !role) return
                void send(
                  ADMIN_AFFILIATION_ROUTES.revoke.replace(':id', selected.id).replace(':roleCode', role.code),
                  'DELETE',
                  null,
                )
              }}
            >
              解除角色
            </Button>
          </div>
          <p className="ne-muted">改宽数据范围或解除预置角色会触发免问窗口校验。</p>
        </ContentCard>
      </div>

      <ContentCard
        title="当前归属"
        description="每条归属显示数据范围与已授予角色。"
        extra={<span className="ne-muted">共 {affiliations.length} 条</span>}
      >
        {affiliations.length === 0 ? (
          <EmptyState>选择用户后显示组织归属</EmptyState>
        ) : (
          <div className="ne-table">
            <div className="ne-table__head">
              <span>组织</span>
              <span>数据范围</span>
              <span>角色</span>
              <span>操作</span>
            </div>
            {affiliations.map((affiliation) => (
              <div key={affiliation.id} className="ne-table__row" data-testid={`affiliation-row-${affiliation.id}`}>
                <div data-label="组织">
                  <div className="ne-table__primary">
                    {orgName(organizations, affiliation.organizationId)}
                  </div>
                </div>
                <div data-label="数据范围">
                  <StatusTag tone="brand">
                    <span data-testid={`affiliation-scope-${affiliation.id}`}>
                      {dataScopeLabel(affiliation.dataScope)}
                    </span>
                  </StatusTag>
                </div>
                <div
                  className="ne-table__secondary"
                  data-label="角色"
                  data-testid={`affiliation-roles-${affiliation.id}`}
                >
                  {affiliation.roles.map((role) => role.code).join(' ')}
                </div>
                <div className="ne-table__cell--actions" data-label="操作">
                  {selected?.id === affiliation.id ? <StatusTag tone="success">当前</StatusTag> : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </ContentCard>

      {blockers.length > 0 ? (
        <ContentCard title="挡路关系" description="授予被拒时，先解除这些挡路关系，再重新授予。">
          <div data-testid="grant-blockers" className="ne-stack">
            {blockers.map((blocker) => (
              <div
                key={`${blocker.kind}-${blocker.loginName}-${blocker.organizationName ?? ''}`}
                className="ne-row"
              >
                <StatusTag tone="warning">{blocker.kind === 'taskforce' ? '专班' : blocker.kind}</StatusTag>
                <span>{blocker.organizationName ?? blocker.loginName}</span>
                <Button
                  data-testid="grant-blocker-remove"
                  htmlType="button"
                  size="small"
                  autoInsertSpace={false}
                  onClick={() => {
                    if (blocker.kind !== 'taskforce') {
                      fail(AFFILIATION_BLOCKER_HINT)
                      return
                    }
                    void removeTaskforceBlocker(blocker.loginName).then((removed) => {
                      if (!removed) return
                      setBlockers((current) =>
                        current.filter(
                          (item) => !(item.kind === blocker.kind && item.loginName === blocker.loginName),
                        ),
                      )
                    })
                  }}
                >
                  解除
                </Button>
              </div>
            ))}
          </div>
        </ContentCard>
      ) : null}
    </div>
  )
}

function narrower(scope: DataScope): DataScope {
  const index = DATA_SCOPES.indexOf(scope)
  return DATA_SCOPES[Math.min(index + 1, DATA_SCOPES.length - 1)] ?? scope
}

function wider(scope: DataScope): DataScope {
  const index = DATA_SCOPES.indexOf(scope)
  return DATA_SCOPES[Math.max(index - 1, 0)] ?? scope
}
