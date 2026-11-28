// CI 预期失败判定矩阵单测（#112；Spec-e2e §7 / ADR 双轨 §5）——零基础设施。
// 判定权收归判定引擎：读 Playwright 结果 JSON **逐条**比对入库 graduation.failureSignature
// （毕业 verify-run 经人确认的那份证据），不依赖裸 expected-fail 语义。
// 五分支：失败且签名匹配→绿；基础设施→红；定位失败→红+待判断；其他签名不符→红；
// 预期失败却通过→红（触发 confirm-fix）。errorClass=unknown 永不判绿。
import { describe, expect, it } from 'vitest'
import { judgeReproRun, type JudgerDefectInput } from './matrix.js'
import type { FailureSignature } from '../signature/model.js'

const FILE = 'tests/repro/def-0001.spec.ts'
const TITLE = 'DEF-0001 点位名称纯空白被接受入库（契约 nonblank 规则缺席）'
const ASSERTION_ID = `${FILE}#${TITLE}#a1`

/** 入库签名（与 apps/e2e/defects/DEF-0001.json graduation.failureSignature 同形） */
const SIGNATURE: FailureSignature = {
  errorClass: 'assertion',
  assertionId: ASSERTION_ID,
  semanticMarkers: [
    { key: 'actual', value: '201' },
    { key: 'expected', value: '400' },
    { key: 'matcher', value: 'toBe' },
  ],
}

function defect(over: Partial<JudgerDefectInput> = {}): JudgerDefectInput {
  return { id: 'DEF-0001', status: 'graduated', specPath: FILE, failureSignature: SIGNATURE, ...over }
}

export interface CaseFixture {
  file?: string
  title?: string
  testStatus?: 'expected' | 'unexpected' | 'flaky' | 'skipped'
  expectedStatus?: 'passed' | 'failed' | 'skipped'
  resultStatus?: 'passed' | 'failed' | 'timedOut' | 'interrupted' | 'skipped'
  errors?: string[]
  retry?: number
}

/** 构造复现轨道结果 JSON（repro config 全量报告，无 onlyFailures——预期失败用例可见） */
export function reproReport(cases: CaseFixture[]): unknown {
  return {
    suites: cases.map((c) => {
      const file = c.file ?? FILE
      const title = c.title ?? TITLE
      const resultStatus = c.resultStatus ?? 'failed'
      return {
        title: file.split('/').pop(),
        file,
        specs: [
          {
            title,
            file,
            tests: [
              {
                status: c.testStatus ?? 'expected',
                expectedStatus: c.expectedStatus ?? 'failed',
                results: [
                  {
                    status: resultStatus,
                    retry: c.retry ?? 0,
                    errors: (c.errors ?? ['expect(received).toBe(expected)\n\nExpected: 400\nReceived: 201']).map(
                      (message) => ({ message }),
                    ),
                    attachments: [],
                  },
                ],
              },
            ],
          },
        ],
      }
    }),
    stats: {
      expected: cases.filter((c) => (c.testStatus ?? 'expected') === 'expected').length,
      unexpected: cases.filter((c) => c.testStatus === 'unexpected').length,
      flaky: cases.filter((c) => c.testStatus === 'flaky').length,
      skipped: cases.filter((c) => c.testStatus === 'skipped').length,
    },
  }
}

