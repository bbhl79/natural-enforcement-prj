// session sheet 单测（#114；Spec-e2e §15「session sheet 必须回答被检验的规则是否
// 被违反，而非只罗列技术异常」）。零基础设施：纯函数 + 临时构造的 results.json。
import { describe, expect, it } from 'vitest'
import {
  buildSessionSheet,
  renderSessionSheetMarkdown,
  SessionSheetPayloadSchema,
  type SessionSheet,
} from './session-sheet.js'

const CHARTER = { issue: 125, title: 'Charter-记录完整性-点位名称查重与唯一性', url: 'https://github.com/bbhl79/natural-enforcement-prj/issues/125' }
const RUN_ID = 'exp114-wt-gaps'
const ARTIFACTS = `/repo/.artifacts/e2e/${RUN_ID}`

function b64(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')
}

function findingAttachment(property: string, rule: string, seed = 1590727704): { name: string; body: string; contentType: string } {
  return {
    name: 'property-finding',
    contentType: 'application/json',
    body: b64({
      schemaVersion: 1,
      engine: 'fast-check',
      property,
      rule,
      charter: '#125',
      seed,
      counterexample: ['a1b2c3', ' '],
      counterexamplePath: '0:0',
      numRuns: 10,
      numShrinks: 3,
      request: { method: 'post', path: '/enforcement-points', body: { name: '点位查重-a1b2c3 ', lat: 23.1291, lng: 113.2644 } },
    }),
  }
}

function runAttachment(property: string, rule: string): { name: string; body: string; contentType: string } {
  return {
    name: 'property-run',
    contentType: 'application/json',
    body: b64({ schemaVersion: 1, engine: 'fast-check', property, rule, charter: '#125', seed: 42, numRuns: 25, failed: false }),
  }
}

interface SpecFixture {
  title: string
  status: string
  attachments?: { name: string; body: string; contentType: string }[]
  errorMessage?: string
}

function resultsJson(specs: SpecFixture[]): unknown {
  return {
    config: { rootDir: '/workspace/apps/e2e' },
    suites: [
      {
        title: 'properties/charter-gap-probes.spec.ts',
        file: 'properties/charter-gap-probes.spec.ts',
        suites: [],
        specs: specs.map((s) => ({
          title: s.title,
          ok: s.status === 'passed',
          tests: [
            {
              results: [
                {
                  status: s.status,
                  attachments: s.attachments ?? [],
                  ...(s.errorMessage === undefined ? {} : { error: { message: s.errorMessage } }),
                },
              ],
            },
          ],
        })),
      },
    ],
    stats: { expected: 0, unexpected: specs.filter((s) => s.status === 'failed').length, flaky: 0, skipped: 0 },
  }
}

function payload(specs: SpecFixture[]): unknown {
  return {
    charter: CHARTER,
    runId: RUN_ID,
    artifactsDir: ARTIFACTS,
    rulesUnderTest: '记录完整性——点位名称查重：首尾空白填充名应与基准名视为同一点位。',
    results: resultsJson(specs),
  }
}

