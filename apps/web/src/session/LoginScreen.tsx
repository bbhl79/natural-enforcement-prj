import { useState, type FormEvent } from 'react'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { rememberAccessToken } from './memory.js'

export interface LoginScreenProps {
  fetchImpl?: typeof fetch
}

export function LoginScreen({ fetchImpl = fetch }: LoginScreenProps) {
  const [loginName, setLoginName] = useState('')
  const [password, setPassword] = useState('')
  const [blocked, setBlocked] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const response = await fetchImpl(new URL(AUTH_ROUTES.login, resolveApiBaseUrl()), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ loginName, password, portal: 'business' }),
    })
    const result = LoginResultSchema.parse(await response.json())
    if ('stepToken' in result) {
      setBlocked(true)
      return
    }
    rememberAccessToken(result.accessToken)
    window.history.pushState(null, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  if (blocked) return <div data-testid="login-step-blocked" />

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
