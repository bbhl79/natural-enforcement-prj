// triage 衔接单测（#114；Spec-e2e §16：过门禁缺陷 → needs-triage + issue 回链；
// 证据不全 → needs-info，补证责任明确）。零基础设施：纯函数 + 构造记录。
import { describe, expect, it } from 'vitest'
import { DefectRecordSchema, type DefectRecord } from './defect/schema.js'
import { linkTriageIssue, planNeedsInfo, planTriage } from './triage.js'

function record(overrides: Partial<DefectRecord> = {}): DefectRecord {
  const base = {
    schemaVersion: 1,
    id: 'DEF-0002',
    title: '点位名称首尾空白填充绕过查重（唯一约束按字节精确匹配）',
    summary: '基准名创建后，填充名（基准名+尾随空格）仍 201 入库，视觉同名重复记录产生。',
    status: 'reported',
    engine: 'fast-check',
    layer: 'api',
    discoveredAt: '2026-11-29T00:00:00Z',
    discoveredBy: 'offline',
    charter: '#125 Charter-记录完整性-点位名称查重与唯一性',
    suspectedArea: 'packages/contracts/src/enforcement-point.ts（nameSchema 无 trim/规范化）',
    severity: 'medium',
    reproducibility: {
      kind: 'external-state',
      replayCommand: 'node apps/e2e/replay/DEF-0002.mjs',
      counterexample: {
        property: 'P0/GAP-PT-NAME-02/point-name-dedup',
        request: { method: 'POST', path: '/enforcement-points', body: { name: '点位查重-a1b2c3 ', lat: 23.1291, lng: 113.2644 } },
      },
      gate: { attempts: 3, keySpaces: ['rpt-a1', 'rpt-a2', 'rpt-a3'], allFailed: true, signatureMatched: true },
    },
    evidence: [{ type: 'json-report', uri: '.artifacts/e2e/rpt-a1/replay.json' }],
    sanitized: true,
  }
  const merged = { ...base, ...overrides } as unknown
  const parsed = DefectRecordSchema.safeParse(merged)
  if (!parsed.success) throw new Error(`夹具记录非法：${parsed.error.issues[0]?.message}`)
  return parsed.data
}

describe('planTriage（过门禁缺陷 → needs-triage issue 文案）', () => {
  it('reported + 门禁实测通过 → 计划含标题/正文（记录路径、replay、门禁、证据、charter 回链）', () => {
    const r = planTriage(record())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.title).toContain('点位名称首尾空白填充绕过查重')
    expect(r.body).toContain('apps/e2e/defects/DEF-0002.json')
    expect(r.body).toContain('node apps/e2e/replay/DEF-0002.mjs')
    expect(r.body).toContain('needs-triage')
    expect(r.body).toContain('.artifacts/e2e/rpt-a1/replay.json')
    expect(r.body).toContain('#125')
    expect(r.body).toContain('3 轮')
  })

  it('门禁未过（allFailed=false）→ 拒绝 8（证据不全的发现走 needs-info，不冒充过门禁）', () => {
    const rec = record()
    const broken = {
      ...rec,
      reproducibility: { ...rec.reproducibility, gate: { ...rec.reproducibility.gate, allFailed: false } },
    } as DefectRecord
    const r = planTriage(broken)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe(8)
    expect(r.error).toContain('门禁')
  })

  it('轮次低于被测路径下限 → 拒绝 8', () => {
    const rec = record()
    const broken = {
      ...rec,
      reproducibility: {
        ...rec.reproducibility,
        gate: { ...rec.reproducibility.gate, attempts: 2, keySpaces: ['rpt-a1', 'rpt-a2'] },
      },
    } as DefectRecord
    const r = planTriage(broken)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe(8)
  })

  it('已回链（issue 在场）→ 拒绝 8 并指出既有 issue（不重复建 issue）', () => {
    const r = planTriage(record({ issue: 130 } as Partial<DefectRecord>))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe(8)
    expect(r.error).toContain('130')
  })

  it('graduated（毕业未回链）→ 允许补登：正文如实标 status=graduated + 补登说明（review-round3；DEF-0003/0004 缺口）', () => {
    const r = planTriage(record({ status: 'graduated' } as Partial<DefectRecord>))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.body).toContain('status=graduated')
    expect(r.body).toContain('补登')
    expect(r.body).not.toContain('status=reported')
  })

  it('fixed/retired → 拒绝 8（豁免：修复/退役后无待裁决业务决策，不走 triage 入口；DEF-0001 先例）', () => {
    for (const status of ['fixed', 'retired'] as const) {
      const rec = record()
      const r = planTriage({ ...rec, status } as DefectRecord)
      expect(r.ok).toBe(false)
      if (r.ok) continue
      expect(r.code).toBe(8)
      expect(r.error).toContain('豁免')
    }
  })
})

