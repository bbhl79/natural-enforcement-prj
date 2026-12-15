// 画廊是开发态对照页；至少保证它能渲染，不需要真实的 API。
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { WebProviders } from '../src/lib/root.js'
import { DesignGallery } from '../src/ui/DesignGallery.js'

describe('设计画廊', () => {
  it('同页展示 token 色板与两种外壳', () => {
    render(
      <WebProviders>
        <DesignGallery />
      </WebProviders>,
    )
    expect(screen.getByRole('heading', { name: '设计系统画廊' })).toBeInTheDocument()
    expect(screen.getByText('认证外壳 · AuthLayout')).toBeInTheDocument()
    expect(screen.getByText('管理外壳 · AppShell')).toBeInTheDocument()
    expect(screen.getByText('业务外壳 · AppShell（无侧栏）')).toBeInTheDocument()
    const skipLinks = screen.getAllByRole('link', { name: '跳到主要内容' })
    expect(skipLinks).toHaveLength(2)
    const targets = skipLinks.map((link) => {
      const href = link.getAttribute('href') ?? ''
      expect(href.startsWith('#')).toBe(true)
      return document.getElementById(href.slice(1))
    })
    expect(new Set(targets.map((target) => target?.id)).size).toBe(2)
    for (const target of targets) {
      expect(target?.tagName).toBe('MAIN')
      expect(target).toHaveAttribute('tabindex', '-1')
    }
  })
})