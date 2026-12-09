// 管理屏的失败提示（#152 界面反馈）：免问窗口未开停在原屏并给提示，401 回登录页，
// 其余拒绝显示一句中文。成功或下一次提交时清掉。
import { useCallback, useState } from 'react'
import type { Portal } from '@ne/contracts'
import {
  failureOfError,
  failureText,
  isStepUpRequired,
  NETWORK_TEXT,
  readFailure,
  type Failure,
} from './failure.js'
import { backToLogin, SESSION_EXPIRED_NOTICE } from './login-notice.js'

export interface Rejection {
  error: string | null
  stepUp: boolean
  clear(): void
  fail(text: string): void
  /** 发一次请求：网络异常和被拒都转成提示，成功返回响应，失败返回 null。 */
  attempt(send: () => Promise<Response>): Promise<Response | null>
  reject(response: Response): Promise<Failure>
  rejectError(error: unknown): Failure
}

export function useRejection(portal: Portal = 'admin'): Rejection {
  const [error, setError] = useState<string | null>(null)
  const [stepUp, setStepUp] = useState(false)

  const clear = useCallback((): void => {
    setError(null)
    setStepUp(false)
  }, [])

  const fail = useCallback((text: string): void => {
    setStepUp(false)
    setError(text)
  }, [])

  const settle = useCallback(
    (failure: Failure): Failure => {
      if (isStepUpRequired(failure)) {
        setError(null)
        setStepUp(true)
      } else if (failure.status === 401) {
        backToLogin(portal, SESSION_EXPIRED_NOTICE)
      } else {
        fail(failureText(failure))
      }
      return failure
    },
    [fail, portal],
  )

  const reject = useCallback(
    async (response: Response): Promise<Failure> => settle(await readFailure(response)),
    [settle],
  )

  const rejectError = useCallback((error: unknown): Failure => settle(failureOfError(error)), [settle])

  const attempt = useCallback(
    async (send: () => Promise<Response>): Promise<Response | null> => {
      clear()
      try {
        const response = await send()
        if (!response.ok) {
          await reject(response)
          return null
        }
        return response
      } catch {
        fail(NETWORK_TEXT)
        return null
      }
    },
    [clear, fail, reject],
  )

  return { error, stepUp, clear, fail, attempt, reject, rejectError }
}
