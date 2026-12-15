import { useRef, useState, type FormEvent } from 'react'
import { LockOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AuthLayout } from '../ui/AuthLayout.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { classifyStepFailure, NETWORK_TEXT, stepFailureText, UNAVAILABLE_TEXT } from './failure.js'
import { completeLoginNavigation } from './landing.js'
import { backToLogin } from './login-notice.js'
import { rememberAccessToken } from './memory.js'
import { bindPath, forcedPasswordPath, secondFactorPath } from './paths.js'
import type { StepCredential } from './step.js'
import { useThrottle } from './throttle.js'

export interface ForcedPasswordScreenProps {
  portal: Portal
  step: StepCredential
  fetchImpl?: typeof fetch
  onStep: (step: StepCredential) => void
  onSession: (accessToken: string) => void
  /** 步骤凭证已经失效：清掉手里这一张。 */
  onExpired?: () => void
}

const REJECTED = '新口令未通过校验：请检查长度与字符类别，并避免与近期用过的口令重复。'
const EXHAUSTED = '改密尝试次数已用尽，请重新登录。'

export function ForcedPasswordScreen({
  portal,
  step,
  fetchImpl = fetch,
  onStep,
  onSession,
  onExpired,
}: ForcedPasswordScreenProps) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const busy = useRef(false)
  const throttle = useThrottle()
  // 失败次数跟着凭证走：换了一张凭证就从头数。
  const [rejected, setRejected] = useState({ token: step.stepToken, count: 0 })
  const failures = rejected.token === step.stepToken ? rejected.count : 0

  const go = (path: string): void => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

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
        response = await fetchImpl(new URL(AUTH_ROUTES.loginPassword, resolveApiBaseUrl()), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ stepToken: step.stepToken, password }),
        })
      } catch {
        setError(NETWORK_TEXT)
        return
      }
      // 429 是这个地址被退避，不是新口令没通过校验，也不计入这张凭证的失败次数。
      if (response.status === 429) {
        await throttle.hold(response)
        return
      }
      if (!response.ok) {
        const failed = failures + 1
        setRejected({ token: step.stepToken, count: failed })
        const kind = classifyStepFailure(response.status, step.issuedAt, failed)
        if (kind === 'expired' || kind === 'exhausted') {
          onExpired?.()
          backToLogin(portal, kind === 'exhausted' ? EXHAUSTED : stepFailureText(kind, REJECTED))
          return
        }
        setError(stepFailureText(kind, REJECTED))
        return
      }
      let result: ReturnType<typeof LoginResultSchema.parse>
      try {
        result = LoginResultSchema.parse(await response.json())
      } catch {
        setError(UNAVAILABLE_TEXT)
        return
      }
      if ('stepToken' in result) {
        if (result.step === 'secondFactor') {
          onStep({ portal, step: 'secondFactor', stepToken: result.stepToken })
          go(secondFactorPath(portal))
          return
        }
        if (result.step === 'bindSecondFactor') {
          onStep({
            portal,
            step: 'bindSecondFactor',
            stepToken: result.stepToken,
            otpauthUri: result.otpauthUri,
            secret: result.secret,
          })
          go(bindPath(portal))
          return
        }
        if (result.step === 'changePassword') {
          onStep({ portal, step: 'changePassword', stepToken: result.stepToken })
          go(forcedPasswordPath(portal))
          return
        }
        setError('登录流程状态异常，请重新登录。')
        return
      }
      rememberAccessToken(result.accessToken)
      onSession(result.accessToken)
      completeLoginNavigation(portal)
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout
      portal={portal}
      title="设置新口令"
      subtitle="为了账户安全，首次登录需要先设置一个新的登录口令。"
      notice="新口令设置完成后，将进入下一步身份验证。"
    >
      <form data-testid="login-password-form" onSubmit={(event) => void submit(event)}>
        <Form component="div" layout="vertical">
          <Form.Item label="新口令">
            <Input.Password
              data-testid="login-new-password"
              prefix={<LockOutlined />}
              placeholder="请输入新口令"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Form.Item>
          {throttle.notice ?? error ? (
            <ErrorNotice testId="login-password-error">{throttle.notice ?? error}</ErrorNotice>
          ) : null}
          <Button
            data-testid="login-password-submit"
            htmlType="submit"
            type="primary"
            size="large"
            block
            loading={submitting}
            disabled={submitting || throttle.blocked}
          >
            改密
          </Button>
        </Form>
      </form>
    </AuthLayout>
  )
}
