// 管理端外壳与免问窗口（#169，规格 §17、§22）。
// 菜单是当前用户权限点的投影。未实现的屏幕只占位。浏览器测试只用 data-testid。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { formatLocalTime } from '../src/lib/format.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const MENUS = [
  ['/admin/orgs', 'menu-orgs', 'org-tree'],
  ['/admin/users', 'menu-users', 'user-list'],
  ['/admin/roles', 'menu-roles', 'role-list'],
  ['/admin/grants', 'menu-grants', 'grant-board'],
  ['/admin/taskforces', 'menu-taskforces', 'taskforce-list'],
  ['/admin/sessions', 'menu-sessions', 'session-board'],
  ['/admin/audit', 'menu-audit', 'audit-board'],
] as const

const SYSADMIN = ['admin:enter', 'org:manage', 'user:manage']
const SECADMIN = [
  'admin:enter',
  'user:read',
  'org:read',
  'role:manage',
  'grant:manage',
  'taskforce:manage',
  'session:revoke',
  'lock:clear',
  'mfa:unbind',
]
const AUDITADMIN = ['admin:enter', 'audit:read', 'audit:export']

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

function renderAt(path: string, fetchImpl: typeof fetch): void {
  window.history.replaceState(null, '', path)
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

function adminFetch(options: {
  code: 'sysadmin' | 'secadmin' | 'auditadmin'
  permissions: readonly string[]
  mfaBound: boolean
  stepUpExpiresAt: string | null
  onStepUp?: (body: unknown) => Response
  onAudit?: (request: Request) => Promise<Response> | Response
}): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/api/admin/audit' || path === '/api/admin/audit/export') {
      return options.onAudit?.(request) ?? json({ records: [] })
    }
    if (path === '/auth/me') {
      return json({
        loginName: 'from-session',
        displayName: options.code,
        portal: 'admin',
        mfaBound: options.mfaBound,
        stepUpExpiresAt: options.stepUpExpiresAt,
        permissions: options.permissions,
      })
    }
    if (path === '/auth/scopes') {
      return json({
        scopes: [
          {
            scopeKind: 'orgAffiliation',
            scopeId: `aff-${options.code}`,
            dataScope: 'all',
            roles: [
              {
                id: `role-${options.code}`,
                code: options.code,
                permissions: options.permissions,
                clearance: 'routine',
                categories: [],
              },
            ],
            orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
          },
        ],
      })
    }
    if (path === '/api/admin/step-up') {
      return options.onStepUp?.(JSON.parse(await request.clone().text()) as unknown) ?? json({ stepUpExpiresAt: null }, 401)
    }
    if (path === '/api/admin/roles' && request.method === 'GET') return json({ roles: [] })
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
}

