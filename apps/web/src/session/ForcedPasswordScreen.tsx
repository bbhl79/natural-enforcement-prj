import { useState, type FormEvent } from 'react'
import { LockOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AuthLayout } from '../ui/AuthLayout.js'
import { rememberAccessToken } from './memory.js'
import { bindPath, forcedPasswordPath, secondFactorPath } from './paths.js'
import type { StepCredential } from './step.js'

export interface ForcedPasswordScreenProps {
  portal: Portal
  step: StepCredential
  fetchImpl?: typeof fetch
  onStep: (step: StepCredential) => void
  onSession: (accessToken: string) => void
}

export function ForcedPasswordScreen({
  portal,
  step,
  fetchImpl = fetch,
  onStep,
  onSession,
}: ForcedPasswordScreenProps) {
  const [password, setPassword] = useState('')

  const go = (path: string): void => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const response = await fetchImpl(new URL(AUTH_ROUTES.loginPassword, resolveApiBaseUrl()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stepToken: step.stepToken, password }),
    })
    const result = LoginResultSchema.parse(await response.json())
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
      }
      return
    }
    rememberAccessToken(result.accessToken)
    onSession(result.accessToken)
    go(portal === 'admin' ? '/admin' : '/')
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
          <Button data-testid="login-password-submit" htmlType="submit" type="primary" size="large" block>
            改密
          </Button>
        </Form>
      </form>
    </AuthLayout>
  )
}