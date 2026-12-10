// 授权屏幕（规格 §22）。先选用户，再列出归属和专班成员。挡路关系不自动删除，点解除才删。
// 解除按挡路项自带的标识发请求：非根归属解除那条归属，根归属只解除挡路的角色授予，
// 专班解除那条成员关系（规格 §17）。收到 STEP_UP_REQUIRED 时停在本屏；其余拒绝给一句中文提示（#152）。
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Button, Popconfirm } from 'antd'
import {
  ADMIN_AFFILIATION_ROUTES,
  ADMIN_ROLE_ROUTES,
  ADMIN_TASKFORCE_ROUTES,
  ADMIN_USER_ROUTES,
  AdminUserListSchema,
  AffiliationListSchema,
  DATA_SCOPES,
  ORGANIZATION_ROUTES,
  OrganizationListSchema,
  RoleListSchema,
  TaskforceListSchema,
  type AdminUserList,
  type Affiliation,
  type AffiliationList,
  type DataScope,
  type OrganizationNode,
  type RoleGrantBlocker,
  type RoleList,
  type TaskforceList,
  type TaskforceMember,
} from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { presetRoleLabel } from '../lib/labels.js'
import { dataScopeLabel } from '../lib/scope-label.js'
import { ConfirmAction } from '../ui/ConfirmAction.js'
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
const NO_TASKFORCE_PERMISSION = '当前账号没有专班管理权限，专班成员无法列出。'
const ROLES_UNAVAILABLE = '角色列表暂时取不到，无法选择角色，请刷新页面后重试。'

interface Membership {
  taskforceId: string
  taskforceName: string
  status: 'active' | 'archived'
  member: TaskforceMember
}

/** 动作作用的对象：一条组织归属，或一条专班成员关系。 */
type Target =
  | { kind: 'affiliation'; affiliation: Affiliation }
  | { kind: 'taskforce'; membership: Membership }

/** 选中的那条；没有选中或已经不存在时退回第一条归属，没有归属再退回第一条专班成员。 */
function resolveTarget(
  key: string,
  affiliations: readonly Affiliation[],
  memberships: readonly Membership[],
): Target | undefined {
  const chosen = affiliations.find((item) => item.id === key)
  if (chosen) return { kind: 'affiliation', affiliation: chosen }
  const chosenMembership = memberships.find((item) => item.member.id === key)
  if (chosenMembership) return { kind: 'taskforce', membership: chosenMembership }
  const firstAffiliation = affiliations[0]
  if (firstAffiliation) return { kind: 'affiliation', affiliation: firstAffiliation }
  const firstMembership = memberships[0]
  return firstMembership ? { kind: 'taskforce', membership: firstMembership } : undefined
}

interface HeldRole {
  code: string
  label: string
}

/** 已授予的角色：三员角色显示中文名，自定义角色显示操作者自己起的标识。 */
function rolesOf(target: Target | undefined): HeldRole[] {
  if (!target) return []
  return target.kind === 'affiliation'
    ? target.affiliation.roles.map((role) => ({
        code: role.code,
        label: role.preset ? presetRoleLabel(role.code) : role.code,
      }))
    : target.membership.member.roles.map((role) => ({ code: role.code, label: role.code }))
}

function describeTarget(target: Target | undefined, organizations: readonly OrganizationNode[]): string {
  if (!target) return '选择用户后，在下面的列表里选择要操作的归属或专班成员。'
  return target.kind === 'affiliation'
    ? `当前归属：${orgName(organizations, target.affiliation.organizationId)}`
    : `当前专班成员：${target.membership.taskforceName}（${target.membership.member.displayName}）`
}

/** 挡路关系的一句话说清要解除的是什么：哪条归属、归属上的哪些角色授予、哪个专班的成员关系。 */
function describeBlocker(blocker: RoleGrantBlocker): string {
  if (blocker.kind === 'taskforce') return `${blocker.loginName} 在「${blocker.taskforceName}」的专班成员关系`
  if (blocker.rootAffiliation) {
    return `${blocker.organizationName}（根组织）上的角色授予：${blocker.roleCodes.map(presetRoleLabel).join('、')}`
  }
  return `${blocker.organizationName} 的组织归属`
}

function blockerKey(blocker: RoleGrantBlocker): string {
  return blocker.kind === 'taskforce' ? `taskforce-${blocker.membershipId}` : `affiliation-${blocker.affiliationId}`
}

