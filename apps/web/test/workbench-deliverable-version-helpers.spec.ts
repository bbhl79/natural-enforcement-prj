// 成果版本纯函数（#208 / SPEC §4、§9.4）：版本号取历史最大值 + 1、50 版上限校验 helper。
import { describe, expect, it } from 'vitest'
import { DELIVERABLE_VERSION_LIMIT, DeliverableVersionSchema } from '@ne/contracts'
import {
  canAppendDeliverableVersion,
  deliverableVersionLimitIssue,
  nextDeliverableVersionNumber,
} from '../src/workbench/deliverable-store.js'

const WS = 'd0000000-0000-4000-8000-000000000001'
const DEL = 'f1000000-0000-4000-8000-000000000001'
const OTHER = 'f1000000-0000-4000-8000-000000000002'

function makeVersion(deliverableId: string, versionNumber: number) {
  return DeliverableVersionSchema.parse({
    id: `f2000000-0000-4000-8000-${String(versionNumber).padStart(12, '0')}`,
    deliverableId,
    workspaceId: WS,
    versionNumber,
    note: null,
    content: { kind: 'markdown', markdown: `第 ${versionNumber} 版` },
    savedBy: { id: 'u1', displayName: '吴磊', kind: 'user' },
    createdAt: '2026-03-01T02:00:00.000Z',
  })
}

describe('成果版本号与上限 helper', () => {
  it('新版本号取历史最大值 + 1，忽略其他成果版本，删除后编号不复用', () => {
    const versions = [
      makeVersion(DEL, 1),
      makeVersion(DEL, 5),
      makeVersion(DEL, 2),
      makeVersion(OTHER, 99),
    ]
    // 即使元数据 latestVersionNumber 落后于历史记录，也以历史最大值为准
    expect(nextDeliverableVersionNumber({ id: DEL, latestVersionNumber: 2 }, versions)).toBe(6)
    expect(nextDeliverableVersionNumber({ id: DEL, latestVersionNumber: 0 }, [])).toBe(1)
    // 删除中间版本后仍取历史最大值 + 1
    const afterDelete = versions.filter((item) => item.versionNumber !== 5)
    expect(nextDeliverableVersionNumber({ id: DEL, latestVersionNumber: 5 }, afterDelete)).toBe(6)
  })

  it('50 版上限按当前保留版本数计算并返回可复用提示；删除后可再追加', () => {
    const versions = Array.from({ length: DELIVERABLE_VERSION_LIMIT }, (_, index) =>
      makeVersion(DEL, index + 1),
    )
    expect(canAppendDeliverableVersion(49)).toBe(true)
    expect(canAppendDeliverableVersion(50)).toBe(false)
    expect(deliverableVersionLimitIssue(DEL, versions.slice(0, 49))).toBeNull()
    expect(deliverableVersionLimitIssue(DEL, versions)).toContain('请先导出或删除旧版本')
    expect(deliverableVersionLimitIssue(DEL, versions)).toContain('50')
    // 其他成果的版本不计入当前成果保留数
    const foreign = Array.from({ length: 50 }, (_, index) => makeVersion(OTHER, index + 1))
    expect(deliverableVersionLimitIssue(DEL, foreign)).toBeNull()
    // 删除一个非最新历史版本后保留数下降即可再次追加
    const afterDelete = versions.filter((item) => item.versionNumber !== 2)
    expect(afterDelete).toHaveLength(49)
    expect(deliverableVersionLimitIssue(DEL, afterDelete)).toBeNull()
  })
})
