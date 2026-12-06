import type { ReactNode } from 'react'

export function EmptyState({ children = '暂无数据' }: { children?: ReactNode }) {
  return <div className="ne-empty">{children}</div>
}