import { useEffect, useRef, useState, type FormEvent } from 'react'
import { LockOutlined, UserOutlined } from '@ant-design/icons'
import { Button, Checkbox, Form, Input } from 'antd'
import { AUTH_ROUTES, LoginResultSchema, type Portal } from '@ne/contracts'
import { resolveApiBaseUrl } from '../api.js'
import { AuthLayout } from '../ui/AuthLayout.js'
import { completeLoginNavigation } from './landing.js'
import { clearLoginNotice, loginNotice } from './login-notice.js'
import { rememberAccessToken } from './memory.js'
import { bindPath, forcedPasswordPath, secondFactorPath } from './paths.js'
import type { StepCredential } from './step.js'
import { useThrottle } from './throttle.js'

export interface LoginScreenProps {
  portal: Portal
  fetchImpl?: typeof fetch
  onStep: (step: StepCredential) => void
  onSession: (accessToken: string) => void
}

const REMEMBER_KEY = 'ne.loginName'

function readRememberedName(): string {
  try {
    return window.localStorage.getItem(REMEMBER_KEY) ?? ''
  } catch {
    return ''
  }
}

function writeRememberedName(name: string, remember: boolean): void {
  try {
    if (remember) window.localStorage.setItem(REMEMBER_KEY, name)
    else window.localStorage.removeItem(REMEMBER_KEY)
  } catch {
    // 隐私模式下 localStorage 不可用时忽略，不影响登录。
  }
}

export function LoginScreen({ portal, fetchImpl = fetch, onStep, onSession }: LoginScreenProps) {
  const remembered = readRememberedName()
  const [loginName, setLoginName] = useState(remembered)
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(remembered !== '')
  const [submitting, setSubmitting] = useState(false)
  const busy = useRef(false)
  const throttle = useThrottle()
  // 被送回登录页时留下的提示（步骤过期、登录状态失效），提交或离开登录屏后清掉。
  const [error, setError] = useState<string | null>(() => loginNotice(portal))
  const [forgot, setForgot] = useState(false)

  useEffect(() => () => clearLoginNotice(), [])

  const go = (path: string): void => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    // 提交中不再受理第二次：一次输错只记一次鉴别失败。
    if (busy.current) return
    busy.current = true
    setSubmitting(true)
    setError(null)
    try {
      const response = await fetchImpl(new URL(AUTH_ROUTES.login, resolveApiBaseUrl()), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginName, password, portal }),
      })
      // 429 是这个地址被退避，不是用户名或口令不对：提示说清是操作过于频繁、还要等多久。
      if (response.status === 429) {
        await throttle.hold(response)
        return
      }
      const parsed = LoginResultSchema.safeParse(await response.json())
      if (!parsed.success) {
        setError('登录失败，请检查用户名与口令后重试。')
        return
      }
      writeRememberedName(loginName, remember)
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
        setError('登录流程状态异常，请重新登录。')
        return
      }
      rememberAccessToken(result.accessToken)
      onSession(result.accessToken)
      completeLoginNavigation(portal)
    } catch {
      setError('网络异常，请稍后重试。')
    } finally {
      busy.current = false
      setSubmitting(false)
    }
  }

  return (
    <AuthLayout
      portal={portal}
      title="欢迎登录"
      subtitle={
        portal === 'admin'
          ? '请输入管理账号信息，进入监督监管与执法协同管理端。'
          : '请输入您的账号信息以继续使用系统。'
      }
      notice={throttle.notice ?? error}
    >
      <form data-testid="login-form" onSubmit={(event) => void submit(event)}>
        <Form component="div" layout="vertical">
          <Form.Item label="用户名">
            <Input
              data-testid="login-name"
              prefix={<UserOutlined />}
              placeholder="请输入用户名"
              autoComplete="username"
              value={loginName}
              onChange={(event) => setLoginName(event.target.value)}
            />
          </Form.Item>
          <Form.Item label="口令">
            <Input.Password
              data-testid="login-password"
              prefix={<LockOutlined />}
              placeholder="请输入登录口令"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </Form.Item>

          <div className="ne-auth__row">
            <Checkbox checked={remember} onChange={(event) => setRemember(event.target.checked)}>
              记住用户名
            </Checkbox>
            <button type="button" className="ne-auth__link" onClick={() => setForgot((value) => !value)}>
              忘记密码？
            </button>
          </div>
          {forgot ? (
            <p className="ne-auth__notice">
              无法登录时，可使用恢复码完成二次验证，或联系管理员重置口令。
            </p>
          ) : null}

          <Button
            data-testid="login-submit"
            htmlType="submit"
            type="primary"
            size="large"
            block
            loading={submitting}
            disabled={submitting || throttle.blocked}
          >
            登录
          </Button>
        </Form>
      </form>
    </AuthLayout>
  )
}