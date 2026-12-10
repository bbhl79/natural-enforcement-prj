// 提交中禁用（#152）：五张鉴别屏与账户屏在响应回来之前不能再提交，响应回来后恢复。
// 连点两次只发一次请求：一次输错不能被记成两次鉴别失败。
import { afterEach, describe, expect, it } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { AccountPasswordScreen } from '../src/session/AccountPasswordScreen.js'
import { AccountRecoveryScreen } from '../src/session/AccountRecoveryScreen.js'
import { AdminSessionBar } from '../src/session/AdminSessionBar.js'
import { BindScreen } from '../src/session/BindScreen.js'
import { ForcedPasswordScreen } from '../src/session/ForcedPasswordScreen.js'
import { SecondFactorScreen } from '../src/session/SecondFactorScreen.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import type { StepCredential } from '../src/session/step.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const TYPED = 'typed-by-the-operator'

afterEach(() => {
  cleanup()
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

interface Pending {
  fetchImpl: typeof fetch
  calls: () => number
  release: () => void
}

/** 被计数的那个接口先挂住，直到 release()；其余请求立即回 503。 */
function pending(counted: (path: string) => boolean): Pending {
  let release: () => void = () => undefined
  const opened = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(new Request(input, init).url).pathname
    if (counted(path)) {
      calls += 1
      await opened
    }
    return json({ message: '服务暂时不可用' }, 503)
  }
  return { fetchImpl, calls: () => calls, release }
}

async function expectSingleSubmit(testId: string, request: Pending): Promise<void> {
  const button = screen.getByTestId(testId)
  fireEvent.click(button)
  fireEvent.click(button)
  await waitFor(() => expect(screen.getByTestId(testId)).toBeDisabled())
  expect(request.calls()).toBe(1)
  request.release()
  await waitFor(() => expect(screen.getByTestId(testId)).not.toBeDisabled())
  expect(request.calls()).toBe(1)
}

describe('提交中禁用', () => {
  it('二次验证屏：响应回来前不能再次提交，响应后恢复', async () => {
    const request = pending((path) => path === '/auth/login/second-factor')
    renderScreen(
      <SecondFactorScreen
        portal="business"
        step={step()}
        fetchImpl={request.fetchImpl}
        onStep={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '123456' } })
    await expectSingleSubmit('login-mfa-submit', request)
    expect(await screen.findByTestId('login-mfa-error')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('强制改密屏：响应回来前不能再次提交，响应后恢复', async () => {
    const request = pending((path) => path === '/auth/login/password')
    renderScreen(
      <ForcedPasswordScreen
        portal="business"
        step={step({ step: 'changePassword' })}
        fetchImpl={request.fetchImpl}
        onStep={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-new-password'), { target: { value: TYPED } })
    await expectSingleSubmit('login-password-submit', request)
    expect(await screen.findByTestId('login-password-error')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('绑定屏：响应回来前不能再次提交，响应后恢复', async () => {
    const request = pending((path) => path === '/auth/login/second-factor')
    renderScreen(
      <BindScreen
        portal="business"
        step={step({ step: 'bindSecondFactor', otpauthUri: 'otpauth://totp/shown', secret: 'MANUALSECRET' })}
        fetchImpl={request.fetchImpl}
        onCodes={() => undefined}
        onSession={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('login-bind-totp'), { target: { value: '123456' } })
    await expectSingleSubmit('login-bind-submit', request)
    expect(await screen.findByTestId('login-bind-error')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('自愿改密屏：响应回来前不能再次提交，响应后恢复', async () => {
    rememberAccessToken('access-account')
    const request = pending((path) => path === '/auth/password')
    renderScreen(
      <AccountPasswordScreen
        portal="business"
        fetchImpl={request.fetchImpl}
        onSignedOut={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('account-current-password'), { target: { value: TYPED } })
    fireEvent.change(screen.getByTestId('account-new-password'), { target: { value: `${TYPED}-new` } })
    await expectSingleSubmit('account-password-submit', request)
    expect(await screen.findByTestId('account-password-error')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('重新生成恢复码屏：响应回来前不能再次提交，响应后恢复', async () => {
    rememberAccessToken('access-account')
    const request = pending((path) => path === '/auth/recovery-codes/regenerate')
    renderScreen(
      <AccountRecoveryScreen
        portal="business"
        fetchImpl={request.fetchImpl}
        codes={null}
        onCodes={() => undefined}
      />,
    )
    fireEvent.change(screen.getByTestId('account-totp'), { target: { value: '123456' } })
    await expectSingleSubmit('account-recovery-submit', request)
    expect(await screen.findByTestId('account-recovery-error')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('免问窗口：响应回来前不能再次提交，响应后恢复', async () => {
    rememberAccessToken('access-admin')
    const request = pending((path) => path === '/api/admin/step-up')
    renderScreen(<AdminSessionBar fetchImpl={request.fetchImpl} />)
    fireEvent.click(await screen.findByTestId('step-up'))
    fireEvent.change(screen.getByTestId('step-up-totp'), { target: { value: '123456' } })
    await expectSingleSubmit('step-up-submit', request)
    expect(await screen.findByTestId('step-up-error')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
