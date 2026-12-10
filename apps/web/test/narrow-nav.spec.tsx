// 窄屏菜单（#152 界面反馈）：菜单项在任何宽度都要有看得见、读得出的名称。
// jsdom 不套样式表，所以除了渲染断言，再静态核对样式表没有把标签藏掉。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AppShell } from '../src/ui/AppShell.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

// vitest 的 jsdom 环境里按包目录定位源码（与 design-system.spec.ts 同一口径）。
const webRoot =
  [process.cwd(), join(process.cwd(), 'apps', 'web')].find((dir) =>
    existsSync(join(dir, 'src', 'session')),
  ) ?? process.cwd()

afterEach(cleanup)

describe('窄屏菜单的标签', () => {
  it('样式表在任何断点都不把菜单标签 display: none', () => {
    const css = readFileSync(join(webRoot, 'src', 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(/\.ne-shell__nav-label[^{}]*\{[^}]*display:\s*none/.test(css)).toBe(false)
  })

  it('每个菜单项的可访问名称来自文字标签，图标本身不算名称', () => {
    render(
      <AppShell
        portal="admin"
        navTestId="admin-menu"
        menus={[
          {
            key: '/admin/orgs',
            path: '/admin/orgs',
            label: '组织架构',
            testId: 'menu-orgs',
            group: '组织与权限',
            icon: <span>图</span>,
          },
          {
            key: '/admin/sessions',
            path: '/admin/sessions',
            label: '会话管理',
            testId: 'menu-sessions',
            group: '安全审计',
            icon: <span>图</span>,
          },
        ]}
      >
        内容
      </AppShell>,
    )
    const orgs = screen.getByTestId('menu-orgs')
    const sessions = screen.getByTestId('menu-sessions')
    expect(orgs).toHaveAccessibleName('组织架构')
    expect(sessions).toHaveAccessibleName('会话管理')
    expect(orgs).toHaveTextContent('组织架构')
    expect(sessions).toHaveTextContent('会话管理')
  }, SLOW_QEMU_TIMEOUT_MS)
})