describe('管理菜单', () => {
  it.each([
    ['sysadmin', SYSADMIN, ['menu-orgs', 'menu-users'], ['menu-roles', 'menu-audit']],
    [
      'secadmin',
      SECADMIN,
      ['menu-users', 'menu-orgs', 'menu-roles', 'menu-grants', 'menu-taskforces', 'menu-sessions'],
      ['menu-audit'],
    ],
    ['auditadmin', AUDITADMIN, ['menu-audit'], ['menu-orgs', 'menu-users']],
  ] as const)('%s 只看到自己权限点投影出的菜单', async (code, permissions, visible, hidden) => {
    rememberAccessToken(`access-${code}`)
    renderAt('/admin/orgs', adminFetch({ code, permissions, mfaBound: true, stepUpExpiresAt: null }))
    for (const testId of visible) {
      expect(await screen.findByTestId(testId)).toBeInTheDocument()
    }
    for (const testId of hidden) {
      expect(screen.queryByTestId(testId)).not.toBeInTheDocument()
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('打开没有权限点的菜单路径时停在原路径并表明拒绝，可见菜单仍可去', async () => {
    rememberAccessToken('access-audit')
    renderAt(
      '/admin/orgs',
      adminFetch({ code: 'auditadmin', permissions: AUDITADMIN, mfaBound: true, stepUpExpiresAt: null }),
    )
    expect(await screen.findByTestId('admin-menu-unavailable')).toBeInTheDocument()
    expect(window.location.pathname).toBe('/admin/orgs')
    fireEvent.click(screen.getByTestId('menu-audit'))
    await waitFor(() => expect(window.location.pathname).toBe('/admin/audit'))
    expect(screen.queryByTestId('admin-menu-unavailable')).not.toBeInTheDocument()
    expect(screen.getByTestId('audit-board')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('每个可见菜单打开自己的占位屏', async () => {
    rememberAccessToken('access-sec')
    renderAt('/admin/users', adminFetch({ code: 'secadmin', permissions: SECADMIN, mfaBound: true, stepUpExpiresAt: null }))
    expect(await screen.findByTestId('user-list')).toBeInTheDocument()
    for (const [path, menu, screenId] of MENUS) {
      if (!screen.queryByTestId(menu)) continue
      fireEvent.click(screen.getByTestId(menu))
      await waitFor(() => expect(window.location.pathname).toBe(path))
      expect(screen.getByTestId(screenId)).toBeInTheDocument()
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('管理会话条', () => {
  it('已绑定双因素时有免问窗口、剩余时间、恢复码、改密、登出和退出全部', async () => {
    rememberAccessToken('access-bound')
    renderAt(
      '/admin/users',
      adminFetch({ code: 'secadmin', permissions: SECADMIN, mfaBound: true, stepUpExpiresAt: null }),
    )
    expect(await screen.findByTestId('step-up')).toHaveAccessibleName('打开免问窗口')
    expect(screen.getByTestId('step-up-remaining')).toHaveAttribute('data-open', 'false')
    expect(screen.getByTestId('recovery-codes')).toBeInTheDocument()
    expect(screen.getByTestId('change-password')).toBeInTheDocument()
    expect(screen.getByTestId('logout')).toBeInTheDocument()
    expect(screen.getByTestId('logout-all')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('未绑定时不放恢复码，业务壳也不放', async () => {
    rememberAccessToken('access-unbound')
    renderAt(
      '/admin/orgs',
      adminFetch({ code: 'sysadmin', permissions: SYSADMIN, mfaBound: false, stepUpExpiresAt: null }),
    )
    expect(await screen.findByTestId('step-up')).toBeInTheDocument()
    expect(screen.queryByTestId('recovery-codes')).not.toBeInTheDocument()

    cleanup()
    window.history.replaceState(null, '', '/')
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp
          fetchImpl={async (input, init) => {
            const path = new URL(new Request(input, init).url).pathname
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
            if (path === '/auth/scopes') return json({ scopes: [] })
            if (path === '/health') return json({ status: 'ok', uptime: 1 })
            return json({ center: { lat: 23.1, lng: 113.2 }, radiusM: 8000, points: [] })
          }}
        />
      </WebProviders>,
    )
    expect(await screen.findByTestId('business-shell')).toBeInTheDocument()
    expect(screen.queryByTestId('recovery-codes')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('剩余时间按记下的到期时刻显示，刷新页面不把五分钟往后推', async () => {
    const expiresAt = new Date(Date.now() + 4 * 60 * 1000).toISOString()
    rememberAccessToken('access-window')
    window.history.replaceState(null, '', '/admin/users')
    const fetchImpl = adminFetch({
      code: 'secadmin',
      permissions: SECADMIN,
      mfaBound: true,
      stepUpExpiresAt: expiresAt,
    })
    const { unmount } = render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={fetchImpl} />
      </WebProviders>,
    )
    const first = await screen.findByTestId('step-up-remaining')
    expect(first).toHaveAttribute('data-open', 'true')
    const shown = Number(first.getAttribute('data-remaining-ms'))
    expect(shown).toBeLessThanOrEqual(4 * 60 * 1000)
    expect(shown).toBeGreaterThan(3 * 60 * 1000)

    unmount()
    window.history.replaceState(null, '', '/admin/users')
    render(
      <WebProviders store={createAppStore()}>
        <BusinessApp fetchImpl={fetchImpl} />
      </WebProviders>,
    )
    const again = await screen.findByTestId('step-up-remaining')
    const restored = Number(again.getAttribute('data-remaining-ms'))
    expect(again).toHaveAttribute('data-open', 'true')
    expect(restored).toBeLessThanOrEqual(shown)
    expect(restored).toBeGreaterThan(3 * 60 * 1000)
    expect(again).not.toHaveAttribute('data-remaining-ms', '300000')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('打开免问窗口只提交动态口令，成功后剩余时间从响应里的到期时刻算', async () => {
    rememberAccessToken('access-open')
    const seen: unknown[] = []
    renderAt(
      '/admin/users',
      adminFetch({
        code: 'secadmin',
        permissions: SECADMIN,
        mfaBound: true,
        stepUpExpiresAt: null,
        onStepUp: (body) => {
          seen.push(body)
          return json({ stepUpExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString() })
        },
      }),
    )
    fireEvent.click(await screen.findByTestId('step-up'))
    const field = screen.getByTestId('step-up-totp')
    if (field instanceof HTMLInputElement) field.value = '654321'
    fireEvent.change(field, { target: { value: '654321' } })
    fireEvent.click(screen.getByTestId('step-up-submit'))
    await waitFor(() => expect(screen.getByTestId('step-up-remaining')).toHaveAttribute('data-open', 'true'))
    const shown = Number(screen.getByTestId('step-up-remaining').getAttribute('data-remaining-ms'))
    expect(shown).toBeLessThanOrEqual(5 * 60 * 1000)
    expect(shown).toBeGreaterThan(4 * 60 * 1000)
    expect(seen).toEqual([{ totp: '654321' }])
  }, SLOW_QEMU_TIMEOUT_MS)

  it('窗口开着时会话条上能看到剩余时间，每秒走一格', async () => {
    const expiresAt = new Date(Date.now() + 4 * 60 * 1000).toISOString()
    rememberAccessToken('access-visible')
    renderAt(
      '/admin/users',
      adminFetch({ code: 'secadmin', permissions: SECADMIN, mfaBound: true, stepUpExpiresAt: expiresAt }),
    )
    const remaining = await screen.findByTestId('step-up-remaining')
    await waitFor(() => expect(screen.getByTestId('step-up-remaining')).toHaveAttribute('data-open', 'true'))
    expect(remaining).toBeVisible()
    expect(remaining).toHaveTextContent(/剩余 0[34]:\d{2}$/)
    const first = remaining.textContent
    await waitFor(() => expect(screen.getByTestId('step-up-remaining').textContent).not.toBe(first), {
      timeout: 5000,
    })
    expect(screen.getByTestId('step-up-remaining')).toHaveAttribute('data-open', 'true')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('窗口到期后会话条恢复未开启', async () => {
    const expiresAt = new Date(Date.now() + 3000).toISOString()
    rememberAccessToken('access-expiring')
    renderAt(
      '/admin/users',
      adminFetch({ code: 'secadmin', permissions: SECADMIN, mfaBound: true, stepUpExpiresAt: expiresAt }),
    )
    await screen.findByTestId('step-up-remaining')
    await waitFor(() => expect(screen.getByTestId('step-up-remaining')).toHaveAttribute('data-open', 'true'))
    expect(screen.getByTestId('step-up-remaining')).toHaveTextContent(/剩余 00:0[123]$/)
    await waitFor(() => expect(screen.getByTestId('step-up-remaining')).toHaveAttribute('data-open', 'false'), {
      timeout: 8000,
    })
    const closed = screen.getByTestId('step-up-remaining')
    expect(closed).toBeVisible()
    expect(closed).toHaveTextContent('免问窗口未开启')
    expect(closed).toHaveAttribute('data-remaining-ms', '0')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('审计屏', () => {
  it('按筛选查询，并用页面的访问令牌取回导出字节后保存', async () => {
    rememberAccessToken('access-audit-page')
    const calls: Array<{ path: string; authorization: string | null; body: string | null }> = []
    const line = JSON.stringify({ eventType: 't170.saved' })
    const downloads: Array<{ href: string; download: string }> = []
    const created: string[] = []
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    const originalClick = HTMLAnchorElement.prototype.click
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      const href = `blob:audit-${created.length}`
      created.push(blob instanceof Blob ? blob.type : '')
      return href
    }
    URL.revokeObjectURL = () => undefined
    HTMLAnchorElement.prototype.click = function click() {
      downloads.push({ href: this.href, download: this.download })
    }
    try {
      renderAt(
        '/admin/audit',
        adminFetch({
          code: 'auditadmin',
          permissions: AUDITADMIN,
          mfaBound: true,
          stepUpExpiresAt: null,
          onAudit: async (request) => {
            calls.push({
              path: `${new URL(request.url).pathname}${new URL(request.url).search}`,
              authorization: request.headers.get('authorization'),
              body: request.method === 'GET' ? null : await request.clone().text(),
            })
            if (request.method === 'GET') {
              return json({
                records: [
                  {
                    occurredAt: '2026-01-01T00:00:00.000Z',
                    eventType: 't170.saved',
                    success: true,
                    actorLogin: 'actor-1',
                    actorDisplay: null,
                    targetLogin: null,
                    targetDisplay: null,
                    sourceNote: null,
                    beforeSnapshot: null,
                    afterSnapshot: { kept: 'yes' },
                  },
                ],
              })
            }
            return new Response(`${line}\n`, {
              status: 200,
              headers: { 'content-type': 'application/x-ndjson' },
            })
          },
        }),
      )
      expect(await screen.findByTestId('audit-board')).toBeInTheDocument()
      expect(screen.queryByTestId('org-tree')).not.toBeInTheDocument()
      expect(screen.queryByTestId('user-list')).not.toBeInTheDocument()
      const from = screen.getByTestId('audit-from')
      const to = screen.getByTestId('audit-to')
      const operator = screen.getByTestId('audit-operator')
      const target = screen.getByTestId('audit-target')
      const eventType = screen.getByTestId('audit-event-type')
      const success = screen.getByTestId('audit-success')
      // 时间控件是本机时区的 datetime-local；提交前换算成接口要的 ISO 串。
      fireEvent.change(from, { target: { value: '2026-01-01T00:00' } })
      fireEvent.change(to, { target: { value: '2026-01-02T00:00' } })
      fireEvent.change(operator, { target: { value: 'actor-1' } })
      fireEvent.change(target, { target: { value: 'target-1' } })
      fireEvent.change(eventType, { target: { value: 't170.saved' } })
      fireEvent.change(success, { target: { value: 'true' } })
      fireEvent.click(screen.getByTestId('audit-query'))
      expect(await screen.findByTestId('audit-row')).toHaveAttribute('data-event-type', 't170.saved')
      fireEvent.click(screen.getByTestId('audit-export'))
      await waitFor(() => expect(downloads).toHaveLength(1))
      expect(calls.map((call) => call.authorization)).toEqual([
        'Bearer access-audit-page',
        'Bearer access-audit-page',
      ])
      expect(calls[0]?.path).toContain('/api/admin/audit?')
      const fromIso = new Date('2026-01-01T00:00').toISOString()
      const toIso = new Date('2026-01-02T00:00').toISOString()
      expect(calls[0]?.path).toContain(`from=${encodeURIComponent(fromIso)}`)
      expect(calls[0]?.path).toContain(`to=${encodeURIComponent(toIso)}`)
      expect(calls[0]?.path).toContain('operator=actor-1')
      expect(calls[0]?.path).toContain('eventType=t170.saved')
      expect(calls[0]?.path).toContain('success=true')
      expect(calls[1]?.path).toBe('/api/admin/audit/export')
      expect(JSON.parse(calls[1]?.body ?? '{}')).toMatchObject({
        from: fromIso,
        to: toIso,
        operator: 'actor-1',
        target: 'target-1',
        eventType: 't170.saved',
        success: 'true',
      })
      expect(downloads[0]?.download).toBe('audit.jsonl')
      expect(downloads[0]?.href).toContain('blob:audit-0')
    } finally {
      URL.createObjectURL = originalCreate
      URL.revokeObjectURL = originalRevoke
      HTMLAnchorElement.prototype.click = originalClick
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})

const AUDIT_RECORDS = [
  {
    occurredAt: '2026-01-01T00:00:00.000Z',
    eventType: 'login.succeeded',
    success: true,
    actorLogin: 'op-2',
    actorDisplay: '操作员乙',
    targetLogin: 'tg-3',
    targetDisplay: '目标丙',
    sourceNote: '主机离线运维',
    beforeSnapshot: null,
    afterSnapshot: { kept: 'yes' },
  },
  {
    occurredAt: '2026-01-01T01:02:03.000Z',
    eventType: 'login.failed',
    success: false,
    actorLogin: 'op-2',
    actorDisplay: null,
    targetLogin: null,
    targetDisplay: null,
    sourceNote: null,
    beforeSnapshot: { locked: false },
    afterSnapshot: null,
  },
]

describe('审计筛选的校验与上限', () => {
  function record(eventType: string): unknown {
    return {
      occurredAt: '2026-01-01T00:00:00.000Z',
      eventType,
      success: true,
      actorLogin: null,
      actorDisplay: null,
      targetLogin: null,
      targetDisplay: null,
      sourceNote: null,
      beforeSnapshot: null,
      afterSnapshot: null,
    }
  }

  it('时间没填或起止颠倒时先给校验提示，不发请求', async () => {
    rememberAccessToken('access-audit-validate')
    let calls = 0
    renderAt(
      '/admin/audit',
      adminFetch({
        code: 'auditadmin',
        permissions: AUDITADMIN,
        mfaBound: true,
        stepUpExpiresAt: null,
        onAudit: (request) => {
          calls += 1
          return request.method === 'GET' ? json({ records: [record('t170.saved')] }) : new Response('', { status: 200 })
        },
      }),
    )
    await screen.findByTestId('audit-board')
    expect(screen.getByTestId('audit-from')).toHaveAttribute('type', 'datetime-local')
    expect(screen.getByTestId('audit-to')).toHaveAttribute('type', 'datetime-local')

    fireEvent.click(screen.getByTestId('audit-query'))
    expect(await screen.findByTestId('audit-error')).toHaveTextContent('请填写开始时间和结束时间')
    fireEvent.click(screen.getByTestId('audit-export'))
    expect(screen.getByTestId('audit-error')).toHaveTextContent('请填写开始时间和结束时间')
    expect(calls).toBe(0)

    fireEvent.change(screen.getByTestId('audit-from'), { target: { value: '2026-01-02T00:00' } })
    fireEvent.change(screen.getByTestId('audit-to'), { target: { value: '2026-01-01T00:00' } })
    fireEvent.click(screen.getByTestId('audit-query'))
    expect(screen.getByTestId('audit-error')).toHaveTextContent('开始时间不能晚于结束时间')
    expect(calls).toBe(0)

    fireEvent.change(screen.getByTestId('audit-to'), { target: { value: '2026-01-03T00:00' } })
    fireEvent.click(screen.getByTestId('audit-query'))
    expect(await screen.findByTestId('audit-row')).toBeInTheDocument()
    expect(calls).toBe(1)
    expect(screen.queryByTestId('audit-error')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('结果达到单页上限时说明只显示最早的 100 条', async () => {
    rememberAccessToken('access-audit-limit')
    let full = true
    renderAt(
      '/admin/audit',
      adminFetch({
        code: 'auditadmin',
        permissions: AUDITADMIN,
        mfaBound: true,
        stepUpExpiresAt: null,
        onAudit: (request) =>
          request.method === 'GET'
            ? json({
                records: Array.from({ length: full ? 100 : 2 }, (_, index) => record(`t170.saved-${index}`)),
              })
            : new Response('', { status: 200 }),
      }),
    )
    await screen.findByTestId('audit-board')
    fireEvent.change(screen.getByTestId('audit-from'), { target: { value: '2026-01-01T00:00' } })
    fireEvent.change(screen.getByTestId('audit-to'), { target: { value: '2026-01-02T00:00' } })
    fireEvent.click(screen.getByTestId('audit-query'))

    expect(await screen.findByTestId('audit-limit-notice')).toHaveTextContent('仅显示最早的 100 条，请缩小时间范围')
    expect(screen.getAllByTestId('audit-row')).toHaveLength(100)

    full = false
    fireEvent.click(screen.getByTestId('audit-query'))
    await waitFor(() => expect(screen.getAllByTestId('audit-row')).toHaveLength(2))
    expect(screen.queryByTestId('audit-limit-notice')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('审计结果表', () => {
  it('每条列出发生时间、事件类型、是否成功、操作者、目标、来源，快照可展开', async () => {
    rememberAccessToken('access-audit-rows')
    renderAt(
      '/admin/audit',
      adminFetch({
        code: 'auditadmin',
        permissions: AUDITADMIN,
        mfaBound: true,
        stepUpExpiresAt: null,
        onAudit: (request) =>
          request.method === 'GET' ? json({ records: AUDIT_RECORDS }) : new Response('', { status: 200 }),
      }),
    )
    await screen.findByTestId('audit-board')
    fireEvent.change(screen.getByTestId('audit-from'), { target: { value: '2026-01-01T00:00' } })
    fireEvent.change(screen.getByTestId('audit-to'), { target: { value: '2026-01-02T00:00' } })
    fireEvent.click(screen.getByTestId('audit-query'))

    const rows = await screen.findAllByTestId('audit-row')
    expect(rows).toHaveLength(2)
    const succeeded = rows[0]
    const failed = rows[1]
    if (!succeeded || !failed) throw new Error('查询结果少于两条')

    expect(succeeded).toHaveAttribute('data-event-type', 'login.succeeded')
    expect(succeeded).toHaveTextContent(formatLocalTime('2026-01-01T00:00:00.000Z'))
    expect(succeeded).not.toHaveTextContent('2026-01-01T00:00:00.000Z')
    expect(succeeded).toHaveTextContent('成功')
    expect(succeeded).toHaveTextContent('操作员乙（op-2）')
    expect(succeeded).toHaveTextContent('目标丙（tg-3）')
    expect(succeeded).toHaveTextContent('主机离线运维')
    expect(within(succeeded).getByText('快照')).toBeInTheDocument()
    expect(within(succeeded).getByText(/"kept": "yes"/)).toBeInTheDocument()

    expect(failed).toHaveAttribute('data-event-type', 'login.failed')
    expect(failed).toHaveTextContent(formatLocalTime('2026-01-01T01:02:03.000Z'))
    expect(failed).toHaveTextContent('失败')
    expect(failed).toHaveTextContent('op-2')
    // 目标与来源都为空：两个占位；变更前快照在，变更后没有。
    expect(within(failed).getAllByText('—')).toHaveLength(2)
    expect(within(failed).getByText(/"locked": false/)).toBeInTheDocument()
    expect(within(failed).getByText('无')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})
