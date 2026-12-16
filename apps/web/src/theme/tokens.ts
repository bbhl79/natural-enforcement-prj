// 设计 token 单一事实源（#152 前端返工）。
// 业务代码不写十六进制色值与内联字号；需要新值时先扩展这里，再由
// theme/antd.ts 派生 antd 主题、theme/css.ts 派生 CSS 变量。
export const color = {
  brand: '#2F6B5E',
  brandStrong: '#1F4E44',
  brandSoft: '#E8F0ED',
  brandTint: '#F1F6F4',
  page: '#F5F7F6',
  surface: '#FFFFFF',
  surfaceAlt: '#FAFBFA',
  text: '#1F2A27',
  textSecondary: '#4C5B57',
  textMuted: '#586661',
  border: '#7C8783',
  borderStrong: '#66736F',
  success: '#286E50',
  warning: '#875810',
  danger: '#B53225',
  onBrand: '#FFFFFF',
  brandLine: 'rgba(255, 255, 255, 0.18)',
  brandMuted: 'rgba(255, 255, 255, 0.82)',
  brandFill: 'rgba(255, 255, 255, 0.08)',
} as const

// 语义色的浅色底与描边由色相派生，避免在 CSS 里出现第二份色值。
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const red = Number.parseInt(value.slice(0, 2), 16)
  const green = Number.parseInt(value.slice(2, 4), 16)
  const blue = Number.parseInt(value.slice(4, 6), 16)
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`
}

export const tint = {
  successSoft: withAlpha(color.success, 0.1),
  successLine: withAlpha(color.success, 0.2),
  successRing: withAlpha(color.success, 0.12),
  warningSoft: withAlpha(color.warning, 0.1),
  warningLine: withAlpha(color.warning, 0.2),
  dangerSoft: withAlpha(color.danger, 0.08),
  dangerTint: withAlpha(color.danger, 0.1),
  dangerLine: withAlpha(color.danger, 0.2),
  dangerRing: withAlpha(color.danger, 0.12),
  backdrop: withAlpha(color.text, 0.45),
} as const

export const font = {
  family:
    '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", "Helvetica Neue", Arial, sans-serif',
  mono: '"SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace',
  size: {
    xs: 12,
    sm: 13,
    base: 14,
    lg: 16,
    xl: 20,
    xxl: 24,
    display: 28,
  },
  lineHeight: {
    tight: 1.3,
    base: 1.6,
    relaxed: 1.8,
  },
  weight: {
    regular: 400,
    medium: 500,
    semibold: 600,
    bold: 700,
  },
} as const

export const space = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
  xxl: 40,
  xxxl: 48,
} as const

export const radius = {
  sm: 6,
  md: 8,
  lg: 10,
  xl: 12,
  pill: 999,
} as const

export const shadow = {
  card: '0 1px 2px rgba(31, 42, 39, 0.04), 0 8px 24px rgba(31, 42, 39, 0.05)',
  float: '0 16px 40px rgba(31, 42, 39, 0.14)',
} as const

// 认证页是“品牌模式”：留白大、控件高；主界面是“工作模式”：密度高、控件紧凑。
export const density = {
  auth: {
    controlHeight: 48,
    cardPadding: 40,
  },
  app: {
    controlHeight: 38,
    cardPadding: 24,
  },
} as const