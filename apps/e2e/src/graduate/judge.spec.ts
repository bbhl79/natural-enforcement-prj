// 毕业真跑判定单测（#110；Spec-e2e §6/§7 / ADR 双轨 §4/§5）——零基础设施。
// **两个方向都核对证据真实执行**（兜底 #109 ADR 盲区：签名比对 alone 不能证明断言
// 真跑过被测路径）：失败 = 预期断言失败（errorClass=assertion）而非环境错误，且执行
// 回执证请求真发出、观测值与签名 actual 标记一致；通过 = 断言真实执行（回执在场）
// 而非空转。判定不符 → 宿主 exit 9 零落盘。签名 rebased 到复现轨道身份（#112 比对同一份）。
import { describe, expect, it } from 'vitest'
import { judgeVerifyRun, EXECUTION_RECEIPT_NAME } from './judge.js'
import { EXECUTION_RECEIPT_NAME as RECEIPT_NAME } from './transcribe.js'

const SPEC_REL = 'tests/repro/def-0001.spec.ts'
const TITLE = 'DEF-0001 点位名称纯空白被接受入库（契约 nonblank 规则缺席）'
const ASSERTION_ID = `${SPEC_REL}#${TITLE}#a1`
const REQUEST = { method: 'POST', path: '/enforcement-points' }

function b64(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64')
}

interface FixtureOpts {
  status?: 'passed' | 'failed'
  expectedStatus?: 'passed' | 'failed'
  testStatus?: 'unexpected' | 'expected' | 'skipped'
  errorMessage?: string | null
  receipt?: { requestSent: boolean; method: string; path: string; status: number } | null
  stats?: { expected: number; unexpected: number; flaky: number; skipped: number }
}

// 构造单用例 Playwright 结果 JSON（与 verify config 的 json reporter 同形）
function results(opts: FixtureOpts = {}): unknown {
  const status = opts.status ?? 'failed'
  const errorMessage = opts.errorMessage === undefined ? 'expect(received).toBe(expected)\n\nExpected: 400\nReceived: 201' : opts.errorMessage
  const receipt = opts.receipt === undefined ? { requestSent: true, method: 'POST', path: '/enforcement-points', status: 201 } : opts.receipt
  const attachments = receipt === null ? [] : [{ name: RECEIPT_NAME, contentType: 'application/json', body: b64(JSON.stringify({ schemaVersion: 1, ...receipt })) }]
  const errors = errorMessage === null ? [] : [{ message: errorMessage }]
  return {
    suites: [
      {
        title: 'def-0001.verify.spec.ts',
        file: '.verify-run/def-0001.verify.spec.ts',
        specs: [
          {
            title: TITLE,
            file: '.verify-run/def-0001.verify.spec.ts',
            tests: [
              {
                status: opts.testStatus ?? (status === 'failed' ? 'unexpected' : 'expected'),
                expectedStatus: opts.expectedStatus ?? (status === 'failed' ? 'failed' : 'passed'),
                results: [{ status, retry: 0, errors, attachments }],
              },
            ],
          },
        ],
      },
    ],
    stats: opts.stats ?? { expected: status === 'passed' ? 1 : 0, unexpected: status === 'failed' ? 1 : 0, flaky: 0, skipped: 0 },
  }
}

const failInput = { expect: 'fail' as const, specRel: SPEC_REL, assertionId: ASSERTION_ID, request: REQUEST, expectStatus: 400 }
const passInput = { expect: 'pass' as const, specRel: SPEC_REL, assertionId: ASSERTION_ID, request: REQUEST, expectStatus: 400 }

