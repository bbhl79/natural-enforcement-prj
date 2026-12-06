import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from 'antd'
import { ADMIN_STEP_UP_ROUTES, AUTH_ROUTES, StepUpOpenedSchema } from '@ne/contracts'
import { resolveApiBaseUrl, useCurrentUserQuery } from '../api.js'
import { StatusTag } from '../ui/StatusTag.js'
import { accessToken, forgetAccessToken } from './memory.js'
import { accountPasswordPath, accountRecoveryPath, loginPath } from './paths.js'

export function AdminSessionBar({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const current = useCurrentUserQuery()
  const [asking, setAsking] = useState(false)
  const totpRef = useRef<HTMLInputElement>(null)
  const [openedUntil, setOpenedUntil] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const expiresAt = openedUntil ?? current.data?.stepUpExpiresAt ?? null
  const remainingMs = expiresAt === null ? 0 : Math.max(0, Date.parse(expiresAt) - Date.now())
  const open = expiresAt !== null && remainingMs > 0
  void tick

  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => setTick((value) => value + 1), 1000)
    return () => window.clearTimeout(timer)
  }, [open, tick])

  const leave = (path: string, body?: string): void => {
    const token = accessToken()
    forgetAccessToken()
    window.history.pushState(null, '', loginPath('admin'))
    window.dispatchEvent(new PopStateEvent('popstate'))
    void fetchImpl(new URL(path, resolveApiBaseUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body ? { body } : {}),
    })
  }

  const submitStepUp = async (code?: string): Promise<void> => {
    const totp = code ?? totpRef.current?.value ?? ''
    const token = accessToken()
    const response = await fetchImpl(new URL(ADMIN_STEP_UP_ROUTES.stepUp, resolveApiBaseUrl()), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ totp }),
    })
    if (!response.ok) return
    const opened = StepUpOpenedSchema.parse(await response.json())
    setOpenedUntil(opened.stepUpExpiresAt)
    setTick((value) => value + 1)
    if (totpRef.current) totpRef.current.value = ''
    setAsking(false)
  }

  return (
    <div data-testid="admin-session-bar" className="ne-session">
      <StatusTag tone={open ? 'success' : 'neutral'}>
        {open ? '免问窗口已开启' : '免问窗口未开启'}
      </StatusTag>
      <Button data-testid="step-up" htmlType="button" size="small" onClick={() => setAsking(true)}>
        打开免问窗口
      </Button>
      {asking ? (
        <form
          data-testid="step-up-form"
          className="ne-session__form"
          onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault()
            void submitStepUp()
          }}
        >
          <input
            ref={totpRef}
            id="step-up-totp"
            className="ne-session__input"
            data-testid="step-up-totp"
            name="totp"
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="动态口令"
            aria-label="动态口令"
          />
          <button
            className="ne-session__confirm"
            data-testid="step-up-submit"
            type="button"
            onClick={() => void submitStepUp()}
          >
            打开免问窗口
          </button>
        </form>
      ) : null}
      <span
        data-testid="step-up-remaining"
        hidden
        data-open={open ? 'true' : 'false'}
        data-remaining-ms={open ? String(remainingMs) : '0'}
      />
      {current.data?.mfaBound ? (
        <Button
          data-testid="recovery-codes"
          htmlType="button"
          size="small"
          onClick={() => {
            window.history.pushState(null, '', accountRecoveryPath('admin'))
            window.dispatchEvent(new PopStateEvent('popstate'))
          }}
        >
          恢复码
        </Button>
      ) : null}
      <Button
        data-testid="change-password"
        htmlType="button"
        size="small"
        onClick={() => {
          window.history.pushState(null, '', accountPasswordPath('admin'))
          window.dispatchEvent(new PopStateEvent('popstate'))
        }}
      >
        改密
      </Button>
      <Button
        data-testid="logout"
        htmlType="button"
        size="small"
        onClick={() => leave(AUTH_ROUTES.logout, JSON.stringify({ portal: 'admin' }))}
      >
        登出
      </Button>
      <Button data-testid="logout-all" htmlType="button" size="small" onClick={() => leave(AUTH_ROUTES.logoutAll)}>
        退出全部
      </Button>
    </div>
  )
}