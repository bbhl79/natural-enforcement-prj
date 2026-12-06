import { useState, type FormEvent } from 'react'
import { SafetyOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AuthLayout } from '../ui/AuthLayout.js'
import { rememberAccessToken } from './memory.js'
import { forcedPasswordPath, recoveryCodesPath, secondFactorPath } from './paths.js'
import type { ShownRecoveryCodes, StepCredential } from './step.js'

export interface SecondFactorScreenProps {
  portal: Portal
  step: StepCredential
  fetchImpl?: typeof fetch
  onStep: (step: StepCredential) => void
  onSession: (accessToken: string) => void
  onCodes?: (shown: ShownRecoveryCodes) => void
}

export function SecondFactorScreen({
  portal,
  step,
  fetchImpl = fetch,
  onStep,
  onSession,
  onCodes,
}: SecondFactorScreenProps) {
  const [totp, setTotp] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')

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
    const response = await fetchImpl(new URL(AUTH_ROUTES.secondFactor, resolveApiBaseUrl()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const result = LoginResultSchema.parse(await response.json())
    if ('stepToken' in result) {
      if (result.step === 'changePassword') {
        onStep({ portal, step: 'changePassword', stepToken: result.stepToken })
        go(forcedPasswordPath(portal))
        return
      }
      if (result.step === 'secondFactor') {
        onStep({ portal, step: 'secondFactor', stepToken: result.stepToken })
        go(secondFactorPath(portal))
      }
      return
    }
    rememberAccessToken(result.accessToken)
    onSession(result.accessToken)
    if ('recoveryCodes' in result && onCodes) {
      onCodes({ portal, codes: result.recoveryCodes })
      go(recoveryCodesPath(portal))
      return
    }
    go(portal === 'admin' ? '/admin' : '/')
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
          <Button data-testid="login-mfa-submit" htmlType="submit" type="primary" size="large" block>
            校验
          </Button>
        </Form>
      </form>
    </AuthLayout>
  )
}