import { useState, type FormEvent } from 'react'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { rememberAccessToken } from './memory.js'
import { forcedPasswordPath, secondFactorPath } from './paths.js'
import type { StepCredential } from './step.js'

export interface SecondFactorScreenProps {
  portal: Portal
  step: StepCredential
  fetchImpl?: typeof fetch
  onStep: (step: StepCredential) => void
  onSession: (accessToken: string) => void
}

export function SecondFactorScreen({
  portal,
  step,
  fetchImpl = fetch,
  onStep,
  onSession,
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
    if (!/^\d{6}$/.test(code) || recoveryCode.trim() !== '') return
    const response = await fetchImpl(new URL(AUTH_ROUTES.secondFactor, resolveApiBaseUrl()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stepToken: step.stepToken, totp: code }),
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
    go(portal === 'admin' ? '/admin' : '/')
  }

  return (
    <form data-testid="login-mfa-form" onSubmit={(event) => void submit(event)}>
      <Form component="div">
        <Form.Item>
          <Input
            data-testid="login-totp"
            value={totp}
            onChange={(event) => setTotp(event.target.value)}
          />
        </Form.Item>
        <Form.Item>
          <Input
            data-testid="login-recovery-code"
            value={recoveryCode}
            onChange={(event) => setRecoveryCode(event.target.value)}
          />
        </Form.Item>
        <Button data-testid="login-mfa-submit" htmlType="submit">
          校验
        </Button>
      </Form>
    </form>
  )
}
