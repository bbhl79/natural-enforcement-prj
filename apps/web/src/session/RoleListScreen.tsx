// 角色屏幕（规格 §22）。只替换 /admin/roles 的占位。预置角色没有动作。
// 收到 STEP_UP_REQUIRED 时停在本屏。
import { useState, type FormEvent } from 'react'
import { Button } from 'antd'
import { CATEGORIES, CLEARANCES, PERMISSIONS, type Category, type Clearance, type PermissionId } from '@ne/contracts'
import {
  useCreateRoleMutation,
  useDisableRoleMutation,
  useEnableRoleMutation,
  useRolesQuery,
  useUpdateRoleMutation,
} from '../api.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { FormField } from '../ui/FormField.js'
import { StatusTag } from '../ui/StatusTag.js'

const CHOOSABLE = PERMISSIONS.filter((item) => item.customRoleAllowed)

type Draft = {
  code: string
  displayName: string
  permissions: PermissionId[]
  clearance: Clearance
  categories: Category[]
}

const EMPTY: Draft = {
  code: '',
  displayName: '',
  permissions: [],
  clearance: 'routine',
  categories: [],
}

export function RoleListScreen() {
  const roles = useRolesQuery()
  const [createRole] = useCreateRoleMutation()
  const [updateRole] = useUpdateRoleMutation()
  const [disableRole] = useDisableRoleMutation()
  const [enableRole] = useEnableRoleMutation()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [stepUpRequired, setStepUpRequired] = useState(false)

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (!draft) return
    const body = {
      displayName: draft.displayName,
      permissions: draft.permissions,
      clearance: draft.clearance,
      categories: draft.clearance === 'routine' ? [] : draft.categories,
    }
    try {
      if (editing === null) await createRole({ code: draft.code, ...body }).unwrap()
      else await updateRole({ code: editing, body }).unwrap()
      setDraft(null)
      setEditing(null)
      setStepUpRequired(false)
    } catch (error) {
      if (isStepUpRequired(error)) setStepUpRequired(true)
    }
  }

  const run = async (action: 'disable' | 'enable', code: string): Promise<void> => {
    try {
      if (action === 'disable') await disableRole(code).unwrap()
      else await enableRole(code).unwrap()
    } catch (error) {
      if (isStepUpRequired(error)) setStepUpRequired(true)
    }
  }

  const roleList = roles.data?.roles ?? []

  return (
    <div data-testid="role-list" className="ne-stack">
      {stepUpRequired ? (
        <div data-testid="role-step-up-required" className="ne-card ne-empty">
          此操作需要先打开免问窗口，请在上方会话条完成二次验证。
        </div>
      ) : null}

      <ContentCard
        title="角色列表"
        description="预置角色不可修改；自定义角色可调整权限点、密级与主体许可。"
        extra={
          <Button
            data-testid="role-create"
            htmlType="button"
            type="primary"
            autoInsertSpace={false}
            onClick={() => {
              setEditing(null)
              setDraft(EMPTY)
            }}
          >
            建立
          </Button>
        }
      >
        {roleList.length === 0 ? (
          <EmptyState>暂无角色</EmptyState>
        ) : (
          <ul className="ne-role">
            {roleList.map((role) => (
              <li key={role.code} className="ne-role__row" data-testid={`role-row-${role.code}`}>
                <div className="ne-role__main">
                  <div className="ne-role__title">
                    <span className="ne-role__code" data-testid={`role-code-${role.code}`}>
                      {role.code}
                    </span>
                    <span className="ne-role__name" data-testid={`role-name-${role.code}`}>
                      {role.displayName}
                    </span>
                    <StatusTag tone={role.enabled ? 'success' : 'danger'}>
                      <span data-testid={`role-enabled-${role.code}`}>{role.enabled ? '启用' : '停用'}</span>
                    </StatusTag>
                    <StatusTag tone={role.preset ? 'brand' : 'neutral'}>
                      {role.preset ? '预置' : '自定义'}
                    </StatusTag>
                  </div>
                  <div className="ne-role__meta">
                    <span className="ne-role__field" data-testid={`role-permissions-${role.code}`}>
                      {role.permissions.join(' ')}
                    </span>
                    <span className="ne-role__field" data-testid={`role-clearance-${role.code}`}>
                      {role.clearance}
                      {role.categories.length > 0 ? ` ${role.categories.join(' ')}` : ''}
                    </span>
                  </div>
                </div>
                {role.preset ? null : (
                  <div className="ne-role__actions">
                    <Button
                      data-testid="role-edit"
                      htmlType="button"
                      size="small"
                      autoInsertSpace={false}
                      onClick={() => {
                        setEditing(role.code)
                        setDraft({
                          code: role.code,
                          displayName: role.displayName,
                          permissions: [...role.permissions],
                          clearance: role.clearance,
                          categories: [...role.categories],
                        })
                      }}
                    >
                      修改
                    </Button>
                    {role.enabled ? (
                      <Button
                        data-testid="role-disable"
                        htmlType="button"
                        size="small"
                        danger
                        autoInsertSpace={false}
                        onClick={() => void run('disable', role.code)}
                      >
                        停用
                      </Button>
                    ) : (
                      <Button
                        data-testid="role-enable"
                        htmlType="button"
                        size="small"
                        autoInsertSpace={false}
                        onClick={() => void run('enable', role.code)}
                      >
                        重新启用
                      </Button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </ContentCard>

      {draft ? (
        <ContentCard title={editing === null ? '建立自定义角色' : `修改角色 ${editing}`} description="权限点按需勾选。">
          <form data-testid="role-form" className="ne-form" onSubmit={(event) => void submit(event)}>
            <div className="ne-form--inline">
              {editing === null ? (
                <FormField label="角色标识" htmlFor="role-code">
                  <input
                    id="role-code"
                    className="ne-input"
                    data-testid="role-code"
                    placeholder="例如 field-view"
                    value={draft.code}
                    onChange={(event) => setDraft({ ...draft, code: event.target.value })}
                  />
                </FormField>
              ) : null}
              <FormField label="中文名" htmlFor="role-display-name">
                <input
                  id="role-display-name"
                  className="ne-input"
                  data-testid="role-display-name"
                  placeholder="例如 一线查看"
                  value={draft.displayName}
                  onChange={(event) => setDraft({ ...draft, displayName: event.target.value })}
                />
              </FormField>
              <FormField label="密级" htmlFor="role-clearance">
                <select
                  id="role-clearance"
                  className="ne-input"
                  data-testid="role-clearance"
                  value={draft.clearance}
                  onChange={(event) => setDraft({ ...draft, clearance: event.target.value as Clearance })}
                >
                  {CLEARANCES.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </select>
              </FormField>
            </div>

            <div className="ne-field">
              <span className="ne-field__label">权限点</span>
              <div className="ne-checks">
                {CHOOSABLE.map((item) => (
                  <label className="ne-check" key={item.id}>
                    <input
                      type="checkbox"
                      data-testid={`role-permission-${item.id}`}
                      checked={draft.permissions.includes(item.id)}
                      onChange={(event) => {
                        const permissions = event.target.checked
                          ? [...draft.permissions, item.id]
                          : draft.permissions.filter((id) => id !== item.id)
                        setDraft({ ...draft, permissions })
                      }}
                    />
                    {item.displayName}
                  </label>
                ))}
              </div>
            </div>

            <div className="ne-field">
              <span className="ne-field__label">主体许可</span>
              <div className="ne-checks">
                {CATEGORIES.map((item) => (
                  <label className="ne-check" key={item}>
                    <input
                      type="checkbox"
                      data-testid={`role-category-${item}`}
                      checked={draft.categories.includes(item)}
                      onChange={(event) => {
                        const categories = event.target.checked
                          ? [...draft.categories, item]
                          : draft.categories.filter((id) => id !== item)
                        setDraft({ ...draft, categories })
                      }}
                    />
                    {item}
                  </label>
                ))}
              </div>
            </div>

            <div className="ne-row">
              <Button data-testid="role-save" htmlType="submit" type="primary" autoInsertSpace={false}>
                {editing === null ? '建立' : '修改'}
              </Button>
              <Button
                htmlType="button"
                onClick={() => {
                  setDraft(null)
                  setEditing(null)
                }}
              >
                取消
              </Button>
            </div>
          </form>
        </ContentCard>
      ) : null}
    </div>
  )
}

function isStepUpRequired(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('data' in error)) return false
  const data = (error as { data?: unknown }).data
  return typeof data === 'object' && data !== null && 'code' in data && data.code === 'STEP_UP_REQUIRED'
}