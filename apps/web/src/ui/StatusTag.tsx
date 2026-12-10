import type { ReactNode } from 'react'

export type StatusTone = 'neutral' | 'success' | 'warning' | 'danger' | 'brand'

export function StatusTag({ tone = 'neutral', children }: { tone?: StatusTone; children: ReactNode }) {
  return (
    <span className={tone === 'neutral' ? 'ne-tag' : `ne-tag ne-tag--${tone}`}>{children}</span>
  )
}