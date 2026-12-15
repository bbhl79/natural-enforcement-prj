// 核查要点表固定列预览与编辑（#207 / SPEC §4、§7.7、§9.1、§10.4）：
// - 固定列模板 verification_points：「序号 / 核查事项 / 核查情况 / 备注」四列，不支持增删列/列类型/公式；
// - 序号按行序自动生成且不入库、不可编辑；其余列为纯文本单元格；
// - 预览按所在容器实际可用宽度判断：≥560px 渲染真实四列表格（容器内横向滚动兜底），
//   窄容器与右栏/抽屉（forceCards）降级为逐行卡片；预览单元格均带 data-label；
// - 编辑态为逐行字段组 + 带标签输入框，底部「添加一行」、行内「删除该行（第 N 行）」，可删到 0 行；
//   添加/删除为原生按钮可纯键盘操作，编辑按行优先 Tab 顺序；单元格 ≤500 字、单表 ≤100 行。
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Button } from 'antd'
import {
  DELIVERABLE_TABLE_CELL_MAX,
  DELIVERABLE_TABLE_ROW_MAX,
  type DeliverableTableContent,
  type DeliverableTableRow,
} from '@ne/contracts'
import { generateUuid } from '../api/http.js'

export const VERIFICATION_POINTS_TABLE_COLUMNS = [
  { key: 'index', label: '序号' },
  { key: 'item', label: '核查事项' },
  { key: 'finding', label: '核查情况' },
  { key: 'remark', label: '备注' },
] as const

/** 仅当所在容器实际可用宽度 ≥560px 才渲染四列表格。 */
export const VERIFICATION_TABLE_MIN_WIDTH = 560

export const VERIFICATION_POINTS_TABLE_LABEL = '核查要点表'

interface MeasuredWidth<T extends HTMLElement> {
  readonly ref: RefObject<T | null>
  readonly width: number | null
}

