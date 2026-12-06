import { useState, type FormEvent } from 'react'
import { SafetyOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, RecoveryCodesIssuedSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AppShell } from '../ui/AppShell.js'
import { ContentCard } from '../ui/ContentCard.js'
import { accessToken } from './memory.js'

export interface AccountRecoveryScreenProps {
  portal: Portal
  fetchImpl?: typeof fetch
  codes: readonly string[] | null
  onCodes: (codes: readonly string[] | null) => void
}

function go(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function AccountRecoveryScreen({
  portal,
  fetchImpl = fetch,
  codes,
  onCodes,
}: AccountRecoveryScreenProps) {
  const [totp, setTotp] = useState('')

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

  return (
    <AppShell
      portal={portal}
      pageTitle="恢复码"
      pageDescription="恢复码用于认证器不可用时完成二次验证。重新生成后，旧恢复码立即失效。"
      pageExtra={
        <Button htmlType="button" onClick={() => go(portal === 'admin' ? '/admin' : '/')}>
          返回
        </Button>
      }
    >
      <ContentCard
        title={codes ? '新的恢复码' : '重新生成恢复码'}
        description={codes ? '请立即离线保存，本页离开后不再显示。' : '输入当前动态口令以确认身份。'}
      >
        {codes ? (
          <section data-testid="login-recovery-codes">
            <div className="ne-auth__codes">
              {codes.map((code) => (
                <output key={code} data-testid="recovery-code-value" className="ne-auth__code-item">
                  {code}
                </output>
              ))}
            </div>
          </section>
        ) : (
          <form data-testid="account-recovery-form" onSubmit={(event) => void submit(event)}>
            <Form component="div" layout="vertical">
              <Form.Item label="动态口令">
                <Input
                  data-testid="account-totp"
                  prefix={<SafetyOutlined />}
                  placeholder="请输入 6 位动态口令"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={totp}
                  onChange={(event) => setTotp(event.target.value)}
                />
              </Form.Item>
              <Button data-testid="account-recovery-submit" htmlType="submit" type="primary" block>
                重新生成
              </Button>
            </Form>
          </form>
        )}
      </ContentCard>
    </AppShell>
  )
}