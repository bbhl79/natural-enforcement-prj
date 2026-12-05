// 授权屏幕（规格 §22）。先选用户，再列出归属。挡路关系不自动删除。
// 收到 STEP_UP_REQUIRED 时停在本屏。
import { useEffect, useState, type FormEvent } from 'react'
import { Button } from 'antd'
import {
  ADMIN_AFFILIATION_ROUTES,
  ADMIN_TASKFORCE_ROUTES,
  ADMIN_USER_ROUTES,
  AdminUserListSchema,
  AffiliationListSchema,
  DATA_SCOPES,
  TaskforceListSchema,
  type AdminUserList,
  type AffiliationList,
  type DataScope,
} from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { accessToken } from './memory.js'

type Blocker = { kind: string; loginName: string; organizationName?: string }

export function GrantBoard({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const [users, setUsers] = useState<AdminUserList['users']>([])
  const [userId, setUserId] = useState('')
  const [affiliations, setAffiliations] = useState<AffiliationList['affiliations']>([])
  const [organizationId, setOrganizationId] = useState('')
  const [dataScope, setDataScope] = useState<DataScope>('org')
  const [roleCode, setRoleCode] = useState('')
  const [blockers, setBlockers] = useState<Blocker[]>([])
  const [stepUpRequired, setStepUpRequired] = useState(false)
  const [listed, setListed] = useState(0)

  useEffect(() => {
    const token = accessToken()
    void fetchImpl(new URL(ADMIN_USER_ROUTES.list, resolveApiBaseUrl()), {
      headers: token ? { authorization: `Bearer ${token}` } : {},
    })
      .then(async (response) => {
        if (!response.ok) return
        const parsed = AdminUserListSchema.safeParse(await response.json())
        if (!parsed.success) return
        setUsers(parsed.data.users)
      })
      .catch(() => undefined)
  }, [fetchImpl])

  useEffect(() => {
    if (!userId) {
      setAffiliations([])
      return
    }
    const token = accessToken()
    const url = new URL(ADMIN_AFFILIATION_ROUTES.list, resolveApiBaseUrl())
    url.searchParams.set('userId', userId)
    void fetchImpl(url, { headers: token ? { authorization: `Bearer ${token}` } : {} })
      .then(async (response) => {
        if (!response.ok) return
        const parsed = AffiliationListSchema.safeParse(await response.json())
        if (!parsed.success) return
        setAffiliations(parsed.data.affiliations)
      })
      .catch(() => undefined)
  }, [fetchImpl, userId, listed])

  const selected = affiliations[0]

  const send = async (path: string, method: string, body: unknown): Promise<void> => {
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
      setListed((value) => value + 1)
      return
    }
    const payload = (await response.json().catch(() => null)) as { code?: string; grants?: Blocker[] } | null
    if (payload?.code === 'STEP_UP_REQUIRED') setStepUpRequired(true)
    if (payload?.code === 'ADMIN_ROLE_GRANT_BLOCKED') setBlockers(payload.grants ?? [])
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

  return (
    <div data-testid="grant-board">
      {stepUpRequired ? <div data-testid="grant-step-up-required" /> : null}
      <select data-testid="grant-user" value={userId} onChange={(event) => setUserId(event.target.value)}>
        <option value="">选择用户</option>
        {users.map((user) => (
          <option key={user.id} value={user.id}>
            {user.loginName}
          </option>
        ))}
      </select>
      <form onSubmit={create}>
        <input data-testid="affiliation-organization" value={organizationId} onChange={(event) => setOrganizationId(event.target.value)} />
        <select data-testid="affiliation-scope" value={dataScope} onChange={(event) => setDataScope(event.target.value as DataScope)}>
          {DATA_SCOPES.map((scope) => (
            <option key={scope} value={scope}>
              {scope}
            </option>
          ))}
        </select>
        <input data-testid="affiliation-role" value={roleCode} onChange={(event) => setRoleCode(event.target.value)} />
        <Button data-testid="affiliation-create" htmlType="submit" autoInsertSpace={false}>
          建立
        </Button>
      </form>
      {affiliations.map((affiliation) => (
        <div key={affiliation.id} data-testid={`affiliation-row-${affiliation.id}`}>
          <span data-testid={`affiliation-scope-${affiliation.id}`}>{affiliation.dataScope}</span>
          <span data-testid={`affiliation-roles-${affiliation.id}`}>
            {affiliation.roles.map((role) => role.code).join(' ')}
          </span>
        </div>
      ))}
      <Button
        data-testid="affiliation-remove"
        htmlType="button"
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
      {blockers.length > 0 ? (
        <div data-testid="grant-blockers">
          {blockers.map((blocker) => (
            <div key={`${blocker.kind}-${blocker.loginName}-${blocker.organizationName ?? ''}`}>
              <span>{blocker.organizationName ?? blocker.loginName}</span>
              <Button
                data-testid="grant-blocker-remove"
                htmlType="button"
                autoInsertSpace={false}
                onClick={() => {
                  if (blocker.kind !== 'taskforce') return
                  void removeTaskforceBlocker(fetchImpl, blocker.loginName).then((removed) => {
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
      ) : null}
    </div>
  )
}

/** 专班挡路关系经专班接口解除。点下去才删，拒绝授予时不自己删。 */
async function removeTaskforceBlocker(fetchImpl: typeof fetch, loginName: string): Promise<boolean> {
  const token = accessToken()
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {}
  const listed = await fetchImpl(new URL(ADMIN_TASKFORCE_ROUTES.list, resolveApiBaseUrl()), { headers })
  if (!listed.ok) return false
  const parsed = TaskforceListSchema.safeParse(await listed.json())
  if (!parsed.success) return false
  const hit = parsed.data.taskforces
    .filter((taskforce) => taskforce.status === 'active')
    .flatMap((taskforce) =>
      taskforce.members
        .filter((member) => member.loginName === loginName)
        .map((member) => ({ taskforceId: taskforce.id, membershipId: member.id })),
    )[0]
  if (!hit) return false
  const removed = await fetchImpl(
    new URL(
      ADMIN_TASKFORCE_ROUTES.member.replace(':id', hit.taskforceId).replace(':membershipId', hit.membershipId),
      resolveApiBaseUrl(),
    ),
    { method: 'DELETE', headers },
  )
  return removed.ok
}

function narrower(scope: DataScope): DataScope {
  const index = DATA_SCOPES.indexOf(scope)
  return DATA_SCOPES[Math.min(index + 1, DATA_SCOPES.length - 1)] ?? scope
}

function wider(scope: DataScope): DataScope {
  const index = DATA_SCOPES.indexOf(scope)
  return DATA_SCOPES[Math.max(index - 1, 0)] ?? scope
}
