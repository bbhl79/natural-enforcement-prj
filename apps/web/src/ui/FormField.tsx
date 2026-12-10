import type { ReactNode } from 'react'

export interface FormFieldProps {
  label: string
  htmlFor?: string
  help?: string
  children: ReactNode
}

export function FormField({ label, htmlFor, help, children }: FormFieldProps) {
  return (
    <div className="ne-field">
      <label className="ne-field__label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {help ? <span className="ne-field__help">{help}</span> : null}
    </div>
  )
}