// 截断文本全文可达（#216 / SPEC §7.5、§10.4、WB-A11Y-06）：
// 悬停由原生 title 提供；聚焦或点击时显示同一文本的浮层，保持截断高度不变。
import { useCallback, useState } from 'react'

export interface TextReveal {
  readonly revealed: boolean
  readonly show: () => void
  readonly hide: () => void
  readonly onFocus: () => void
  readonly onBlur: () => void
}

export function useTextReveal(): TextReveal {
  const [revealed, setRevealed] = useState(false)
  const show = useCallback(() => setRevealed(true), [])
  const hide = useCallback(() => setRevealed(false), [])
  return { revealed, show, hide, onFocus: show, onBlur: hide }
}
