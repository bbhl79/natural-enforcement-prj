// 核查要点表组件测试（#207 / WB-DELIV-03、WB-A11Y-11、WB-A11Y-02）：
// - 预览按所在容器实际可用宽度降级：≥560px 四列表格，<560px 或右栏/抽屉逐行卡片；
// - 预览带 data-label、真实表头语义关联、序号自动生成不入库；
// - 固定列编辑：只含核查事项/核查情况/备注纯文本输入框，行内删除可访问名称含行号；
// - 添加/删除行可纯键盘操作、编辑按行优先 Tab 顺序、100 行上限与 500 字单元格限制。
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { DeliverableTableContent, DeliverableTableRow } from '@ne/contracts'
import { DELIVERABLE_TABLE_CELL_MAX, DELIVERABLE_TABLE_ROW_MAX } from '@ne/contracts'
import {
  VERIFICATION_POINTS_TABLE_COLUMNS,
  VERIFICATION_TABLE_MIN_WIDTH,
  VerificationPointsEditor,
  VerificationPointsPreview,
} from '../src/workbench/workspace/VerificationPointsTable.js'

const ORIGINAL_RESIZE_OBSERVER = globalThis.ResizeObserver
let observers: TestResizeObserver[] = []

class TestResizeObserver {
  private readonly callback: ResizeObserverCallback
  private targets: Element[] = []

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback
    observers.push(this)
  }

  observe(target: Element): void {
    this.targets.push(target)
  }

  unobserve(target: Element): void {
    this.targets = this.targets.filter((item) => item !== target)
  }

  disconnect(): void {
    this.targets = []
  }

  emit(width: number): void {
    const entries = this.targets.map(
      (target) =>
        ({
          target,
          contentRect: {
            width,
            height: 0,
            top: 0,
            left: 0,
            bottom: 0,
            right: width,
            x: 0,
            y: 0,
            toJSON: () => ({}),
          },
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        }) as unknown as ResizeObserverEntry,
    )
    this.callback(entries, this as unknown as ResizeObserver)
  }
}

function stubContainerWidth(initialWidth: number): { setWidth: (width: number) => void } {
  observers = []
  let currentWidth = initialWidth
  class InitialWidthResizeObserver extends TestResizeObserver {
    override observe(target: Element): void {
      super.observe(target)
      this.emit(currentWidth)
    }
  }
  globalThis.ResizeObserver = InitialWidthResizeObserver as unknown as typeof ResizeObserver
  return {
    setWidth: (width: number) => {
      currentWidth = width
      for (const observer of observers) observer.emit(width)
    },
  }
}

afterEach(() => {
  cleanup()
  globalThis.ResizeObserver = ORIGINAL_RESIZE_OBSERVER
  observers = []
  vi.restoreAllMocks()
})

const tableContent: DeliverableTableContent = {
  kind: 'table',
  template: 'verification_points',
  rows: [
    { id: 'row-1', item: '用地审批手续', finding: '未提供', remark: '待补充' },
    { id: 'row-2', item: '现场情况', finding: '与图斑一致', remark: '' },
  ],
}

function cellTextsOfRow(row: HTMLElement): string[] {
  return within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent ?? '')
}

