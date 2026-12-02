// 请求校验管道（Spec-工程基座 §1 / #66）：
// NestJS 12 原生支持 @Body({ schema, pipes }) / @Query({ schema, pipes })，把 zod
// Standard Schema 同时透传给 ArgumentMetadata.schema 与 @nestjs/swagger 12 OpenAPI 派生；
// 本管道优先使用构造参数 schema，缺省时读取 metadata.schema，保证运行时校验与 OpenAPI 同源。
import { BadRequestException, type ArgumentMetadata, type PipeTransform } from '@nestjs/common'
import type { ZodType } from 'zod'
import { openApiSchemaOf } from './openapi-schema.js'

function isZodSchema(value: unknown): value is ZodType {
  return typeof value === 'object' && value !== null && 'safeParse' in value
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 空串/纯空白不是数字字面量，但 `z.coerce.number()` 会把 `Number('') === 0`
 * 静默放行（#135 / DEF-0004：nearby 空坐标查询落到原点）。coerce 前按契约
 * JSON Schema 声明的数值字段拒绝；字符串字段不受影响（空值语义归其自身契约）。
 */
function emptyNumericQueryValue(value: unknown, schema: ZodType): string | null {
  if (!isRecord(value)) return null
  const emptyKeys = Object.entries(value)
    .filter(([, raw]) => typeof raw === 'string' && raw.trim() === '')
    .map(([key]) => key)
  if (emptyKeys.length === 0) return null
  const json = openApiSchemaOf(schema, 'input')
  const properties = (json['properties'] ?? {}) as Record<string, { type?: unknown }>
  for (const key of emptyKeys) {
    const type = properties[key]?.type
    if (type === 'number' || type === 'integer') return key
  }
  return null
}

export class ZodValidationPipe implements PipeTransform {
  constructor(private readonly schema?: ZodType) {}

  transform(value: unknown, metadata?: ArgumentMetadata): unknown {
    const active = this.schema ?? (isZodSchema(metadata?.schema) ? metadata.schema : undefined)
    if (!active) {
      return value
    }
    // HTTP query 参数以字符串到达：在 coerce 前拒绝数值字段的空串/纯空白（#135）。
    if (metadata?.type === 'query') {
      const empty = emptyNumericQueryValue(value, active)
      if (empty !== null) {
        throw new BadRequestException({
          message: '契约校验失败',
          issues: [{ path: empty, code: 'invalid_type', message: '数值查询参数不能为空' }],
        })
      }
    }
    const parsed = active.safeParse(value)
    if (!parsed.success) {
      throw new BadRequestException({
        message: '契约校验失败',
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join('.'),
          code: i.code,
          message: i.message,
        })),
      })
    }
    return parsed.data
  }
}
