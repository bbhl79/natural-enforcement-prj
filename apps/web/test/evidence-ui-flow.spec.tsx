// 真实 UI 同源证据旅程（#69）：渲染 EvidencePanel → 选择 unicode 文件 → 上传 →
// 轮询 pending→ready → 展示 sha256 与同源下载链接。
// 默认跳过；devenv/test/evidence-ui-smoke.sh 在 `devenv up` + `devenv web` 后以
// EVIDENCE_UI_BASE_URL=http://web:4173 启用（浏览器同源路径经 vite preview proxy）。
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CallerScopesSchema } from '@ne/contracts'
import { signInField } from '@ne/auth-testkit'
import { setApiBaseUrlOverride, setApiFetch } from '../src/api.js'
import EvidencePanel from '../src/components/EvidencePanel.js'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'

const BASE_URL = process.env.EVIDENCE_UI_BASE_URL
const describeLive = BASE_URL ? describe : describe.skip

beforeAll(() => {
  if (BASE_URL) setApiBaseUrlOverride(BASE_URL)
})

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
})

describeLive('真实 UI 同源证据往返（浏览器路径）', () => {
  it('选择 unicode 文件 → 上传 → worker ready → 页面带访问令牌保存字节且 sha256 一致', async () => {
    const sessionDir = await mkdtemp(join(tmpdir(), 'ne-evidence-ui-'))
    const session = await signInField({
      baseUrl: BASE_URL!,
      database: 'evidence-ui',
      fetch: (input, init) => fetch(input, init),
      clock: { now: () => Date.now() },
      sessionDir,
    })
    rememberAccessToken(session.accessToken)
    setApiFetch(async (input, init) => {
      const request = new Request(input, init)
      if (!request.headers.has('authorization')) {
        request.headers.set('authorization', `Bearer ${session.accessToken}`)
      }
      return fetch(request)
    })

    // #165 起证据上传必须点名作用域与所属组织；从真实 /auth/scopes 取回并显式传给面板。
    const scopesResponse = await fetch(new URL('/auth/scopes', BASE_URL!), {
      headers: { authorization: `Bearer ${session.accessToken}` },
    })
    expect(scopesResponse.status).toBe(200)
    const { scopes } = CallerScopesSchema.parse(await scopesResponse.json())

    const store = createAppStore()
    const { container } = render(
      <WebProviders store={store}>
        <EvidencePanel scopes={scopes} />
      </WebProviders>,
    )
    const scopeSelect = screen.getByTestId('evidence-scope') as HTMLSelectElement
    await waitFor(() => expect(scopeSelect.value).not.toBe(''))
    const orgSelect = screen.getByTestId('evidence-org') as HTMLSelectElement
    const rootOrg =
      Array.from(orgSelect.options).find((option) =>
        option.textContent?.includes('广州市规划和自然资源局'),
      ) ?? orgSelect.options[1]
    expect(rootOrg).toBeDefined()
    fireEvent.change(orgSelect, { target: { value: rootOrg!.value } })
    expect(orgSelect.value).toBe(rootOrg!.value)

    const payload = new TextEncoder().encode(`ui-evidence-${Date.now()}`)
    const expectedSha = createHash('sha256').update(payload).digest('hex')
    const name = '广州市界面证据（2026）.txt'

    const input = container.querySelector<HTMLInputElement>('input[type="file"]')
    expect(input).not.toBeNull()
    fireEvent.change(input!, {
      target: { files: [new File([payload], name, { type: 'application/octet-stream' })] },
    })

    fireEvent.click(await screen.findByText('上传并入队'))

    const nameEl = await screen.findByTestId('evidence-file-name', {}, { timeout: 20_000 })
    expect(nameEl).toHaveTextContent(name)

    await waitFor(
      () => expect(screen.getByText('ready（sha256 已回写）')).toBeInTheDocument(),
      { timeout: 20_000 },
    )

    // 下载现在是带访问令牌取字节的按钮（#165），不挂内容地址 href，也不渲染内部存储地址。
    const control = screen.getByTestId('evidence-download')
    expect(control.tagName).toBe('BUTTON')
    expect(control).not.toHaveAttribute('href')
    expect(container.innerHTML).not.toMatch(/\/evidence\/[^/]+\/content/)
    expect(container.innerHTML).not.toContain('rustfs')
    expect(container.innerHTML).not.toContain('9000')
    expect(container.innerHTML).not.toContain(session.accessToken)

    const saved: Blob[] = []
    const realClick = HTMLAnchorElement.prototype.click
    const realCreate = URL.createObjectURL
    URL.createObjectURL = (blob: Blob) => {
      saved.push(blob)
      return 'blob:evidence-ui'
    }
    HTMLAnchorElement.prototype.click = function click() {}
    try {
      fireEvent.click(control)
      await waitFor(() => expect(saved).toHaveLength(1))
    } finally {
      HTMLAnchorElement.prototype.click = realClick
      URL.createObjectURL = realCreate
      await rm(sessionDir, { recursive: true, force: true })
    }
    const downloaded = new Uint8Array(await saved[0]!.arrayBuffer())
    expect(createHash('sha256').update(downloaded).digest('hex')).toBe(expectedSha)

    const recordId =
      container.textContent?.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0] ?? ''
    console.log(JSON.stringify({ recordId, contentPath: `/evidence/${recordId}/content` }))
  }, 30_000)
})