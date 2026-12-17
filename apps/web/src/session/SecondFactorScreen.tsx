import { useRef, useState, type FormEvent } from 'react'
import { SafetyOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { AuthLayout } from '../ui/AuthLayout.js'
import {
  classifyStepFailure,
  NETWORK_TEXT,
  stepFailureText,
  UNAVAILABLE_TEXT,
} from './failure.js'
import { completeLoginNavigation } from './landing.js'
import { backToLogin } from './login-notice.js'
import { rememberAccessToken } from './memory.js'
import { forcedPasswordPath, recoveryCodesPath, secondFactorPath } from './paths.js'
import type { ShownRecoveryCodes, StepCredential } from './step.js'
import { useThrottle } from './throttle.js'

export interface SecondFactorScreenProps {
  portal: Portal
  step: StepCredential
  fetchImpl?: typeof fetch
  onStep: (step: StepCredential) => void
  onSession: (accessToken: string) => void
  onCodes?: (shown: ShownRecoveryCodes) => void
  /** 步骤凭证已经失效：清掉手里这一张。 */
  onExpired?: () => void
}

export function SecondFactorScreen({
  portal,
  step,
  fetchImpl = fetch,
  onStep,
  onSession,
  onCodes,
  onExpired,
}: SecondFactorScreenProps) {
  const [totp, setTotp] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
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
    const code = totp.trim()
    const recovery = recoveryCode.trim()
    const totpReady = /^\d{6}$/.test(code)
    const body =
      totpReady && recovery === ''
        ? { stepToken: step.stepToken, totp: code }
        : !totpReady && recovery !== ''
          ? { stepToken: step.stepToken, recoveryCode: recovery }
          : null
    if (!body) return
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
          body: JSON.stringify(body),
        })
      } catch {
        setError(NETWORK_TEXT)
        return
      }
      // 429 是这个地址被退避，不是动态口令或恢复码不对，也不计入这张凭证的失败次数。
      if (response.status === 429) {
        await throttle.hold(response)
        return
      }
      if (!response.ok) {
        const failed = failures + 1
        setRejected({ token: step.stepToken, count: failed })
        const kind = classifyStepFailure(response.status, step.issuedAt, failed)
        const text = stepFailureText(
          kind,
          'recoveryCode' in body ? '恢复码不正确或已使用，请重新输入。' : '动态口令不正确，请重新输入。',
        )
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
      if ('stepToken' in result) {
        if (result.step === 'changePassword') {
          onStep({ portal, step: 'changePassword', stepToken: result.stepToken })
          go(forcedPasswordPath(portal))
          return
        }
        if (result.step === 'secondFactor') {
          onStep({ portal, step: 'secondFactor', stepToken: result.stepToken })
          go(secondFactorPath(portal))
          return
        }
        setError('登录流程状态异常，请重新登录。')
        return
      }
      rememberAccessToken(result.accessToken)
      onSession(result.accessToken)
      if ('recoveryCodes' in result && onCodes) {
        onCodes({ portal, codes: result.recoveryCodes })
        go(recoveryCodesPath(portal))
        return
      }
      completeLoginNavigation(portal)
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout
      portal={portal}
      title="二次验证"
      subtitle="请输入认证器中的 6 位动态口令，或使用一枚恢复码完成验证。"
      notice="动态口令与恢复码二选一填写，不要同时提交。"
    >
      <form data-testid="login-mfa-form" onSubmit={(event) => void submit(event)}>
        <Form component="div" layout="vertical">
          <Form.Item label="动态口令">
            <Input
              data-testid="login-totp"
              prefix={<SafetyOutlined />}
              placeholder="6 位数字"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={totp}
              onChange={(event) => setTotp(event.target.value)}
            />
          </Form.Item>
          <Form.Item label="恢复码">
            <Input
              data-testid="login-recovery-code"
              placeholder="使用恢复码时填写"
              value={recoveryCode}
              onChange={(event) => setRecoveryCode(event.target.value)}
            />
          </Form.Item>
          {throttle.notice ?? error ? (
            <ErrorNotice testId="login-mfa-error">{throttle.notice ?? error}</ErrorNotice>
          ) : null}
          <Button
            data-testid="login-mfa-submit"
            htmlType="submit"
            type="primary"
            size="large"
            block
            loading={submitting}
            disabled={submitting || throttle.blocked}
          >
            校验
          </Button>
        </Form>
      </form>
    </AuthLayout>
  )
}
