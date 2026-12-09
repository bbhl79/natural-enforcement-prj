// 鉴别屏与账户屏的失败路径（#152 界面反馈）。
// 五张屏原先失败时静默返回：这里逐张断言「看得见的提示、输入不清空、凭证失效回登录页」。
// 浏览器测试只用 data-testid 定位。
import { afterEach, describe, expect, it } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { AccountPasswordScreen } from '../src/session/AccountPasswordScreen.js'
import { AccountRecoveryScreen } from '../src/session/AccountRecoveryScreen.js'
import { BindScreen } from '../src/session/BindScreen.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { ForcedPasswordScreen } from '../src/session/ForcedPasswordScreen.js'
import { SecondFactorScreen } from '../src/session/SecondFactorScreen.js'
import { clearLoginNotice, loginNotice } from '../src/session/login-notice.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import type { StepCredential } from '../src/session/step.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const TYPED = 'typed-by-the-operator'
const SIX_MINUTES = 6 * 60 * 1000

afterEach(() => {
  cleanup()
  forgetAccessToken()
  clearLoginNotice()
  window.history.replaceState(null, '', '/')
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function renderScreen(ui: ReactNode): void {
  render(<WebProviders store={createAppStore()}>{ui}</WebProviders>)
}

function step(overrides: Partial<StepCredential> = {}): StepCredential {
  return { portal: 'business', step: 'secondFactor', stepToken: 'step-token', issuedAt: Date.now(), ...overrides }
}

describe('二次验证屏的失败', () => {
  it('动态口令不对时给提示，停在原屏，已填内容不清空', async () => {
    renderScreen(
      <SecondFactorScreen
        portal="business"
        step={step()}
        fetchImpl={async () => json({ message: '登录失败' }, 401)}
        onStep={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))

    expect(await screen.findByTestId('login-mfa-error')).toHaveTextContent('动态口令不正确，请重新输入。')
    expect(screen.getByTestId('login-totp')).toHaveValue('123456')
    expect(window.location.pathname).toBe('/')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('恢复码不对时说的是恢复码，不是动态口令', async () => {
    renderScreen(
      <SecondFactorScreen
        portal="business"
        step={step()}
        fetchImpl={async () => json({ message: '登录失败' }, 401)}
        onStep={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-recovery-code'), { target: { value: TYPED } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))

    expect(await screen.findByTestId('login-mfa-error')).toHaveTextContent('恢复码不正确或已使用，请重新输入。')
    expect(screen.getByTestId('login-recovery-code')).toHaveValue(TYPED)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('步骤凭证已过期时回该端登录页并留下提示，不再停在原屏', async () => {
    let expired = 0
    renderScreen(
      <SecondFactorScreen
        portal="admin"
        step={step({ portal: 'admin', issuedAt: Date.now() - SIX_MINUTES })}
        fetchImpl={async () => json({ message: '登录失败' }, 401)}
        onStep={() => undefined}
        onSession={() => undefined}
        onExpired={() => {
          expired += 1
        }}
      />,
    )
    window.history.replaceState(null, '', '/admin/login/mfa')
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))

    await waitFor(() => expect(window.location.pathname).toBe('/admin/login'))
    expect(expired).toBe(1)
    expect(loginNotice('admin')).toBe('登录步骤已过期，请重新登录。')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('网络异常时给提示而不是静默', async () => {
    renderScreen(
      <SecondFactorScreen
        portal="business"
        step={step()}
        fetchImpl={async () => {
          throw new TypeError('network down')
        }}
        onStep={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))

    expect(await screen.findByTestId('login-mfa-error')).toHaveTextContent('网络异常，请稍后重试。')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('强制改密屏的失败', () => {
  it('新口令未过校验时给提示，已填口令不清空', async () => {
    renderScreen(
      <ForcedPasswordScreen
        portal="business"
        step={step({ step: 'changePassword' })}
        fetchImpl={async () => json({ message: '登录失败' }, 401)}
        onStep={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-new-password'), { target: { value: TYPED } })
    fireEvent.click(screen.getByTestId('login-password-submit'))

    expect(await screen.findByTestId('login-password-error')).toHaveTextContent('新口令未通过校验')
    expect(screen.getByTestId('login-new-password')).toHaveValue(TYPED)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('凭证已过期时回登录页并留下提示', async () => {
    renderScreen(
      <ForcedPasswordScreen
        portal="business"
        step={step({ step: 'changePassword', issuedAt: Date.now() - SIX_MINUTES })}
        fetchImpl={async () => json({ message: '登录失败' }, 401)}
        onStep={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-new-password'), { target: { value: TYPED } })
    fireEvent.click(screen.getByTestId('login-password-submit'))

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(loginNotice('business')).toBe('登录步骤已过期，请重新登录。')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('绑定屏的失败', () => {
  it('动态口令不对时给提示，密钥与已填口令都还在', async () => {
    renderScreen(
      <BindScreen
        portal="business"
        step={step({ step: 'bindSecondFactor', otpauthUri: 'otpauth://totp/shown', secret: 'MANUALSECRET' })}
        fetchImpl={async () => json({ message: '登录失败' }, 401)}
        onCodes={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-bind-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-bind-submit'))

    expect(await screen.findByTestId('login-bind-error')).toHaveTextContent('动态口令不正确')
    expect(screen.getByTestId('login-bind-totp')).toHaveValue('123456')
    expect(screen.getByTestId('login-totp-secret').textContent).toBe('MANUALSECRET')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('账户屏的失败', () => {
  it('当前口令不对时给提示，不重放请求，已填内容不清空', async () => {
    rememberAccessToken('access-account')
    const calls: string[] = []
    renderScreen(
      <AccountPasswordScreen
        portal="business"
        fetchImpl={async (input, init) => {
          const path = new URL(new Request(input, init).url).pathname
          calls.push(path)
          if (path === '/auth/me') return json({ loginName: 'from-session' })
          return json({ message: '登录失败' }, 401)
        }}
        onSignedOut={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('account-current-password'), { target: { value: TYPED } })
    fireEvent.change(screen.getByTestId('account-new-password'), { target: { value: `${TYPED}-new` } })
    fireEvent.click(screen.getByTestId('account-password-submit'))

    expect(await screen.findByTestId('account-password-error')).toHaveTextContent('当前口令不正确，请重新输入。')
    expect(screen.getByTestId('account-current-password')).toHaveValue(TYPED)
    expect(screen.getByTestId('account-new-password')).toHaveValue(`${TYPED}-new`)
    expect(calls.filter((path) => path === '/auth/password')).toHaveLength(1)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('重新生成恢复码时动态口令不对给提示，不展示恢复码', async () => {
    rememberAccessToken('access-account')
    const shown: unknown[] = []
    renderScreen(
      <AccountRecoveryScreen
        portal="business"
        fetchImpl={async (input, init) => {
          const path = new URL(new Request(input, init).url).pathname
          if (path === '/auth/me') return json({ loginName: 'from-session' })
          return json({ message: '登录失败' }, 401)
        }}
        codes={null}
        onCodes={(codes) => shown.push(codes)}
      />,
    )
    fireEvent.change(screen.getByTestId('account-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('account-recovery-submit'))

    expect(await screen.findByTestId('account-recovery-error')).toHaveTextContent('动态口令不正确，请重新输入。')
    expect(screen.queryByTestId('login-recovery-codes')).not.toBeInTheDocument()
    expect(shown).toEqual([])
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('经整个流程的失败', () => {
  it('二次验证连续失败满五次后回登录页，登录屏写明原因', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname
      if (path === '/auth/login') return json({ stepToken: 'step-factor', step: 'secondFactor' })
      if (path === '/auth/login/second-factor') return json({ message: '登录失败' }, 401)
      if (path === '/auth/me') return json({ loginName: 'from-session' })
      if (path === '/auth/scopes') return json({ scopes: [] })
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({})
    }
    window.history.replaceState(null, '', '/login')
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={fetchImpl} />
      </WebProviders>,
    )
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: TYPED } })
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: TYPED } })
    fireEvent.click(screen.getByTestId('login-submit'))
    expect(await screen.findByTestId('login-mfa-form')).toBeInTheDocument()

    for (let attempt = 1; attempt <= 4; attempt += 1) {
      fireEvent.change(screen.getByTestId('login-totp'), { target: { value: `12345${attempt}` } })
      fireEvent.click(screen.getByTestId('login-mfa-submit'))
      expect(await screen.findByTestId('login-mfa-error')).toBeInTheDocument()
      expect(window.location.pathname).toBe('/login/mfa')
    }
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '123459' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))

    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(document.body.textContent).toContain('登录失败次数过多，请重新登录。')
  }, SLOW_QEMU_TIMEOUT_MS)
})