function useContainerWidth<T extends HTMLElement>(): MeasuredWidth<T> {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState<number | null>(null)

  useLayoutEffect(() => {
    const node = ref.current
    if (node === null) return
    const update = (next: number): void => {
      if (!Number.isFinite(next)) return
      setWidth(next)
    }
    if (typeof node.getBoundingClientRect === 'function') {
      update(node.getBoundingClientRect().width)
    }
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const next = entry.contentRect?.width
        if (typeof next === 'number') {
          update(next)
          return
        }
      }
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  return { ref, width }
}

function VerificationPointsTable({ content }: { readonly content: DeliverableTableContent }) {
  return (
    <div className="ne-deliverable-table-wrap">
      <table className="ne-deliverable-table" aria-label={VERIFICATION_POINTS_TABLE_LABEL}>
        <thead>
          <tr>
            {VERIFICATION_POINTS_TABLE_COLUMNS.map((column) => (
              <th key={column.key} scope="col">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {content.rows.map((row, index) => (
            <tr key={row.id}>
              <td data-label="序号">{index + 1}</td>
              <td data-label="核查事项">{row.item}</td>
              <td data-label="核查情况">{row.finding}</td>
              <td data-label="备注">{row.remark}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function VerificationPointsCards({ content }: { readonly content: DeliverableTableContent }) {
  return (
    <ol className="ne-deliverable-table-cards" aria-label={VERIFICATION_POINTS_TABLE_LABEL}>
      {content.rows.map((row, index) => (
        <li key={row.id} className="ne-deliverable-table-card">
          <div className="ne-deliverable-table-card__row">
            <span className="ne-deliverable-table-card__label">序号</span>
            <span data-label="序号">{index + 1}</span>
          </div>
          <div className="ne-deliverable-table-card__row">
            <span className="ne-deliverable-table-card__label">核查事项</span>
            <span data-label="核查事项">{row.item}</span>
          </div>
          <div className="ne-deliverable-table-card__row">
            <span className="ne-deliverable-table-card__label">核查情况</span>
            <span data-label="核查情况">{row.finding}</span>
          </div>
          <div className="ne-deliverable-table-card__row">
            <span className="ne-deliverable-table-card__label">备注</span>
            <span data-label="备注">{row.remark}</span>
          </div>
        </li>
      ))}
    </ol>
  )
}

export interface VerificationPointsPreviewProps {
  readonly content: DeliverableTableContent
  /** 右栏内嵌态 / 抽屉始终使用逐行卡片或字段组（不随容器宽度切回四列表格）。 */
  readonly forceCards?: boolean
}

export function VerificationPointsPreview({
  content,
  forceCards = false,
}: VerificationPointsPreviewProps) {
  const { ref, width } = useContainerWidth<HTMLDivElement>()
  const showTable =
    !forceCards && width !== null && width >= VERIFICATION_TABLE_MIN_WIDTH
  return (
    <div
      ref={ref}
      className="ne-deliverable-table-container"
      data-testid="verification-points-preview"
      data-layout={showTable ? 'table' : 'cards'}
    >
      {content.rows.length === 0 ? (
        <p className="ne-workbench__placeholder">暂无核查要点</p>
      ) : showTable ? (
        <VerificationPointsTable content={content} />
      ) : (
        <VerificationPointsCards content={content} />
      )}
    </div>
  )
}

export interface VerificationPointsEditorProps {
  readonly rows: readonly DeliverableTableRow[]
  readonly onChange: (rows: DeliverableTableRow[]) => void
}

export function VerificationPointsEditor({ rows, onChange }: VerificationPointsEditorProps) {
  const baseId = useId()
  const [pendingFocusRowId, setPendingFocusRowId] = useState<string | null>(null)
  const itemInputRefs = useRef(new Map<string, HTMLInputElement>())
  const rowLimitReached = rows.length >= DELIVERABLE_TABLE_ROW_MAX
  const rowLimitNoteId = `${baseId}-row-limit`

  useEffect(() => {
    if (pendingFocusRowId === null) return
    if (!rows.some((row) => row.id === pendingFocusRowId)) return
    const input = itemInputRefs.current.get(pendingFocusRowId)
    if (input) {
      input.focus()
      setPendingFocusRowId(null)
    }
  }, [rows, pendingFocusRowId])

  const addRow = (): void => {
    if (rowLimitReached) return
    const id = generateUuid()
    setPendingFocusRowId(id)
    onChange([...rows, { id, item: '', finding: '', remark: '' }])
  }

  const removeRow = (id: string): void => {
    onChange(rows.filter((row) => row.id !== id))
  }

  const updateCell = (
    id: string,
    field: 'item' | 'finding' | 'remark',
    value: string,
  ): void => {
    onChange(
      rows.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    )
  }

  return (
    <div className="ne-deliverable-table-editor" data-testid="verification-points-editor">
      {rows.length === 0 ? (
        <p className="ne-workbench__placeholder">暂无核查要点，点击「添加一行」开始填写</p>
      ) : (
        <ol className="ne-deliverable-table-editor__list" aria-label={`${VERIFICATION_POINTS_TABLE_LABEL}编辑`}>
          {rows.map((row, index) => {
            const rowNumber = index + 1
            const idPrefix = `${baseId}-${row.id}`
            const itemId = `${idPrefix}-item`
            const findingId = `${idPrefix}-finding`
            const remarkId = `${idPrefix}-remark`
            return (
              <li
                key={row.id}
                className="ne-deliverable-table-editor__row"
                data-testid={`table-editor-row-${rowNumber}`}
              >
                <fieldset className="ne-deliverable-table-editor__fieldset">
                  <legend className="ne-deliverable-table-editor__legend">
                    第 {rowNumber} 行
                  </legend>
                  <div className="ne-deliverable-table-editor__seq">
                    <span className="ne-deliverable-table-editor__label">序号</span>
                    <span data-label="序号">{rowNumber}</span>
                  </div>
                  <div className="ne-deliverable-table-editor__field">
                    <label htmlFor={itemId}>核查事项</label>
                    <input
                      id={itemId}
                      aria-label={`第 ${rowNumber} 行 核查事项`}
                      type="text"
                      className="ne-deliverable-table-editor__input"
                      value={row.item}
                      maxLength={DELIVERABLE_TABLE_CELL_MAX}
                      ref={(element) => {
                        if (element) itemInputRefs.current.set(row.id, element)
                        else itemInputRefs.current.delete(row.id)
                      }}
                      onChange={(event) => updateCell(row.id, 'item', event.target.value)}
                    />
                  </div>
                  <div className="ne-deliverable-table-editor__field">
                    <label htmlFor={findingId}>核查情况</label>
                    <input
                      id={findingId}
                      aria-label={`第 ${rowNumber} 行 核查情况`}
                      type="text"
                      className="ne-deliverable-table-editor__input"
                      value={row.finding}
                      maxLength={DELIVERABLE_TABLE_CELL_MAX}
                      onChange={(event) => updateCell(row.id, 'finding', event.target.value)}
                    />
                  </div>
                  <div className="ne-deliverable-table-editor__field">
                    <label htmlFor={remarkId}>备注</label>
                    <input
                      id={remarkId}
                      aria-label={`第 ${rowNumber} 行 备注`}
                      type="text"
                      className="ne-deliverable-table-editor__input"
                      value={row.remark}
                      maxLength={DELIVERABLE_TABLE_CELL_MAX}
                      onChange={(event) => updateCell(row.id, 'remark', event.target.value)}
                    />
                  </div>
                  <div className="ne-deliverable-table-editor__actions">
                    <Button
                      htmlType="button"
                      autoInsertSpace={false}
                      data-testid={`table-delete-row-${rowNumber}`}
                      aria-label={`删除该行（第 ${rowNumber} 行）`}
                      onClick={() => removeRow(row.id)}
                    >
                      删除该行
                    </Button>
                  </div>
                </fieldset>
              </li>
            )
          })}
        </ol>
      )}
      <div className="ne-deliverable-table-editor__footer">
        <Button
          htmlType="button"
          autoInsertSpace={false}
          data-testid="table-add-row"
          disabled={rowLimitReached}
          aria-describedby={rowLimitReached ? rowLimitNoteId : undefined}
          onClick={addRow}
        >
          添加一行
        </Button>
        {rowLimitReached ? (
          <p id={rowLimitNoteId} className="ne-deliverable-editor-hint" role="note">
            已达到 {DELIVERABLE_TABLE_ROW_MAX} 行上限
          </p>
        ) : null}
      </div>
    </div>
  )
}
