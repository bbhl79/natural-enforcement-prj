// 契约消费侧校验：web 工具链下用 @ne/contracts 的 zod schema 解析 api 真实响应形状
// （RTK Query transformResponse 同款调用路径——传输层失配在此先行暴露，无需起容器）。
import { describe, expect, it } from 'vitest'
import {
  CreateEnforcementPointResultSchema,
  EvidenceRecordDtoSchema,
  HealthResultSchema,
  NearbyResultSchema,
} from '@ne/contracts'

// 广州市域响应夹具
const NEARBY_SAMPLE = {
  center: { lat: 23.1291, lng: 113.2644 },
  radiusM: 8000,
  points: [
    {
      id: 1,
      name: '越秀公园执法点',
      lat: 23.136,
      lng: 113.265,
      distanceM: 770.5,
      createdAt: '2026-11-25T00:00:00.000Z',
      orgId: 'org-root',
      mark: { clearance: 'routine', categories: [] },
      createdBy: null,
    },
    {
      id: 2,
      name: '沙面执法点',
      lat: 23.109,
      lng: 113.243,
      distanceM: 2930.1,
      createdAt: '2026-11-25T00:00:00.000Z',
      orgId: 'org-root',
      mark: { clearance: 'routine', categories: [] },
      createdBy: null,
    },
  ],
}

describe('契约 schema 在 web 侧解析', () => {
  it('NearbyResultSchema 解析真实响应形状', () => {
    const r = NearbyResultSchema.parse(NEARBY_SAMPLE)
    expect(r.points).toHaveLength(2)
    expect(r.points[0]?.distanceM).toBe(770.5)
  })

  it('CreateEnforcementPointResultSchema 解析 create 响应', () => {
    expect(CreateEnforcementPointResultSchema.parse({ id: 7 })).toEqual({ id: 7 })
  })

  it('HealthResultSchema 解析健康检查响应', () => {
    expect(HealthResultSchema.parse({ status: 'ok', uptime: 42 })).toEqual({ status: 'ok', uptime: 42 })
  })

  it('契约外字段/形状失配立即失败（fail fast）', () => {
    expect(() => NearbyResultSchema.parse({ ...NEARBY_SAMPLE, points: [{ id: 'x' }] })).toThrow()
    expect(() => CreateEnforcementPointResultSchema.parse({ id: 'x' })).toThrow()
  })

  it('EvidenceRecordDtoSchema 解析处理状态响应，且拒绝内部存储字段', () => {
    const id = '0b6c1f60-1f1e-4c55-9a70-1b8e3a7e9d21'
    const dto = {
      id,
      pointId: null,
      originalName: '广州市执法证据（2026）.jpg',
      contentType: 'application/octet-stream',
      bytes: 262144,
      sha256: 'a'.repeat(64),
      status: 'ready',
      error: null,
      createdAt: '2026-11-28T00:00:00.000Z',
      orgId: 'org-root',
      createdBy: 'user-1',
      mark: { clearance: 'routine', categories: [] },
      contentPath: `/evidence/${id}/content`,
    }
    expect(EvidenceRecordDtoSchema.parse(dto)).toEqual(dto)
    expect(EvidenceRecordDtoSchema.safeParse({ ...dto, bucket: 'internal' }).success).toBe(false)
    expect(
      EvidenceRecordDtoSchema.safeParse({ ...dto, contentPath: 'http://rustfs:9000/x' }).success,
    ).toBe(false)
  })
})