export function GrantBoard({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const [users, setUsers] = useState<AdminUserList['users']>([])
  const [userId, setUserId] = useState('')
  const [affiliations, setAffiliations] = useState<AffiliationList['affiliations']>([])
  const [taskforces, setTaskforces] = useState<TaskforceList['taskforces']>([])
  const [taskforceNote, setTaskforceNote] = useState<string | null>(null)
  const [roles, setRoles] = useState<RoleList['roles']>([])
  const [roleNote, setRoleNote] = useState<string | null>(null)
  const [organizations, setOrganizations] = useState<readonly OrganizationNode[]>([])
  const [organizationId, setOrganizationId] = useState('')
  const [dataScope, setDataScope] = useState<DataScope>('org')
  const [roleCode, setRoleCode] = useState('')
  const [targetKey, setTargetKey] = useState('')
  const [revokeRole, setRevokeRole] = useState('')
  const [blockers, setBlockers] = useState<RoleGrantBlocker[]>([])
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

  // 角色从角色列表里选：显示中文名，值是角色标识。停用的角色授不了，不列。
  const loadRoles = useCallback(async (): Promise<void> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(ADMIN_ROLE_ROUTES.base, resolveApiBaseUrl())),
    )
    if (!response) {
      setRoleNote(ROLES_UNAVAILABLE)
      return
    }
    const parsed = RoleListSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      setRoleNote(ROLES_UNAVAILABLE)
      return
    }
    setRoleNote(null)
    setRoles(parsed.data.roles.filter((role) => role.enabled))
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

  // 专班列表要 taskforce:manage，授权屏本身不要求：没有这个权限点时只说明列不出，不当成故障。
  const loadTaskforces = useCallback(async (): Promise<void> => {
    if (!userId) {
      setTaskforces([])
      setTaskforceNote(null)
      return
    }
    let response: Response
    try {
      response = await authedFetch(fetchImpl, new URL(ADMIN_TASKFORCE_ROUTES.list, resolveApiBaseUrl()))
    } catch {
      fail(NETWORK_TEXT)
      return
    }
    if (response.status === 403) {
      setTaskforces([])
      setTaskforceNote(NO_TASKFORCE_PERMISSION)
      return
    }
    if (!response.ok) {
      await reject(response)
      return
    }
    const parsed = TaskforceListSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setTaskforceNote(null)
    setTaskforces(parsed.data.taskforces)
  }, [fail, fetchImpl, reject, userId])

  useEffect(() => {
    void loadUsers()
    void loadOrganizations()
    void loadRoles()
  }, [loadUsers, loadOrganizations, loadRoles])

  useEffect(() => {
    void loadAffiliations()
    void loadTaskforces()
  }, [loadAffiliations, loadTaskforces, listed])

  const memberships: Membership[] = taskforces.flatMap((taskforce) =>
    taskforce.members
      .filter((member) => member.userId === userId)
      .map((member) => ({
        taskforceId: taskforce.id,
        taskforceName: taskforce.displayName,
        status: taskforce.status,
        member,
      })),
  )
  const target = resolveTarget(targetKey, affiliations, memberships)
  const selected = target?.kind === 'affiliation' ? target.affiliation : undefined
  const targetRoles = rolesOf(target)
  const revokeCode = targetRoles.some((role) => role.code === revokeRole) ? revokeRole : targetRoles[0]?.code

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

  const grantRole = (): void => {
    if (!target) return
    if (target.kind === 'affiliation') {
      void send(ADMIN_AFFILIATION_ROUTES.grant.replace(':id', target.affiliation.id), 'POST', { roleCode })
      return
    }
    void send(
      ADMIN_TASKFORCE_ROUTES.grant
        .replace(':id', target.membership.taskforceId)
        .replace(':membershipId', target.membership.member.id),
      'POST',
      { roleCode },
    )
  }

  const revokeSelectedRole = (): void => {
    if (!target || !revokeCode) return
    if (target.kind === 'affiliation') {
      void send(
        ADMIN_AFFILIATION_ROUTES.revoke.replace(':id', target.affiliation.id).replace(':roleCode', revokeCode),
        'DELETE',
        null,
      )
      return
    }
    void send(
      ADMIN_TASKFORCE_ROUTES.revoke
        .replace(':id', target.membership.taskforceId)
        .replace(':membershipId', target.membership.member.id)
        .replace(':roleCode', revokeCode),
      'DELETE',
      null,
    )
  }

  /**
   * 发一次解除请求。网络异常给提示；404 当作已经解除（可能已被他人解除，或上一次只解除了一部分），
   * 其余拒绝交给 reject（免问窗口未开停在原屏并提示）。
   */
  const removeAt = async (path: string): Promise<boolean> => {
    let response: Response
    try {
      response = await authedFetch(fetchImpl, new URL(path, resolveApiBaseUrl()), { method: 'DELETE' })
    } catch {
      fail(NETWORK_TEXT)
      return false
    }
    if (response.ok || response.status === 404) return true
    await reject(response)
    return false
  }

  /**
   * 挡路关系由操作者点解除才删，按挡路项自带的标识精确对应（规格 §17）：
   * 非根组织归属解除那条归属；根归属只解除挡路的角色授予，归属留着；
   * 进行中专班解除对应那条成员关系。解除后列表重拉，挡路关系里只去掉这一条。
   */
  const removeBlocker = async (blocker: RoleGrantBlocker): Promise<void> => {
    clear()
    let removed = true
    if (blocker.kind === 'taskforce') {
      removed = await removeAt(
        ADMIN_TASKFORCE_ROUTES.member.replace(':id', blocker.taskforceId).replace(':membershipId', blocker.membershipId),
      )
    } else if (!blocker.rootAffiliation) {
      removed = await removeAt(ADMIN_AFFILIATION_ROUTES.remove.replace(':id', blocker.affiliationId))
    } else {
      for (const code of blocker.roleCodes) {
        removed = await removeAt(
          ADMIN_AFFILIATION_ROUTES.revoke.replace(':id', blocker.affiliationId).replace(':roleCode', code),
        )
        if (!removed) break
      }
    }
    if (!removed) return
    setListed((value) => value + 1)
    setBlockers((current) => current.filter((item) => item !== blocker))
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
            onChange={(event) => {
              setUserId(event.target.value)
              setTargetKey('')
              setRevokeRole('')
              setBlockers([])
            }}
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
            <FormField
              label="角色"
              htmlFor="affiliation-role"
              help="留空表示只建立归属，不授予角色。建立归属时不能选三员角色，三员角色在右边「授予」。"
            >
              <select
                id="affiliation-role"
                className="ne-input"
                data-testid="affiliation-role"
                value={roleCode}
                onChange={(event) => setRoleCode(event.target.value)}
              >
                <option value="">不授予角色</option>
                {roles.map((role) => (
                  <option key={role.code} value={role.code}>
                    {role.displayName}
                  </option>
                ))}
              </select>
            </FormField>
            {roleNote ? (
              <p className="ne-muted" data-testid="grant-role-note">
                {roleNote}
              </p>
            ) : null}
            <Button data-testid="affiliation-create" htmlType="submit" type="primary" autoInsertSpace={false}>
              建立
            </Button>
          </form>
        </ContentCard>

        <ContentCard title="范围与角色动作" description={describeTarget(target, organizations)}>
          {targetRoles.length > 0 ? (
            <FormField label="要解除的角色" htmlFor="role-select">
              <select
                id="role-select"
                className="ne-input"
                data-testid="role-select"
                value={revokeCode}
                onChange={(event) => setRevokeRole(event.target.value)}
              >
                {targetRoles.map((role) => (
                  <option key={role.code} value={role.code}>
                    {role.label}
                  </option>
                ))}
              </select>
            </FormField>
          ) : null}
          <div className="ne-row">
            <ConfirmAction
              testId="affiliation-remove"
              okText="解除"
              title={`解除「${selected ? orgName(organizations, selected.organizationId) : ''}」的组织归属？`}
              description="这条归属上的角色授予会一并解除，之后需要重新建立归属。"
              onConfirm={() => {
                if (selected) void send(ADMIN_AFFILIATION_ROUTES.remove.replace(':id', selected.id), 'DELETE', null)
              }}
            >
              <Button
                data-testid="affiliation-remove"
                htmlType="button"
                danger
                autoInsertSpace={false}
                disabled={!selected}
              >
                解除
              </Button>
            </ConfirmAction>
            <Button
              data-testid="scope-narrow"
              htmlType="button"
              autoInsertSpace={false}
              disabled={!selected}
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
              disabled={!selected}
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
              disabled={!target || !roleCode}
              onClick={grantRole}
            >
              授予
            </Button>
            <Button
              data-testid="role-revoke"
              htmlType="button"
              autoInsertSpace={false}
              disabled={!target || !revokeCode}
              onClick={revokeSelectedRole}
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
                  {affiliation.roles.map((role) => (role.preset ? presetRoleLabel(role.code) : role.code)).join(' ')}
                </div>
                <div className="ne-table__cell--actions" data-label="操作">
                  {selected?.id === affiliation.id ? <StatusTag tone="success">当前</StatusTag> : null}
                  <Button
                    data-testid={`affiliation-select-${affiliation.id}`}
                    htmlType="button"
                    size="small"
                    autoInsertSpace={false}
                    onClick={() => {
                      setTargetKey(affiliation.id)
                      setRevokeRole('')
                    }}
                  >
                    选择
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </ContentCard>

      <ContentCard
        title="专班成员"
        description="这名用户所在的专班；专班上的授予只放自定义角色。"
        extra={<span className="ne-muted">共 {memberships.length} 条</span>}
      >
        {taskforceNote ? (
          <p className="ne-muted" data-testid="grant-taskforce-note">
            {taskforceNote}
          </p>
        ) : null}
        {memberships.length === 0 ? (
          <EmptyState>{userId ? '该用户不在任何专班' : '选择用户后显示专班成员'}</EmptyState>
        ) : (
          <div className="ne-table">
            <div className="ne-table__head">
              <span>专班</span>
              <span>状态</span>
              <span>角色</span>
              <span>操作</span>
            </div>
            {memberships.map(({ taskforceName, status, member }) => (
              <div key={member.id} className="ne-table__row" data-testid={`taskforce-member-row-${member.id}`}>
                <div data-label="专班">
                  <div className="ne-table__primary">{taskforceName}</div>
                  <div className="ne-table__secondary">
                    {member.displayName}（{member.loginName}）
                  </div>
                </div>
                <div data-label="状态">
                  <StatusTag tone={status === 'active' ? 'success' : 'neutral'}>
                    {status === 'active' ? '进行中' : '已归档'}
                  </StatusTag>
                </div>
                <div
                  className="ne-table__secondary"
                  data-label="角色"
                  data-testid={`taskforce-member-roles-${member.id}`}
                >
                  {member.roles.map((role) => role.code).join(' ') || '—'}
                </div>
                <div className="ne-table__cell--actions" data-label="操作">
                  {target?.kind === 'taskforce' && target.membership.member.id === member.id ? (
                    <StatusTag tone="success">当前</StatusTag>
                  ) : null}
                  <Button
                    data-testid={`taskforce-member-select-${member.id}`}
                    htmlType="button"
                    size="small"
                    autoInsertSpace={false}
                    onClick={() => {
                      setTargetKey(member.id)
                      setRevokeRole('')
                    }}
                  >
                    选择
                  </Button>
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
              <div key={blockerKey(blocker)} className="ne-row">
                <StatusTag tone="warning">
                  {blocker.kind === 'taskforce' ? '专班' : blocker.rootAffiliation ? '角色授予' : '组织归属'}
                </StatusTag>
                <span>{describeBlocker(blocker)}</span>
                <Popconfirm
                  title={
                    blocker.kind === 'taskforce'
                      ? '把该用户移出这个专班？'
                      : blocker.rootAffiliation
                        ? '只解除这些角色授予？'
                        : '解除这条组织归属？'
                  }
                  description={
                    blocker.kind === 'taskforce'
                      ? '这条成员关系上的角色授予会一并解除。'
                      : blocker.rootAffiliation
                        ? '根归属保留，只解除上面列出的角色授予。'
                        : '这条归属上的角色授予会一并解除，之后需要重新建立归属。'
                  }
                  okText="解除"
                  cancelText="取消"
                  okButtonProps={{ danger: true, autoInsertSpace: false }}
                  onConfirm={() => void removeBlocker(blocker)}
                >
                  <Button
                    data-testid="grant-blocker-remove"
                    htmlType="button"
                    size="small"
                    autoInsertSpace={false}
                  >
                    解除
                  </Button>
                </Popconfirm>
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
