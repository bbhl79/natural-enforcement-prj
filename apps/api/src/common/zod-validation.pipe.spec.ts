// ZodValidationPipe 单元测试（零基础设施）：query 数值字段的空串/纯空白
// 必须在 z.coerce.number() 之前拒绝（#135 / DEF-0004：Number('')===0 会静默落到原点）。
import { BadRequestException, type ArgumentMetadata } from '@nestjs/common'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { NearbyQuerySchema } from '@ne/contracts'
import { ZodValidationPipe } from './zod-validation.pipe.js'

const queryMeta = (schema: z.ZodType): ArgumentMetadata => ({ type: 'query', schema })

describe('ZodValidationPipe（query 严格数值 coerce）', () => {
  it('空串/纯空白数值参数 → 400（path 指向字段），不进入 Number(空串)=0', () => {
    const pipe = new ZodValidationPipe()
    for (const bad of ['', ' ', '\t', '　']) {
      let caught: unknown
      try {
        pipe.transform({ lat: bad, lng: '113.2644', radiusM: '500' }, queryMeta(NearbyQuerySchema))
      } catch (err) {
        caught = err
      }
      expect(caught, `lat=${JSON.stringify(bad)} 应被拒绝`).toBeInstanceOf(BadRequestException)
      expect((caught as BadRequestException).getResponse()).toMatchObject({
        message: '契约校验失败',
        issues: [{ path: 'lat', code: 'invalid_type' }],
      })
    }
  })

  it('lng / radiusM 的空串同样按字段拒绝', () => {
    const pipe = new ZodValidationPipe()
    for (const key of ['lng', 'radiusM'] as const) {
      const value = { lat: '23.1291', lng: '113.2644', radiusM: '500', [key]: '' }
      expect(() => pipe.transform(value, queryMeta(NearbyQuerySchema))).toThrow(BadRequestException)
    }
  })

  it('合法数字字符串照常 coerce；字符串字段的空值不受影响', () => {
    const pipe = new ZodValidationPipe()
    expect(pipe.transform({ lat: '23.1291', lng: '113.2644', radiusM: '500' }, queryMeta(NearbyQuerySchema))).toEqual({
      lat: 23.1291,
      lng: 113.2644,
      radiusM: 500,
    })
    const stringQuery = z.object({ q: z.string().optional() })
    expect(pipe.transform({ q: '' }, queryMeta(stringQuery))).toEqual({ q: '' })
  })

  it('body 参数不走 query 空值守卫（由各自契约约束）', () => {
    const pipe = new ZodValidationPipe()
    const bodySchema = z.object({ note: z.string() })
    expect(pipe.transform({ note: '' }, { type: 'body', schema: bodySchema })).toEqual({ note: '' })
  })
})