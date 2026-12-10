// 用户屏幕只占 /admin/users。其他菜单仍是外壳占位。
// 登录名由操作者填写，不从显示名带出。口令提交成功后清空输入。
// 每个写动作成功后重新拉列表（#152）；被拒时列表保持原样并给一句提示。
import { useCallback, useEffect, useState, type FormEvent } from 'react'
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
import { presetRoleLabel } from '../lib/labels.js'
import { ConfirmAction } from '../ui/ConfirmAction.js'
import { ContentCard } from '../ui/ContentCard.js'
import { EmptyState } from '../ui/EmptyState.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { FormField } from '../ui/FormField.js'
import { StatusTag } from '../ui/StatusTag.js'
import { authedFetch } from './authed-fetch.js'
import { STEP_UP_REQUIRED_TEXT, UNAVAILABLE_TEXT } from './failure.js'
import { useRejection } from './use-rejection.js'

const JSON_HEADERS = { 'content-type': 'application/json' }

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
  const { error, stepUp, attempt, fail } = useRejection()

  const load = useCallback(async (): Promise<void> => {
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

  useEffect(() => {
    void load()
  }, [load])

  const post = (path: string, body: unknown): Promise<Response | null> =>
    attempt(() =>
      authedFetch(fetchImpl, new URL(path, resolveApiBaseUrl()), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      }),
    )

  const createUser = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const response = await post(ADMIN_USER_ROUTES.create, { loginName, displayName, password })
    if (!response) return
    const parsed = AdminUserCreatedSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setPassword('')
    await load()
  }

  // 操作对象必须显式选中：没有选中行时没有对象，动作按钮禁用。
  const target = users.find((user) => user.id === selectedId)

  const renameUser = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (!target) return
    const response = await post(ADMIN_USER_ROUTES.rename.replace(':id', target.id), {
      displayName: renameName,
    })
    if (!response) return
    const parsed = AdminUserRenamedSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setRenameName('')
    await load()
  }

  const setEnabled = async (enabled: boolean): Promise<void> => {
    if (!target) return
    const route = enabled ? ADMIN_USER_ROUTES.enable : ADMIN_USER_ROUTES.disable
    const response = await post(route.replace(':id', target.id), {})
    if (!response) return
    const schema = enabled ? AdminUserEnabledSchema : AdminUserDisabledSchema
    const parsed = schema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    await load()
  }

  const reset = async (): Promise<void> => {
    if (!target) return
    const response = await post(ADMIN_USER_ROUTES.resetPassword.replace(':id', target.id), {
      password: resetPassword,
    })
    if (!response) return
    const parsed = AdminPasswordResetSchema.safeParse(await response.json().catch(() => null))
    if (!parsed.success) {
      fail(UNAVAILABLE_TEXT)
      return
    }
    setResetPassword('')
  }

  return (
    <div data-testid="user-list" className="ne-stack">
      {stepUp ? (
        <div data-testid="user-step-up-required" className="ne-card ne-empty">
          {STEP_UP_REQUIRED_TEXT}
        </div>
      ) : null}
      {error ? <ErrorNotice testId="user-error">{error}</ErrorNotice> : null}
      <ContentCard
        title="用户列表"
        description={
          canManage ? '选择一行后进行改名、停用、启用或重置口令。' : '只读查看：当前账号没有用户管理权限。'
        }
        extra={<span className="ne-muted">共 {users.length} 位</span>}
      >
        <div className="ne-table">
          <div className="ne-table__head">
            <span>登录名 / 显示名</span>
            <span>状态</span>
            <span>角色</span>
            {canManage ? <span>操作</span> : null}
          </div>
          {users.map((user) => (
            <div
              key={user.id}
              className="ne-table__row"
              data-testid={`user-row-${user.id}`}
              data-login-name={user.loginName}
              data-display-name={user.displayName}
              data-enabled={user.enabled ? 'true' : 'false'}
              data-preset-role={user.presetAdminRole ?? ''}
            >
              <div data-label="登录名 / 显示名">
                <div className="ne-table__primary">{user.loginName}</div>
                <div className="ne-table__secondary">{user.displayName}</div>
              </div>
              <div data-label="状态">
                <StatusTag tone={user.enabled ? 'success' : 'danger'}>
                  {user.enabled ? '启用' : '停用'}
                </StatusTag>
              </div>
              <div data-label="角色">
                <StatusTag tone="brand">{presetRoleLabel(user.presetAdminRole)}</StatusTag>
              </div>
              {canManage ? (
                <div className="ne-table__cell--actions" data-label="操作">
                  {selectedId === user.id ? <StatusTag tone="success">当前</StatusTag> : null}
                  <Button
                    data-testid={`user-select-${user.id}`}
                    htmlType="button"
                    size="small"
                    onClick={() => setSelectedId(user.id)}
                  >
                    选择
                  </Button>
                </div>
              ) : null}
            </div>
          ))}
          {users.length === 0 ? <EmptyState>暂无用户</EmptyState> : null}
        </div>
      </ContentCard>

      {canManage ? (
        <div className="ne-grid-2">
          <ContentCard title="新建用户" description="登录名建立后不可由显示名推导。">
            <form data-testid="user-create-form" className="ne-form" onSubmit={(event) => void createUser(event)}>
              <FormField label="登录名" htmlFor="user-create-login-name">
                <Input
                  id="user-create-login-name"
                  data-testid="user-create-login-name"
                  placeholder="操作者填写的登录名"
                  value={loginName}
                  onChange={(event) => setLoginName(event.target.value)}
                />
              </FormField>
              <FormField label="显示名" htmlFor="user-create-display-name">
                <Input
                  id="user-create-display-name"
                  data-testid="user-create-display-name"
                  placeholder="用于界面展示"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                />
              </FormField>
              <FormField label="初始口令" htmlFor="user-create-password" help="提交成功后输入框会清空。">
                <Input.Password
                  id="user-create-password"
                  data-testid="user-create-password"
                  placeholder="设置初始登录口令"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </FormField>
              <Button data-testid="user-create" htmlType="submit" type="primary">
                建立
              </Button>
            </form>
          </ContentCard>

          <ContentCard
            title="用户操作"
            description={target ? `当前对象：${target.displayName}（${target.loginName}）` : '请先选择用户。'}
          >
            <form data-testid="user-rename-form" className="ne-form" onSubmit={(event) => void renameUser(event)}>
              <FormField label="新显示名" htmlFor="user-rename-display-name">
                <Input
                  id="user-rename-display-name"
                  data-testid="user-rename-display-name"
                  placeholder="输入新的显示名"
                  value={renameName}
                  onChange={(event) => setRenameName(event.target.value)}
                />
              </FormField>
              <Button data-testid="user-rename" htmlType="submit" disabled={!target}>
                改显示名
              </Button>
            </form>

            <div className="ne-row">
              <ConfirmAction
                testId="user-disable"
                okText="停用"
                title={`停用「${target?.displayName ?? ''}」？`}
                description="停用后该用户不能登录，其步骤凭证作废，并结束全部会话；之后可以重新启用。"
                onConfirm={() => void setEnabled(false)}
              >
                <Button data-testid="user-disable" htmlType="button" danger disabled={!target}>
                  停用
                </Button>
              </ConfirmAction>
              <Button
                data-testid="user-enable"
                htmlType="button"
                disabled={!target}
                onClick={() => void setEnabled(true)}
              >
                重新启用
              </Button>
            </div>

            {/* 回车不绕过确认：重置口令只能经确认按钮提交。 */}
            <form
              data-testid="user-reset-password-form"
              className="ne-form"
              onSubmit={(event) => event.preventDefault()}
            >
              <FormField label="新口令" htmlFor="user-reset-password-value">
                <Input.Password
                  id="user-reset-password-value"
                  data-testid="user-reset-password-value"
                  placeholder="重置后的登录口令"
                  autoComplete="new-password"
                  value={resetPassword}
                  onChange={(event) => setResetPassword(event.target.value)}
                />
              </FormField>
              <ConfirmAction
                testId="user-reset-password"
                okText="重置口令"
                title={`重置「${target?.displayName ?? ''}」的口令？`}
                description="重置后该用户的全部会话立即结束，下次登录必须先改密。"
                onConfirm={() => void reset()}
              >
                <Button data-testid="user-reset-password" htmlType="button" disabled={!target}>
                  重置口令
                </Button>
              </ConfirmAction>
            </form>
          </ContentCard>
        </div>
      ) : null}
    </div>
  )
}
