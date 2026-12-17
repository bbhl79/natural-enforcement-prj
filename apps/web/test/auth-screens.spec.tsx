// 鉴别屏与账户改密（#168，规格 §3、§6、§22）。
// 业务路径写在前面；管理端把 /admin 加在同样的路径前，data-testid 相同。
// 步骤凭证由屏幕持有，不做成输入框。浏览器测试只用 data-testid 定位。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { accessToken, forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { DEMO_LIST_CONTEXT_PREFIX } from '../src/workbench/list-context.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const LOGIN_NAME = 'typed-on-the-login-screen'
const PASSWORD = 'typed-on-the-login-screen'
const NEW_PASSWORD = 'typed-as-the-new-password'

interface SeenCall {
  url: string
  body: unknown
  authorization: string | null
}

afterEach(() => {
  cleanup()
  forgetAccessToken()
  window.history.replaceState(null, '', '/')
  window.localStorage.clear()
  window.sessionStorage.clear()
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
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

describe('强制改密屏', () => {
  it('业务端 changePassword 进入 /login/password，提交成功后建立会话', async () => {
    const seen: SeenCall[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/login') {
        seen.push({ url: path, body: JSON.parse(await request.clone().text()) as unknown, authorization: null })
        return json({ stepToken: 'step-change', step: 'changePassword' })
      }
      if (path === '/auth/login/password') {
        seen.push({
          url: path,
          body: JSON.parse(await request.clone().text()) as unknown,
          authorization: request.headers.get('authorization'),
        })
        return json({ accessToken: 'access-after-change' })
      }
      if (path === '/auth/me') {
        return json({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] })
      }
      if (path === '/auth/scopes') return json({ scopes: [] })
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] })
    }

    renderAt('/login', fetchImpl)
    typeLogin()

    expect(await screen.findByTestId('login-password-form')).toBeInTheDocument()
    expect(screen.queryByTestId('login-step-blocked')).not.toBeInTheDocument()
    expect(screen.queryByTestId('login-step-token')).not.toBeInTheDocument()
    expect(window.location.pathname).toBe('/login/password')
    expect(accessToken()).toBeNull()

    fireEvent.change(screen.getByTestId('login-new-password'), { target: { value: NEW_PASSWORD } })
    fireEvent.click(screen.getByTestId('login-password-submit'))

    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(screen.getByTestId('business-shell')).toBeInTheDocument()
    expect(accessToken()).toBe('access-after-change')
    expect(window.localStorage.length).toBe(0)
    // 落到 /workbench 后允许存在非敏感的按用户列表上下文；不得留下令牌或步骤凭证。
    const sessionKeys = Array.from(
      { length: window.sessionStorage.length },
      (_, index) => window.sessionStorage.key(index) ?? '',
    )
    expect(sessionKeys.filter((key) => !key.startsWith(DEMO_LIST_CONTEXT_PREFIX))).toEqual([])
    for (const key of sessionKeys) {
      expect(window.sessionStorage.getItem(key)).not.toContain('access-after-change')
      expect(window.sessionStorage.getItem(key)).not.toContain('step-change')
    }
    expect(document.cookie).toBe('')
    expect(window.location.href).not.toContain('step-change')
    expect(window.location.href).not.toContain('access-after-change')
    expect(seen).toEqual([
      {
        url: '/auth/login',
        body: { loginName: LOGIN_NAME, password: PASSWORD, portal: 'business' },
        authorization: null,
      },
      {
        url: '/auth/login/password',
        body: { stepToken: 'step-change', password: NEW_PASSWORD },
        authorization: null,
      },
    ])
  }, SLOW_QEMU_TIMEOUT_MS)

  it('业务端先强制改密再校验动态口令，两次提交后进入会话', async () => {
    const seen: SeenCall[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/login') {
        seen.push({ url: path, body: JSON.parse(await request.clone().text()) as unknown, authorization: null })
        return json({ stepToken: 'step-change', step: 'changePassword' })
      }
      if (path === '/auth/login/password') {
        seen.push({
          url: path,
          body: JSON.parse(await request.clone().text()) as unknown,
          authorization: request.headers.get('authorization'),
        })
        return json({ stepToken: 'step-factor', step: 'secondFactor' })
      }
      if (path === '/auth/login/second-factor') {
        seen.push({
          url: path,
          body: JSON.parse(await request.clone().text()) as unknown,
          authorization: request.headers.get('authorization'),
        })
        return json({ accessToken: 'access-after-both' })
      }
      if (path === '/auth/me') {
        return json({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] })
      }
      if (path === '/auth/scopes') return json({ scopes: [] })
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] })
    }

    renderAt('/login', fetchImpl)
    typeLogin()

    expect(await screen.findByTestId('login-password-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login/password')
    expect(accessToken()).toBeNull()
    fireEvent.change(screen.getByTestId('login-new-password'), { target: { value: NEW_PASSWORD } })
    fireEvent.click(screen.getByTestId('login-password-submit'))

    expect(await screen.findByTestId('login-mfa-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login/mfa')
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))

    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(screen.getByTestId('business-shell')).toBeInTheDocument()
    expect(accessToken()).toBe('access-after-both')
    expect(seen.map((call) => call.url)).toEqual([
      '/auth/login',
      '/auth/login/password',
      '/auth/login/second-factor',
    ])
    expect(seen[1]).toEqual({
      url: '/auth/login/password',
      body: { stepToken: 'step-change', password: NEW_PASSWORD },
      authorization: null,
    })
    expect(seen[2]).toEqual({
      url: '/auth/login/second-factor',
      body: { stepToken: 'step-factor', totp: '123456' },
      authorization: null,
    })
  }, SLOW_QEMU_TIMEOUT_MS)


  it('管理端走同样的强制改密和动态口令，路径带 /admin，标识相同', async () => {
    const seen: SeenCall[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/login') {
        seen.push({ url: path, body: JSON.parse(await request.clone().text()) as unknown, authorization: null })
        return json({ stepToken: 'step-change-admin', step: 'changePassword' })
      }
      if (path === '/auth/login/password') {
        seen.push({
          url: path,
          body: JSON.parse(await request.clone().text()) as unknown,
          authorization: request.headers.get('authorization'),
        })
        return json({ stepToken: 'step-factor-admin', step: 'secondFactor' })
      }
      if (path === '/auth/login/second-factor') {
        seen.push({
          url: path,
          body: JSON.parse(await request.clone().text()) as unknown,
          authorization: request.headers.get('authorization'),
        })
        return json({ accessToken: 'access-admin' })
      }
      if (path === '/auth/me') {
        return json({ loginName: 'from-session', displayName: '系统管理员', portal: 'admin', mfaBound: true, stepUpExpiresAt: null, permissions: ['admin:enter', 'org:manage', 'user:manage'] })
      }
      if (path === '/auth/scopes') {
        return json({
          scopes: [
            {
              scopeKind: 'orgAffiliation',
              scopeId: 'aff-admin',
              dataScope: 'all',
              roles: [{ id: 'role-sys', code: 'sysadmin', permissions: ['admin:enter'], clearance: 'routine', categories: [] }],
              orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
            },
          ],
        })
      }
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] })
    }

    renderAt('/admin/login', fetchImpl)
    typeLogin()

    expect(await screen.findByTestId('login-password-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/login/password')
    fireEvent.change(screen.getByTestId('login-new-password'), { target: { value: NEW_PASSWORD } })
    fireEvent.click(screen.getByTestId('login-password-submit'))

    expect(await screen.findByTestId('login-mfa-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/login/mfa')
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '654321' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))

    await waitFor(() => expect(window.location.pathname).toBe('/admin/orgs'))
    expect(accessToken()).toBe('access-admin')
    expect(screen.queryByTestId('login-form')).not.toBeInTheDocument()
    expect(seen[0]).toEqual({
      url: '/auth/login',
      body: { loginName: LOGIN_NAME, password: PASSWORD, portal: 'admin' },
      authorization: null,
    })
    expect(seen[1]).toEqual({
      url: '/auth/login/password',
      body: { stepToken: 'step-change-admin', password: NEW_PASSWORD },
      authorization: null,
    })
    expect(seen[2]).toEqual({
      url: '/auth/login/second-factor',
      body: { stepToken: 'step-factor-admin', totp: '654321' },
      authorization: null,
    })
  }, SLOW_QEMU_TIMEOUT_MS)

  it.each([
    ['secadmin', '/admin/users', 'user-list', ['admin:enter', 'user:read', 'org:read']],
    ['auditadmin', '/admin/audit', 'audit-board', ['admin:enter', 'audit:read', 'audit:export']],
  ] as const)('管理端 %s 登录后落到 %s', async (code, landing, screenId, permissions) => {
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/login') return json({ accessToken: `access-${code}` })
      if (path === '/auth/scopes') {
        return json({
          scopes: [
            {
              scopeKind: 'orgAffiliation',
              scopeId: `aff-${code}`,
              dataScope: 'all',
              roles: [{ id: `role-${code}`, code, permissions: [...permissions], clearance: 'routine', categories: [] }],
              orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
            },
          ],
        })
      }
      if (path === '/auth/me') {
        return json({
          loginName: 'from-session',
          displayName: code,
          portal: 'admin',
          mfaBound: true,
          stepUpExpiresAt: null,
          permissions,
        })
      }
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({})
    }
    renderAt('/admin/login', fetchImpl)
    typeLogin()
    await waitFor(() => expect(window.location.pathname).toBe(landing))
    expect(screen.getByTestId(screenId)).toBeInTheDocument()
    expect(screen.queryByTestId('admin-menu-unavailable')).not.toBeInTheDocument()
    expect(screen.getByTestId('change-password')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('管理端角色不是三员时留在 /admin/login', async () => {
    let scopesSeen = 0
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/login') return json({ accessToken: 'access-other' })
      if (path === '/auth/scopes') {
        scopesSeen += 1
        return json({
          scopes: [
            {
              scopeKind: 'orgAffiliation',
              scopeId: 'aff-other',
              dataScope: 'all',
              roles: [{ id: 'role-other', code: 'custom-admin', permissions: ['admin:enter'], clearance: 'routine', categories: [] }],
              orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
            },
          ],
        })
      }
      if (path === '/auth/me') return json({ loginName: 'from-session', displayName: '其他', portal: 'admin', mfaBound: false, stepUpExpiresAt: null, permissions: ['admin:enter'] })
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({})
    }
    renderAt('/admin/login', fetchImpl)
    typeLogin()
    await waitFor(() => expect(scopesSeen).toBeGreaterThan(0))
    await waitFor(() => expect(window.location.pathname).toBe('/admin/login'))
    expect(screen.getByTestId('login-form')).toBeInTheDocument()
    expect(accessToken()).toBeNull()
    expect(screen.queryByTestId('admin-session-bar')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('业务端 secondFactor 直接进入 /login/mfa，一次只提交动态口令或一枚恢复码', async () => {
    const seen: unknown[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/login') return json({ stepToken: 'step-only-factor', step: 'secondFactor' })
      if (path === '/auth/login/second-factor') {
        seen.push(JSON.parse(await request.clone().text()) as unknown)
        return json({ accessToken: 'access-after-totp' })
      }
      if (path === '/auth/me') return json({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] })
      if (path === '/auth/scopes') return json({ scopes: [] })
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] })
    }
    renderAt('/login', fetchImpl)
    typeLogin()
    expect(await screen.findByTestId('login-mfa-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login/mfa')
    fireEvent.change(screen.getByTestId('login-recovery-code'), { target: { value: 'recovery-one' } })
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))
    expect(screen.getByTestId('login-mfa-form')).toBeInTheDocument()
    expect(seen).toEqual([])
    fireEvent.change(screen.getByTestId('login-totp'), { target: { value: '' } })
    fireEvent.click(screen.getByTestId('login-mfa-submit'))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(seen).toEqual([{ stepToken: 'step-only-factor', recoveryCode: 'recovery-one' }])
  }, SLOW_QEMU_TIMEOUT_MS)

})

