// 工作台列表与演示身份切换器接入业务外壳的集成测试（#199 收尾）。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { setApiFetch } from '../src/api.js'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { WORKBENCH_SEED_ACTORS } from '../src/workbench/seeds.js'
import { DEMO_ACTOR_KEY } from '../src/workbench/storage.js'
import {
  listContextStorageKey,
  readWorkbenchListContext,
  writeWorkbenchListContext,
} from '../src/workbench/list-context.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  document.title = SYSTEM_NAME
})

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function renderDemo(path = '/workbench'): void {
  rememberAccessToken('demo-access-token')
  window.history.replaceState(null, '', path)
  const realFetch: typeof fetch = async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'demo-officer',
        displayName: '演示用户',
        portal: 'business',
        mfaBound: false,
        stepUpExpiresAt: null,
        permissions: ['business:enter'],
      })
    }
    if (pathname === '/health') return json({ status: 'ok', uptime: 1 })
    if (pathname === '/auth/logout' || pathname === '/auth/logout-all') {
      return new Response(null, { status: 204 })
    }
    return json({})
  }
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={createWorkbenchDemoFetch({ realFetch })} demo />
    </WebProviders>,
  )
}

describe('工作台列表与演示身份切换接入业务外壳', () => {
  it('演示装配显示 3 个种子用户切换器，主管看到未分派线索', async () => {
    renderDemo()
    expect(await screen.findByTestId('workbench-actor-switcher')).toBeInTheDocument()
    expect(await screen.findByTestId('workbench-row-XS-2026-0001')).toBeInTheDocument()
    expect(await screen.findByText('林海涛（主管）')).toBeInTheDocument()
    expect(await screen.findByText('周敏（办案人员）')).toBeInTheDocument()
    expect(await screen.findByText('吴磊（办案人员）')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('workbench-title')).toHaveFocus())
    expect(document.title).toBe(`线索与案件工作台 · ${SYSTEM_NAME}`)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('切换演示身份：只清工作台列表上下文、重置列表 query，新身份就绪后显示其数据', async () => {
    renderDemo('/workbench?q=XS-2026-0001')
    const supervisor = WORKBENCH_SEED_ACTORS.supervisor
    const handler = WORKBENCH_SEED_ACTORS.handler1
    await screen.findByTestId('workbench-row-XS-2026-0001')
    writeWorkbenchListContext(supervisor.id, '/workbench?page=2&q=foo')

    fireEvent.click(screen.getByRole('radio', { name: /周敏/ }))

    await waitFor(() => expect(window.location.pathname + window.location.search).toBe('/workbench'))
    expect(window.sessionStorage.getItem(DEMO_ACTOR_KEY)).toBe(handler.id)
    expect(readWorkbenchListContext(supervisor.id)).toBeNull()
    expect(window.sessionStorage.getItem(listContextStorageKey(supervisor.id))).toBeNull()
    await waitFor(() => expect(screen.queryByTestId('workbench-row-XS-2026-0001')).toBeNull())
    expect(await screen.findByTestId('workbench-row-XS-2026-0002')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('登出清理演示身份与当前标签页列表上下文', async () => {
    renderDemo()
    await screen.findByTestId('workbench-row-XS-2026-0001')
    writeWorkbenchListContext(WORKBENCH_SEED_ACTORS.supervisor.id, '/workbench')
    writeWorkbenchListContext(WORKBENCH_SEED_ACTORS.handler1.id, '/workbench?q=x')

    fireEvent.click(screen.getByTestId('logout'))

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(window.sessionStorage.getItem(DEMO_ACTOR_KEY)).toBeNull()
    expect(readWorkbenchListContext(WORKBENCH_SEED_ACTORS.supervisor.id)).toBeNull()
    expect(readWorkbenchListContext(WORKBENCH_SEED_ACTORS.handler1.id)).toBeNull()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('非显式 demo 装配不显示演示身份切换器', async () => {
    rememberAccessToken('access-token')
    window.history.replaceState(null, '', '/workbench')
    const fetchImpl: typeof fetch = async (input) => {
      const pathname = new URL(new Request(input).url).pathname
      if (pathname === '/auth/me') {
        return json({
          loginName: 'real-user',
          displayName: '真实用户',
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
    expect(await screen.findByTestId('workbench-list')).toBeInTheDocument()
    expect(screen.queryByTestId('workbench-actor-switcher')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
