import { useState, type FormEvent } from 'react'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, RecoveryCodesIssuedSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { accessToken } from './memory.js'

export interface AccountRecoveryScreenProps {
  portal: Portal
  fetchImpl?: typeof fetch
  codes: readonly string[] | null
  onCodes: (codes: readonly string[] | null) => void
}

export function AccountRecoveryScreen({
  portal,
  fetchImpl = fetch,
  codes,
  onCodes,
}: AccountRecoveryScreenProps) {
  const [totp, setTotp] = useState('')
  void portal

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const code = totp.trim()
    if (!/^\d{6}$/.test(code)) return
    const token = accessToken()
    const response = await fetchImpl(new URL(AUTH_ROUTES.recoveryCodesRegenerate, resolveApiBaseUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ totp: code }),
    })
    if (!response.ok) return
    const issued = RecoveryCodesIssuedSchema.parse(await response.json())
    onCodes(issued.recoveryCodes)
  }

  if (codes) {
    return (
      <section data-testid="login-recovery-codes">
        {codes.map((code) => (
          <output key={code} data-testid="recovery-code-value">
            {code}
          </output>
        ))}
      </section>
    )
  }

  return (
    <form data-testid="account-recovery-form" onSubmit={(event) => void submit(event)}>
      <Form component="div">
        <Form.Item>
          <Input data-testid="account-totp" value={totp} onChange={(event) => setTotp(event.target.value)} />
        </Form.Item>
        <Button data-testid="account-recovery-submit" htmlType="submit">
          重新生成
        </Button>
      </Form>
    </form>
  )
}
