// 业务建立区权限显隐（原业务首页 #165 断言）：旧主页已从业务外壳卸载（#198），
// 这里直接对 CreatePointForm / EvidencePanel 传 scopes 做组件测试；
// 另覆盖业务落点 /workbench 与旧首页地址、未知路径、4 条工作台路由。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CallerScope } from '@ne/contracts'
import { setApiFetch } from '../src/api.js'
import CreatePointForm from '../src/components/CreatePointForm.js'
import EvidencePanel from '../src/components/EvidencePanel.js'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  document.title = SYSTEM_NAME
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

function renderEstablishment(scopes: readonly CallerScope[]): void {
  render(
    <WebProviders store={createAppStore()}>
      <CreatePointForm scopes={scopes} />
      <EvidencePanel scopes={scopes} />
    </WebProviders>,
  )
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function renderSignedInAt(path: string): void {
  rememberAccessToken('access-home')
  window.history.replaceState(null, '', path)
  const fetchImpl: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'from-session',
        displayName: '一线',
        portal: 'business',
        mfaBound: false,
        stepUpExpiresAt: null,
        permissions: ['business:enter'],
      })
    }
    if (pathname === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

describe('业务建立区（直接组件测试）', () => {
  it('没有任何角色持有 point:create 时不出现点位建立区', () => {
    renderEstablishment([scope('scope-read', ['point:read', 'evidence:read'], [ROOT])])
    expect(screen.queryByTestId('point-create-form')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('没有作用域、或作用域还没取回（空数组）时不摆出建立区', () => {
    renderEstablishment([])
    // 权限未知不先摆出没有依据的表单；证据面板整体也不摆出来。
    expect(screen.queryByTestId('point-create-form')).not.toBeInTheDocument()
    expect(screen.queryByTestId('evidence-create-form')).not.toBeInTheDocument()
    expect(screen.queryByTestId('evidence-upload')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('没有任何角色持有 evidence:create 时不出现证据建立区', () => {
    renderEstablishment([scope('scope-point', ['point:create'], [ROOT])])
    expect(screen.getByTestId('point-create-form')).toBeInTheDocument()
    expect(screen.queryByTestId('evidence-create-form')).not.toBeInTheDocument()
    expect(screen.queryByTestId('evidence-upload')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('只有一个作用域和一个组织时，点位与证据都默认选中它', () => {
    renderEstablishment([scope('scope-both', ['point:create', 'evidence:create'], [ROOT])])
    expect(screen.getByTestId('point-scope')).toHaveValue('scope-both')
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('org-root')
    expect((screen.getByTestId('evidence-scope') as HTMLSelectElement).value).toBe('scope-both')
    expect((screen.getByTestId('evidence-org') as HTMLSelectElement).value).toBe('org-root')
    expect(screen.getByTestId('point-name')).toBeInTheDocument()
    expect(screen.getByTestId('point-lat')).toBeInTheDocument()
    expect(screen.getByTestId('point-lng')).toBeInTheDocument()
    expect(screen.getByTestId('point-create')).toBeInTheDocument()
    expect(screen.getByTestId('evidence-upload')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('有多个作用域或多个组织时不替调用者预选', () => {
    renderEstablishment([
      scope('scope-a', ['point:create', 'evidence:create'], [ROOT, BRANCH]),
      scope('scope-b', ['point:create', 'evidence:create'], [ROOT, BRANCH]),
    ])
    expect(screen.getByTestId('point-scope')).toHaveValue('')
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('')
    expect((screen.getByTestId('evidence-scope') as HTMLSelectElement).value).toBe('')
    expect((screen.getByTestId('evidence-org') as HTMLSelectElement).value).toBe('')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('改选作用域后清掉上一组织；新作用域只有一个组织时选中它', () => {
    renderEstablishment([
      scope('scope-many', ['point:create', 'evidence:create'], [ROOT, BRANCH]),
      scope('scope-one', ['point:create', 'evidence:create'], [BRANCH]),
    ])
    fireEvent.change(screen.getByTestId('point-scope'), { target: { value: 'scope-many' } })
    fireEvent.change(screen.getByTestId('point-org'), { target: { value: 'org-root' } })
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('org-root')

    fireEvent.change(screen.getByTestId('point-scope'), { target: { value: 'scope-one' } })
    expect((screen.getByTestId('point-org') as HTMLSelectElement).value).toBe('org-branch')

    fireEvent.change(screen.getByTestId('evidence-scope'), { target: { value: 'scope-many' } })
    fireEvent.change(screen.getByTestId('evidence-org'), { target: { value: 'org-root' } })
    fireEvent.change(screen.getByTestId('evidence-scope'), { target: { value: 'scope-one' } })
    expect((screen.getByTestId('evidence-org') as HTMLSelectElement).value).toBe('org-branch')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('业务落点与工作台路由', () => {
  it.each(['/', '/?tab=points', '/?tab=evidence'])(
    '已登录访问旧首页 %s 原地替换为 /workbench，不新增历史记录',
    async (oldPath) => {
      rememberAccessToken('access-home')
      window.history.replaceState(null, '', oldPath)
      const before = window.history.length
      renderSignedInAt(oldPath)
      await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
      expect(window.location.search).toBe('')
      expect(window.history.length).toBe(before)
      expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()
      expect(screen.queryByTestId('tab-evidence')).not.toBeInTheDocument()
    },
    SLOW_QEMU_TIMEOUT_MS,
  )

  it('已登录访问 /points 显示页面不存在与返回工作台，不自动跳转', async () => {
    renderSignedInAt('/points')
    expect(await screen.findByTestId('business-not-found')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '页面不存在' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/points')
    expect(screen.queryByTestId('workbench-list')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '返回工作台' }))
    await waitFor(() => expect(window.location.pathname).toBe('/workbench'))
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it.each(['/nope', '/workbench-other', '/workbench/cases/case-1', '/workbench/clues/'])(
    '已登录访问不匹配的业务路径 %s 显示页面不存在',
    async (unknownPath) => {
      renderSignedInAt(unknownPath)
      expect(await screen.findByTestId('business-not-found')).toBeInTheDocument()
      expect(window.location.pathname).toBe(unknownPath)
    },
    SLOW_QEMU_TIMEOUT_MS,
  )

  it.each([
    ['/workbench', 'workbench-list', '线索与案件工作台'],
    // 线索详情由 #202、办案工作页由 #203 接管：非演示数据装配下读取失败不是 403/404，线索详情显示加载失败且不泄露标题；
    // 办案工作页沿用无权/不存在空态。
    ['/workbench/clues/clue-1', 'workbench-clue-detail', '线索详情'],
    ['/workbench/workspaces/ws-1', 'workbench-workspace', '无权访问或记录不存在'],
    ['/workbench/workspaces/ws-1/bots/bot-7', 'workbench-workspace', '无权访问或记录不存在'],
  ])('已登录访问 %s 渲染对应工作台页面并同步标题与焦点', async (path, testId, title) => {
    renderSignedInAt(path)
    expect(await screen.findByTestId(testId)).toBeInTheDocument()
    expect(window.location.pathname).toBe(path)
    expect(document.title).toBe(`${title} · ${SYSTEM_NAME}`)
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())
  }, SLOW_QEMU_TIMEOUT_MS)
})
