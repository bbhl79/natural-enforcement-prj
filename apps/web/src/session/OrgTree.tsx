import { useEffect, useState, type FormEvent } from 'react'
import {
  ORGANIZATION_ROUTES,
  OrganizationListSchema,
  OrganizationNodeSchema,
  type OrganizationNode,
} from '@ne/contracts'
import { resolveApiBaseUrl, useCurrentUserQuery } from '../api.js'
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

  return (
    <div data-testid="org-tree" data-stayed={stayed ? 'true' : 'false'}>
      {organizations.map((org) => (
        <OrgNode
          key={org.id}
          org={org}
          canManage={canManage}
          onCreate={createChild}
          onRename={rename}
          onDisable={(id) => changeEnabled(id, 'disable')}
          onEnable={(id) => changeEnabled(id, 'enable')}
        />
      ))}
    </div>
  )
}

function OrgNode({
  org,
  canManage,
  onCreate,
  onRename,
  onDisable,
  onEnable,
}: {
  org: OrganizationNode
  canManage: boolean
  onCreate: (parentId: string, displayName: string) => Promise<void>
  onRename: (id: string, displayName: string) => Promise<void>
  onDisable: (id: string) => Promise<void>
  onEnable: (id: string) => Promise<void>
}) {
  const [naming, setNaming] = useState(false)
  const [renaming, setRenaming] = useState(false)
  return (
    <div data-testid="org-node" data-org-id={org.id}>
      <span data-testid="org-display-name">{org.displayName}</span>
      <span data-testid="org-enabled">{org.enabled ? '启用' : '停用'}</span>
      <span data-testid="org-disabled-reason">
        {org.disabledReason === 'self' ? '自身' : org.disabledReason === 'cascade' ? '上级级联' : ''}
      </span>
      {canManage && org.enabled ? (
        naming ? (
          <NameForm
            testId="org-create"
            label="建立"
            onSubmit={(displayName) => onCreate(org.id, displayName).then(() => setNaming(false))}
          />
        ) : (
          <button data-testid="org-create" type="button" onClick={() => setNaming(true)}>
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
          <button data-testid="org-rename" type="button" onClick={() => setRenaming(true)}>
            修改
          </button>
        )
      ) : null}
      {canManage && !org.isRoot && org.enabled ? (
        <button data-testid="org-disable" type="button" onClick={() => void onDisable(org.id)}>
          停用
        </button>
      ) : null}
      {canManage && !org.enabled ? (
        <button data-testid="org-enable" type="button" onClick={() => void onEnable(org.id)}>
          重新启用
        </button>
      ) : null}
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
      data-testid={`${testId}-form`}
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault()
        void onSubmit(displayName)
      }}
    >
      <input
        data-testid={`${testId}-name`}
        value={displayName}
        onChange={(event) => setDisplayName(event.target.value)}
      />
      <button data-testid={testId} type="submit">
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
