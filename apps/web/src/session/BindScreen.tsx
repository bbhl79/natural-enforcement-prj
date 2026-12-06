import { useState, type FormEvent } from 'react'
import { SafetyOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AuthLayout } from '../ui/AuthLayout.js'
import { rememberAccessToken } from './memory.js'
import { recoveryCodesPath } from './paths.js'
import type { ShownRecoveryCodes, StepCredential } from './step.js'

export interface BindScreenProps {
  portal: Portal
  step: StepCredential
  fetchImpl?: typeof fetch
  onCodes: (shown: ShownRecoveryCodes) => void
  onSession: (accessToken: string) => void
}

export function BindScreen({ portal, step, fetchImpl = fetch, onCodes, onSession }: BindScreenProps) {
  const [totp, setTotp] = useState('')

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const code = totp.trim()
    if (!/^\d{6}$/.test(code)) return
    const response = await fetchImpl(new URL(AUTH_ROUTES.secondFactor, resolveApiBaseUrl()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stepToken: step.stepToken, totp: code }),
    })
    const result = LoginResultSchema.parse(await response.json())
    if ('stepToken' in result || !('recoveryCodes' in result)) return
    rememberAccessToken(result.accessToken)
    onSession(result.accessToken)
    onCodes({ portal, codes: result.recoveryCodes })
    window.history.pushState(null, '', recoveryCodesPath(portal))
    window.dispatchEvent(new PopStateEvent('popstate'))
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
          <Button data-testid="login-bind-submit" htmlType="submit" type="primary" size="large" block>
            绑定
          </Button>
        </Form>
      </form>
    </AuthLayout>
  )
}