import type { ReactNode, Ref } from 'react'

export interface PageHeaderProps {
  title: string
  description?: string
  extra?: ReactNode
  titleRef?: Ref<HTMLHeadingElement>
  titleTabIndex?: number
  titleTestId?: string
}

export function PageHeader({
  title,
  description,
  extra,
  titleRef,
  titleTabIndex,
  titleTestId,
}: PageHeaderProps) {
  return (
    <div className="ne-page-head">
      <div>
        <h1
          ref={titleRef}
          tabIndex={titleTabIndex}
          data-testid={titleTestId}
          className="ne-page-head__title"
        >
          {title}
        </h1>
        {description ? <p className="ne-page-head__desc">{description}</p> : null}
      </div>
      {extra ? <div className="ne-page-head__extra">{extra}</div> : null}
    </div>
  )
}