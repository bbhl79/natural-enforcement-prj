import { useEffect, useId, useState } from 'react'
import { Button, Card, Form, Input, InputNumber, App as AntApp } from 'antd'
import type { CallerScope } from '@ne/contracts'
import { useCreatePointMutation } from '../api.js'
import { clearanceLabel } from '../lib/labels.js'
import { scopeLabel } from '../lib/scope-label.js'

type FormValues = {
  name: string
  lat: number
  lng: number
  scopeId: string
  orgId: string
  markClearance?: '' | 'routine' | 'restricted' | 'controlled'
}

function only(values: readonly string[]): string {
  return values.length === 1 ? values[0]! : ''
}

export default function CreatePointForm({
  scopes = [],
  onScopeChange,
}: {
  scopes?: readonly CallerScope[]
  onScopeChange?: (scopeId: string) => void
}) {
  const pointScopes = scopes.filter((scope) =>
    scope.roles.some((role) => role.permissions.includes('point:create')),
  )
  const formId = useId()
  const [form] = Form.useForm<FormValues>()
  const { message } = AntApp.useApp()
  const [createPoint, { isLoading }] = useCreatePointMutation()
  // 作用域已经到达、但没有任何角色能创建时不渲染。
  // 不能回落到全部作用域，否则没权限的表单仍会出现。
  // 作用域还没到时保持表单本身，供不传作用域的渲染使用。
  const choices = scopes.length > 0 ? pointScopes : scopes
  const [scopeId, setScopeId] = useState('')
  const [chosen, setChosen] = useState(false)
  const soleScope = only(choices.map((scope) => scope.scopeId))
  useEffect(() => {
    if (!chosen && soleScope) {
      setScopeId(soleScope)
      onScopeChange?.(soleScope)
    }
  }, [chosen, onScopeChange, soleScope])
  const selected = choices.find((scope) => scope.scopeId === scopeId)
  const canMark = selected?.roles.some((role) => role.permissions.includes('mark:assign')) ?? false
  const orgs = selected?.orgs ?? []
  const [orgByScope, setOrgByScope] = useState<Record<string, string>>({})
  const [markClearance, setMarkClearance] = useState<'' | 'routine' | 'restricted' | 'controlled'>('')
  const orgId = orgByScope[scopeId] ?? only(orgs.map((org) => org.orgId))
  if (scopes.length > 0 && pointScopes.length === 0) return null

  return (
    <Card size="small" title="新建执法点位（写路径：POST → 真实插入，nearby 自动重查）">
      <Form
        form={form}
        name={formId}
        layout="inline"
        data-testid="point-create-form"
        onFinish={async (v) => {
          const mark =
            markClearance !== '' && markClearance !== 'routine'
              ? { clearance: markClearance, categories: [] }
              : undefined
          const r = await createPoint({
            name: v.name,
            lat: v.lat,
            lng: v.lng,
            scopeKind: selected?.scopeKind ?? 'orgAffiliation',
            scopeId: v.scopeId,
            orgId: v.orgId,
            ...(mark ? { mark } : {}),
          }).unwrap()
          message.success(`已创建点位 #${r.id}（nearby 已自动失效重查）`)
          form.resetFields()
        }}
      >
        <Form.Item name="name" label="名称" rules={[{ required: true, max: 200 }]}>
          <Input data-testid="point-name" style={{ width: 200 }} />
        </Form.Item>
        <Form.Item name="lat" label="纬度" rules={[{ required: true }]}>
          <InputNumber data-testid="point-lat" min={-90} max={90} step={0.0001} style={{ width: 120 }} />
        </Form.Item>
        <Form.Item name="lng" label="经度" rules={[{ required: true }]}>
          <InputNumber data-testid="point-lng" min={-180} max={180} step={0.0001} style={{ width: 120 }} />
        </Form.Item>
        {choices.length > 0 && (
          <>
            <Form.Item label="作用域">
              <select
                className="ne-input ne-input--auto"
                data-testid="point-scope"
                value={scopeId}
                onChange={(event) => {
                  const next = event.target.value
                  setChosen(true)
                  setScopeId(next)
                  onScopeChange?.(next)
                  form.setFieldValue('scopeId', next)
                  const nextOrgs = choices.find((scope) => scope.scopeId === next)?.orgs ?? []
                  const nextOrg = orgByScope[next] ?? only(nextOrgs.map((org) => org.orgId))
                  form.setFieldValue('orgId', nextOrg)
                }}
              >
                <option value="" />
                {choices.map((scope) => (
                  <option key={scope.scopeId} value={scope.scopeId}>
                    {scopeLabel(scope)}
                  </option>
                ))}
              </select>
            </Form.Item>
            <Form.Item label="所属组织">
              <select
                className="ne-input ne-input--auto"
                data-testid="point-org"
                value={orgId}
                onChange={(event) => {
                  const next = event.target.value
                  setOrgByScope((current) => ({ ...current, [scopeId]: next }))
                  form.setFieldValue('orgId', next)
                }}
              >
                <option value="" />
                {orgs.map((org) => (
                  <option key={org.orgId} value={org.orgId}>
                    {org.displayName}
                  </option>
                ))}
              </select>
            </Form.Item>
            {canMark && (
              <Form.Item>
                <select
                  className="ne-input ne-input--auto"
                  data-testid="point-create-mark"
                  value={markClearance}
                  onChange={(event) =>
                    setMarkClearance(event.target.value as '' | 'routine' | 'restricted' | 'controlled')
                  }
                >
                  <option value="" />
                  <option value="routine">{clearanceLabel('routine')}</option>
                  <option value="restricted">{clearanceLabel('restricted')}</option>
                  <option value="controlled">{clearanceLabel('controlled')}</option>
                </select>
              </Form.Item>
            )}
          </>
        )}
        <Form.Item name="scopeId" hidden initialValue={scopeId}>
          <Input />
        </Form.Item>
        <Form.Item name="orgId" hidden initialValue={orgId}>
          <Input />
        </Form.Item>
        <Form.Item>
          <Button data-testid="point-create" type="primary" htmlType="submit" loading={isLoading}>
            创建
          </Button>
        </Form.Item>
      </Form>
    </Card>
  )
}
