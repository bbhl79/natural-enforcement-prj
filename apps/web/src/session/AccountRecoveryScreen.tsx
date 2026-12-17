import { useRef, useState, type FormEvent } from 'react'
import { SafetyOutlined } from '@ant-design/icons'
import { Button, Form, Input } from 'antd'
import { AUTH_ROUTES, RecoveryCodesIssuedSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AppShell } from '../ui/AppShell.js'
import { ContentCard } from '../ui/ContentCard.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { authedFetch } from './authed-fetch.js'
import { failureText, NETWORK_TEXT, readFailure, UNAVAILABLE_TEXT } from './failure.js'
import { useThrottle } from './throttle.js'
import { BUSINESS_HOME } from './workbench-routes.js'

export interface AccountRecoveryScreenProps {
  portal: Portal
  fetchImpl?: typeof fetch
  codes: readonly string[] | null
  onCodes: (codes: readonly string[] | null) => void
}

const WRONG_TOTP = '动态口令不正确，请重新输入。'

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
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const busy = useRef(false)
  const throttle = useThrottle()

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    const code = totp.trim()
    if (!/^\d{6}$/.test(code)) return
    // 提交中不再受理第二次：一次输错只记一次鉴别失败。
    if (busy.current) return
    busy.current = true
    setSubmitting(true)
    setError(null)
    try {
      let response: Response
      try {
        response = await authedFetch(fetchImpl, new URL(AUTH_ROUTES.recoveryCodesRegenerate, resolveApiBaseUrl()), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ totp: code }),
        })
      } catch {
        setError(NETWORK_TEXT)
        return
      }
      // 429 是这个地址被退避，不是动态口令不对。
      if (response.status === 429) {
        await throttle.hold(response)
        return
      }
      if (!response.ok) {
        // 会话还在时的 401 就是动态口令不对；令牌失效由 authedFetch 刷新或送回登录页。
        if (response.status === 401) setError(WRONG_TOTP)
        else setError(failureText(await readFailure(response)))
        return
      }
      let issued: ReturnType<typeof RecoveryCodesIssuedSchema.parse>
      try {
        issued = RecoveryCodesIssuedSchema.parse(await response.json())
      } catch {
        setError(UNAVAILABLE_TEXT)
        return
      }
      onCodes(issued.recoveryCodes)
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return (
    <AppShell
      portal={portal}
      pageTitle="恢复码"
      pageDescription="恢复码用于认证器不可用时完成二次验证。重新生成后，旧恢复码立即失效。"
      pageExtra={
        <Button htmlType="button" onClick={() => go(portal === 'admin' ? '/admin' : BUSINESS_HOME)}>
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
              {throttle.notice ?? error ? (
                <ErrorNotice testId="account-recovery-error">{throttle.notice ?? error}</ErrorNotice>
              ) : null}
              <Button
                data-testid="account-recovery-submit"
                htmlType="submit"
                type="primary"
                block
                loading={submitting}
                disabled={submitting || throttle.blocked}
              >
                重新生成
              </Button>
            </Form>
          </form>
        )}
      </ContentCard>
    </AppShell>
  )
}
