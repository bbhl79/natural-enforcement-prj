// WCAG 对比度纯函数单测（#197）：色值解析、半透明合成与相对亮度/对比度。
import { describe, expect, it } from 'vitest'
import {
  compositeColor,
  contrastRatio,
  parseColor,
  relativeLuminance,
} from '../src/theme/contrast.js'

describe('对比度纯函数', () => {
  it('解析 hex 与 rgba 色值', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 })
    expect(parseColor('#2F6B5E')).toEqual({ r: 47, g: 107, b: 94, a: 1 })
    expect(parseColor('rgba(255, 255, 255, 0.82)')).toEqual({
      r: 255,
      g: 255,
      b: 255,
      a: 0.82,
    })
    expect(parseColor('#00000080').a).toBeCloseTo(128 / 255, 6)
  })

  it('按 sRGB 通道做 alpha 合成', () => {
    const halfBlack = compositeColor('rgba(0, 0, 0, 0.5)', '#ffffff')
    expect(halfBlack.r).toBeCloseTo(127.5, 6)
    expect(halfBlack.g).toBeCloseTo(127.5, 6)
    expect(halfBlack.b).toBeCloseTo(127.5, 6)
    expect(halfBlack.a).toBe(1)
  })

  it('黑白对比度为 21:1，且前景/背景对称', () => {
    expect(relativeLuminance('#000')).toBeCloseTo(0, 10)
    expect(relativeLuminance('#fff')).toBeCloseTo(1, 10)
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 6)
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 6)
  })

  it('匹配 WCAG 已知灰阶阈值（#767676 白底 4.54:1，#777777 白底 4.48:1）', () => {
    expect(contrastRatio('#767676', '#ffffff')).toBeCloseTo(4.54, 2)
    expect(contrastRatio('#777777', '#ffffff')).toBeCloseTo(4.48, 2)
  })

  it('半透明前景先与背景合成再计算', () => {
    const blended = compositeColor('rgba(255, 255, 255, 0.5)', '#2F6B5E')
    expect(contrastRatio('rgba(255, 255, 255, 0.5)', '#2F6B5E')).toBeCloseTo(
      contrastRatio(blended, '#2F6B5E'),
      6,
    )
  })

  it('半透明底色先按指定衬底合成再计算', () => {
    const composed = compositeColor('rgba(0, 0, 0, 0.1)', '#ffffff')
    expect(contrastRatio('#1F2A27', 'rgba(0, 0, 0, 0.1)', '#ffffff')).toBeCloseTo(
      contrastRatio('#1F2A27', composed),
      6,
    )
  })

  it('半透明底色缺少不透明衬底或输入非法时抛错', () => {
    expect(() => contrastRatio('#000000', 'rgba(0, 0, 0, 0.1)')).toThrow()
    expect(() => contrastRatio('#000000', 'rgba(0, 0, 0, 0.1)', 'rgba(0, 0, 0, 0.5)')).toThrow()
    expect(() => parseColor('#12')).toThrow()
    expect(() => parseColor('rgb(1, 2)')).toThrow()
  })
})
