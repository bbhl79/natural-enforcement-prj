// 共用 AppShell 跳过链接（#197）：首个可聚焦元素，平时视觉隐藏、聚焦可见，目标 main。
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AppShell } from '../src/ui/AppShell.js'

afterEach(cleanup)

function focusableElements(root: Element): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  )
}

describe('AppShell 跳过链接', () => {
  it.each([
    ['admin', [{ key: 'orgs', path: '/admin/orgs', label: '组织架构' }]],
    ['business', []],
  ] as const)('%s 外壳首个可聚焦元素是「跳到主要内容」，目标 main 带 id 与 tabindex=-1', (portal, menus) => {
    const { container } = render(
      <AppShell portal={portal} menus={menus}>
        <h1>页面标题</h1>
      </AppShell>,
    )
    const shell = screen.getByTestId(portal === 'admin' ? 'admin-shell' : 'business-shell')
    const skip = screen.getByRole('link', { name: '跳到主要内容' })
    const main = container.querySelector('main')

    expect(shell.firstElementChild).toBe(skip)
    expect(focusableElements(shell)[0]).toBe(skip)
    expect(main).not.toBeNull()
    expect(main?.id).not.toBe('')
    expect(skip).toHaveAttribute('href', `#${main?.id}`)
    expect(main).toHaveAttribute('tabindex', '-1')
    expect(screen.getByRole('main')).toBe(main)
  })

  it('同页多个外壳（设计画廊）的 main id 与跳过链接目标不重复', () => {
    render(
      <>
        <AppShell portal="admin">
          <p>管理内容</p>
        </AppShell>
        <AppShell portal="business">
          <p>业务内容</p>
        </AppShell>
      </>,
    )
    const links = screen.getAllByRole('link', { name: '跳到主要内容' })
    const targets = links.map((link) => {
      const href = link.getAttribute('href') ?? ''
      expect(href.startsWith('#')).toBe(true)
      return href.slice(1)
    })
    expect(new Set(targets).size).toBe(2)
    for (const id of targets) {
      const target = document.getElementById(id)
      expect(target?.tagName).toBe('MAIN')
      expect(target).toHaveAttribute('tabindex', '-1')
    }
  })
})