describe('judgeVerifyRun — expect=fail（未修必须失败）', () => {
  it('真实断言失败 + 执行回执 → reproduced，签名 rebased 到 repro 身份', () => {
    const v = judgeVerifyRun({ ...failInput, results: results() })
    expect(v.ok).toBe(true)
    expect(v.verdict).toBe('reproduced')
    expect(v.executed).toBe(true)
    expect(v.signature?.errorClass).toBe('assertion')
    expect(v.signature?.assertionId).toBe(ASSERTION_ID)
    expect(v.signature?.semanticMarkers).toEqual(
      expect.arrayContaining([{ key: 'matcher', value: 'toBe' }, { key: 'expected', value: '400' }, { key: 'actual', value: '201' }]),
    )
  })
  it('空转（无执行回执）→ not-executed（签名比对 alone 不足以判过，兜底盲区）', () => {
    const v = judgeVerifyRun({ ...failInput, results: results({ receipt: null }) })
    expect(v.ok).toBe(false)
    expect(v.verdict).toBe('not-executed')
  })
  it('基础设施错误（连接失败）→ wrong-error-class（不是预期断言失败）', () => {
    const v = judgeVerifyRun({ ...failInput, results: results({ errorMessage: 'fetch failed', receipt: null }) })
    expect(v.ok).toBe(false)
    expect(v.verdict).toBe('wrong-error-class')
    expect(v.errorClass).toBe('infrastructure')
  })
  it('定位失败 → wrong-error-class（需人判断，不得当预期断言失败）', () => {
    const v = judgeVerifyRun({ ...failInput, results: results({ errorMessage: 'locator.click: Timeout 30000ms exceeded', receipt: null }) })
    expect(v.ok).toBe(false)
    expect(v.verdict).toBe('wrong-error-class')
    expect(v.errorClass).toBe('locator')
  })
  it('却通过（unexpected=0）→ did-not-fail', () => {
    const v = judgeVerifyRun({ ...failInput, results: results({ status: 'passed', errorMessage: null }) })
    expect(v.ok).toBe(false)
    expect(v.verdict).toBe('did-not-fail')
  })
  it('回执观测值与签名 actual 标记不符 → execution-mismatch（断言未行使真实路径）', () => {
    const v = judgeVerifyRun({ ...failInput, results: results({ receipt: { requestSent: true, method: 'POST', path: '/enforcement-points', status: 500 } }) })
    expect(v.ok).toBe(false)
    expect(v.verdict).toBe('execution-mismatch')
  })
  it('回执请求事实不符（path 不同）→ not-executed', () => {
    const v = judgeVerifyRun({ ...failInput, results: results({ receipt: { requestSent: true, method: 'POST', path: '/other', status: 201 } }) })
    expect(v.ok).toBe(false)
    expect(v.verdict).toBe('not-executed')
  })
  it('断言弱化（expected 标记 ≠ 派生期望 400）→ assertion-mismatch', () => {
    const v = judgeVerifyRun({ ...failInput, results: results({ errorMessage: 'expect(received).toBe(expected)\n\nExpected: 400\nReceived: 201', expectStatus: 400 }) })
    expect(v.ok).toBe(true) // 一致时过
    const weakened = judgeVerifyRun({ ...failInput, expectStatus: 422, results: results() })
    expect(weakened.ok).toBe(false)
    expect(weakened.verdict).toBe('assertion-mismatch')
  })
})

describe('judgeVerifyRun — expect=pass（fixImmediate 必须通过）', () => {
  it('真实通过 + 执行回执 → passed（断言真实执行，非空转）', () => {
    const v = judgeVerifyRun({ ...passInput, results: results({ status: 'passed', errorMessage: null, receipt: { requestSent: true, method: 'POST', path: '/enforcement-points', status: 400 } }) })
    expect(v.ok).toBe(true)
    expect(v.verdict).toBe('passed')
    expect(v.executed).toBe(true)
    expect(v.signature).toBeNull()
  })
  it('空转通过（无执行回执）→ not-executed（不得伪装成断言真跑）', () => {
    const v = judgeVerifyRun({ ...passInput, results: results({ status: 'passed', errorMessage: null, receipt: null }) })
    expect(v.ok).toBe(false)
    expect(v.verdict).toBe('not-executed')
  })
  it('却失败 → still-failing', () => {
    const v = judgeVerifyRun({ ...passInput, results: results({ status: 'failed' }) })
    expect(v.ok).toBe(false)
    expect(v.verdict).toBe('still-failing')
  })
})

describe('judgeVerifyRun — 报告完整性', () => {
  it('非法结果 JSON → invalid-results', () => {
    const v = judgeVerifyRun({ ...failInput, results: { nope: true } })
    expect(v.ok).toBe(false)
    expect(v.verdict).toBe('invalid-results')
  })
  it('执行回执附件名与转写模板一致（同一证据通道）', () => {
    expect(EXECUTION_RECEIPT_NAME).toBe(RECEIPT_NAME)
  })
})