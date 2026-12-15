import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button } from 'antd'
import { ADMIN_STEP_UP_ROUTES, AUTH_ROUTES, StepUpOpenedSchema } from '@ne/contracts'
import { resolveApiBaseUrl, useCurrentUserQuery } from '../api.js'
import { formatRemaining } from '../lib/format.js'
import { ConfirmAction } from '../ui/ConfirmAction.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'
import { StatusTag } from '../ui/StatusTag.js'
import { authedFetch } from './authed-fetch.js'
import {
  failureOfError,
  leaveFailureText,
  NETWORK_TEXT,
  readFailure,
  TOO_MANY_REQUESTS_TEXT,
  UNAVAILABLE_TEXT,
} from './failure.js'
import { forgetAccessToken } from './memory.js'
import { accountPasswordPath, accountRecoveryPath, loginPath } from './paths.js'
import { clearBusinessReturnTo } from './return-to.js'
import { useThrottle } from './throttle.js'

/** 打开免问窗口被拒时给操作者的一句话。会话失效由 authedFetch 刷新或送回登录页，不走这里。 */
function stepUpFailureText(status: number, open: boolean): string {
  switch (status) {
    case 401:
      return open
        ? '动态口令不正确或已使用；免问窗口仍在有效期内，无需重复打开。'
        : '动态口令不正确，请重新输入。'
    case 403:
      return '当前会话不能打开免问窗口。'
    case 400:
      return '请输入 6 位动态口令。'
    case 429:
      return TOO_MANY_REQUESTS_TEXT
    default:
      return UNAVAILABLE_TEXT
  }
}

export function AdminSessionBar({ fetchImpl = fetch }: { fetchImpl?: typeof fetch }) {
  const current = useCurrentUserQuery()
  const [asking, setAsking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)
  const throttle = useThrottle()
  const [leaving, setLeaving] = useState(false)
  const leavingRef = useRef(false)
  const [leaveError, setLeaveError] = useState<string | null>(null)
  const totpRef = useRef<HTMLInputElement>(null)
  const [openedUntil, setOpenedUntil] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const expiresAt = openedUntil ?? current.data?.stepUpExpiresAt ?? null
  const remainingMs = expiresAt === null ? 0 : Math.max(0, Date.parse(expiresAt) - Date.now())
  const open = expiresAt !== null && remainingMs > 0

  useEffect(() => {
    if (!open || expiresAt === null) return
    // 对齐到到期时刻的整秒：倒计时每一格都走到，不因为定时器漂移跳格；到期那一格回到未开启。
    const delay = (Date.parse(expiresAt) - Date.now()) % 1000 || 1000
    const timer = window.setTimeout(() => setTick((value) => value + 1), delay)
    return () => window.clearTimeout(timer)
  }, [open, expiresAt, tick])

  // 请求成功才清本地令牌并回登录页；被拒或网络异常时当前会话留着，并给一句提示。
  const leave = async (path: string, body?: string): Promise<void> => {
    if (leavingRef.current) return
    leavingRef.current = true
    setLeaving(true)
    setLeaveError(null)
    try {
      const response = await authedFetch(fetchImpl, new URL(path, resolveApiBaseUrl()), {
        method: 'POST',
        ...(body ? { headers: { 'content-type': 'application/json' }, body } : {}),
      })
      if (!response.ok) {
        setLeaveError(leaveFailureText(await readFailure(response)))
        return
      }
      forgetAccessToken()
      clearBusinessReturnTo()
      window.history.pushState(null, '', loginPath('admin'))
      window.dispatchEvent(new PopStateEvent('popstate'))
    } catch (caught) {
      setLeaveError(leaveFailureText(failureOfError(caught)))
    } finally {
      leavingRef.current = false
      setLeaving(false)
    }
  }

  const submitStepUp = async (): Promise<void> => {
    // 提交中不再受理第二次：一次输错只记一次鉴别失败。
    if (busy.current) return
    busy.current = true
    setSubmitting(true)
    setError(null)
    const totp = totpRef.current?.value ?? ''
    try {
      const response = await authedFetch(fetchImpl, new URL(ADMIN_STEP_UP_ROUTES.stepUp, resolveApiBaseUrl()), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ totp }),
      })
      if (!response.ok) {
        // 429 是这个地址被退避，不是动态口令不对。
        if (response.status === 429) {
          await throttle.hold(response)
          return
        }
        setError(stepUpFailureText(response.status, open))
        return
      }
      let opened: ReturnType<typeof StepUpOpenedSchema.parse>
      try {
        opened = StepUpOpenedSchema.parse(await response.json())
      } catch {
        setError(UNAVAILABLE_TEXT)
        return
      }
      setOpenedUntil(opened.stepUpExpiresAt)
      setTick((value) => value + 1)
      if (totpRef.current) totpRef.current.value = ''
      setAsking(false)
    } catch {
      setError(NETWORK_TEXT)
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return (
    <div data-testid="admin-session-bar" className="ne-session">
      <StatusTag tone={open ? 'success' : 'neutral'}>
        {/* 剩余时间看得见：规格 §22 要求 step-up-remaining 显示剩余时间，窗口关着时表明未开启。 */}
        <span
          className="ne-session__remaining"
          data-testid="step-up-remaining"
          data-open={open ? 'true' : 'false'}
          data-remaining-ms={open ? String(remainingMs) : '0'}
        >
          {open ? `免问窗口已开启，剩余 ${formatRemaining(remainingMs)}` : '免问窗口未开启'}
        </span>
      </StatusTag>
      <Button
        data-testid="step-up"
        htmlType="button"
        size="small"
        onClick={() => {
          setError(null)
          setAsking(true)
        }}
      >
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
            disabled={submitting || throttle.blocked}
            onClick={() => void submitStepUp()}
          >
            打开免问窗口
          </button>
        </form>
      ) : null}
      {throttle.notice ?? error ? (
        <ErrorNotice testId="step-up-error">{throttle.notice ?? error}</ErrorNotice>
      ) : null}
      {leaveError ? <ErrorNotice testId="logout-error">{leaveError}</ErrorNotice> : null}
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
        disabled={leaving}
        onClick={() => void leave(AUTH_ROUTES.logout, JSON.stringify({ portal: 'admin' }))}
      >
        登出
      </Button>
      <ConfirmAction
        testId="logout-all"
        okText="退出全部"
        title="退出全部会话？"
        description="该账号在业务端与管理端的全部会话都会结束，需要重新登录。"
        onConfirm={() => void leave(AUTH_ROUTES.logoutAll)}
      >
        <Button data-testid="logout-all" htmlType="button" size="small" disabled={leaving}>
          退出全部
        </Button>
      </ConfirmAction>
    </div>
  )
}