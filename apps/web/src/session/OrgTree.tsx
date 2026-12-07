import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import {
  ORGANIZATION_ROUTES,
  OrganizationListSchema,
  OrganizationNodeSchema,
  type OrganizationNode,
} from '@ne/contracts'
import { resolveApiBaseUrl, useCurrentUserQuery } from '../api.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { StatusTag } from '../ui/StatusTag.js'
import { accessToken } from './memory.js'

export function OrgTree({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const current = useCurrentUserQuery()
  const canManage = current.data?.permissions.includes('org:manage') ?? false
  const [organizations, setOrganizations] = useState<readonly OrganizationNode[]>([])
  const [stayed, setStayed] = useState(false)

  useEffect(() => {
    let cancelled = false
    void fetchImpl(new URL(ORGANIZATION_ROUTES.base, resolveApiBaseUrl()), {
      headers: authHeaders(),
    }).then(async (response) => {
      if (!response.ok || cancelled) return
      const body = OrganizationListSchema.safeParse(await response.json())
      if (!cancelled && body.success) setOrganizations(body.data.organizations)
    })
    return () => {
      cancelled = true
    }
  }, [fetchImpl])

  const load = async (): Promise<void> => {
    const response = await fetchImpl(new URL(ORGANIZATION_ROUTES.base, resolveApiBaseUrl()), {
      headers: authHeaders(),
    })
    if (!response.ok) return
    const body = OrganizationListSchema.parse(await response.json())
    setOrganizations(body.organizations)
  }

  const createChild = async (parentId: string, displayName: string): Promise<void> => {
    const response = await fetchImpl(new URL(ORGANIZATION_ROUTES.base, resolveApiBaseUrl()), {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ displayName, parentId }),
    })
    if (!response.ok) return
    await load()
  }

  const rename = async (id: string, displayName: string): Promise<void> => {
    const response = await fetchImpl(new URL(`${ORGANIZATION_ROUTES.base}/${id}`, resolveApiBaseUrl()), {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ displayName }),
    })
    if (!response.ok) return
    OrganizationNodeSchema.parse(await response.json())
    await load()
  }

  const changeEnabled = async (id: string, action: 'disable' | 'enable'): Promise<void> => {
    const response = await fetchImpl(new URL(`${ORGANIZATION_ROUTES.base}/${id}/${action}`, resolveApiBaseUrl()), {
      method: 'POST',
      headers: authHeaders(),
    })
    if (response.status === 403) {
      const body = (await response.json()) as { code?: string }
      if (body.code === 'STEP_UP_REQUIRED') {
        setStayed(true)
        return
      }
    }
    if (!response.ok) return
    const body = OrganizationListSchema.parse(await response.json())
    setOrganizations(body.organizations)
    setStayed(false)
  }

  const byId = new Map(organizations.map((org) => [org.id, org]))

  return (
    <div data-testid="org-tree" data-stayed={stayed ? 'true' : 'false'} className="ne-stack">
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
  onCreate: (parentId: string, displayName: string) => Promise<void>
  onRename: (id: string, displayName: string) => Promise<void>
  onDisable: (id: string) => Promise<void>
  onEnable: (id: string) => Promise<void>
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
              onSubmit={(displayName) => onCreate(org.id, displayName).then(() => setNaming(false))}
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
              onSubmit={(displayName) => onRename(org.id, displayName).then(() => setRenaming(false))}
            />
          ) : (
            <button className="ne-org__action" data-testid="org-rename" type="button" onClick={() => setRenaming(true)}>
              修改
            </button>
          )
        ) : null}
        {canManage && !org.isRoot && org.enabled ? (
          <button
            className="ne-org__action ne-org__action--danger"
            data-testid="org-disable"
            type="button"
            onClick={() => void onDisable(org.id)}
          >
            停用
          </button>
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
  onSubmit: (displayName: string) => Promise<void>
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

function authHeaders(json = false): Headers {
  const headers = new Headers()
  if (json) headers.set('content-type', 'application/json')
  const token = accessToken()
  if (token) headers.set('authorization', `Bearer ${token}`)
  return headers
}