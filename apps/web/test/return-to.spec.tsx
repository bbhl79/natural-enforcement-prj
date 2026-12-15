// 业务深链登录回跳（#198）：记录/校验/消费 sessionStorage 记录，
// 覆盖口令直登、强制改密、双因素、绑定与恢复码继续、以及会话中途失效。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { SESSION_EXPIRED_NOTICE, backToLogin } from '../src/session/login-notice.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import {
  BUSINESS_RETURN_TO_KEY,
  consumeBusinessReturnTo,
  rememberBusinessReturnTo,
  validBusinessReturnTo,
} from '../src/session/return-to.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const LOGIN_NAME = 'typed-on-the-login-screen'
const PASSWORD = 'typed-on-the-login-screen'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  vi.restoreAllMocks()
  window.sessionStorage.clear()
  window.localStorage.clear()
  window.history.replaceState(null, '', '/')
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface FlowResponses {
  login?: unknown
  password?: unknown
  factor?: unknown
}

function flowFetch(flow: FlowResponses = {}): typeof fetch {
  return async (input) => {
    const path = new URL(new Request(input).url).pathname
    if (path === '/auth/refresh') return json({ message: 'no refresh cookie' }, 401)
    if (path === '/auth/login') return json(flow.login ?? { accessToken: 'access-login' })
    if (path === '/auth/login/password') return json(flow.password ?? { accessToken: 'access-password' })
    if (path === '/auth/login/second-factor') return json(flow.factor ?? { accessToken: 'access-factor' })
    if (path === '/auth/me') {
      return json({
        loginName: 'from-session',
        displayName: '一线',
        portal: 'business',
        mfaBound: false,
        stepUpExpiresAt: null,
        permissions: ['business:enter'],
      })
    }
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
}

function renderAt(path: string, fetchImpl: typeof fetch): void {
  window.history.replaceState(null, '', path)
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

function typeLogin(): void {
  fireEvent.change(screen.getByTestId('login-name'), { target: { value: LOGIN_NAME } })
  fireEvent.change(screen.getByTestId('login-password'), { target: { value: PASSWORD } })
  fireEvent.click(screen.getByTestId('login-submit'))
}

describe('业务回跳记录', () => {
  it('只接受同源 /workbench 或 /workbench/ 开头的 pathname + query', () => {
    expect(validBusinessReturnTo('/workbench')).toBe('/workbench')
    expect(validBusinessReturnTo('/workbench?view=all')).toBe('/workbench?view=all')
    expect(validBusinessReturnTo('/workbench/clues/c1?tab=all')).toBe('/workbench/clues/c1?tab=all')
    expect(validBusinessReturnTo('/workbench/workspaces/w1/bots/b1')).toBe(
      '/workbench/workspaces/w1/bots/b1',
    )
    expect(validBusinessReturnTo(null)).toBeNull()
    expect(validBusinessReturnTo('')).toBeNull()
    expect(validBusinessReturnTo('//evil.example/workbench')).toBeNull()
    expect(validBusinessReturnTo('///workbench')).toBeNull()
    expect(validBusinessReturnTo('https://evil.example/workbench')).toBeNull()
    expect(validBusinessReturnTo('http://localhost/workbench')).toBeNull()
    expect(validBusinessReturnTo('/workbench-other')).toBeNull()
    expect(validBusinessReturnTo('/workbench/../admin')).toBeNull()
    expect(validBusinessReturnTo('/admin')).toBeNull()
    expect(validBusinessReturnTo('/points')).toBeNull()
    expect(validBusinessReturnTo('/\\evil.example/workbench')).toBeNull()
  })

  it('消费时清除记录；非法内容同样清除并视为无记录', () => {
    window.sessionStorage.setItem(BUSINESS_RETURN_TO_KEY, '/workbench/clues/c1?x=1')
    expect(consumeBusinessReturnTo()).toBe('/workbench/clues/c1?x=1')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()

    window.sessionStorage.setItem(BUSINESS_RETURN_TO_KEY, '//evil.example/workbench')
    expect(consumeBusinessReturnTo()).toBeNull()
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
  })

  it('只在 /workbench* 上记录 pathname + search', () => {
    window.history.replaceState(null, '', '/points?x=1')
    rememberBusinessReturnTo()
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()

    window.history.replaceState(null, '', '/workbench/clues/c1?x=1')
    rememberBusinessReturnTo()
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe('/workbench/clues/c1?x=1')
  })
})

describe('深链登录回跳', () => {
  it('未登录访问业务深链先记回跳，直接登录后 replaceState 直达原地址并清除记录', async () => {
    const replaceSpy = vi.spyOn(window.history, 'replaceState')
    const pushSpy = vi.spyOn(window.history, 'pushState')
    renderAt('/workbench/clues/clue-9?tab=overview', flowFetch({ login: { accessToken: 'access-deep' } }))

    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe(
      '/workbench/clues/clue-9?tab=overview',
    )

    typeLogin()
    await waitFor(() => expect(window.location.pathname).toBe('/workbench/clues/clue-9'))
    expect(window.location.search).toBe('?tab=overview')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
    expect(screen.getByTestId('workbench-clue-detail')).toBeInTheDocument()
    expect(replaceSpy.mock.calls.some((call) => call[2] === '/workbench/clues/clue-9?tab=overview')).toBe(
      true,
    )
    expect(replaceSpy.mock.calls.map((call) => call[2])).not.toContain('/')
    expect(pushSpy.mock.calls.map((call) => call[2])).not.toContain('/')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('强制改密 + 双因素全流程结束后回到业务深链', async () => {
    const replaceSpy = vi.spyOn(window.history, 'replaceState')
    renderAt(
      '/workbench/workspaces/ws-1/bots/bot-2?run=9',
      flowFetch({
        login: { stepToken: 'step-change', step: 'changePassword' },
        password: { stepToken: 'step-factor', step: 'secondFactor' },
        factor: { accessToken: 'access-both' },
      }),
    )

    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    typeLogin()
    expect(await screen.findByTestId('login-password-form')).toBeInTheDocument()
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe(
      '/workbench/workspaces/ws-1/bots/bot-2?run=9',
    )
    fireEvent.change(screen.getByTestId('login-new-password'), { target: { value: 'new-password' } })
    fireEvent.click(screen.getByTestId('login-password-submit'))

    expect(await screen.findByTestId('login-mfa-form')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))

    await waitFor(() => expect(window.location.pathname).toBe('/workbench/workspaces/ws-1/bots/bot-2'))
    expect(window.location.search).toBe('?run=9')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
    // 办案工作页已由 #203 接管：非演示 fetch 下按无权/不存在渲染工作区页，深链原地址保留。
    expect(screen.getByTestId('workbench-workspace')).toBeInTheDocument()
    expect(
      replaceSpy.mock.calls.some((call) => call[2] === '/workbench/workspaces/ws-1/bots/bot-2?run=9'),
    ).toBe(true)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('绑定双因素并点恢复码页继续后回到业务深链', async () => {
    const replaceSpy = vi.spyOn(window.history, 'replaceState')
    renderAt(
      '/workbench?view=all',
      flowFetch({
        login: {
          stepToken: 'step-bind',
          step: 'bindSecondFactor',
          otpauthUri: 'otpauth://totp/shown',
          secret: 'MANUALSECRET',
        },
        factor: {
          accessToken: 'access-bind',
          recoveryCodes: Array.from({ length: 10 }, (_, index) => `code-${String(index + 1).padStart(2, '0')}`),
        },
      }),
    )

    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    typeLogin()
    expect(await screen.findByTestId('login-bind-panel')).toBeInTheDocument()
    fireEvent.change(screen.getByTestId('login-bind-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-bind-submit'))
    expect(await screen.findByTestId('login-recovery-codes')).toBeInTheDocument()
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe('/workbench?view=all')

    fireEvent.click(screen.getByTestId('recovery-codes-continue'))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(window.location.search).toBe('?view=all')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
    expect(screen.getByTestId('workbench-list')).toBeInTheDocument()
    expect(replaceSpy.mock.calls.some((call) => call[2] === '/workbench?view=all')).toBe(true)
  }, SLOW_QEMU_TIMEOUT_MS)

  it.each([
    '//evil.example/workbench',
    'https://evil.example/workbench',
    '/workbench-other',
    '/workbench/../admin',
    '/points',
  ])('记录非法（%s）时登录后落 /workbench 并清除记录', async (bad) => {
    const origin = window.location.origin
    window.sessionStorage.setItem(BUSINESS_RETURN_TO_KEY, bad)
    renderAt('/login', flowFetch({ login: { accessToken: 'access-invalid' } }))
    typeLogin()
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(window.location.search).toBe('')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
    expect(window.location.origin).toBe(origin)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('业务深链会话中途失效被送回登录页时记录回跳，重新登录后恢复', async () => {
    rememberAccessToken('expired-access')
    renderAt('/workbench/clues/c5?x=1', flowFetch({ login: { accessToken: 'access-back' } }))
    expect(await screen.findByTestId('workbench-clue-detail')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/workbench/clues/c5')

    act(() => {
      backToLogin('business', SESSION_EXPIRED_NOTICE)
    })
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe('/workbench/clues/c5?x=1')

    typeLogin()
    await waitFor(() => expect(window.location.pathname).toBe('/workbench/clues/c5'))
    expect(window.location.search).toBe('?x=1')
    expect(screen.getByTestId('workbench-clue-detail')).toBeInTheDocument()
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})
