// WCAG 2.1 对比度纯函数（#197）：解析色值、按 sRGB 通道合成 alpha，再计算相对亮度与对比度。
// 不持有任何色板常量；token 值仍只在 theme/tokens.ts 定义。

export interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function parseByte(raw: string): number {
  const value = raw.trim()
  const channel = value.endsWith('%')
    ? (Number.parseFloat(value) / 100) * 255
    : Number.parseFloat(value)
  if (Number.isNaN(channel)) throw new Error(`无效的颜色通道: ${raw}`)
  return clamp(channel, 0, 255)
}

function parseAlpha(raw: string): number {
  const value = raw.trim()
  const alpha = value.endsWith('%')
    ? Number.parseFloat(value) / 100
    : Number.parseFloat(value)
  if (Number.isNaN(alpha)) throw new Error(`无效的透明度: ${raw}`)
  return clamp(alpha, 0, 1)
}

export function parseColor(input: string): Rgba {
  const value = input.trim()
  if (value.startsWith('#')) {
    const hex = value.slice(1)
    if (!/^[0-9a-fA-F]+$/.test(hex) || ![3, 4, 6, 8].includes(hex.length)) {
      throw new Error(`不支持的颜色格式: ${input}`)
    }
    const expanded =
      hex.length === 3 || hex.length === 4
        ? Array.from(hex, (char) => char + char).join('')
        : hex
    const red = Number.parseInt(expanded.slice(0, 2), 16)
    const green = Number.parseInt(expanded.slice(2, 4), 16)
    const blue = Number.parseInt(expanded.slice(4, 6), 16)
    const alphaHex = expanded.length === 8 ? expanded.slice(6, 8) : undefined
    return {
      r: red,
      g: green,
      b: blue,
      a: alphaHex === undefined ? 1 : Number.parseInt(alphaHex, 16) / 255,
    }
  }
  if (/^rgba?\(/i.test(value)) {
    if (!value.endsWith(')')) throw new Error(`不支持的颜色格式: ${input}`)
    const open = value.indexOf('(')
    const body = value.slice(open + 1, -1).trim()
    const parts = body.includes(',')
      ? body.split(',').map((part) => part.trim())
      : body.split(/[\s/]+/).filter((part) => part.length > 0)
    if (parts.length !== 3 && parts.length !== 4) {
      throw new Error(`不支持的颜色格式: ${input}`)
    }
    return {
      r: parseByte(parts[0] ?? ''),
      g: parseByte(parts[1] ?? ''),
      b: parseByte(parts[2] ?? ''),
      a: parts.length === 4 ? parseAlpha(parts[3] ?? '1') : 1,
    }
  }
  throw new Error(`不支持的颜色格式: ${input}`)
}

/** 前景按 source-over 叠在背景上；两者都可带 alpha。 */
export function compositeColor(
  foreground: string | Rgba,
  background: string | Rgba,
): Rgba {
  const top = typeof foreground === 'string' ? parseColor(foreground) : foreground
  const bottom = typeof background === 'string' ? parseColor(background) : background
  const topAlpha = clamp(top.a, 0, 1)
  const bottomAlpha = clamp(bottom.a, 0, 1)
  const alpha = topAlpha + bottomAlpha * (1 - topAlpha)
  if (alpha === 0) return { r: 0, g: 0, b: 0, a: 0 }
  return {
    r: (top.r * topAlpha + bottom.r * bottomAlpha * (1 - topAlpha)) / alpha,
    g: (top.g * topAlpha + bottom.g * bottomAlpha * (1 - topAlpha)) / alpha,
    b: (top.b * topAlpha + bottom.b * bottomAlpha * (1 - topAlpha)) / alpha,
    a: alpha,
  }
}

function linearize(channel: number): number {
  const normalized = clamp(channel, 0, 255) / 255
  return normalized <= 0.04045
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4
}

export function relativeLuminance(color: string | Rgba): number {
  const value = typeof color === 'string' ? parseColor(color) : color
  return (
    0.2126 * linearize(value.r) +
    0.7152 * linearize(value.g) +
    0.0722 * linearize(value.b)
  )
}

function opaqueColor(color: string | Rgba, label: string): Rgba {
  const parsed = typeof color === 'string' ? parseColor(color) : color
  if (parsed.a < 1) throw new Error(`${label}必须是不透明颜色`)
  return parsed
}

/**
 * 前景/背景对比度：半透明前景先叠在已解析背景上；半透明背景必须给不透明衬底
 * 才能还原实际渲染底色。返回 1~21。
 */
export function contrastRatio(
  foreground: string | Rgba,
  background: string | Rgba,
  backdrop?: string | Rgba,
): number {
  const rawBackground = typeof background === 'string' ? parseColor(background) : background
  let resolvedBackground: Rgba
  if (rawBackground.a < 1) {
    if (backdrop === undefined) throw new Error('半透明底色需要提供不透明衬底')
    resolvedBackground = compositeColor(rawBackground, opaqueColor(backdrop, '衬底'))
  } else {
    resolvedBackground = rawBackground
  }
  const rawForeground = typeof foreground === 'string' ? parseColor(foreground) : foreground
  const resolvedForeground =
    rawForeground.a < 1 ? compositeColor(rawForeground, resolvedBackground) : rawForeground
  const first = relativeLuminance(resolvedForeground)
  const second = relativeLuminance(resolvedBackground)
  const lighter = Math.max(first, second)
  const darker = Math.min(first, second)
  return (lighter + 0.05) / (darker + 0.05)
}
