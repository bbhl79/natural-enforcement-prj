import { useRef, useState, type FormEvent } from 'react'
import { LockOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, PasswordChangedSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AppShell } from '../ui/AppShell.js'
import { ContentCard } from '../ui/ContentCard.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { authedFetch } from './authed-fetch.js'
import { failureText, NETWORK_TEXT, readFailure, UNAVAILABLE_TEXT } from './failure.js'
import { forgetAccessToken } from './memory.js'
import { loginPath } from './paths.js'
import { BUSINESS_HOME } from './workbench-routes.js'
import { useThrottle } from './throttle.js'

export interface AccountPasswordScreenProps {
  portal: Portal
  fetchImpl?: typeof fetch
  onSignedOut: () => void
}

const WRONG_CURRENT = '当前口令不正确，请重新输入。'
const REJECTED_NEW = '新口令未通过校验：请检查长度与字符类别，并避免与近期用过的口令重复。'

function go(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function AccountPasswordScreen({ portal, fetchImpl = fetch, onSignedOut }: AccountPasswordScreenProps) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const busy = useRef(false)
  const throttle = useThrottle()

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    // 提交中不再受理第二次：一次输错只记一次鉴别失败。
    if (busy.current) return
    busy.current = true
    setSubmitting(true)
    setError(null)
    try {
      let response: Response
      try {
        response = await authedFetch(fetchImpl, new URL(AUTH_ROUTES.password, resolveApiBaseUrl()), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ currentPassword, password }),
        })
      } catch {
        setError(NETWORK_TEXT)
        return
      }
      // 429 是这个地址被退避，不是当前口令不对。
      if (response.status === 429) {
        await throttle.hold(response)
        return
      }
      if (!response.ok) {
        // 会话还在时的 401 就是当前口令不对；令牌失效由 authedFetch 刷新或送回登录页。
        if (response.status === 401) setError(WRONG_CURRENT)
        else if (response.status === 400) setError(REJECTED_NEW)
        else setError(failureText(await readFailure(response)))
        return
      }
      try {
        PasswordChangedSchema.parse(await response.json())
      } catch {
        setError(UNAVAILABLE_TEXT)
        return
      }
      forgetAccessToken()
      onSignedOut()
      go(loginPath(portal))
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return (
    <AppShell
      portal={portal}
      pageTitle="修改口令"
      pageDescription="修改成功后，当前会话会结束，需要使用新口令重新登录。"
      pageExtra={
        <Button htmlType="button" onClick={() => go(portal === 'admin' ? '/admin' : BUSINESS_HOME)}>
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
              {throttle.notice ?? error ? (
                <ErrorNotice testId="account-password-error">{throttle.notice ?? error}</ErrorNotice>
              ) : null}
              <Button
                data-testid="account-password-submit"
                htmlType="submit"
                type="primary"
                block
                loading={submitting}
                disabled={submitting || throttle.blocked}
              >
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
