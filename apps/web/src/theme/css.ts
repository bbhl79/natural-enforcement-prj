import { color, font, radius, shadow, tint } from './tokens.js'

// CSS 变量只做一件事：让 index.css 里的结构样式复用 token，避免第二份色板。
// 运行时由 WebProviders 注入；jsdom 中同样可用。
const variables: Readonly<Record<string, string>> = {
  '--ne-color-brand': color.brand,
  '--ne-color-brand-strong': color.brandStrong,
  '--ne-color-brand-soft': color.brandSoft,
  '--ne-color-brand-tint': color.brandTint,
  '--ne-color-page': color.page,
  '--ne-color-surface': color.surface,
  '--ne-color-surface-alt': color.surfaceAlt,
  '--ne-color-text': color.text,
  '--ne-color-text-secondary': color.textSecondary,
  '--ne-color-text-muted': color.textMuted,
  '--ne-color-border': color.border,
  '--ne-color-border-strong': color.borderStrong,
  '--ne-color-success': color.success,
  '--ne-color-warning': color.warning,
  '--ne-color-danger': color.danger,
  '--ne-color-success-soft': tint.successSoft,
  '--ne-color-success-line': tint.successLine,
  '--ne-color-success-ring': tint.successRing,
  '--ne-color-warning-soft': tint.warningSoft,
  '--ne-color-warning-line': tint.warningLine,
  '--ne-color-danger-soft': tint.dangerSoft,
  '--ne-color-danger-tint': tint.dangerTint,
  '--ne-color-danger-line': tint.dangerLine,
  '--ne-color-danger-ring': tint.dangerRing,
  '--ne-color-backdrop': tint.backdrop,
  '--ne-color-on-brand': color.onBrand,
  '--ne-color-brand-line': color.brandLine,
  '--ne-color-brand-muted': color.brandMuted,
  '--ne-color-brand-fill': color.brandFill,
  '--ne-font-family': font.family,
  '--ne-font-mono': font.mono,
  '--ne-radius-sm': `${radius.sm}px`,
  '--ne-radius-md': `${radius.md}px`,
  '--ne-radius-lg': `${radius.lg}px`,
  '--ne-radius-xl': `${radius.xl}px`,
  '--ne-radius-pill': `${radius.pill}px`,
  '--ne-shadow-card': shadow.card,
  '--ne-shadow-float': shadow.float,
}

export function applyDesignVariables(target: HTMLElement = document.documentElement): void {
  for (const [name, value] of Object.entries(variables)) {
    target.style.setProperty(name, value)
  }
}