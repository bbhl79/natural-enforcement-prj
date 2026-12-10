// 业务首页（#165，规格 §22）：点位与证据建立区按权限显隐。
// 只有一个作用域或一个可选组织时默认选中。浏览器测试只用 data-testid 定位。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { CallerScope } from '@ne/contracts'
import { setApiFetch } from '../src/api.js'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  window.history.replaceState(null, '', '/')
})

function scope(
  id: string,
  permissions: CallerScope['roles'][number]['permissions'],
  orgs: CallerScope['orgs'],
): CallerScope {
  return {
    scopeKind: 'orgAffiliation',
    scopeId: id,
    dataScope: 'org',
    roles: [{ id: `role-${id}`, code: `code-${id}`, permissions, clearance: 'routine', categories: [] }],
    orgs,
  }
}

const ROOT = { orgId: 'org-root', displayName: '广州市规划和自然资源局' }
const BRANCH = { orgId: 'org-branch', displayName: '越秀分局' }

function openEvidence(): void {
  fireEvent.click(screen.getByRole('tab', { name: '证据文件' }))
}

function renderHome(scopes: CallerScope[], options: { scopesDelayMs?: number } = {}): void {
  rememberAccessToken('access-home')
  window.history.replaceState(null, '', '/')
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/auth/scopes') {
      // 作用域迟到时，断言要落在「权限还不知道」的窗口里。
      if (options.scopesDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.scopesDelayMs))
      }
      return new Response(JSON.stringify({ scopes }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (path === '/auth/me') {
      return new Response(
        JSON.stringify({ loginName: 'from-session', displayName: '一线', portal: 'business', mfaBound: false, stepUpExpiresAt: null, permissions: ['business:enter'] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }
    if (path === '/health') {
      return new Response(JSON.stringify({ status: 'ok', uptime: 1 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ center: { lat: 23.1291, lng: 113.2644 }, radiusM: 8000, points: [] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

describe('业务首页的建立区', () => {
  it('没有任何角色持有 point:create 时不出现点位建立区', async () => {
    renderHome([scope('scope-read', ['point:read', 'evidence:read'], [ROOT])])
    expect(await screen.findByTestId('business-shell')).toBeInTheDocument()
    expect(screen.queryByTestId('point-create-form')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('没有作用域时不出现点位建立区', async () => {
    renderHome([])
    expect(await screen.findByTestId('business-shell')).toBeInTheDocument()
    expect(screen.queryByTestId('point-create-form')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('作用域还没取回时不出现建立区：权限未知不先摆出没有依据的表单', async () => {
    // 作用域迟到，断言落在「权限还不知道」的窗口里（CI 上正是这个窗口红过）。
    renderHome([scope('scope-read', ['point:read', 'evidence:read'], [ROOT])], { scopesDelayMs: 300 })
    expect(await screen.findByTestId('business-shell')).toBeInTheDocument()
    expect(screen.queryByTestId('point-create-form')).not.toBeInTheDocument()
    openEvidence()
    expect(screen.queryByTestId('evidence-create-form')).not.toBeInTheDocument()
    // 证据面板整体也不摆出来：上传入口同样是按权限显隐的（规格 §22）。
    expect(screen.queryByTestId('evidence-upload')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('没有任何角色持有 evidence:create 时不出现证据建立区', async () => {
    renderHome([scope('scope-point', ['point:create'], [ROOT])])
    expect(await screen.findByTestId('point-create-form')).toBeInTheDocument()
    openEvidence()
    expect(screen.queryByTestId('evidence-create-form')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只有一个作用域和一个组织时，点位与证据都默认选中它', async () => {
    renderHome([scope('scope-both', ['point:create', 'evidence:create'], [ROOT])])
    expect(await screen.findByTestId('point-scope')).toHaveValue('scope-both')
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('org-root')
    openEvidence()
    expect((screen.getByTestId('evidence-scope') as HTMLSelectElement).value).toBe('scope-both')
    expect((screen.getByTestId('evidence-org') as HTMLSelectElement).value).toBe('org-root')
    expect(screen.getByTestId('point-name')).toBeInTheDocument()
    expect(screen.getByTestId('point-lat')).toBeInTheDocument()
    expect(screen.getByTestId('point-lng')).toBeInTheDocument()
    expect(screen.getByTestId('point-create')).toBeInTheDocument()
    expect(screen.getByTestId('evidence-upload')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('有多个作用域或多个组织时不替调用者预选', async () => {
    renderHome([
      scope('scope-a', ['point:create', 'evidence:create'], [ROOT, BRANCH]),
      scope('scope-b', ['point:create', 'evidence:create'], [ROOT, BRANCH]),
    ])
    expect(await screen.findByTestId('point-scope')).toHaveValue('')
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('')
    openEvidence()
    expect((screen.getByTestId('evidence-scope') as HTMLSelectElement).value).toBe('')
    expect((screen.getByTestId('evidence-org') as HTMLSelectElement).value).toBe('')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('改选作用域后清掉上一组织；新作用域只有一个组织时选中它', async () => {
    renderHome([
      scope('scope-many', ['point:create', 'evidence:create'], [ROOT, BRANCH]),
      scope('scope-one', ['point:create', 'evidence:create'], [BRANCH]),
    ])
    fireEvent.change(await screen.findByTestId('point-scope'), { target: { value: 'scope-many' } })
    fireEvent.change(screen.getByTestId('point-org'), { target: { value: 'org-root' } })
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('org-root')

    fireEvent.change(screen.getByTestId('point-scope'), { target: { value: 'scope-one' } })
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('org-branch')

    openEvidence()
    fireEvent.change(screen.getByTestId('evidence-scope'), { target: { value: 'scope-many' } })
    fireEvent.change(screen.getByTestId('evidence-org'), { target: { value: 'org-root' } })
    fireEvent.change(screen.getByTestId('evidence-scope'), { target: { value: 'scope-one' } })
    expect((screen.getByTestId('evidence-org') as HTMLSelectElement).value).toBe('org-branch')
  }, SLOW_QEMU_TIMEOUT_MS)
})
