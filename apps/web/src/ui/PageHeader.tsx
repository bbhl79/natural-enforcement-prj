import type { ReactNode } from 'react'

export interface PageHeaderProps {
  title: string
  description?: string
  extra?: ReactNode
}

export function PageHeader({ title, description, extra }: PageHeaderProps) {
  return (
    <div className="ne-page-head">
      <div>
        <h1 className="ne-page-head__title">{title}</h1>
        {description ? <p className="ne-page-head__desc">{description}</p> : null}
      </div>
      {extra ? <div className="ne-page-head__extra">{extra}</div> : null}
    </div>
  )
}