// Markdown 安全预览（#206 / SPEC §9.1）：支持标题/段落/列表/粗斜体/引用/行内代码/代码块/GFM 表格/链接；
// 不渲染原始 HTML、不渲染图片（避免外链请求）；链接新窗口打开并带 rel="noopener noreferrer"。
import { describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach } from 'vitest'
import { MarkdownPreview } from '../src/workbench/workspace/MarkdownPreview.js'

afterEach(() => {
  cleanup()
})

describe('MarkdownPreview 安全预览', () => {
  it('渲染标题、段落、粗体、斜体、行内代码、引用、代码块与有序/无序列表', () => {
    const markdown = [
      '# 核查材料',
      '',
      '## 线索基本情况',
      '',
      '这是 **加粗** 与 *斜体* 以及 `行内代码` 段落。',
      '',
      '> 引用说明：请核对现场。',
      '',
      '- 要点一',
      '- 要点二',
      '',
      '1. 步骤一',
      '2. 步骤二',
      '',
      '```js',
      'const **not bold** = 1',
      '```',
    ].join('\n')
    const { container } = render(<MarkdownPreview markdown={markdown} />)
    // 页面唯一 h1 归页面标题；预览标题从 h3 起映射
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull()
    expect(screen.getByRole('heading', { level: 3, name: '核查材料' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 4, name: '线索基本情况' })).toBeInTheDocument()

    expect(container.querySelector('strong')?.textContent).toBe('加粗')
    expect(container.querySelector('em')?.textContent).toBe('斜体')
    expect(container.querySelector('code')?.textContent).toBe('行内代码')

    const quote = container.querySelector('blockquote')
    expect(quote?.textContent).toContain('引用说明：请核对现场。')

    const unordered = container.querySelector('ul')
    expect(within(unordered as HTMLElement).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '要点一',
      '要点二',
    ])
    const ordered = container.querySelector('ol')
    expect(within(ordered as HTMLElement).getAllByRole('listitem').map((item) => item.textContent)).toEqual([
      '步骤一',
      '步骤二',
    ])

    const pre = container.querySelector('pre')
    expect(pre?.textContent).toContain('const **not bold** = 1')
    // 代码块内不解析粗体
    expect(pre?.querySelector('strong')).toBeNull()
  })

  it('渲染 GFM 表格（表头/单元格）并支持单元格内行内格式', () => {
    const markdown = [
      '| 序号 | 核查事项 | 核查情况 | 备注 |',
      '| --- | :--- | ---: | --- |',
      '| 1 | 用地审批手续 | **未提供** | 待补充 |',
      '| 2 | 现场情况 | 与图斑一致 | |',
    ].join('\n')
    render(<MarkdownPreview markdown={markdown} />)
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      '序号',
      '核查事项',
      '核查情况',
      '备注',
    ])
    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(within(rows[1] as HTMLElement).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      '1',
      '用地审批手续',
      '未提供',
      '待补充',
    ])
    expect(rows[1]?.querySelector('strong')?.textContent).toBe('未提供')
    expect(within(rows[2] as HTMLElement).getAllByRole('cell').map((cell) => cell.textContent)).toEqual([
      '2',
      '现场情况',
      '与图斑一致',
      '',
    ])
  })

  it('链接一律新窗口打开并带 rel=noopener noreferrer；危险协议不生成链接', () => {
    const markdown =
      '参见 [规程原文](https://example.gov.cn/reg?q=1) 与 [危险链接](javascript:alert(1))。'
    const { container } = render(<MarkdownPreview markdown={markdown} />)
    const link = screen.getByRole('link', { name: '规程原文' })
    expect(link).toHaveAttribute('href', 'https://example.gov.cn/reg?q=1')
    expect(link).toHaveAttribute('target', '_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(screen.queryByRole('link', { name: '危险链接' })).toBeNull()
    expect(container.textContent).toContain('危险链接')
  })

  it('不渲染原始 HTML 与图片（按文本/提示降级，不产生 script/img 元素）', () => {
    const markdown = [
      '正文 <script>window.__xss = 1</script> 以及 <img src="https://evil.example/x.png" onerror="alert(1)">。',
      '',
      '<b>原始粗体标签</b>',
      '',
      '![现场照片](https://evil.example/photo.png)',
      '',
      '![带脚本的图片](javascript:alert(2))',
    ].join('\n')
    const { container } = render(<MarkdownPreview markdown={markdown} />)
    expect(container.querySelector('script')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('b')).toBeNull()
    expect(container.textContent).toContain('<script>window.__xss = 1</script>')
    expect(container.textContent).toContain('<b>原始粗体标签</b>')
    expect(container.textContent).toContain('现场照片')
    expect(container.textContent).toMatch(/图片/)
    // 图片语法不生成外链图片请求，也不应变成可点击外链
    expect(container.querySelectorAll('a')).toHaveLength(0)
  })

  it('块级元素混排与空内容安全处理', () => {
    const markdown = ['## 标题', '', '第一段', '第二行', '', '---', '', '结尾段'].join('\n')
    const { container } = render(<MarkdownPreview markdown={markdown} />)
    expect(container.textContent).toContain('第一段')
    expect(container.textContent).toContain('结尾段')
    expect(container.querySelector('hr')).not.toBeNull()

    cleanup()
    const empty = render(<MarkdownPreview markdown={'   \n\n'} />)
    expect(empty.container.textContent?.trim()).toBe('')
  })
})
