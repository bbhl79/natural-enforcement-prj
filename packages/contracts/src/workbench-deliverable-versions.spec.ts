// 成果版本生命周期契约（#208 / SPEC §4、§9.4）：恢复、删除历史版本、删除空成果与错误码/端点注册。
import { describe, expect, it } from 'vitest'
import {
  DELIVERABLE_VERSION_LIMIT,
  DELIVERABLE_VERSION_LIMIT_MESSAGE,
  DeleteDeliverableRequestSchema,
  DeleteDeliverableVersionRequestSchema,
  DeliverableDeletedSchema,
  DeliverableVersionDeletedSchema,
  DeliverableVersionSchema,
  RestoreDeliverableVersionRequestSchema,
  WORKBENCH_API_ROUTES,
  WORKBENCH_ENDPOINTS,
  WorkbenchDeliverableParamsSchema,
  WorkbenchDeliverableVersionParamsSchema,
  WorkbenchErrorSchema,
} from './workbench.js'
import { HttpErrorSchema, ValidationErrorSchema } from './http-errors.js'

const ID = {
  deliverable: 'f1000000-0000-4000-8000-000000000001',
  version: 'f2000000-0000-4000-8000-000000000001',
} as const

describe('成果版本生命周期请求契约', () => {
  it('恢复历史版本只接收 expectedRevision，严格拒绝未知字段与非法 revision', () => {
    expect(RestoreDeliverableVersionRequestSchema.parse({ expectedRevision: 3 })).toEqual({
      expectedRevision: 3,
    })
    for (const body of [
      {},
      { expectedRevision: 0 },
      { expectedRevision: -1 },
      { expectedRevision: 1.5 },
      { expectedRevision: '1' },
      { expectedRevision: 1, note: '不允许' },
      { expectedRevision: 1, content: { kind: 'markdown', markdown: 'x' } },
    ]) {
      expect(RestoreDeliverableVersionRequestSchema.safeParse(body).success).toBe(false)
    }
  })

  it('删除历史版本与删除空成果请求体均携带 expectedRevision 且严格校验', () => {
    expect(DeleteDeliverableVersionRequestSchema.parse({ expectedRevision: 2 })).toEqual({
      expectedRevision: 2,
    })
    expect(DeleteDeliverableRequestSchema.parse({ expectedRevision: 1 })).toEqual({
      expectedRevision: 1,
    })
    for (const Schema of [DeleteDeliverableVersionRequestSchema, DeleteDeliverableRequestSchema]) {
      expect(Schema.safeParse({}).success).toBe(false)
      expect(Schema.safeParse({ expectedRevision: 0 }).success).toBe(false)
      expect(Schema.safeParse({ expectedRevision: 1, extra: true }).success).toBe(false)
      expect(Schema.safeParse('1').success).toBe(false)
    }
  })

  it('删除响应与版本上限提示常量：严格结构、不提供 .json 等无关字段', () => {
    expect(
      DeliverableVersionDeletedSchema.parse({
        id: ID.version,
        deliverableId: ID.deliverable,
        removed: true,
      }),
    ).toEqual({ id: ID.version, deliverableId: ID.deliverable, removed: true })
    expect(
      DeliverableVersionDeletedSchema.safeParse({
        id: ID.version,
        deliverableId: ID.deliverable,
        removed: false,
      }).success,
    ).toBe(false)
    expect(
      DeliverableVersionDeletedSchema.safeParse({
        id: ID.version,
        deliverableId: ID.deliverable,
        removed: true,
        extra: 1,
      }).success,
    ).toBe(false)

    expect(DeliverableDeletedSchema.parse({ id: ID.deliverable, removed: true })).toEqual({
      id: ID.deliverable,
      removed: true,
    })
    expect(DeliverableDeletedSchema.safeParse({ id: ID.deliverable, removed: true, extra: 1 }).success).toBe(
      false,
    )

    expect(DELIVERABLE_VERSION_LIMIT).toBe(50)
    expect(DELIVERABLE_VERSION_LIMIT_MESSAGE).toContain('50')
    expect(DELIVERABLE_VERSION_LIMIT_MESSAGE).toContain('请先导出或删除旧版本')
  })
})

describe('成果版本生命周期端点注册', () => {
  function endpoint(method: string, path: string) {
    return WORKBENCH_ENDPOINTS.find((item) => item.method === method && item.path === path)
  }

  it('登记单版本读取/删除、恢复旧版本与删除空成果端点并声明契约', () => {
    const getOne = endpoint('get', WORKBENCH_API_ROUTES.deliverableVersion)
    expect(getOne?.pathParams).toBe(WorkbenchDeliverableVersionParamsSchema)
    expect(getOne?.responses[200]).toBe(DeliverableVersionSchema)
    expect(getOne?.responses[404]).toBe(WorkbenchErrorSchema)

    const removeOne = endpoint('delete', WORKBENCH_API_ROUTES.deliverableVersion)
    expect(removeOne?.pathParams).toBe(WorkbenchDeliverableVersionParamsSchema)
    expect(removeOne?.requestBody).toBe(DeleteDeliverableVersionRequestSchema)
    expect(removeOne?.responses[200]).toBe(DeliverableVersionDeletedSchema)
    expect(removeOne?.responses[400]).toBe(ValidationErrorSchema)
    expect(removeOne?.responses[403]).toBe(WorkbenchErrorSchema)
    expect(removeOne?.responses[404]).toBe(WorkbenchErrorSchema)
    expect(removeOne?.responses[409]).toBe(WorkbenchErrorSchema)

    const restore = endpoint('post', WORKBENCH_API_ROUTES.deliverableVersionRestore)
    expect(restore?.pathParams).toBe(WorkbenchDeliverableVersionParamsSchema)
    expect(restore?.requestBody).toBe(RestoreDeliverableVersionRequestSchema)
    expect(restore?.responses[200]).toBe(DeliverableVersionSchema)
    expect(restore?.responses[400]).toBe(ValidationErrorSchema)
    expect(restore?.responses[403]).toBe(WorkbenchErrorSchema)
    expect(restore?.responses[404]).toBe(WorkbenchErrorSchema)
    expect(restore?.responses[409]).toBe(WorkbenchErrorSchema)

    const removeDeliverable = endpoint('delete', WORKBENCH_API_ROUTES.deliverable)
    expect(removeDeliverable?.pathParams).toBe(WorkbenchDeliverableParamsSchema)
    expect(removeDeliverable?.requestBody).toBe(DeleteDeliverableRequestSchema)
    expect(removeDeliverable?.responses[200]).toBe(DeliverableDeletedSchema)
    expect(removeDeliverable?.responses[400]).toBe(ValidationErrorSchema)
    expect(removeDeliverable?.responses[403]).toBe(WorkbenchErrorSchema)
    expect(removeDeliverable?.responses[404]).toBe(WorkbenchErrorSchema)
    expect(removeDeliverable?.responses[409]).toBe(WorkbenchErrorSchema)

    for (const ep of [getOne, removeOne, restore, removeDeliverable]) {
      expect(ep).toBeDefined()
      expect(ep?.bearer).toBe(true)
      expect(ep?.responses[401]).toBe(HttpErrorSchema)
      expect(ep?.path.startsWith('/api/workbench/')).toBe(true)
    }
  })
})
