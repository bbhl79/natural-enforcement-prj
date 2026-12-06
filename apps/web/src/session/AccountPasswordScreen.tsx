import { useState, type FormEvent } from 'react'
import { LockOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, PasswordChangedSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AppShell } from '../ui/AppShell.js'
import { ContentCard } from '../ui/ContentCard.js'
import { accessToken, forgetAccessToken } from './memory.js'
import { loginPath } from './paths.js'

export interface AccountPasswordScreenProps {
  portal: Portal
  fetchImpl?: typeof fetch
  onSignedOut: () => void
}

function go(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function AccountPasswordScreen({ portal, fetchImpl = fetch, onSignedOut }: AccountPasswordScreenProps) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [password, setPassword] = useState('')

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const token = accessToken()
    const response = await fetchImpl(new URL(AUTH_ROUTES.password, resolveApiBaseUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ currentPassword, password }),
    })
    if (!response.ok) return
    PasswordChangedSchema.parse(await response.json())
    forgetAccessToken()
    onSignedOut()
    go(loginPath(portal))
  }

  return (
    <AppShell
      portal={portal}
      pageTitle="修改口令"
      pageDescription="修改成功后，当前会话会结束，需要使用新口令重新登录。"
      pageExtra={
        <Button htmlType="button" onClick={() => go(portal === 'admin' ? '/admin' : '/')}>
          返回
        </Button>
      }
    >
      <div className="ne-grid-2">
        <ContentCard title="口令修改" description="请先验证当前口令，再设置新口令。">
          <form data-testid="account-password-form" onSubmit={(event) => void submit(event)}>
            <Form component="div" layout="vertical">
              <Form.Item label="当前口令">
                <Input.Password
                  data-testid="account-current-password"
                  prefix={<LockOutlined />}
                  placeholder="请输入当前口令"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(event) => setCurrentPassword(event.target.value)}
                />
              </Form.Item>
              <Form.Item label="新口令">
                <Input.Password
                  data-testid="account-new-password"
                  prefix={<LockOutlined />}
                  placeholder="请输入新口令"
                  autoComplete="new-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </Form.Item>
              <Button data-testid="account-password-submit" htmlType="submit" type="primary" block>
                改密
              </Button>
            </Form>
          </form>
        </ContentCard>
        <ContentCard title="安全建议" description="口令是账户安全的第一道防线。">
          <ul className="ne-muted">
            <li>不要与其他系统共用同一口令。</li>
            <li>不要将口令写在便签或聊天记录中。</li>
            <li>怀疑泄露时，立即改密并检查会话记录。</li>
          </ul>
        </ContentCard>
      </div>
    </AppShell>
  )
}