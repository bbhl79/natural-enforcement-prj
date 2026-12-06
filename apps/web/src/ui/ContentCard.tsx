import type { ReactNode } from 'react'

export interface ContentCardProps {
  title?: string
  description?: string
  extra?: ReactNode
  children: ReactNode
  className?: string
}

export function ContentCard({ title, description, extra, children, className }: ContentCardProps) {
  return (
    <section className={className ? `ne-card ${className}` : 'ne-card'}>
      {title || extra ? (
        <div className="ne-card__head">
          <div>
            {title ? <h2 className="ne-card__title">{title}</h2> : null}
            {description ? <p className="ne-card__desc">{description}</p> : null}
          </div>
          {extra ? <div>{extra}</div> : null}
        </div>
      ) : null}
      <div className="ne-card__body">{children}</div>
    </section>
  )
}