describe('judgeReproRun — 分支二：基础设施错误 → 红（预期失败注解不得洗白环境故障）', () => {
  it('连接失败（api 停服）→ infrastructure 红，即使带 test.fail() 注解', () => {
    const v = judgeReproRun({
      results: reproReport([{ errors: ['apiRequestContext.post: fetch failed'], resultStatus: 'failed' }]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('infrastructure')
    expect(v.cases[0]?.errorClass).toBe('infrastructure')
    expect(v.cases[0]?.green).toBe(false)
    expect(v.summary.infrastructure).toBe(1)
  })
  it('页面级超时 → infrastructure 红', () => {
    const v = judgeReproRun({
      results: reproReport([{ errors: ['page.goto: Timeout 30000ms exceeded'], resultStatus: 'timedOut' }]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('infrastructure')
  })
})

describe('judgeReproRun — 分支三：测试定位失败 → 红 + 待判断标记', () => {
  it('元素找不到 → locator 红且 needsHumanJudgment（需要人判断是 UI 改版还是缺陷）', () => {
    const v = judgeReproRun({
      results: reproReport([
        { errors: ['locator.click: Timeout 5000ms exceeded.\nCall log:\n  - waiting for locator(\'#missing-112\')'], resultStatus: 'failed' },
      ]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('locator')
    expect(v.cases[0]?.errorClass).toBe('locator')
    expect(v.cases[0]?.needsHumanJudgment).toBe(true)
    expect(v.summary.needsHumanJudgment).toBe(1)
    expect(v.cases[0]?.reason).toContain('需要人判断是 UI 改版还是缺陷')
  })
})

describe('judgeReproRun — 分支四：其他签名不符 → 红', () => {
  it('断言弱化（预期状态码 400→500）→ signature-mismatch 红，差异落在 expected 标记', () => {
    const v = judgeReproRun({
      results: reproReport([{ errors: ['expect(received).toBe(expected)\n\nExpected: 500\nReceived: 201'] }]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('signature-mismatch')
    expect(v.cases[0]?.signatureMatched).toBe(false)
    expect(v.cases[0]?.differences).toEqual(
      expect.arrayContaining([{ dimension: 'semanticMarkers', key: 'expected', a: '400', b: '500' }]),
    )
    expect(v.summary.signatureMismatch).toBe(1)
  })
  it('不在预期断言处失败（断言标识不符）→ signature-mismatch 红', () => {
    const v = judgeReproRun({
      results: reproReport([{ title: 'DEF-0001 别的断言', errors: ['expect(received).toBe(expected)\n\nExpected: 400\nReceived: 201'] }]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('signature-mismatch')
    expect(v.cases[0]?.differences.some((d) => d.dimension === 'assertionId')).toBe(true)
  })
})

describe('judgeReproRun — 分支五：预期失败却通过 → 红（触发 confirm-fix）', () => {
  it('缺陷已修（注解在场却通过）→ unexpected-pass 红 + confirmFix 触发标记', () => {
    const v = judgeReproRun({
      results: reproReport([{ testStatus: 'unexpected', expectedStatus: 'failed', resultStatus: 'passed', errors: [] }]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('unexpected-pass')
    expect(v.cases[0]?.confirmFix).toBe(true)
    expect(v.cases[0]?.reason).toContain('confirm-fix')
    expect(v.summary.unexpectedPass).toBe(1)
    expect(v.summary.confirmFix).toBe(1)
  })
})

describe('judgeReproRun — 证据不足档 unknown 永不判绿', () => {
  it('测试自身 throw 自由文本（无 expect 结构）→ unknown-class 红', () => {
    const v = judgeReproRun({
      results: reproReport([{ errors: ['Error: 某种说不清的失败'] }]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('unknown-class')
    expect(v.cases[0]?.errorClass).toBe('unknown')
    expect(v.summary.unknown).toBe(1)
  })
  it('入库签名本身是 unknown 档 → 不得判绿（即使观测完全一致）', () => {
    const unknownSig: FailureSignature = {
      errorClass: 'unknown',
      assertionId: ASSERTION_ID,
      semanticMarkers: [{ key: 'error.name', value: 'Error' }],
    }
    const v = judgeReproRun({
      results: reproReport([{ errors: ['Error: 某种说不清的失败'] }]),
      defects: [defect({ failureSignature: unknownSig })],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.green).toBe(false)
  })
})

describe('judgeReproRun — 分支一：预期失败且签名匹配 → 绿', () => {
  it('test.fail() 用例在预期断言处因预期原因失败（三要素全同）→ 判绿，输出可见失败用例与签名匹配', () => {
    const v = judgeReproRun({ results: reproReport([{}]), defects: [defect()] })
    expect(v.green).toBe(true)
    expect(v.cases).toHaveLength(1)
    const c = v.cases[0]
    expect(c?.branch).toBe('expected-fail-match')
    expect(c?.green).toBe(true)
    expect(c?.defectId).toBe('DEF-0001')
    expect(c?.expectedFail).toBe(true)
    expect(c?.errorClass).toBe('assertion')
    expect(c?.signatureMatched).toBe(true)
    expect(c?.needsHumanJudgment).toBe(false)
    expect(c?.confirmFix).toBe(false)
    expect(c?.assertionId).toBe(ASSERTION_ID)
    expect(v.summary.expectedFailMatched).toBe(1)
  })
})

describe('judgeReproRun — 结果 JSON 文件分量归一（真跑实证：repro 配置报告 basename）', () => {
  it('file 为 basename（相对 testDir）→ 按记录 specPath 归一后签名匹配判绿，不误报缺失用例', () => {
    const v = judgeReproRun({
      results: reproReport([{ file: 'def-0001.spec.ts' }]),
      defects: [defect()],
    })
    expect(v.green).toBe(true)
    expect(v.cases[0]?.branch).toBe('expected-fail-match')
    expect(v.cases[0]?.file).toBe(FILE)
    expect(v.cases[0]?.assertionId).toBe(ASSERTION_ID)
    expect(v.missingCases).toEqual([])
  })
  it('basename 归一后语义标记仍不符 → 红（归一不掩盖断言弱化）', () => {
    const v = judgeReproRun({
      results: reproReport([{ file: 'def-0001.spec.ts', errors: ['expect(received).toBe(expected)\n\nExpected: 500\nReceived: 201'] }]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('signature-mismatch')
  })
})

describe('judgeReproRun — 语义敏感性：措辞不绑定，语义标记绑定', () => {
  it('合法重构只改错误消息措辞（断言自定义消息不同）→ 仍判绿（三要素不变）', () => {
    const v = judgeReproRun({
      results: reproReport([
        { errors: ['expect(received).toBe(expected) // 点位名称不得为纯空白（契约 nonblank 规则）\n\nExpected: 400\nReceived: 201'] },
      ]),
      defects: [defect()],
    })
    expect(v.green).toBe(true)
    expect(v.cases[0]?.branch).toBe('expected-fail-match')
  })
  it('语义标记书写顺序不同（规范化后集合相等）→ 仍判绿', () => {
    const reordered: FailureSignature = {
      errorClass: 'assertion',
      assertionId: ASSERTION_ID,
      semanticMarkers: [
        { key: 'matcher', value: 'toBe' },
        { key: 'expected', value: '400' },
        { key: 'actual', value: '201' },
      ],
    }
    const v = judgeReproRun({ results: reproReport([{}]), defects: [defect({ failureSignature: reordered })] })
    expect(v.green).toBe(true)
  })
})

describe('judgeReproRun — 常绿回归（fixed / 无注解）', () => {
  it('无注解用例通过 → evergreen-pass 绿', () => {
    const v = judgeReproRun({
      results: reproReport([{ testStatus: 'expected', expectedStatus: 'passed', resultStatus: 'passed', errors: [] }]),
      defects: [defect({ status: 'fixed', failureSignature: null })],
    })
    expect(v.green).toBe(true)
    expect(v.cases[0]?.branch).toBe('evergreen-pass')
    expect(v.summary.evergreenPass).toBe(1)
  })
  it('无注解用例失败 → regression-fail 红（无签名豁免）', () => {
    const v = judgeReproRun({
      results: reproReport([{ testStatus: 'unexpected', expectedStatus: 'passed', resultStatus: 'failed' }]),
      defects: [defect({ status: 'fixed', failureSignature: null })],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('regression-fail')
  })
})

describe('judgeReproRun — 保守档：无证据一律不判绿', () => {
  it('预期失败但入库签名缺失 → missing-signature 红', () => {
    const v = judgeReproRun({ results: reproReport([{}]), defects: [defect({ failureSignature: null })] })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('missing-signature')
  })
  it('flaky（重试后时好时坏）→ 红', () => {
    const v = judgeReproRun({
      results: reproReport([{ testStatus: 'flaky', expectedStatus: 'failed', resultStatus: 'passed' }]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('flaky')
  })
  it('skipped（复现轨道禁 skip）→ 红', () => {
    const v = judgeReproRun({
      results: reproReport([{ testStatus: 'skipped', expectedStatus: 'skipped', resultStatus: 'skipped', errors: [] }]),
      defects: [defect()],
    })
    expect(v.green).toBe(false)
    expect(v.cases[0]?.branch).toBe('skipped')
  })
  it('graduated 记录却无对应用例结果（用例被删/未收集）→ 红 + missingCases', () => {
    const v = judgeReproRun({ results: reproReport([]), defects: [defect()] })
    expect(v.green).toBe(false)
    expect(v.missingCases).toEqual([{ defectId: 'DEF-0001', specPath: FILE, status: 'graduated' }])
  })
  it('非法结果 JSON → errors 非空且红（不编造判定）', () => {
    const v = judgeReproRun({ results: { nope: true }, defects: [defect()] })
    expect(v.green).toBe(false)
    expect(v.errors.length).toBeGreaterThan(0)
  })
  it('复现轨道零用例 → 红并给出诊断（无回归保障不得判绿）', () => {
    const v = judgeReproRun({ results: reproReport([]), defects: [] })
    expect(v.green).toBe(false)
    expect(v.errors.join(' ')).toContain('未收集到任何用例')
  })
})

describe('judgeReproRun — 多用例逐条判定（整体绿 = 全部判绿）', () => {
  const OTHER = 'tests/repro/def-0002.spec.ts'
  const OTHER_TITLE = 'DEF-0002 另一条缺陷'
  const otherDefect: JudgerDefectInput = {
    id: 'DEF-0002',
    status: 'graduated',
    specPath: OTHER,
    failureSignature: {
      errorClass: 'assertion',
      assertionId: `${OTHER}#${OTHER_TITLE}#a1`,
      semanticMarkers: [{ key: 'actual', value: '500' }, { key: 'expected', value: '400' }, { key: 'matcher', value: 'toBe' }],
    },
  }
  it('一条预期失败匹配 + 一条基础设施错误 → 整体红（逐条可见）', () => {
    const v = judgeReproRun({
      results: reproReport([
        {},
        { file: OTHER, title: OTHER_TITLE, errors: ['apiRequestContext.post: ECONNREFUSED'], resultStatus: 'failed' },
      ]),
      defects: [defect(), otherDefect],
    })
    expect(v.green).toBe(false)
    expect(v.cases).toHaveLength(2)
    expect(v.cases[0]?.green).toBe(true)
    expect(v.cases[1]?.green).toBe(false)
    expect(v.summary.green).toBe(1)
    expect(v.summary.red).toBe(1)
  })
  it('两条预期失败均匹配 → 整体绿', () => {
    const v = judgeReproRun({
      results: reproReport([
        {},
        { file: OTHER, title: OTHER_TITLE, errors: ['expect(received).toBe(expected)\n\nExpected: 400\nReceived: 500'] },
      ]),
      defects: [defect(), otherDefect],
    })
    expect(v.green).toBe(true)
    expect(v.summary.expectedFailMatched).toBe(2)
  })
  it('无缺陷记录背书的用例 → orphanCases 登记（索引一致性权威校验归 #116）', () => {
    const v = judgeReproRun({
      results: reproReport([{ file: OTHER, title: OTHER_TITLE, testStatus: 'expected', expectedStatus: 'passed', resultStatus: 'passed', errors: [] }]),
      defects: [],
    })
    expect(v.orphanCases).toEqual([OTHER])
    expect(v.cases[0]?.defectId).toBeNull()
    expect(v.cases[0]?.branch).toBe('evergreen-pass')
  })
})