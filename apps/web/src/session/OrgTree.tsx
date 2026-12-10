import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import {
  ORGANIZATION_ROUTES,
  OrganizationListSchema,
  OrganizationNodeSchema,
  type OrganizationNode,
} from '@ne/contracts'
import { resolveApiBaseUrl, useCurrentUserQuery } from '../api.js'
import { ConfirmAction } from '../ui/ConfirmAction.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { StatusTag } from '../ui/StatusTag.js'
import { authedFetch } from './authed-fetch.js'
import { STEP_UP_REQUIRED_TEXT, UNAVAILABLE_TEXT } from './failure.js'
import { useRejection } from './use-rejection.js'

const JSON_HEADERS = { 'content-type': 'application/json' }

export function OrgTree({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const current = useCurrentUserQuery()
  const canManage = current.data?.permissions.includes('org:manage') ?? false
  const [organizations, setOrganizations] = useState<readonly OrganizationNode[]>([])
  const { error, stepUp, attempt, fail } = useRejection()

  const load = useCallback(async (): Promise<void> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(ORGANIZATION_ROUTES.base, resolveApiBaseUrl())),
    )
    if (!response) return
    const body = OrganizationListSchema.safeParse(await response.json().catch(() => null))
    if (!body.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setOrganizations(body.data.organizations)
  }, [attempt, fail, fetchImpl])

  useEffect(() => {
    void load()
  }, [load])

  // 三个动作都返回是否成功：失败时输入框留在原处，已填的名称不清空。
  const createChild = async (parentId: string, displayName: string): Promise<boolean> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(ORGANIZATION_ROUTES.base, resolveApiBaseUrl()), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ displayName, parentId }),
      }),
    )
    if (!response) return false
    await load()
    return true
  }

  const rename = async (id: string, displayName: string): Promise<boolean> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(`${ORGANIZATION_ROUTES.base}/${id}`, resolveApiBaseUrl()), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ displayName }),
      }),
    )
    if (!response) return false
    const body = OrganizationNodeSchema.safeParse(await response.json().catch(() => null))
    if (!body.success) {
      fail(UNAVAILABLE_TEXT)
      return false
    }
    await load()
    return true
  }

  const changeEnabled = async (id: string, action: 'disable' | 'enable'): Promise<boolean> => {
    const response = await attempt(() =>
      authedFetch(fetchImpl, new URL(`${ORGANIZATION_ROUTES.base}/${id}/${action}`, resolveApiBaseUrl()), {
        method: 'POST',
      }),
    )
    if (!response) return false
    const body = OrganizationListSchema.safeParse(await response.json().catch(() => null))
    if (!body.success) {
      fail(UNAVAILABLE_TEXT)
      return false
    }
    setOrganizations(body.data.organizations)
    return true
  }

  const byId = new Map(organizations.map((org) => [org.id, org]))

  return (
    <div data-testid="org-tree" data-stayed={stepUp ? 'true' : 'false'} className="ne-stack">
      {stepUp ? (
        <div data-testid="org-step-up-required" className="ne-card ne-empty">
          {STEP_UP_REQUIRED_TEXT}
        </div>
      ) : null}
      {error ? <ErrorNotice testId="org-error">{error}</ErrorNotice> : null}
      <ContentCard
        title="组织架构"
        description="停用会级联影响下级组织；启用只恢复当前节点。"
        extra={<span className="ne-muted">共 {organizations.length} 个节点</span>}
      >
        {organizations.length === 0 ? (
          <EmptyState>暂无组织节点</EmptyState>
        ) : (
          <div className="ne-org">
            {organizations.map((org) => (
              <OrgNode
                key={org.id}
                org={org}
                depth={depthOf(org, byId)}
                canManage={canManage}
                onCreate={createChild}
                onRename={rename}
                onDisable={(id) => changeEnabled(id, 'disable')}
                onEnable={(id) => changeEnabled(id, 'enable')}
              />
            ))}
          </div>
        )}
      </ContentCard>
    </div>
  )
}

