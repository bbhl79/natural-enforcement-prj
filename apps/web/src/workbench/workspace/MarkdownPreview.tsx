// Markdown 安全预览（#206 / SPEC §9.1）：
// 支持标题、段落、有序/无序列表、粗斜体、引用、行内代码、代码块、GFM 表格、链接；
// 不渲染原始 HTML（React 文本节点转义，绝不使用 dangerouslySetInnerHTML）；
// 链接一律新窗口打开并带 rel="noopener noreferrer"；不渲染图片语法（降级为文本提示，不产生外链请求）。
import { Fragment, useMemo, type ReactNode } from 'react'

interface HeadingBlock {
  readonly type: 'heading'
  readonly level: 3 | 4 | 5 | 6
  readonly text: string
}
interface ParagraphBlock {
  readonly type: 'paragraph'
  readonly text: string
}
interface CodeBlock {
  readonly type: 'code'
  readonly code: string
}
interface BlockquoteBlock {
  readonly type: 'blockquote'
  readonly text: string
}
interface ListBlock {
  readonly type: 'list'
  readonly ordered: boolean
  readonly items: string[]
}
interface TableBlock {
  readonly type: 'table'
  readonly headers: string[]
  readonly rows: string[][]
}
interface RuleBlock {
  readonly type: 'hr'
}
type MarkdownBlock = HeadingBlock | ParagraphBlock | CodeBlock | BlockquoteBlock | ListBlock | TableBlock | RuleBlock

const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/
const HR_RE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/
const BLOCKQUOTE_RE = /^\s{0,3}>\s?(.*)$/
const UNORDERED_RE = /^\s{0,3}[-*+]\s+(.*)$/
const ORDERED_RE = /^\s{0,3}\d+[.)]\s+(.*)$/
const TABLE_SEPARATOR_CELL_RE = /^:?-{3,}:?$/

function splitTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1)
  return trimmed.split('|').map((cell) => cell.trim())
}

function isTableSeparator(line: string): boolean {
  if (!line.includes('|')) return false
  const cells = splitTableRow(line)
  return cells.length > 0 && cells.every((cell) => TABLE_SEPARATOR_CELL_RE.test(cell))
}

function isBlockStart(line: string): boolean {
  return (
    FENCE_RE.test(line) ||
    HEADING_RE.test(line) ||
    HR_RE.test(line) ||
    BLOCKQUOTE_RE.test(line) ||
    UNORDERED_RE.test(line) ||
    ORDERED_RE.test(line)
  )
}

function lineAt(lines: readonly string[], index: number): string {
  return lines[index] ?? ''
}

function parseMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: MarkdownBlock[] = []
  let index = 0

  while (index < lines.length) {
    const line = lineAt(lines, index)
    if (line.trim() === '') {
      index += 1
      continue
    }

    const fence = FENCE_RE.exec(line)
    if (fence) {
      const markerChar = (fence[1] ?? '```').charAt(0)
      const markerLength = (fence[1] ?? '```').length
      const codeLines: string[] = []
      index += 1
      while (index < lines.length) {
        const candidate = lineAt(lines, index)
        const trimmed = candidate.trim()
        if (
          trimmed.length >= markerLength &&
          trimmed.split('').every((char) => char === markerChar)
        ) {
          index += 1
          break
        }
        codeLines.push(candidate)
        index += 1
      }
      blocks.push({ type: 'code', code: codeLines.join('\n') })
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      const depth = (heading[1] ?? '#').length
      const level = Math.min(6, Math.max(3, depth + 2)) as 3 | 4 | 5 | 6
      blocks.push({ type: 'heading', level, text: heading[2] ?? '' })
      index += 1
      continue
    }

    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' })
      index += 1
      continue
    }

    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = []
      while (index < lines.length) {
        const match = BLOCKQUOTE_RE.exec(lineAt(lines, index))
        if (!match) break
        quoteLines.push(match[1] ?? '')
        index += 1
      }
      blocks.push({ type: 'blockquote', text: quoteLines.join('\n') })
      continue
    }

    if (line.includes('|') && isTableSeparator(lineAt(lines, index + 1))) {
      const headers = splitTableRow(line)
      let cursor = index + 2
      const rows: string[][] = []
      while (cursor < lines.length) {
        const rowLine = lineAt(lines, cursor)
        if (rowLine.trim() === '' || !rowLine.includes('|')) break
        if (FENCE_RE.test(rowLine) || HEADING_RE.test(rowLine) || BLOCKQUOTE_RE.test(rowLine)) break
        const cells = splitTableRow(rowLine)
        rows.push(
          Array.from({ length: headers.length }, (_, cellIndex) => cells[cellIndex] ?? ''),
        )
        cursor += 1
      }
      blocks.push({ type: 'table', headers, rows })
      index = cursor
      continue
    }

    const unordered = UNORDERED_RE.exec(line)
    if (unordered) {
      const items: string[] = []
      while (index < lines.length) {
        const match = UNORDERED_RE.exec(lineAt(lines, index))
        if (!match) break
        items.push(match[1] ?? '')
        index += 1
      }
      blocks.push({ type: 'list', ordered: false, items })
      continue
    }

    const ordered = ORDERED_RE.exec(line)
    if (ordered) {
      const items: string[] = []
      while (index < lines.length) {
        const match = ORDERED_RE.exec(lineAt(lines, index))
        if (!match) break
        items.push(match[1] ?? '')
        index += 1
      }
      blocks.push({ type: 'list', ordered: true, items })
      continue
    }

    const paragraphLines: string[] = [line]
    index += 1
    while (index < lines.length) {
      const candidate = lineAt(lines, index)
      if (candidate.trim() === '' || isBlockStart(candidate)) break
      if (candidate.includes('|') && isTableSeparator(lineAt(lines, index + 1))) break
      paragraphLines.push(candidate)
      index += 1
    }
    blocks.push({ type: 'paragraph', text: paragraphLines.join('\n') })
  }

  return blocks
}

function hasControlCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function isSafeHref(raw: string): boolean {
  const value = raw.trim()
  if (value.length === 0) return false
  if (hasControlCharacters(value)) return false
  const lower = value.toLowerCase()
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('file:')
  ) {
    return false
  }
  const colon = value.indexOf(':')
  const delimiter = value.search(/[/?#]/)
  if (colon !== -1 && (delimiter === -1 || colon < delimiter)) {
    return /^(https?|mailto|tel):/i.test(value)
  }
  return true
}

interface InlinePattern {
  readonly kind: 'code' | 'image' | 'link' | 'bold' | 'italic'
  readonly regex: RegExp
}

const INLINE_PATTERNS: readonly InlinePattern[] = [
  { kind: 'code', regex: /`([^`\n]+)`/ },
  { kind: 'image', regex: /!\[([^\]]*)\]\(([^)]*)\)/ },
  { kind: 'link', regex: /\[([^\]]+)\]\(([^)]*)\)/ },
  { kind: 'bold', regex: /\*\*([\s\S]+?)\*\*/ },
  { kind: 'bold', regex: /__([\s\S]+?)__/ },
  { kind: 'italic', regex: /\*([^*\n]+)\*/ },
  { kind: 'italic', regex: /(?<!\w)_([^_\n]+)_(?!\w)/ },
]

interface InlineMatch {
  readonly pattern: InlinePattern
  readonly match: RegExpExecArray
}

function findInlineMatch(text: string): InlineMatch | null {
  let best: InlineMatch | null = null
  for (const pattern of INLINE_PATTERNS) {
    const regex = new RegExp(pattern.regex.source)
    const match = regex.exec(text)
    if (!match) continue
    if (
      best === null ||
      match.index < best.match.index ||
      (match.index === best.match.index && match[0].length > best.match[0].length)
    ) {
      best = { pattern, match }
    }
  }
  return best
}

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = []
  let cursor = 0
  let counter = 0

  while (cursor < text.length) {
    const remaining = text.slice(cursor)
    const found = findInlineMatch(remaining)
    if (!found) {
      nodes.push(remaining)
      break
    }
    const { pattern, match } = found
    if (match.index > 0) {
      nodes.push(remaining.slice(0, match.index))
    }
    const key = `${keyPrefix}-${counter}`
    counter += 1

    switch (pattern.kind) {
      case 'code': {
        nodes.push(
          <code key={key} className="ne-md-inline-code">
            {match[1] ?? ''}
          </code>,
        )
        break
      }
      case 'image': {
        const alt = (match[1] ?? '').trim()
        nodes.push(
          <span key={key} className="ne-md-image-fallback">
            {alt.length > 0 ? `[图片未渲染：${alt}]` : '[图片未渲染]'}
          </span>,
        )
        break
      }
      case 'link': {
        const label = match[1] ?? ''
        const href = match[2] ?? ''
        nodes.push(
          <Fragment key={key}>
            {isSafeHref(href) ? (
              <a
                href={href.trim()}
                target="_blank"
                rel="noopener noreferrer"
                className="ne-md-link"
              >
                {renderInline(label, `${key}-label`)}
              </a>
            ) : (
              <span className="ne-md-link-blocked">{renderInline(label, `${key}-label`)}</span>
            )}
          </Fragment>,
        )
        break
      }
      case 'bold': {
        nodes.push(
          <strong key={key}>{renderInline(match[1] ?? '', `${key}-bold`)}</strong>,
        )
        break
      }
      case 'italic': {
        nodes.push(<em key={key}>{renderInline(match[1] ?? '', `${key}-em`)}</em>)
        break
      }
      default:
        break
    }

    cursor += match.index + match[0].length
  }

  return nodes
}

function renderBlock(block: MarkdownBlock, index: number): ReactNode {
  const key = `block-${index}`
  switch (block.type) {
    case 'heading': {
      const HeadingTag = `h${block.level}` as 'h3' | 'h4' | 'h5' | 'h6'
      return (
        <HeadingTag key={key} className="ne-md-heading">
          {renderInline(block.text, `${key}-h`)}
        </HeadingTag>
      )
    }
    case 'paragraph':
      return (
        <p key={key} className="ne-md-paragraph">
          {renderInline(block.text, `${key}-p`)}
        </p>
      )
    case 'code':
      return (
        <pre key={key} className="ne-md-code">
          <code>{block.code}</code>
        </pre>
      )
    case 'blockquote':
      return (
        <blockquote key={key} className="ne-md-quote">
          {renderInline(block.text, `${key}-q`)}
        </blockquote>
      )
    case 'list': {
      const ListTag = block.ordered ? 'ol' : 'ul'
      return (
        <ListTag key={key} className="ne-md-list">
          {block.items.map((item, itemIndex) => (
            <li key={`${key}-li-${itemIndex}`}>{renderInline(item, `${key}-li-${itemIndex}`)}</li>
          ))}
        </ListTag>
      )
    }
    case 'table':
      return (
        <div key={key} className="ne-md-table-wrap">
          <table className="ne-md-table">
            <thead>
              <tr>
                {block.headers.map((header, cellIndex) => (
                  <th key={`${key}-th-${cellIndex}`} scope="col">
                    {renderInline(header, `${key}-th-${cellIndex}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={`${key}-tr-${rowIndex}`}>
                  {row.map((cell, cellIndex) => (
                    <td
                      key={`${key}-td-${rowIndex}-${cellIndex}`}
                      data-label={block.headers[cellIndex] ?? undefined}
                    >
                      {renderInline(cell, `${key}-td-${rowIndex}-${cellIndex}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'hr':
      return <hr key={key} className="ne-md-hr" />
    default:
      return null
  }
}

export interface MarkdownPreviewProps {
  readonly markdown: string
  readonly className?: string
}

export function MarkdownPreview({ markdown, className }: MarkdownPreviewProps) {
  const blocks = useMemo(() => parseMarkdownBlocks(markdown), [markdown])
  return (
    <div
      className={className ? `ne-md-preview ${className}` : 'ne-md-preview'}
      data-testid="markdown-preview"
    >
      {blocks.map((block, index) => renderBlock(block, index))}
    </div>
  )
}