describe('buildSessionSheet（被检验的规则是否被违反）', () => {
  it('属性违反 → verdict=violated，回答「是」，逐规则判定携带证据指针', () => {
    const sheet = buildSessionSheet(
      payload([
        { title: 'GAP-PT-NAME-02 点位名称查重', status: 'failed', attachments: [findingAttachment('P0/GAP-PT-NAME-02/point-name-dedup', 'GAP-PT-NAME-02')] },
      ]),
    )
    expect(sheet.verdict).toBe('violated')
    expect(sheet.answer.startsWith('是')).toBe(true)
    expect(sheet.ruleVerdicts).toHaveLength(1)
    const rv = sheet.ruleVerdicts[0]
    expect(rv?.rule).toBe('GAP-PT-NAME-02')
    expect(rv?.property).toBe('P0/GAP-PT-NAME-02/point-name-dedup')
    expect(rv?.violated).toBe(true)
    expect(rv?.seed).toBe(1590727704)
    expect(rv?.evidence).toContain(`.artifacts/e2e/${RUN_ID}/results.json`)
    expect(sheet.question).toBe('被检验的规则是否被违反')
    expect(sheet.charter.issue).toBe(125)
    expect(sheet.rulesUnderTest).toContain('记录完整性')
  })

  it('规则属性全绿 → verdict=not-violated，回答「否」（不是笼统 passed）', () => {
    const sheet = buildSessionSheet(
      payload([
        { title: 'PT-GEO 半径语义', status: 'passed', attachments: [runAttachment('P0/PT-GEO/nearby-radius', 'PT-GEO')] },
      ]),
    )
    expect(sheet.verdict).toBe('not-violated')
    expect(sheet.answer.startsWith('否')).toBe(true)
    expect(sheet.greenProperties).toHaveLength(1)
    expect(sheet.greenProperties[0]?.rule).toBe('PT-GEO')
    expect(sheet.ruleVerdicts).toHaveLength(0)
  })

  it('只有技术异常（无规则证据）→ verdict=inconclusive，回答「证据不足」，异常单列不作规则判定', () => {
    const sheet = buildSessionSheet(
      payload([
        { title: 'harness 自检', status: 'failed', errorMessage: 'Error: expect(1+1).toBe(3)' },
      ]),
    )
    expect(sheet.verdict).toBe('inconclusive')
    expect(sheet.answer.startsWith('证据不足')).toBe(true)
    expect(sheet.technicalAnomalies).toHaveLength(1)
    expect(sheet.technicalAnomalies[0]?.test).toBe('harness 自检')
    expect(sheet.ruleVerdicts).toHaveLength(0)
    expect(sheet.nextActions.join('\n')).toContain('needs-info')
  })

  it('违反 + 绿跑混合 → violated 优先，绿跑规则仍留档', () => {
    const sheet = buildSessionSheet(
      payload([
        { title: 'GAP-PT-NAME-02', status: 'failed', attachments: [findingAttachment('P0/GAP-PT-NAME-02/point-name-dedup', 'GAP-PT-NAME-02')] },
        { title: 'PT-GEO', status: 'passed', attachments: [runAttachment('P0/PT-GEO/nearby-radius', 'PT-GEO')] },
      ]),
    )
    expect(sheet.verdict).toBe('violated')
    expect(sheet.ruleVerdicts).toHaveLength(1)
    expect(sheet.greenProperties).toHaveLength(1)
  })

  it('基础设施错误（fetch failed）归技术异常 infrastructure 档，不冒充规则违反', () => {
    const sheet = buildSessionSheet(
      payload([{ title: 'charter-run-binding', status: 'failed', errorMessage: 'TypeError: fetch failed' }]),
    )
    expect(sheet.verdict).toBe('inconclusive')
    expect(sheet.technicalAnomalies[0]?.errorClass).toBe('infrastructure')
  })

  it('skip 用例单列「未行使」，不算规则证据', () => {
    const sheet = buildSessionSheet(
      payload([
        { title: 'GAP 探针（默认 skip）', status: 'skipped' },
        { title: 'PT-GEO', status: 'passed', attachments: [runAttachment('P0/PT-GEO/nearby-radius', 'PT-GEO')] },
      ]),
    )
    expect(sheet.skipped).toHaveLength(1)
    expect(sheet.verdict).toBe('not-violated')
  })

  it('空结果（无任何用例）→ inconclusive（不得宣称规则在场）', () => {
    const sheet = buildSessionSheet(payload([]))
    expect(sheet.verdict).toBe('inconclusive')
  })

  it('载荷非法（缺 charter/runId）→ schema 拒绝', () => {
    expect(SessionSheetPayloadSchema.safeParse({ runId: RUN_ID }).success).toBe(false)
    expect(SessionSheetPayloadSchema.safeParse(payload([])).success).toBe(true)
  })
})

describe('renderSessionSheetMarkdown', () => {
  it('markdown 以「被检验的规则是否被违反」为设问并给出回答与证据指针', () => {
    const sheet: SessionSheet = buildSessionSheet(
      payload([
        { title: 'GAP-PT-NAME-02', status: 'failed', attachments: [findingAttachment('P0/GAP-PT-NAME-02/point-name-dedup', 'GAP-PT-NAME-02')] },
      ]),
    )
    const md = renderSessionSheetMarkdown(sheet)
    expect(md).toContain('被检验的规则是否被违反')
    expect(md).toContain(sheet.answer)
    expect(md).toContain('GAP-PT-NAME-02')
    expect(md).toContain(`.artifacts/e2e/${RUN_ID}/results.json`)
    expect(md).toContain('#125')
  })
})