function depthOf(org: OrganizationNode, byId: Map<string, OrganizationNode>, guard = new Set<string>()): number {
  if (org.parentId === null || guard.has(org.id)) return 0
  const parent = byId.get(org.parentId)
  if (!parent) return 0
  guard.add(org.id)
  return 1 + depthOf(parent, byId, guard)
}

function OrgNode({
  org,
  depth,
  canManage,
  onCreate,
  onRename,
  onDisable,
  onEnable,
}: {
  org: OrganizationNode
  depth: number
  canManage: boolean
  onCreate: (parentId: string, displayName: string) => Promise<boolean>
  onRename: (id: string, displayName: string) => Promise<boolean>
  onDisable: (id: string) => Promise<boolean>
  onEnable: (id: string) => Promise<boolean>
}) {
  const [naming, setNaming] = useState(false)
  const [renaming, setRenaming] = useState(false)
  return (
    <div
      className={`ne-org__node${org.enabled ? '' : ' ne-org__node--disabled'}`}
      data-testid="org-node"
      data-org-id={org.id}
      style={{ '--ne-org-depth': depth } as CSSProperties}
    >
      <div className="ne-org__main">
        <span className="ne-org__name" data-testid="org-display-name">
          {org.displayName}
        </span>
        <StatusTag tone={org.enabled ? 'success' : 'danger'}>
          <span data-testid="org-enabled">{org.enabled ? '启用' : '停用'}</span>
        </StatusTag>
        <span className="ne-org__reason" data-testid="org-disabled-reason">
          {org.disabledReason === 'self' ? '自身' : org.disabledReason === 'cascade' ? '上级级联' : ''}
        </span>
      </div>
      <div className="ne-org__actions">
        {canManage && org.enabled ? (
          naming ? (
            <NameForm
              testId="org-create"
              label="建立"
              onSubmit={(displayName) =>
                onCreate(org.id, displayName).then((done) => {
                  if (done) setNaming(false)
                })
              }
            />
          ) : (
            <button className="ne-org__action" data-testid="org-create" type="button" onClick={() => setNaming(true)}>
              建立
            </button>
          )
        ) : null}
        {canManage && !org.isRoot ? (
          renaming ? (
            <NameForm
              testId="org-rename"
              label="修改"
              initial={org.displayName}
              onSubmit={(displayName) =>
                onRename(org.id, displayName).then((done) => {
                  if (done) setRenaming(false)
                })
              }
            />
          ) : (
            <button className="ne-org__action" data-testid="org-rename" type="button" onClick={() => setRenaming(true)}>
              修改
            </button>
          )
        ) : null}
        {canManage && !org.isRoot && org.enabled ? (
          <ConfirmAction
            testId="org-disable"
            okText="停用"
            title={`停用「${org.displayName}」？`}
            description="停用后该组织及下级将不可用：归属与授予只暂停、不删除，点位和证据只能只读；之后可以重新启用。"
            onConfirm={() => void onDisable(org.id)}
          >
            <button className="ne-org__action ne-org__action--danger" data-testid="org-disable" type="button">
              停用
            </button>
          </ConfirmAction>
        ) : null}
        {canManage && !org.enabled ? (
          <button
            className="ne-org__action"
            data-testid="org-enable"
            type="button"
            onClick={() => void onEnable(org.id)}
          >
            重新启用
          </button>
        ) : null}
      </div>
    </div>
  )
}

function NameForm({
  testId,
  label,
  initial = '',
  onSubmit,
}: {
  testId: string
  label: string
  initial?: string
  onSubmit: (displayName: string) => Promise<unknown>
}) {
  const [displayName, setDisplayName] = useState(initial)
  return (
    <form
      className="ne-org__form"
      data-testid={`${testId}-form`}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        void onSubmit(displayName)
      }}
    >
      <input
        className="ne-org__input"
        data-testid={`${testId}-name`}
        value={displayName}
        placeholder="名称"
        onChange={(event) => setDisplayName(event.target.value)}
      />
      <button className="ne-org__action" data-testid={testId} type="submit">
        {label}
      </button>
    </form>
  )
}
