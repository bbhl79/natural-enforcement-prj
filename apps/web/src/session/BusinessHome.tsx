import { useMemo, useState } from 'react'
import { Button, Form, Input, InputNumber, Select, Upload } from 'antd'
import type { CallerScope, PermissionId } from '@ne/contracts'

export interface BusinessHomeProps {
  scopes: readonly CallerScope[]
}

function scopesWith(scopes: readonly CallerScope[], permission: PermissionId): CallerScope[] {
  return scopes.filter((scope) =>
    scope.roles.some((role) => role.permissions.includes(permission)),
  )
}

function only(values: readonly string[]): string {
  return values.length === 1 ? values[0]! : ''
}

export function BusinessHome({ scopes }: BusinessHomeProps) {
  const pointScopes = useMemo(() => scopesWith(scopes, 'point:create'), [scopes])
  const evidenceScopes = useMemo(() => scopesWith(scopes, 'evidence:create'), [scopes])
  return (
    <div>
      {pointScopes.length > 0 && (
        <ScopeForm
          formTestId="point-create-form"
          scopeTestId="point-scope"
          orgTestId="point-org"
          scopes={pointScopes}
        >
          <Form.Item>
            <Input data-testid="point-name" />
          </Form.Item>
          <Form.Item>
            <InputNumber data-testid="point-lat" />
          </Form.Item>
          <Form.Item>
            <InputNumber data-testid="point-lng" />
          </Form.Item>
          <Button data-testid="point-create" htmlType="submit">
            建立
          </Button>
        </ScopeForm>
      )}
      {evidenceScopes.length > 0 && (
        <ScopeForm
          formTestId="evidence-create-form"
          scopeTestId="evidence-scope"
          orgTestId="evidence-org"
          scopes={evidenceScopes}
        >
          <Upload beforeUpload={() => false}>
            <Button>选择文件</Button>
          </Upload>
          <Button data-testid="evidence-upload" htmlType="submit">
            上传
          </Button>
        </ScopeForm>
      )}
    </div>
  )
}

function ScopeForm({
  formTestId,
  scopeTestId,
  orgTestId,
  scopes,
  children,
}: {
  formTestId: string
  scopeTestId: string
  orgTestId: string
  scopes: readonly CallerScope[]
  children: React.ReactNode
}) {
  const [scopeId, setScopeId] = useState(only(scopes.map((scope) => scope.scopeId)))
  const selected = scopes.find((scope) => scope.scopeId === scopeId)
  const orgs = selected?.orgs ?? []
  const [orgByScope, setOrgByScope] = useState<Record<string, string>>({})
  const orgId = orgByScope[scopeId] ?? only(orgs.map((org) => org.orgId))
  return (
    <form data-testid={formTestId}>
      <Form component="div">
        <select
          data-testid={scopeTestId}
          value={scopeId}
          onChange={(event) => {
            setScopeId(event.target.value)
          }}
        >
          <option value="" />
          {scopes.map((scope) => (
            <option key={scope.scopeId} value={scope.scopeId}>
              {scope.scopeId}
            </option>
          ))}
        </select>
        <select
          data-testid={orgTestId}
          value={orgId}
          onChange={(event) => setOrgByScope((current) => ({ ...current, [scopeId]: event.target.value }))}
        >
          <option value="" />
          {orgs.map((org) => (
            <option key={org.orgId} value={org.orgId}>
              {org.displayName}
            </option>
          ))}
        </select>
        {children}
      </Form>
    </form>
  )
}
