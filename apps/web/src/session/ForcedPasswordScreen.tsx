import { useState, type FormEvent } from 'react'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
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
    <form data-testid="login-password-form" onSubmit={(event) => void submit(event)}>
      <Form component="div">
        <Form.Item>
          <Input.Password
            data-testid="login-new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Form.Item>
        <Button data-testid="login-password-submit" htmlType="submit">
          改密
        </Button>
      </Form>
    </form>
  )
}
