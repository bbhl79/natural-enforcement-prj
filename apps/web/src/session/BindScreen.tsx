import { useRef, useState, type FormEvent } from 'react'
import { SafetyOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AuthLayout } from '../ui/AuthLayout.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { classifyStepFailure, NETWORK_TEXT, stepFailureText, UNAVAILABLE_TEXT } from './failure.js'
import { backToLogin } from './login-notice.js'
import { rememberAccessToken } from './memory.js'
import { recoveryCodesPath } from './paths.js'
import type { ShownRecoveryCodes, StepCredential } from './step.js'
import { useThrottle } from './throttle.js'

export interface BindScreenProps {
  portal: Portal
  step: StepCredential
  fetchImpl?: typeof fetch
  onCodes: (shown: ShownRecoveryCodes) => void
  onSession: (accessToken: string) => void
  /** 步骤凭证已经失效：清掉手里这一张。 */
  onExpired?: () => void
}

const REJECTED = '动态口令不正确，请核对认证器后重新输入。'

export function BindScreen({
  portal,
  step,
  fetchImpl = fetch,
  onCodes,
  onSession,
  onExpired,
}: BindScreenProps) {
  const [totp, setTotp] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const busy = useRef(false)
  const throttle = useThrottle()
  // 失败次数跟着凭证走：换了一张凭证就从头数。
  const [rejected, setRejected] = useState({ token: step.stepToken, count: 0 })
  const failures = rejected.token === step.stepToken ? rejected.count : 0

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const code = totp.trim()
    if (!/^\d{6}$/.test(code)) return
    // 提交中不再受理第二次：一次输错只记一次鉴别失败。
    if (busy.current) return
    busy.current = true
    setSubmitting(true)
    setError(null)
    try {
      let response: Response
      try {
        response = await fetchImpl(new URL(AUTH_ROUTES.secondFactor, resolveApiBaseUrl()), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ stepToken: step.stepToken, totp: code }),
        })
      } catch {
        setError(NETWORK_TEXT)
        return
      }
      // 429 是这个地址被退避，不是动态口令不对，也不计入这张凭证的失败次数。
      if (response.status === 429) {
        await throttle.hold(response)
        return
      }
      if (!response.ok) {
        const failed = failures + 1
        setRejected({ token: step.stepToken, count: failed })
        const kind = classifyStepFailure(response.status, step.issuedAt, failed)
        const text = stepFailureText(kind, REJECTED)
        if (kind === 'expired' || kind === 'exhausted') {
          onExpired?.()
          backToLogin(portal, text)
          return
        }
        setError(text)
        return
      }
      let result: ReturnType<typeof LoginResultSchema.parse>
      try {
        result = LoginResultSchema.parse(await response.json())
      } catch {
        setError(UNAVAILABLE_TEXT)
        return
      }
      if ('stepToken' in result || !('recoveryCodes' in result)) {
        setError('绑定未完成，请重新登录。')
        return
      }
      rememberAccessToken(result.accessToken)
      onSession(result.accessToken)
      onCodes({ portal, codes: result.recoveryCodes })
      window.history.pushState(null, '', recoveryCodesPath(portal))
      window.dispatchEvent(new PopStateEvent('popstate'))
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout
      portal={portal}
      title="绑定动态口令"
      subtitle="使用认证器应用扫描下方信息，或手动录入密钥，再输入 6 位动态口令完成绑定。"
    >
      <form data-testid="login-bind-panel" onSubmit={(event) => void submit(event)}>
        <Form component="div" layout="vertical">
          <p className="ne-auth__notice">在认证器中新建条目，粘贴以下 URI 或手动录入密钥。</p>
          <output data-testid="login-otpauth-uri" className="ne-auth__code">
            {step.otpauthUri}
          </output>
          <output data-testid="login-totp-secret" className="ne-auth__code ne-auth__code--secret">
            {step.secret}
          </output>
          <Form.Item label="动态口令">
            <Input
              data-testid="login-bind-totp"
              prefix={<SafetyOutlined />}
              placeholder="请输入 6 位动态口令"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={totp}
              onChange={(event) => setTotp(event.target.value)}
            />
          </Form.Item>
          {throttle.notice ?? error ? (
            <ErrorNotice testId="login-bind-error">{throttle.notice ?? error}</ErrorNotice>
          ) : null}
          <Button
            data-testid="login-bind-submit"
            htmlType="submit"
            type="primary"
            size="large"
            block
            loading={submitting}
            disabled={submitting || throttle.blocked}
          >
            绑定
          </Button>
        </Form>
      </form>
    </AuthLayout>
  )
}
