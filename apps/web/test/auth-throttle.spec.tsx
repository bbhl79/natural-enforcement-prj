// 鉴别接口的 429（#152，规格 §4）：登录、二次鉴别、改口令、重生成恢复码、免问窗口被退避时，
// 提示是「操作过于频繁」，不再说成口令或动态口令不对。
// 响应带退避时间：按它提示并禁用提交。不带时间：只给提示，提交按钮短暂冷却后恢复。
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { AccountPasswordScreen } from '../src/session/AccountPasswordScreen.js'
import { AccountRecoveryScreen } from '../src/session/AccountRecoveryScreen.js'
import { AdminSessionBar } from '../src/session/AdminSessionBar.js'
import { BindScreen } from '../src/session/BindScreen.js'
import { ForcedPasswordScreen } from '../src/session/ForcedPasswordScreen.js'
import { LoginScreen } from '../src/session/LoginScreen.js'
import { SecondFactorScreen } from '../src/session/SecondFactorScreen.js'
import { accessToken, forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import type { StepCredential } from '../src/session/step.js'
import { THROTTLE_COOLDOWN_MS } from '../src/session/throttle.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const TYPED = 'typed-by-the-operator'
const THROTTLED = '操作过于频繁，请稍后再试。'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  forgetAccessToken()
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

describe('登录被退避', () => {
  it('提示操作过于频繁和最长可能的等待时长，不说成用户名或口令不对，冷却期内不能再提交', async () => {
    let calls = 0
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      return json({ message: '请求过于频繁' }, 429)
    }
    renderScreen(
      <LoginScreen portal="business" fetchImpl={fetchImpl} onStep={() => undefined} onSession={() => undefined} />,
    )
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: TYPED } })
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: TYPED } })
    fireEvent.click(screen.getByTestId('login-submit'))

    expect(await screen.findByText(/操作过于频繁，请稍后再试/)).toHaveTextContent('最长可能 15 分钟')
    expect(screen.queryByText(/请检查用户名与口令/)).not.toBeInTheDocument()
    expect(screen.getByTestId('login-submit')).toBeDisabled()
    fireEvent.click(screen.getByTestId('login-submit'))
    expect(calls).toBe(1)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('响应不带退避时间时只短暂冷却：到点后换账号可以再提交，不会禁用 15 分钟', async () => {
    let calls = 0
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      return json({ message: '请求过于频繁' }, 429)
    }
    renderScreen(
      <LoginScreen portal="business" fetchImpl={fetchImpl} onStep={() => undefined} onSession={() => undefined} />,
    )
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: TYPED } })
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: TYPED } })
    fireEvent.click(screen.getByTestId('login-submit'))

    const notice = await screen.findByText(/操作过于频繁，请稍后再试/)
    expect(notice).toHaveTextContent('最长可能 15 分钟')
    expect(notice).not.toHaveTextContent('还需等待')
    expect(screen.getByTestId('login-submit')).toBeDisabled()

    // 时钟拨过冷却期（不到 15 分钟）：下一格倒计时到点后提交按钮恢复，可以换账号再提交。
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + THROTTLE_COOLDOWN_MS + 1000)
    try {
      await waitFor(() => expect(screen.getByTestId('login-submit')).not.toBeDisabled(), { timeout: 10_000 })
    } finally {
      now.mockRestore()
    }
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: `${TYPED}-other` } })
    fireEvent.click(screen.getByTestId('login-submit'))
    await waitFor(() => expect(calls).toBe(2))
  }, SLOW_QEMU_TIMEOUT_MS)

  it('响应带退避时间时按它提示，到点后提交按钮恢复', async () => {
    const fetchImpl: typeof fetch = async () => json({ message: '请求过于频繁', retryAfterMs: 1200 }, 429)
    renderScreen(
      <LoginScreen portal="business" fetchImpl={fetchImpl} onStep={() => undefined} onSession={() => undefined} />,
    )
    fireEvent.change(screen.getByTestId('login-name'), { target: { value: TYPED } })
    fireEvent.change(screen.getByTestId('login-password'), { target: { value: TYPED } })
    fireEvent.click(screen.getByTestId('login-submit'))

    const notice = await screen.findByText(/操作过于频繁，请稍后再试/)
    expect(notice).toHaveTextContent(/还需等待 00:0[12]/)
    expect(notice).not.toHaveTextContent('退避上限')
    // 等待期比 waitFor 的默认 1 秒长，这里要按退避时长放宽。
    await waitFor(() => expect(screen.getByTestId('login-submit')).not.toBeDisabled(), { timeout: 10_000 })
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('步骤屏被退避', () => {
  it('二次鉴别：提示操作过于频繁和最长可能的等待时长，不说成动态口令不对', async () => {
    renderScreen(
      <SecondFactorScreen
        portal="business"
        step={step()}
        fetchImpl={async () => json({ message: '请求过于频繁' }, 429)}
        onStep={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))

    const error = await screen.findByTestId('login-mfa-error')
    expect(error).toHaveTextContent(THROTTLED)
    expect(error).toHaveTextContent('最长可能 15 分钟')
    expect(error).not.toHaveTextContent('动态口令不正确')
    expect(screen.getByTestId('login-mfa-submit')).toBeDisabled()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('强制改密：提示操作过于频繁和最长可能的等待时长，不说成新口令未过校验', async () => {
    renderScreen(
      <ForcedPasswordScreen
        portal="business"
        step={step({ step: 'changePassword' })}
        fetchImpl={async () => json({ message: '请求过于频繁' }, 429)}
        onStep={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-new-password'), { target: { value: TYPED } })
    fireEvent.click(screen.getByTestId('login-password-submit'))

    const error = await screen.findByTestId('login-password-error')
    expect(error).toHaveTextContent(THROTTLED)
    expect(error).toHaveTextContent('最长可能 15 分钟')
    expect(error).not.toHaveTextContent('新口令未通过校验')
    expect(screen.getByTestId('login-password-submit')).toBeDisabled()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('绑定动态口令：提示操作过于频繁和最长可能的等待时长，不说成动态口令不对', async () => {
    renderScreen(
      <BindScreen
        portal="business"
        step={step({ step: 'bindSecondFactor', otpauthUri: 'otpauth://totp/shown', secret: 'MANUALSECRET' })}
        fetchImpl={async () => json({ message: '请求过于频繁' }, 429)}
        onCodes={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-bind-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-bind-submit'))

    const error = await screen.findByTestId('login-bind-error')
    expect(error).toHaveTextContent(THROTTLED)
    expect(error).toHaveTextContent('最长可能 15 分钟')
    expect(error).not.toHaveTextContent('动态口令不正确')
    expect(screen.getByTestId('login-bind-submit')).toBeDisabled()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('账户屏被退避', () => {
  it('自愿改密：提示操作过于频繁和最长可能的等待时长，不说成当前口令不对，会话仍在', async () => {
    rememberAccessToken('access-account')
    renderScreen(
      <AccountPasswordScreen
        portal="business"
        fetchImpl={async () => json({ message: '请求过于频繁' }, 429)}
        onSignedOut={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('account-current-password'), { target: { value: TYPED } })
    fireEvent.change(screen.getByTestId('account-new-password'), { target: { value: `${TYPED}-new` } })
    fireEvent.click(screen.getByTestId('account-password-submit'))

    const error = await screen.findByTestId('account-password-error')
    expect(error).toHaveTextContent(THROTTLED)
    expect(error).toHaveTextContent('最长可能 15 分钟')
    expect(error).not.toHaveTextContent('当前口令不正确')
    expect(screen.getByTestId('account-password-submit')).toBeDisabled()
    expect(accessToken()).toBe('access-account')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('重新生成恢复码：提示操作过于频繁和最长可能的等待时长，不说成动态口令不对', async () => {
    rememberAccessToken('access-account')
    const shown: unknown[] = []
    renderScreen(
      <AccountRecoveryScreen
        portal="business"
        fetchImpl={async () => json({ message: '请求过于频繁' }, 429)}
        codes={null}
        onCodes={(codes) => shown.push(codes)}
      />,
    )
    fireEvent.change(screen.getByTestId('account-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('account-recovery-submit'))

    const error = await screen.findByTestId('account-recovery-error')
    expect(error).toHaveTextContent(THROTTLED)
    expect(error).toHaveTextContent('最长可能 15 分钟')
    expect(error).not.toHaveTextContent('动态口令不正确')
    expect(screen.getByTestId('account-recovery-submit')).toBeDisabled()
    expect(shown).toEqual([])
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('免问窗口被退避', () => {
  it('提示操作过于频繁和最长可能的等待时长，冷却期内不能再提交', async () => {
    rememberAccessToken('access-admin')
    let attempts = 0
    const fetchImpl: typeof fetch = async (input, init) => {
      const path = new URL(new Request(input, init).url).pathname
      if (path === '/api/admin/step-up') {
        attempts += 1
        return json({ message: '请求过于频繁' }, 429)
      }
      return json({
        loginName: 'from-session',
        displayName: '管理员',
        portal: 'admin',
        mfaBound: true,
        stepUpExpiresAt: null,
        permissions: ['admin:enter'],
      })
    }
    renderScreen(<AdminSessionBar fetchImpl={fetchImpl} />)
    fireEvent.click(await screen.findByTestId('step-up'))
    fireEvent.change(screen.getByTestId('step-up-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('step-up-submit'))

    const error = await screen.findByTestId('step-up-error')
    expect(error).toHaveTextContent(THROTTLED)
    expect(error).toHaveTextContent('最长可能 15 分钟')
    expect(screen.getByTestId('step-up-submit')).toBeDisabled()
    fireEvent.click(screen.getByTestId('step-up-submit'))
    expect(attempts).toBe(1)
  }, SLOW_QEMU_TIMEOUT_MS)
})
