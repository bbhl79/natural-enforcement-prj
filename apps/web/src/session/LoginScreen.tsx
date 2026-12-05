import { useState, type FormEvent } from 'react'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { rememberAccessToken } from './memory.js'
import { bindPath, forcedPasswordPath, loginPath, secondFactorPath } from './paths.js'
import type { StepCredential } from './step.js'

export interface LoginScreenProps {
  portal: Portal
  fetchImpl?: typeof fetch
  onStep: (step: StepCredential) => void
  onSession: (accessToken: string) => void
}

export function LoginScreen({ portal, fetchImpl = fetch, onStep, onSession }: LoginScreenProps) {
  const [loginName, setLoginName] = useState('')
  const [password, setPassword] = useState('')

  const go = (path: string): void => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const response = await fetchImpl(new URL(AUTH_ROUTES.login, resolveApiBaseUrl()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal }),
    })
    const parsed = LoginResultSchema.safeParse(await response.json())
    if (!parsed.success) {
      go(loginPath(portal))
      return
    }
    const result = parsed.data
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
      go(loginPath(portal))
      return
    }
    rememberAccessToken(result.accessToken)
    onSession(result.accessToken)
    go(portal === 'admin' ? '/admin' : '/')
  }

  return (
    <form data-testid="login-form" onSubmit={(event) => void submit(event)}>
      <Form component="div">
        <Form.Item>
          <Input
            data-testid="login-name"
            value={loginName}
            onChange={(event) => setLoginName(event.target.value)}
          />
        </Form.Item>
        <Form.Item>
          <Input.Password
            data-testid="login-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Form.Item>
        <Button data-testid="login-submit" htmlType="submit">
          登录
        </Button>
      </Form>
    </form>
  )
}
