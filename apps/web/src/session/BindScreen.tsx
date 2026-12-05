import { useState, type FormEvent } from 'react'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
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
    <form data-testid="login-bind-panel" onSubmit={(event) => void submit(event)}>
      <Form component="div">
        <output data-testid="login-otpauth-uri">{step.otpauthUri}</output>
        <output data-testid="login-totp-secret">{step.secret}</output>
        <Form.Item>
          <Input
            data-testid="login-bind-totp"
            value={totp}
            onChange={(event) => setTotp(event.target.value)}
          />
        </Form.Item>
        <Button data-testid="login-bind-submit" htmlType="submit">
          绑定
        </Button>
      </Form>
    </form>
  )
}
