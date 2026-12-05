import { useState, type FormEvent } from 'react'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, PasswordChangedSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { accessToken, forgetAccessToken } from './memory.js'
import { loginPath } from './paths.js'

export interface AccountPasswordScreenProps {
  portal: Portal
  fetchImpl?: typeof fetch
  onSignedOut: () => void
}

export function AccountPasswordScreen({ portal, fetchImpl = fetch, onSignedOut }: AccountPasswordScreenProps) {
  const [currentPassword, setCurrentPassword] = useState('')
  const [password, setPassword] = useState('')

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const token = accessToken()
    const response = await fetchImpl(new URL(AUTH_ROUTES.password, resolveApiBaseUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ currentPassword, password }),
    })
    if (!response.ok) return
    PasswordChangedSchema.parse(await response.json())
    forgetAccessToken()
    onSignedOut()
    window.history.pushState(null, '', loginPath(portal))
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  return (
    <form data-testid="account-password-form" onSubmit={(event) => void submit(event)}>
      <Form component="div">
        <Form.Item>
          <Input.Password
            data-testid="account-current-password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
          />
        </Form.Item>
        <Form.Item>
          <Input.Password
            data-testid="account-new-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Form.Item>
        <Button data-testid="account-password-submit" htmlType="submit">
          改密
        </Button>
      </Form>
    </form>
  )
}
