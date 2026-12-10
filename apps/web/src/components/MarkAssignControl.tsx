// 改标记控件（#177，规格 §22）：附近点位行上的 point-mark 与证据面板上的 evidence-mark。
// 父组件按 canAssignMark 决定挂不挂本控件；提交结果由父组件落库（RTK mutation）并刷新列表。
// 密级选「常规」时范畴固定为空（契约 refine：常规不得带范畴）。
import { useState } from 'react'
import { Button } from 'antd'
import { CATEGORIES, type Category, type Clearance, type SecurityMark } from '@ne/contracts'
import { categoryLabel, clearanceLabel } from '../lib/labels.js'
import { ErrorNotice } from '../ui/ErrorNotice.js'

export default function MarkAssignControl({
  testId,
  mark,
  onAssign,
}: {
  /** 控件根节点的 data-testid：point-mark 或 evidence-mark。 */
  testId: string
  mark: SecurityMark
  /** 提交新标记；返回 null 表示成功，否则是一句可展示的失败原因。 */
  onAssign: (mark: SecurityMark) => Promise<string | null>
}) {
  const [clearance, setClearance] = useState<Clearance>(mark.clearance)
  const [categories, setCategories] = useState<Category[]>(mark.categories)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const toggle = (category: Category): void => {
    setCategories((current) =>
      current.includes(category) ? current.filter((item) => item !== category) : [...current, category],
    )
  }

  const submit = async (): Promise<void> => {
    if (submitting) return
    setSubmitting(true)
    setError(null)
    const next: SecurityMark = {
      clearance,
      categories: clearance === 'routine' ? [] : [...categories].sort(),
    }
    try {
      setError(await onAssign(next))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <span data-testid={testId} className="ne-mark-assign">
      <select
        className="ne-input ne-input--auto"
        data-testid={`${testId}-clearance`}
        aria-label="密级"
        value={clearance}
        onChange={(event) => setClearance(event.target.value as Clearance)}
      >
        {(['routine', 'restricted', 'controlled'] as const).map((value) => (
          <option key={value} value={value}>
            {clearanceLabel(value)}
          </option>
        ))}
      </select>
      {clearance !== 'routine' && (
        <span data-testid={`${testId}-categories`}>
          {CATEGORIES.map((category) => (
            <label key={category} style={{ marginLeft: 8, whiteSpace: 'nowrap' }}>
              <input
                type="checkbox"
                data-testid={`${testId}-category-${category}`}
                checked={categories.includes(category)}
                onChange={() => toggle(category)}
              />
              {categoryLabel(category)}
            </label>
          ))}
        </span>
      )}
      <Button
        size="small"
        style={{ marginLeft: 8 }}
        data-testid={`${testId}-submit`}
        loading={submitting}
        disabled={submitting}
        onClick={() => void submit()}
      >
        改标记
      </Button>
      {error ? <ErrorNotice testId={`${testId}-error`}>{error}</ErrorNotice> : null}
    </span>
  )
}
