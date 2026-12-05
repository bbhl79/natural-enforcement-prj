// 用户屏幕只占 /admin/users。其他菜单仍是外壳占位。
// 登录名由操作者填写，不从显示名带出。口令提交成功后清空输入。
import { useEffect, useState, type FormEvent } from 'react'
import { Button, Input } from 'antd'
import {
  ADMIN_USER_ROUTES,
  AdminPasswordResetSchema,
  AdminUserCreatedSchema,
  AdminUserDisabledSchema,
  AdminUserEnabledSchema,
  AdminUserListSchema,
  AdminUserRenamedSchema,
  type AdminUserList,
} from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { accessToken } from './memory.js'

export function AdminUserScreen({
  canManage,
  fetchImpl = fetch,
}: {
  canManage: boolean
  fetchImpl?: typeof fetch
}) {
  const [users, setUsers] = useState<AdminUserList['users']>([])
  const [loginName, setLoginName] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [renameName, setRenameName] = useState('')
  const [resetPassword, setResetPassword] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [listed, setListed] = useState(0)

  const load = (): void => {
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
  }

  useEffect(() => {
    load()
  }, [fetchImpl, listed])

  const post = async (path: string, body: unknown): Promise<Response> => {
    const token = accessToken()
    return fetchImpl(new URL(path, resolveApiBaseUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    })
  }

  const createUser = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const response = await post(ADMIN_USER_ROUTES.create, { loginName, displayName, password })
    if (!response.ok) return
    AdminUserCreatedSchema.parse(await response.json())
    setPassword('')
    setListed((value) => value + 1)
  }

  const target = users.find((user) => user.id === selectedId) ?? users[0]

  const renameUser = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!target) return
    const response = await post(ADMIN_USER_ROUTES.rename.replace(':id', target.id), {
      displayName: renameName,
    })
    if (!response.ok) return
    AdminUserRenamedSchema.parse(await response.json())
    setRenameName('')
  }

  const setEnabled = async (enabled: boolean): Promise<void> => {
    if (!target) return
    const route = enabled ? ADMIN_USER_ROUTES.enable : ADMIN_USER_ROUTES.disable
    const response = await post(route.replace(':id', target.id), {})
    if (!response.ok) return
    const schema = enabled ? AdminUserEnabledSchema : AdminUserDisabledSchema
    schema.parse(await response.json())
  }

  const reset = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!target) return
    const response = await post(ADMIN_USER_ROUTES.resetPassword.replace(':id', target.id), {
      password: resetPassword,
    })
    if (!response.ok) return
    AdminPasswordResetSchema.parse(await response.json())
    setResetPassword('')
  }

  return (
    <div data-testid="user-list">
      {users.map((user) => (
        <div
          key={user.id}
          data-testid={`user-row-${user.id}`}
          data-login-name={user.loginName}
          data-display-name={user.displayName}
          data-enabled={user.enabled ? 'true' : 'false'}
          data-preset-role={user.presetAdminRole ?? ''}
        >
          <Button data-testid={`user-select-${user.id}`} htmlType="button" onClick={() => setSelectedId(user.id)}>
            选择
          </Button>
        </div>
      ))}
      {canManage ? (
        <>
          <form data-testid="user-create-form" onSubmit={(event) => void createUser(event)}>
            <Input
              data-testid="user-create-login-name"
              value={loginName}
              onChange={(event) => setLoginName(event.target.value)}
            />
            <Input
              data-testid="user-create-display-name"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
            />
            <Input.Password
              data-testid="user-create-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <Button data-testid="user-create" htmlType="submit">
              建立
            </Button>
          </form>
          <form data-testid="user-rename-form" onSubmit={(event) => void renameUser(event)}>
            <Input
              data-testid="user-rename-display-name"
              value={renameName}
              onChange={(event) => setRenameName(event.target.value)}
            />
            <Button data-testid="user-rename" htmlType="submit">
              改显示名
            </Button>
          </form>
          <Button data-testid="user-disable" htmlType="button" onClick={() => void setEnabled(false)}>
            停用
          </Button>
          <Button data-testid="user-enable" htmlType="button" onClick={() => void setEnabled(true)}>
            重新启用
          </Button>
          <form data-testid="user-reset-password-form" onSubmit={(event) => void reset(event)}>
            <Input.Password
              data-testid="user-reset-password-value"
              value={resetPassword}
              onChange={(event) => setResetPassword(event.target.value)}
            />
            <Button data-testid="user-reset-password" htmlType="submit">
              重置口令
            </Button>
          </form>
        </>
      ) : null}
    </div>
  )
}