describe('核查要点表预览（WB-A11Y-11）', () => {
  it('固定列模板为 序号 / 核查事项 / 核查情况 / 备注，容器阈值 560px', () => {
    expect(VERIFICATION_TABLE_MIN_WIDTH).toBe(560)
    expect(VERIFICATION_POINTS_TABLE_COLUMNS.map((column) => column.label)).toEqual([
      '序号',
      '核查事项',
      '核查情况',
      '备注',
    ])
  })

  it('容器可用宽度 ≥560px 时渲染四列表格：真实表头关联、序号自动生成、单元格带 data-label', () => {
    stubContainerWidth(VERIFICATION_TABLE_MIN_WIDTH)
    render(<VerificationPointsPreview content={tableContent} />)

    const table = screen.getByRole('table', { name: '核查要点表' })
    const headers = within(table).getAllByRole('columnheader')
    expect(headers.map((header) => header.textContent)).toEqual([
      '序号',
      '核查事项',
      '核查情况',
      '备注',
    ])
    for (const header of headers) expect(header).toHaveAttribute('scope', 'col')

    const rows = within(table).getAllByRole('row')
    expect(rows).toHaveLength(3)
    expect(cellTextsOfRow(rows[1] as HTMLElement)).toEqual(['1', '用地审批手续', '未提供', '待补充'])
    expect(cellTextsOfRow(rows[2] as HTMLElement)).toEqual(['2', '现场情况', '与图斑一致', ''])

    const firstRowCells = within(rows[1] as HTMLElement).getAllByRole('cell')
    expect(firstRowCells.map((cell) => cell.getAttribute('data-label'))).toEqual([
      '序号',
      '核查事项',
      '核查情况',
      '备注',
    ])
    // 序号按行序自动生成且不来源于行数据
    expect(firstRowCells[0]?.textContent).toBe('1')
    expect(within(rows[2] as HTMLElement).getAllByRole('cell')[0]?.textContent).toBe('2')
    expect(screen.queryByRole('list', { name: '核查要点表' })).toBeNull()
  })

  it('容器可用宽度 <560px 时降级为逐行卡片，不渲染四列表格；卡片单元格带 data-label', () => {
    stubContainerWidth(VERIFICATION_TABLE_MIN_WIDTH - 1)
    render(<VerificationPointsPreview content={tableContent} />)

    expect(screen.queryByRole('table')).toBeNull()
    const list = screen.getByRole('list', { name: '核查要点表' })
    const cards = within(list).getAllByRole('listitem')
    expect(cards).toHaveLength(2)

    const first = cards[0] as HTMLElement
    expect(first.querySelector('[data-label="序号"]')?.textContent).toBe('1')
    expect(first.querySelector('[data-label="核查事项"]')?.textContent).toBe('用地审批手续')
    expect(first.querySelector('[data-label="核查情况"]')?.textContent).toBe('未提供')
    expect(first.querySelector('[data-label="备注"]')?.textContent).toBe('待补充')

    const second = cards[1] as HTMLElement
    expect(second.querySelector('[data-label="序号"]')?.textContent).toBe('2')
    expect(second.querySelector('[data-label="核查事项"]')?.textContent).toBe('现场情况')
  })

  it('宽度变化时在表格与卡片之间切换；forceCards 时即使宽度 ≥560px 仍用卡片', () => {
    const control = stubContainerWidth(800)
    const { rerender } = render(<VerificationPointsPreview content={tableContent} />)
    expect(screen.getByRole('table', { name: '核查要点表' })).toBeInTheDocument()

    act(() => control.setWidth(559))
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByRole('list', { name: '核查要点表' })).toBeInTheDocument()

    act(() => control.setWidth(560))
    expect(screen.getByRole('table', { name: '核查要点表' })).toBeInTheDocument()

    rerender(<VerificationPointsPreview content={tableContent} forceCards />)
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.getByRole('list', { name: '核查要点表' })).toBeInTheDocument()
  })

  it('空表预览显示空态占位', () => {
    stubContainerWidth(800)
    render(
      <VerificationPointsPreview
        content={{ kind: 'table', template: 'verification_points', rows: [] }}
      />,
    )
    expect(screen.getByText('暂无核查要点')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
  })
})

function EditorHarness({
  initialRows,
  onRows,
}: {
  initialRows: DeliverableTableRow[]
  onRows?: (rows: DeliverableTableRow[]) => void
}) {
  const [rows, setRows] = useState<DeliverableTableRow[]>(initialRows)
  return (
    <VerificationPointsEditor
      rows={rows}
      onChange={(next) => {
        setRows(next)
        onRows?.(next)
      }}
    />
  )
}

