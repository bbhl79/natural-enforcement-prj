// 会话与锁定屏（#176，规格 §22）。不能对自己做。收到 STEP_UP_REQUIRED 时停在本屏。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { formatLocalTime } from '../src/lib/format.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { confirmAction } from './confirm.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const ME = 'from-session'
const OTHER = 'other-person'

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

function boardFetch(onAction?: (path: string) => Response): typeof fetch {
  return async (input, init) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === '/auth/me') {
      return json({
        loginName: ME,
        displayName: '安全管理员',
        portal: 'admin',
        mfaBound: true,
        stepUpExpiresAt: null,
        permissions: ['admin:enter', 'session:revoke', 'lock:clear', 'mfa:unbind'],
      })
    }
    if (path === '/auth/scopes') {
      return json({
        scopes: [
          {
            scopeKind: 'orgAffiliation',
            scopeId: 'aff-sec',
            dataScope: 'all',
            roles: [
              {
                id: 'role-sec',
                code: 'secadmin',
                permissions: ['admin:enter', 'session:revoke', 'lock:clear', 'mfa:unbind'],
                clearance: 'routine',
                categories: [],
              },
            ],
            orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
          },
        ],
      })
    }
    if (path === '/api/admin/sessions' && request.method === 'GET') {
      return json({
        people: [
          {
            loginName: ME,
            displayName: '安全管理员',
            lockedUntil: '2026-12-05T12:00:00.000Z',
            sessions: [
              {
                portal: 'admin',
                createdAt: '2026-12-05T10:00:00.000Z',
                lastActivityAt: '2026-12-05T11:00:00.000Z',
                absoluteExpiresAt: '2026-12-05T22:00:00.000Z',
              },
            ],
          },
          {
            loginName: OTHER,
            displayName: '一线',
            lockedUntil: null,
            sessions: [],
          },
        ],
      })
    }
    if (path.startsWith('/api/admin/sessions/') && onAction) return onAction(path)
    if (path === '/health') return json({ status: 'ok', uptime: 1 })
    return json({})
  }
}

function renderBoard(fetchImpl: typeof fetch): void {
  rememberAccessToken('access-sec')
  window.history.replaceState(null, '', '/admin/sessions')
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} />
    </WebProviders>,
  )
}

describe('会话与锁定屏', () => {
  it('每条会话列出端、建立时间、最近活动、绝对到期，时间按本机时区显示', async () => {
    renderBoard(boardFetch())
    const board = await screen.findByTestId('session-board', {}, { timeout: SLOW_QEMU_TIMEOUT_MS })
    const head = within(board).getByText('建立时间').closest('.ne-table__head')
    expect(head).not.toBeNull()
    for (const title of ['用户', '锁定', '端', '建立时间', '最近活动', '绝对到期', '操作']) {
      expect(within(head as HTMLElement).getByText(title)).toBeInTheDocument()
    }

    const mine = await within(board).findByTestId(`session-person-${ME}`)
    expect(within(mine).getByText('管理端')).toBeInTheDocument()
    expect(within(mine).getByText(formatLocalTime('2026-12-05T10:00:00.000Z'))).toBeInTheDocument()
    expect(within(mine).getByText(formatLocalTime('2026-12-05T11:00:00.000Z'))).toBeInTheDocument()
    expect(within(mine).getByText(formatLocalTime('2026-12-05T22:00:00.000Z'))).toBeInTheDocument()
    expect(within(mine).getByText(`至 ${formatLocalTime('2026-12-05T12:00:00.000Z')}`)).toBeInTheDocument()
    // 不把原始 ISO 串给人看。
    expect(mine).not.toHaveTextContent('2026-12-05T10:00:00.000Z')
    expect(mine).not.toHaveTextContent('Z')

    const other = within(board).getByTestId(`session-person-${OTHER}`)
    expect(within(other).getByText('无在线会话')).toBeInTheDocument()
    expect(within(other).getByText('正常')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('当前用户那一行没有提前解锁、强制结束和解除绑定', async () => {
    renderBoard(boardFetch())
    const board = await screen.findByTestId('session-board', {}, { timeout: SLOW_QEMU_TIMEOUT_MS })
    const mine = await within(board).findByTestId(`session-person-${ME}`)
    const other = within(board).getByTestId(`session-person-${OTHER}`)
    await waitFor(() => {
      expect(within(mine).queryByTestId('session-unlock')).not.toBeInTheDocument()
      expect(within(mine).queryByTestId('session-revoke')).not.toBeInTheDocument()
      expect(within(mine).queryByTestId('mfa-unbind')).not.toBeInTheDocument()
    })
    expect(within(other).getByTestId('session-unlock')).toBeInTheDocument()
    expect(within(other).getByTestId('session-revoke')).toBeInTheDocument()
    expect(within(other).getByTestId('mfa-unbind')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('收到 STEP_UP_REQUIRED 时停在 /admin/sessions', async () => {
    renderBoard(
      boardFetch(() => json({ message: '免问窗口未开', statusCode: 403, code: 'STEP_UP_REQUIRED' }, 403)),
    )
    const other = await screen.findByTestId(`session-person-${OTHER}`, {}, { timeout: SLOW_QEMU_TIMEOUT_MS })
    await confirmAction('session-unlock', within(other).getByTestId('session-unlock'))
    await waitFor(() => expect(window.location.pathname).toBe('/admin/sessions'))
    expect(screen.getByTestId('session-board')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('三个动作都先确认：气泡写明对象和后果，点取消不发请求', async () => {
    const calls: string[] = []
    renderBoard(
      boardFetch((path) => {
        calls.push(path)
        return json({})
      }),
    )
    const other = await screen.findByTestId(`session-person-${OTHER}`, {}, { timeout: SLOW_QEMU_TIMEOUT_MS })
    const cases = [
      { testId: 'session-unlock', path: '/api/admin/sessions/other-person/unlock', consequence: '锁定立即解除' },
      { testId: 'session-revoke', path: '/api/admin/sessions/other-person/revoke', consequence: '全部会话立即结束' },
      { testId: 'mfa-unbind', path: '/api/admin/sessions/other-person/unbind', consequence: '恢复码整组作废' },
    ]
    for (const item of cases) {
      fireEvent.click(within(other).getByTestId(item.testId))
      const popup = await screen.findByRole('tooltip')
      expect(popup).toHaveTextContent('一线')
      expect(popup).toHaveTextContent(item.consequence)
      expect(calls).toEqual([])
      fireEvent.click(within(popup).getByRole('button', { name: '取消' }))
      await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument(), { timeout: 3000 })
      expect(calls).toEqual([])

      await confirmAction(item.testId, within(other).getByTestId(item.testId))
      await waitFor(() => expect(calls).toEqual([item.path]))
      calls.length = 0
      // 气泡收起之后才开下一个，否则页面上会同时有两个气泡。
      await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument(), { timeout: 3000 })
    }
  }, SLOW_QEMU_TIMEOUT_MS)
})
