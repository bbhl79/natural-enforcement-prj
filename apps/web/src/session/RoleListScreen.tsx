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

  return (
    <div data-testid="role-list">
      {stepUpRequired ? <div data-testid="role-step-up-required" /> : null}
      <Button
        data-testid="role-create"
        htmlType="button"
        autoInsertSpace={false}
        onClick={() => {
          setEditing(null)
          setDraft(EMPTY)
        }}
      >
        建立
      </Button>
      {draft ? (
        <form data-testid="role-form" onSubmit={(event) => void submit(event)}>
          {editing === null ? (
            <input
              data-testid="role-code"
              value={draft.code}
              onChange={(event) => setDraft({ ...draft, code: event.target.value })}
            />
          ) : null}
          <input
            data-testid="role-display-name"
            value={draft.displayName}
            onChange={(event) => setDraft({ ...draft, displayName: event.target.value })}
          />
          {CHOOSABLE.map((item) => (
            <label key={item.id}>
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
          <select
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
          {CATEGORIES.map((item) => (
            <label key={item}>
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
          <Button data-testid="role-save" htmlType="submit" autoInsertSpace={false}>
            {editing === null ? '建立' : '修改'}
          </Button>
        </form>
      ) : null}
      <ul>
        {(roles.data?.roles ?? []).map((role) => (
          <li key={role.code} data-testid={`role-row-${role.code}`}>
            <span data-testid={`role-code-${role.code}`}>{role.code}</span>
            <span data-testid={`role-name-${role.code}`}>{role.displayName}</span>
            <span data-testid={`role-enabled-${role.code}`}>{role.enabled ? '启用' : '停用'}</span>
            <span data-testid={`role-permissions-${role.code}`}>{role.permissions.join(' ')}</span>
            <span data-testid={`role-clearance-${role.code}`}>
              {role.clearance}
              {role.categories.length > 0 ? ` ${role.categories.join(' ')}` : ''}
            </span>
            {role.preset ? null : (
              <>
                <Button
                  data-testid="role-edit"
                  htmlType="button"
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
                    autoInsertSpace={false}
                    onClick={() => void run('disable', role.code)}
                  >
                    停用
                  </Button>
                ) : (
                  <Button
                    data-testid="role-enable"
                    htmlType="button"
                    autoInsertSpace={false}
                    onClick={() => void run('enable', role.code)}
                  >
                    重新启用
                  </Button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

function isStepUpRequired(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('data' in error)) return false
  const data = (error as { data?: unknown }).data
  return typeof data === 'object' && data !== null && 'code' in data && data.code === 'STEP_UP_REQUIRED'
}