describe('linkTriageIssue（缺陷 JSON issue 字段回链）', () => {
  it('写入 issue 字段，其余字段逐字节保留（事实源只增不改）', () => {
    const rec = record()
    const r = linkTriageIssue(rec, 130)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.record.issue).toBe(130)
    expect(r.record).toEqual({ ...rec, issue: 130 })
    expect(DefectRecordSchema.safeParse(r.record).success).toBe(true)
  })

  it('回链前重核前置：门禁未过 → 拒绝 8（写锁临界区内再验，不信任计划阶段结论）', () => {
    const rec = record()
    const broken = {
      ...rec,
      reproducibility: { ...rec.reproducibility, gate: { ...rec.reproducibility.gate, allFailed: false } },
    } as DefectRecord
    const r = linkTriageIssue(broken, 130)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe(8)
  })

  it('graduated 补登回链 → 写入 issue 字段（毕业未回链缺口的合规补登路径）', () => {
    const rec = record({ status: 'graduated' } as Partial<DefectRecord>)
    const r = linkTriageIssue(rec, 130)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.record.issue).toBe(130)
    expect(r.record.status).toBe('graduated')
  })

  it('已回链 → 拒绝 8；issue 编号非法 → 拒绝 2', () => {
    const linked = record({ issue: 130 } as Partial<DefectRecord>)
    expect(linkTriageIssue(linked, 131).ok).toBe(false)
    const r = linkTriageIssue(record(), 0)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe(2)
  })
})

describe('planNeedsInfo（证据不全 → needs-info，补证责任明确）', () => {
  const payload = {
    title: '证据终态吸收性缺口（markReady/markFailed 无 WHERE status 守卫）',
    summary: 'evidence.repo 终态更新仅按 id，重复/乱序 job 理论上可改写终态；公开 API 无再触发处理路径。',
    missing: '无公开 API 再触发处理路径：需队列级访问构造重复/乱序 job，并在独立键空间重放验证终态不可改写',
    owner: 'charter-125-claimant',
    charter: '#125 Charter-记录完整性-点位名称查重与唯一性',
    evidence: [{ type: 'log', uri: '.artifacts/e2e/exp114/logs/api.log' }],
  }

  it('合法载荷 → 标题/正文含缺失证据与补证责任人（needs-info 语义）', () => {
    const r = planNeedsInfo(payload)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.title).toContain('证据不全')
    expect(r.body).toContain('needs-info')
    expect(r.body).toContain(payload.missing)
    expect(r.body).toContain('charter-125-claimant')
    expect(r.body).toContain('补证')
    expect(r.body).toContain('devenv e2e report')
  })

  it('缺 missing（缺证描述）→ 拒绝 2（补证责任必须明确，不得笼统标记）', () => {
    const r = planNeedsInfo({ ...payload, missing: '   ' })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe(2)
  })

  it('缺 title/summary → 拒绝 2；owner 缺省时回退发现者/报告人', () => {
    expect(planNeedsInfo({ ...payload, title: '' }).ok).toBe(false)
    expect(planNeedsInfo({ ...payload, summary: '' }).ok).toBe(false)
    const r = planNeedsInfo({ ...payload, owner: undefined, discoveredBy: 'hulei815-agent' })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.body).toContain('hulei815-agent')
  })
})