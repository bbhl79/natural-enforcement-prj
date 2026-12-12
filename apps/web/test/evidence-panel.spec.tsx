// 证据面板展示（UI 证据）：unicode 名称原样展示、带访问令牌取字节后由页面保存、绝不渲染内部存储地址。
// 下载成功路径不是指向内容地址的 href。刷新 Cookie 仍只走 Path=/auth，证据地址上不放令牌。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CallerScope, EvidenceRecordDto } from '@ne/contracts'
import EvidencePanel, { EvidenceDetails } from '../src/components/EvidencePanel.js'
import { setApiFetch } from '../src/api.js'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { clearLoginNotice, loginNotice } from '../src/session/login-notice.js'
import { accessToken, forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

class SilentChannel {
  postMessage(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
}

afterEach(() => {
  cleanup()
  forgetAccessToken()
  clearLoginNotice()
  setApiFetch(undefined)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  window.history.replaceState(null, '', '/')
})

const UNICODE_NAME = '广州市执法证据（2026）· 現場照片.jpg'
const RECORD_ID = '0b6c1f60-1f1e-4c55-9a70-1b8e3a7e9d21'

function record(overrides: Partial<EvidenceRecordDto> = {}): EvidenceRecordDto {
  return {
    id: RECORD_ID,
    pointId: null,
    originalName: UNICODE_NAME,
    contentType: 'application/octet-stream',
    bytes: 262144,
    sha256: 'a'.repeat(64),
    status: 'ready',
    error: null,
    createdAt: '2026-11-28T00:00:00.000Z',
    orgId: 'org-root',
    createdBy: null,
    mark: { clearance: 'routine', categories: [] },
    contentPath: `/evidence/${RECORD_ID}/content`,
    ...overrides,
  }
}

describe('证据标记', () => {
  const scope = (
    permissions: CallerScope['roles'][number]['permissions'],
    clearance: CallerScope['roles'][number]['clearance'],
  ): CallerScope => ({
    scopeKind: 'orgAffiliation',
    scopeId: 'scope-1',
    dataScope: 'all',
    roles: [{ id: 'role-1', code: 'role-1', permissions, clearance, categories: clearance === 'routine' ? [] : ['clue'] }],
    orgs: [],
  })

  it('所选作用域的同一角色持有 mark:assign 且许可盖住当前标记时才出现 evidence-mark', () => {
    const noopAssign = (): Promise<string | null> => Promise.resolve(null)
    const { rerender } = render(
      <EvidenceDetails
        record={record()}
        scope={scope(['evidence:read', 'mark:assign'], 'routine')}
        onAssignMark={noopAssign}
      />,
    )
    expect(screen.getByTestId('evidence-mark')).toBeInTheDocument()

    rerender(
      <EvidenceDetails record={record()} scope={scope(['evidence:read'], 'controlled')} onAssignMark={noopAssign} />,
    )
    expect(screen.queryByTestId('evidence-mark')).not.toBeInTheDocument()

    rerender(
      <EvidenceDetails
        record={record({ mark: { clearance: 'restricted', categories: ['parcel'] } })}
        scope={scope(['mark:assign'], 'restricted')}
        onAssignMark={noopAssign}
      />,
    )
    expect(screen.queryByTestId('evidence-mark')).not.toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('EvidenceDetails（同源文件证据展示）', () => {
  it('unicode 文件名原样展示；点击下载带访问令牌取内容字节并由页面保存', async () => {
    rememberAccessToken('access-from-memory')
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const seen: Array<{ url: string; authorization: string | null }> = []
    const saved: Array<{ href: string; download: string }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init)
        seen.push({ url: request.url, authorization: request.headers.get('authorization') })
        return new Response(bytes, { status: 200 })
      }),
    )
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:saved-evidence')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const realClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function click() {
      saved.push({ href: this.href, download: this.download })
    }

    try {
      render(<EvidenceDetails record={record()} />)
      expect(screen.getByTestId('evidence-file-name')).toHaveTextContent(UNICODE_NAME)
      const control = screen.getByTestId('evidence-download')
      expect(control.getAttribute('href')).not.toBe(`/evidence/${RECORD_ID}/content`)
      expect(document.body.innerHTML).not.toContain('rustfs')
      expect(document.body.innerHTML).not.toContain('9000')
      expect(document.body.innerHTML).not.toContain('access-from-memory')

      fireEvent.click(control)

      await waitFor(() => expect(seen).toHaveLength(1))
      expect(seen[0]).toEqual({
        url: `${window.location.origin}/evidence/${RECORD_ID}/content`,
        authorization: 'Bearer access-from-memory',
      })
      expect(saved).toEqual([{ href: 'blob:saved-evidence', download: UNICODE_NAME }])
      expect(createObjectURL).toHaveBeenCalledTimes(1)
    } finally {
      HTMLAnchorElement.prototype.click = realClick
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('ready 状态展示 sha256 与字节数；pending 显示处理中', () => {
    render(<EvidenceDetails record={record()} />)
    expect(screen.getByText('256.0 KiB')).toBeInTheDocument()
    expect(screen.getByText('aaaaaaaaaaaa…')).toBeInTheDocument()
    cleanup()

    render(<EvidenceDetails record={record({ status: 'pending', bytes: null, sha256: null })} />)
    expect(screen.getByText('后台处理中')).toBeInTheDocument()
    expect(screen.queryByText(/pending/)).not.toBeInTheDocument()
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('下载被拒时给提示，不静默，也不保存任何字节', async () => {
    rememberAccessToken('access-from-memory')
    const saved: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: '记录不存在或已被他人改动' }), {
            status: 404,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:never')
    const realClick = HTMLAnchorElement.prototype.click
    HTMLAnchorElement.prototype.click = function click() {
      saved.push(this.href)
    }
    try {
      render(<EvidenceDetails record={record()} />)
      fireEvent.click(screen.getByTestId('evidence-download'))

      expect(await screen.findByTestId('evidence-download-error')).toHaveTextContent('记录不存在或已被他人改动')
      expect(saved).toEqual([])
      expect(accessToken()).toBe('access-from-memory')
    } finally {
      HTMLAnchorElement.prototype.click = realClick
    }
  }, SLOW_QEMU_TIMEOUT_MS)

  it('下载遇到令牌失效且刷新失败时回登录页并留下提示', async () => {
    vi.stubGlobal('BroadcastChannel', SilentChannel)
    rememberAccessToken('expired-access')
    window.history.replaceState(null, '', '/')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ message: '登录失败' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )
    render(<EvidenceDetails record={record()} />)
    fireEvent.click(screen.getByTestId('evidence-download'))

    await waitFor(() => expect(window.location.pathname).toBe('/login'))
    expect(accessToken()).toBeNull()
    expect(loginNotice('business')).toBe('登录状态已失效，请重新登录。')
  }, SLOW_QEMU_TIMEOUT_MS)

  it('failed 状态展示契约内的通用错误文案（不含内部地址）', () => {
    render(
      <EvidenceDetails
        record={record({ status: 'failed', error: '证据处理失败：无法读取或校验对象' })}
      />,
    )
    expect(screen.getByText('failed')).toBeInTheDocument()
    expect(screen.getByText('证据处理失败：无法读取或校验对象')).toBeInTheDocument()
    expect(document.body.innerHTML).not.toContain('rustfs')
  }, SLOW_QEMU_TIMEOUT_MS)
})

const PENDING_ID = '7c1e0a20-6b44-4d11-9c30-2a9f0b1c8e77'

function pendingRecord(id = PENDING_ID): EvidenceRecordDto {
  return record({
    id,
    status: 'pending',
    bytes: null,
    sha256: null,
    contentPath: `/evidence/${id}/content`,
  })
}

/** 同一条记录的终态形态：worker 回写了字节数与 sha256。 */
function readyRecord(id = PENDING_ID): EvidenceRecordDto {
  return record({
    id,
    status: 'ready',
    bytes: 262144,
    sha256: 'a'.repeat(64),
    contentPath: `/evidence/${id}/content`,
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('证据处理状态轮询', () => {
  function installPendingFetch(): { reads: () => number } {
    let reads = 0
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/evidence') {
        return new Response(JSON.stringify(pendingRecord()), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (path === `/evidence/${PENDING_ID}`) {
        reads += 1
        return new Response(JSON.stringify(pendingRecord()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    }
    setApiFetch(fetchImpl)
    return { reads: () => reads }
  }

  async function upload(): Promise<void> {
    const { container } = render(
      <WebProviders store={createAppStore()}>
        <EvidencePanel pollIntervalMs={20} />
      </WebProviders>,
    )
    const input = container.querySelector<HTMLInputElement>('input[type="file"]')
    expect(input).not.toBeNull()
    fireEvent.change(input!, {
      target: { files: [new File([new Uint8Array([1])], 'a.txt')] },
    })
    fireEvent.click(screen.getByText('上传并入队'))
  }

  /** 上传先给 pending，第一次读状态就回终态：用来观察终态之后还有没有新的请求。 */
  function installReadyFetch(): { reads: () => number } {
    let reads = 0
    const fetchImpl: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const path = new URL(request.url).pathname
      if (path === '/evidence') {
        return new Response(JSON.stringify(pendingRecord()), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (path === `/evidence/${PENDING_ID}`) {
        reads += 1
        return new Response(JSON.stringify(readyRecord()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response('{}', { status: 404 })
    }
    setApiFetch(fetchImpl)
    return { reads: () => reads }
  }

  it('pending 时最多请求 40 次，第 41 次不会发出', async () => {
    vi.useFakeTimers()
    const pending = installPendingFetch()
    await upload()

    for (let step = 0; step < 45 && pending.reads() < 40; step += 1) {
      await vi.advanceTimersByTimeAsync(20)
    }
    expect(pending.reads()).toBe(40)
    await vi.advanceTimersByTimeAsync(20 * 5)
    expect(pending.reads()).toBe(40)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('页面隐藏时不再请求处理状态，重新可见后继续，仍不超过 40 次', async () => {
    vi.useFakeTimers()
    let hidden = false
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
    const pending = installPendingFetch()
    await upload()

    for (let step = 0; step < 5 && pending.reads() === 0; step += 1) {
      await vi.advanceTimersByTimeAsync(20)
    }
    expect(pending.reads()).toBeGreaterThan(0)
    const beforeHide = pending.reads()
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(20 * 5)
    expect(pending.reads()).toBe(beforeHide)

    hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    for (let step = 0; step < 45 && pending.reads() < 40; step += 1) {
      await vi.advanceTimersByTimeAsync(20)
    }
    expect(pending.reads()).toBe(40)
    await vi.advanceTimersByTimeAsync(20 * 5)
    expect(pending.reads()).toBe(40)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('证据进入终态后不再发出新的轮询请求', async () => {
    // 用真实计时器：终态要靠 React 提交后 effect 清理才停得下来，假计时器会把清理挡在队列外。
    const ready = installReadyFetch()
    await upload()

    await waitFor(() => expect(screen.getByTestId('evidence-status')).toHaveAttribute('data-status', 'ready'), {
      timeout: 5000,
    })
    // 给终态后的清理留出时间：这段时间里读数允许停在最后一个请求上。
    await sleep(200)
    const settled = ready.reads()
    expect(settled).toBeGreaterThan(0)

    await sleep(300)
    expect(ready.reads()).toBe(settled)
  }, SLOW_QEMU_TIMEOUT_MS)
})