describe('核查要点表编辑（WB-DELIV-03、WB-A11Y-02）', () => {
  it('底部「添加一行」与行内「删除该行」：可删到 0 行、序号自动重排、删除名称含行号', () => {
    const seen: DeliverableTableRow[][] = []
    render(
      <EditorHarness
        initialRows={[
          { id: 'r1', item: '事项一', finding: '情况一', remark: '备注一' },
          { id: 'r2', item: '事项二', finding: '情况二', remark: '' },
        ]}
        onRows={(rows) => seen.push(rows)}
      />,
    )

    // 没有可编辑的序号输入框；序号为静态行序
    expect(screen.queryByLabelText(/序号/)).toBeNull()
    expect(document.querySelectorAll('input')).toHaveLength(6)
    for (const field of ['核查事项', '核查情况', '备注']) {
      const input = screen.getByLabelText(`第 1 行 ${field}`)
      expect(input).toHaveAttribute('type', 'text')
      expect(input).toHaveAttribute('maxlength', String(DELIVERABLE_TABLE_CELL_MAX))
    }
    expect(screen.getByLabelText('第 1 行 核查事项')).toHaveValue('事项一')
    expect(screen.getByLabelText('第 2 行 备注')).toHaveValue('')

    // 添加一行追加在末尾，新行空单元格且无序号字段，自动聚焦新行首输入框
    fireEvent.click(screen.getByRole('button', { name: '添加一行' }))
    expect(screen.getByLabelText('第 3 行 核查事项')).toHaveValue('')
    expect(screen.getByLabelText('第 3 行 核查事项')).toHaveFocus()
    const afterAdd = seen[seen.length - 1]!
    expect(afterAdd).toHaveLength(3)
    expect(afterAdd[2]).toMatchObject({ item: '', finding: '', remark: '' })
    expect(Object.keys(afterAdd[2]!).sort()).toEqual(['finding', 'id', 'item', 'remark'])
    expect(new Set(afterAdd.map((row) => row.id)).size).toBe(3)

    // 行内删除按钮可访问名称包含行号；删除第 2 行后行序自动重排
    const deleteButtons = screen.getAllByRole('button', { name: /删除该行（第 \d+ 行）/ })
    expect(deleteButtons.map((button) => button.textContent)).toEqual([
      '删除该行',
      '删除该行',
      '删除该行',
    ])
    expect(screen.getByRole('button', { name: '删除该行（第 2 行）' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除该行（第 2 行）' }))
    const afterDelete = seen[seen.length - 1]!
    expect(afterDelete.map((row) => row.item)).toEqual(['事项一', ''])
    // 原第 3 行变为第 2 行
    expect(screen.getByLabelText('第 2 行 核查事项')).toHaveValue('')
    expect(screen.queryByLabelText('第 3 行 核查事项')).toBeNull()

    // 编辑中允许删到 0 行
    fireEvent.click(screen.getByRole('button', { name: '删除该行（第 2 行）' }))
    fireEvent.click(screen.getByRole('button', { name: '删除该行（第 1 行）' }))
    expect(seen[seen.length - 1]).toEqual([])
    expect(screen.queryAllByRole('button', { name: /删除该行（第 \d+ 行）/ })).toHaveLength(0)
    expect(screen.getByText(/暂无核查要点/)).toBeInTheDocument()
    // 0 行仍可继续添加
    fireEvent.click(screen.getByRole('button', { name: '添加一行' }))
    expect(screen.getByLabelText('第 1 行 核查事项')).toHaveValue('')
    expect(seen[seen.length - 1]).toHaveLength(1)
  })

  it('单元格修改按字段回写纯文本；编辑按行优先 Tab 顺序；添加/删除为原生按钮可键盘聚焦', () => {
    const seen: DeliverableTableRow[][] = []
    const { container } = render(
      <EditorHarness
        initialRows={[
          { id: 'r1', item: '事项一', finding: '', remark: '' },
          { id: 'r2', item: '事项二', finding: '', remark: '' },
        ]}
        onRows={(rows) => seen.push(rows)}
      />,
    )

    fireEvent.change(screen.getByLabelText('第 1 行 核查情况'), {
      target: { value: '已核实现场' },
    })
    fireEvent.change(screen.getByLabelText('第 2 行 备注'), {
      target: { value: '待补充材料' },
    })
    const latest = seen[seen.length - 1]!
    expect(latest[0]).toEqual({
      id: 'r1',
      item: '事项一',
      finding: '已核实现场',
      remark: '',
    })
    expect(latest[1]).toEqual({ id: 'r2', item: '事项二', finding: '', remark: '待补充材料' })

    // 可聚焦顺序：逐行（行内三个输入框 → 删除该行），最后是底部「添加一行」
    const focusables = Array.from(
      container.querySelectorAll<HTMLElement>('input, button'),
    ).filter((element) => !(element as HTMLButtonElement).disabled && element.tabIndex >= 0)
    const names = focusables.map(
      (element) =>
        element.getAttribute('aria-label') ??
        element.getAttribute('id') ??
        element.textContent?.trim() ??
        '',
    )
    expect(focusables).toHaveLength(9)
    expect(focusables.map((element) => element.tagName)).toEqual([
      'INPUT',
      'INPUT',
      'INPUT',
      'BUTTON',
      'INPUT',
      'INPUT',
      'INPUT',
      'BUTTON',
      'BUTTON',
    ])
    expect(screen.getByRole('button', { name: '删除该行（第 1 行）' })).toHaveAttribute('type', 'button')
    expect(screen.getByRole('button', { name: '删除该行（第 2 行）' })).toHaveAttribute('type', 'button')
    expect(screen.getByRole('button', { name: '添加一行' })).toHaveAttribute('type', 'button')
    // 每个输入框都有显式可访问名称（行号 + 列名）
    expect(names).toContain('第 1 行 核查事项')
    expect(names).toContain('第 2 行 备注')
  })

  it('达到 100 行上限时「添加一行」禁用并显示关联原因；删除后恢复可用', () => {
    const rows = Array.from({ length: DELIVERABLE_TABLE_ROW_MAX }, (_, index) => ({
      id: `r-${index + 1}`,
      item: `事项 ${index + 1}`,
      finding: '',
      remark: '',
    }))
    render(<EditorHarness initialRows={rows} />)

    const addButton = screen.getByRole('button', { name: '添加一行' })
    expect(addButton).toBeDisabled()
    const reasonId = addButton.getAttribute('aria-describedby')
    expect(reasonId).toBeTruthy()
    expect(document.getElementById(reasonId!)?.textContent).toMatch(/100/)
    expect(screen.getByText(/100 行上限/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: `删除该行（第 ${DELIVERABLE_TABLE_ROW_MAX} 行）` }))
    const reenabled = screen.getByRole('button', { name: '添加一行' })
    expect(reenabled).toBeEnabled()
    expect(reenabled).not.toHaveAttribute('aria-describedby')
  })
})
