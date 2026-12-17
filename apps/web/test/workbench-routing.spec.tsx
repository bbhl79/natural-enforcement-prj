// 工作台路由落地（#198）：4 条路由识别、popstate、标题/焦点、保留路径与刷新恢复门。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { BUSINESS_RETURN_TO_KEY } from '../src/session/return-to.js'
import {
  isNonBusinessPath,
  isWorkbenchPath,
  matchWorkbenchRoute,
} from '../src/session/workbench-routes.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

class SilentChannel {
  postMessage(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}

afterEach(() => {
  cleanup()
  forgetAccessToken()
  vi.unstubAllGlobals()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  document.title = SYSTEM_NAME
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function signedInFetch(): typeof fetch {
  return async (input) => {
    const path = new URL(new Request(input).url).pathname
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

function go(path: string): void {
  window.history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

describe('工作台路由表', () => {
  it('识别 4 条工作台路由，拒绝旧地址、cases 与多余片段', () => {
    expect(matchWorkbenchRoute('/workbench')).toEqual({ kind: 'list' })
    expect(matchWorkbenchRoute('/workbench/clues/c1')).toEqual({ kind: 'clue', clueId: 'c1' })
    expect(matchWorkbenchRoute('/workbench/workspaces/w1')).toEqual({
      kind: 'workspace',
      workspaceId: 'w1',
    })
    expect(matchWorkbenchRoute('/workbench/workspaces/w1/bots/b1')).toEqual({
      kind: 'bot',
      workspaceId: 'w1',
      botId: 'b1',
    })
    expect(matchWorkbenchRoute('/points')).toBeNull()
    expect(matchWorkbenchRoute('/workbench/cases/c1')).toBeNull()
    expect(matchWorkbenchRoute('/workbench/clues/c1/extra')).toBeNull()
    expect(matchWorkbenchRoute('/workbench/clues/')).toBeNull()
    expect(matchWorkbenchRoute('/workbench-other')).toBeNull()
  })

  it('工作台前缀与由上层处理的保留路径判定', () => {
    expect(isWorkbenchPath('/workbench')).toBe(true)
    expect(isWorkbenchPath('/workbench/clues/c1')).toBe(true)
    expect(isWorkbenchPath('/workbench-other')).toBe(false)
    expect(isWorkbenchPath('/points')).toBe(false)
    expect(isNonBusinessPath('/login')).toBe(true)
    expect(isNonBusinessPath('/login/mfa')).toBe(true)
    expect(isNonBusinessPath('/account/password')).toBe(true)
    expect(isNonBusinessPath('/design')).toBe(true)
    expect(isNonBusinessPath('/admin')).toBe(true)
    expect(isNonBusinessPath('/admin/users')).toBe(true)
    expect(isNonBusinessPath('/points')).toBe(false)
    expect(isNonBusinessPath('/workbench-other')).toBe(false)
  })
})

describe('工作台路由渲染', () => {
  it('popstate 前进后退在工作台/未知路径间切换，标题与焦点随路由更新', async () => {
    rememberAccessToken('access-route')
    renderAt('/workbench', signedInFetch())
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()
    expect(document.title).toBe(`线索与案件工作台 · ${SYSTEM_NAME}`)
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())

    go('/workbench/clues/c2')
    expect(await screen.findByTestId('workbench-clue-detail')).toBeInTheDocument()
    // 非演示 fetch 返回无法识别/非 403/404 的响应：按加载失败展示并可重试，不泄露记录信息
    await waitFor(() => expect(document.title).toBe(`线索详情 · ${SYSTEM_NAME}`))
    expect(await screen.findByTestId('workbench-clue-load-error')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    expect(screen.getByTestId('workbench-title')).toHaveTextContent('线索详情')
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())

    go('/points')
    expect(await screen.findByTestId('business-not-found')).toBeInTheDocument()
    expect(document.title).toBe(`页面不存在 · ${SYSTEM_NAME}`)
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())

    go('/workbench/workspaces/w1')
    expect(await screen.findByTestId('workbench-workspace')).toBeInTheDocument()
    await waitFor(() =>
      expect(document.title).toBe(`无权访问或记录不存在 · ${SYSTEM_NAME}`),
    )
    expect(screen.getByTestId('workbench-title')).toHaveTextContent('无权访问或记录不存在')
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())
    go('/workbench/workspaces/w1/bots/b1')
    expect(await screen.findByTestId('workbench-workspace')).toBeInTheDocument()
    expect(screen.getByTestId('workbench-title')).toHaveTextContent('无权访问或记录不存在')
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())

    go('/workbench')
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('已登录停在 /login 时被送回落点 /workbench，不当作页面不存在', async () => {
    rememberAccessToken('access-login-path')
    renderAt('/login', signedInFetch())
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/workbench')
    expect(screen.queryByTestId('business-not-found')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('账户改密路径由账户屏处理，不显示页面不存在', async () => {
    rememberAccessToken('access-account')
    renderAt('/account/password', signedInFetch())
    expect(await screen.findByTestId('account-password-form')).toBeInTheDocument()
    expect(screen.queryByTestId('business-not-found')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('未登录访问未知业务路径先进入登录页，不记录业务回跳', async () => {
    renderAt('/points', async (input) => {
      const path = new URL(new Request(input).url).pathname
      if (path === '/auth/refresh') return json({ message: 'unauthorized' }, 401)
      return json({})
    })
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBeNull()
    expect(screen.queryByTestId('business-not-found')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('刷新恢复完成前不渲染工作台；恢复失败后先记回跳再进登录页', async () => {
    vi.stubGlobal('BroadcastChannel', SilentChannel)
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    renderAt('/workbench/clues/c1?x=1', async (input) => {
      const path = new URL(new Request(input).url).pathname
      if (path === '/auth/refresh') {
        await gate
        return json({ message: 'unauthorized' }, 401)
      }
      return json({})
    })
    expect(screen.getByTestId('session-restoring')).toBeInTheDocument()
    expect(screen.queryByTestId('workbench-clue-detail')).not.toBeInTheDocument()
    expect(screen.queryByTestId('login-form')).not.toBeInTheDocument()

    release()
    expect(await screen.findByTestId('login-form')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/login')
    expect(window.sessionStorage.getItem(BUSINESS_RETURN_TO_KEY)).toBe('/workbench/clues/c1?x=1')
  }, SLOW_QEMU_TIMEOUT_MS)
})