describe('没有步骤凭证', () => {
  it('打开业务端强制改密或双因素屏时回到 /login', async () => {
    renderAt('/login/password', fetch)
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(screen.queryByTestId('login-password-form')).not.toBeInTheDocument()

    window.history.pushState(null, '', '/login/mfa')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(screen.queryByTestId('login-mfa-form')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('打开管理端强制改密或双因素屏时回到 /admin/login', async () => {
    renderAt('/admin/login/password', fetch)
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/login')
    expect(screen.queryByTestId('login-password-form')).not.toBeInTheDocument()

    window.history.pushState(null, '', '/admin/login/mfa')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/login')
    expect(screen.queryByTestId('login-mfa-form')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('自愿改密', () => {
  it('业务端提交成功后，改密前的访问令牌被拒绝，并回到 /login', async () => {
    rememberAccessToken('access-before-change')
    const seen: SeenCall[] = []
    const authorizations: Array<string | null> = []
    let changed = false
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/password') {
        seen.push({
          url: path,
          body: JSON.parse(await request.clone().text()) as unknown,
          authorization: request.headers.get('authorization'),
        })
        return json({})
      }
      if (changed && (path === '/auth/me' || path === '/auth/scopes')) {
        authorizations.push(request.headers.get('authorization'))
      }
      if (path === '/auth/me') {
        if (request.headers.get('authorization') === 'Bearer access-before-change') {
          return json({ message: 'unauthorized' }, 401)
        }
        return json({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] })
      }
      if (path === '/auth/scopes') return json({ scopes: [] })
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] })
    }

    renderAt('/', fetchImpl)
    fireEvent.click(await screen.findByTestId('change-password'))
    expect(await screen.findByTestId('account-password-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/account/password')
    fireEvent.change(screen.getByTestId('account-current-password'), { target: { value: PASSWORD } })
    fireEvent.change(screen.getByTestId('account-new-password'), { target: { value: NEW_PASSWORD } })
    fireEvent.click(screen.getByTestId('account-password-submit'))
    changed = true

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(screen.getByTestId('login-form')).toBeInTheDocument()
    expect(accessToken()).toBeNull()
    expect(seen).toEqual([
      {
        url: '/auth/password',
        body: { currentPassword: PASSWORD, password: NEW_PASSWORD },
        authorization: 'Bearer access-before-change',
      },
    ])
    const again = authorizations.length
    window.history.pushState(null, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(screen.queryByTestId('business-shell')).not.toBeInTheDocument()
    expect(accessToken()).toBeNull()
    expect(authorizations.slice(again)).not.toContain('Bearer access-before-change')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('管理端提交成功后，改密前的访问令牌被拒绝，并回到 /admin/login', async () => {
    rememberAccessToken('access-before-admin-change')
    const seen: SeenCall[] = []
    const authorizations: Array<string | null> = []
    let changed = false
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/password') {
        seen.push({
          url: path,
          body: JSON.parse(await request.clone().text()) as unknown,
          authorization: request.headers.get('authorization'),
        })
        return json({})
      }
      if (changed && (path === '/auth/me' || path === '/auth/scopes')) {
        authorizations.push(request.headers.get('authorization'))
      }
      if (path === '/auth/me') {
        if (changed && request.headers.get('authorization') === 'Bearer access-before-admin-change') {
          return json({ message: 'unauthorized' }, 401)
        }
        return json({ loginName: 'from-session', displayName: '系统管理员', portal: 'admin', mfaBound: true, stepUpExpiresAt: null, permissions: ['admin:enter', 'org:manage', 'user:manage'] })
      }
      if (path === '/auth/scopes') {
        return json({
          scopes: [
            {
              scopeKind: 'orgAffiliation',
              scopeId: 'aff-admin',
              dataScope: 'all',
              roles: [{ id: 'role-sys', code: 'sysadmin', permissions: ['admin:enter'], clearance: 'routine', categories: [] }],
              orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
            },
          ],
        })
      }
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] })
    }

    renderAt('/admin', fetchImpl)
    expect(await screen.findByTestId('org-tree')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/orgs')
    fireEvent.click(screen.getByTestId('change-password'))
    expect(await screen.findByTestId('account-password-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/account/password')
    fireEvent.change(screen.getByTestId('account-current-password'), { target: { value: PASSWORD } })
    fireEvent.change(screen.getByTestId('account-new-password'), { target: { value: NEW_PASSWORD } })
    fireEvent.click(screen.getByTestId('account-password-submit'))
    changed = true

    await waitFor(() => expect(window.location.pathname).toBe('/admin/login'))
    expect(screen.getByTestId('login-form')).toBeInTheDocument()
    expect(accessToken()).toBeNull()
    expect(seen).toEqual([
      {
        url: '/auth/password',
        body: { currentPassword: PASSWORD, password: NEW_PASSWORD },
        authorization: 'Bearer access-before-admin-change',
      },
    ])
    const again = authorizations.length
    window.history.pushState(null, '', '/admin/orgs')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await waitFor(() => expect(window.location.pathname).toBe('/admin/login'))
    expect(screen.queryByTestId('admin-menu-unavailable')).not.toBeInTheDocument()
    expect(accessToken()).toBeNull()
    expect(authorizations.slice(again)).not.toContain('Bearer access-before-admin-change')
  }, SLOW_QEMU_TIMEOUT_MS)

})

describe('绑定与一次性恢复码', () => {
  const CODES = ['code-01', 'code-02', 'code-03', 'code-04', 'code-05', 'code-06', 'code-07', 'code-08', 'code-09', 'code-10']

  function bindFetch(portal: 'business' | 'admin'): typeof fetch {
    return async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/login') {
        return json({
          stepToken: 'step-bind',
          step: 'bindSecondFactor',
          otpauthUri: 'otpauth://totp/shown',
          secret: 'MANUALSECRET',
        })
      }
      if (path === '/auth/login/second-factor') {
        return json({ accessToken: 'access-after-bind', recoveryCodes: CODES })
      }
      if (path === '/auth/me') {
        return json({
          loginName: 'from-session',
          displayName: portal === 'admin' ? '系统管理员' : '一线',
          portal,
          mfaBound: true,
          stepUpExpiresAt: null,
          permissions: portal === 'admin' ? ['admin:enter', 'org:manage', 'user:manage'] : ['business:enter'],
        })
      }
      if (path === '/auth/scopes') {
        if (portal === 'business') return json({ scopes: [] })
        return json({
          scopes: [
            {
              scopeKind: 'orgAffiliation',
              scopeId: 'aff-admin',
              dataScope: 'all',
              roles: [{ id: 'role-sys', code: 'sysadmin', permissions: ['admin:enter'], clearance: 'routine', categories: [] }],
              orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
            },
          ],
        })
      }
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] })
    }
  }

  async function finishBind(start: string): Promise<void> {
    renderAt(start, bindFetch(start.startsWith('/admin') ? 'admin' : 'business'))
    typeLogin()
    expect(await screen.findByTestId('login-bind-panel')).toBeInTheDocument()
    expect(screen.getByTestId('login-otpauth-uri').textContent).toBe('otpauth://totp/shown')
    expect(screen.getByTestId('login-totp-secret').textContent).toBe('MANUALSECRET')
    expect(screen.queryByTestId('login-step-token')).not.toBeInTheDocument()
    fireEvent.change(screen.getByTestId('login-bind-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('login-bind-submit'))
    expect(await screen.findByTestId('login-recovery-codes')).toBeInTheDocument()
    expect(screen.getAllByTestId('recovery-code-value')).toHaveLength(10)
    expect(accessToken()).toBe('access-after-bind')
  }

  it('业务端 bindSecondFactor 进入绑定屏，完成后只展示一次恢复码', async () => {
    await finishBind('/login')
    expect(window.location.pathname).toBe('/login/recovery-codes')
    expect(window.location.href).not.toContain('code-01')
    expect(window.location.href).not.toContain('MANUALSECRET')
    fireEvent.click(screen.getByTestId('recovery-codes-continue'))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(screen.queryByTestId('recovery-code-value')).not.toBeInTheDocument()
    window.history.pushState(null, '', '/login/recovery-codes')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(screen.queryByTestId('recovery-code-value')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('管理端绑定走同样的屏，离开后去该角色的首个菜单', async () => {
    await finishBind('/admin/login')
    expect(window.location.pathname).toBe('/admin/login/recovery-codes')
    fireEvent.click(screen.getByTestId('recovery-codes-continue'))
    await waitFor(() => expect(window.location.pathname).toBe('/admin/orgs'))
    expect(screen.getByTestId('org-tree')).toBeInTheDocument()
    expect(screen.queryByTestId('recovery-code-value')).not.toBeInTheDocument()
    window.history.pushState(null, '', '/admin/login/recovery-codes')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await waitFor(() => expect(window.location.pathname).toBe('/admin/orgs'))
    expect(screen.queryByTestId('recovery-code-value')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('没有绑定步骤时打开绑定路径，回到该端登录屏', async () => {
    renderAt('/login/bind', fetch)
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    window.history.pushState(null, '', '/admin/login/bind')
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/login')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('重新生成恢复码', () => {
  const NEXT = ['next-01', 'next-02', 'next-03', 'next-04', 'next-05', 'next-06', 'next-07', 'next-08', 'next-09', 'next-10']

  function sessionFetch(portal: 'business' | 'admin', seen: unknown[]): typeof fetch {
    return async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/recovery-codes/regenerate') {
        seen.push({
          body: JSON.parse(await request.clone().text()) as unknown,
          authorization: request.headers.get('authorization'),
        })
        return json({ recoveryCodes: NEXT })
      }
      if (path === '/auth/me') {
        return json({
          loginName: 'from-session',
          displayName: portal === 'admin' ? '系统管理员' : '一线',
          portal,
          mfaBound: true,
          stepUpExpiresAt: null,
          permissions: portal === 'admin' ? ['admin:enter', 'org:manage', 'user:manage'] : ['business:enter'],
        })
      }
      if (path === '/auth/scopes') {
        if (portal === 'business') return json({ scopes: [] })
        return json({
          scopes: [
            {
              scopeKind: 'orgAffiliation',
              scopeId: 'aff-admin',
              dataScope: 'all',
              roles: [{ id: 'role-sys', code: 'sysadmin', permissions: ['admin:enter'], clearance: 'routine', categories: [] }],
              orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
            },
          ],
        })
      }
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] })
    }
  }

  it('已绑定的业务壳进入重新生成，新的十枚只展示这一次', async () => {
    rememberAccessToken('access-bound')
    const seen: unknown[] = []
    renderAt('/', sessionFetch('business', seen))
    fireEvent.click(await screen.findByTestId('recovery-codes'))
    expect(await screen.findByTestId('account-recovery-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/account/recovery-codes')
    fireEvent.change(screen.getByTestId('account-totp'), { target: { value: '123456' } })
    fireEvent.click(screen.getByTestId('account-recovery-submit'))
    expect(await screen.findAllByTestId('recovery-code-value')).toHaveLength(10)
    expect(seen).toEqual([{ body: { totp: '123456' }, authorization: 'Bearer access-bound' }])
    window.history.pushState(null, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate'))
    await waitFor(() => expect(screen.queryByTestId('recovery-code-value')).not.toBeInTheDocument())
    fireEvent.click(screen.getByTestId('recovery-codes'))
    expect(await screen.findByTestId('account-recovery-form')).toBeInTheDocument()
    expect(screen.queryByTestId('recovery-code-value')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('管理会话条进入同一张重新生成表单', async () => {
    rememberAccessToken('access-bound-admin')
    const seen: unknown[] = []
    renderAt('/admin/orgs', sessionFetch('admin', seen))
    fireEvent.click(await screen.findByTestId('recovery-codes'))
    expect(await screen.findByTestId('account-recovery-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/account/recovery-codes')
    fireEvent.change(screen.getByTestId('account-totp'), { target: { value: '654321' } })
    fireEvent.click(screen.getByTestId('account-recovery-submit'))
    expect(await screen.findAllByTestId('recovery-code-value')).toHaveLength(10)
    expect(seen).toEqual([{ body: { totp: '654321' }, authorization: 'Bearer access-bound-admin' }])
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('尚未实现的步骤与已有会话', () => {
  it('已持有管理会话时再打开 /admin/login，安全管理员去 /admin/users', async () => {
    rememberAccessToken('access-sec-existing')
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/auth/scopes') {
        return json({
          scopes: [
            {
              scopeKind: 'orgAffiliation',
              scopeId: 'aff-sec',
              dataScope: 'all',
              roles: [{ id: 'role-sec', code: 'secadmin', permissions: ['admin:enter', 'user:read'], clearance: 'routine', categories: [] }],
              orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
            },
          ],
        })
      }
      if (path === '/auth/me') return json({ loginName: 'from-session', displayName: '安全管理员', portal: 'admin', mfaBound: true, stepUpExpiresAt: null, permissions: ['admin:enter', 'user:read'] })
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({})
    }
    renderAt('/admin/login', fetchImpl)
    await waitFor(() => expect(window.location.pathname).toBe('/admin/users'))
    expect(screen.getByTestId('user-list')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-menu-unavailable')).not.toBeInTheDocument()
    expect(screen.getByTestId('change-password')).toBeInTheDocument()
    expect(accessToken()).toBe('access-sec-existing')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('持有业务会话打开 /admin 时看到管理端登录屏，不放行管理端', async () => {
    rememberAccessToken('access-business')
    const seen: string[] = []
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      seen.push(path)
      if (path === '/auth/scopes') {
        return json({
          scopes: [
            {
              scopeKind: 'orgAffiliation',
              scopeId: 'aff-business',
              dataScope: 'all',
              roles: [{ id: 'role-business', code: 'field', permissions: ['business:enter'], clearance: 'routine', categories: [] }],
              orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
            },
          ],
        })
      }
      if (path === '/auth/me') {
        return json({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] })
      }
      if (path === '/health') return json({ status: 'ok', uptime: 1 })
      return json({})
    }
    renderAt('/admin', fetchImpl)

    // 端由路径决定：业务会话对不上管理端，打开 /admin 落到管理端登录屏。
    await waitFor(() => expect(window.location.pathname).toBe('/admin/login'))
    expect(screen.getByTestId('login-form')).toBeInTheDocument()
    expect(screen.queryByTestId('admin-shell')).not.toBeInTheDocument()
    expect(screen.queryByTestId('admin-session-bar')).not.toBeInTheDocument()
    expect(screen.queryByTestId('org-tree')).not.toBeInTheDocument()
    // 管理端登录屏不建立业务会话：没有提交过登录，也没有留下业务会话。
    expect(seen).not.toContain('/auth/login')
    expect(accessToken()).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)
})
