// 签名 rebase 共享原语单测（review 整改 R1）——零基础设施。
//
// 生产关键不变量：毕业 verify-run 入库的 graduation.failureSignature（graduate/judge.ts
// 产出）与 CI 判定引擎观测签名（judger/matrix.ts 产出）必须**归一同一口径**——否则
// DEF 签名匹配在生产静默断裂（预期失败签名永不匹配 → 常绿回归形同虚设）。
// 评审发现两处 rebaseSignature 复制已发散（一处 canonicalize 一处没有、一处归一路径
// 一处没有）；本文件钉住共享原语的canonical行为 + 两侧端到端等价证明。
import { describe, expect, it } from 'vitest'
import { compareSignatures } from './compare.js'
import { rebaseSignatureToSpec, normalizeSpecPath } from './rebase.js'
import { judgeVerifyRun, EXECUTION_RECEIPT_NAME } from '../graduate/judge.js'
import { judgeReproRun } from '../judger/matrix.js'
import type { PlaywrightFailure } from './extract.js'

const SPEC = 'tests/repro/def-0001.spec.ts'
const TITLE = 'DEF-0001 点位名称接受 NUL'
const ERROR_MESSAGE = 'expect(received).toBe(expected)\n\nExpected: 400\nReceived: 201'

function failure(file: string): PlaywrightFailure {
  return {
    file,
    titlePath: [TITLE],
    assertionId: `${file}#${TITLE}#a1`,
    testStatus: 'unexpected',
    expectedStatus: 'failed',
    retry: 0,
    signature: {
      errorClass: 'assertion',
      assertionId: `${file}#${TITLE}#a1`,
      // 乱序 + 首尾空白标记：canonicalize 后须归一（排序 + trim）
      semanticMarkers: [
        { key: 'matcher', value: ' toBe ' },
        { key: 'actual', value: '201' },
        { key: 'expected', value: '400' },
      ],
    },
  }
}

describe('rebaseSignatureToSpec — 共享原语 canonical 行为', () => {
  it('file 分量换成归一后的 specPath，保留标题路径与断言序号', () => {
    const sig = rebaseSignatureToSpec(failure('.verify-run/def-0001.verify.spec.ts'), SPEC)
    expect(sig.assertionId).toBe(`${SPEC}#${TITLE}#a1`)
    expect(sig.errorClass).toBe('assertion')
  })

  it('specPath 带 ./ 前缀 → 归一剥除（与矩阵侧 normalizePath 同口径）', () => {
    const sig = rebaseSignatureToSpec(failure('.verify-run/def-0001.verify.spec.ts'), `./${SPEC}`)
    expect(sig.assertionId).toBe(`${SPEC}#${TITLE}#a1`)
  })

  it('语义标记 canonicalize（排序 + trim）——比对/落盘形状稳定', () => {
    const sig = rebaseSignatureToSpec(failure('.verify-run/def-0001.verify.spec.ts'), SPEC)
    expect(sig.semanticMarkers).toEqual([
      { key: 'actual', value: '201' },
      { key: 'expected', value: '400' },
      { key: 'matcher', value: 'toBe' },
    ])
  })

  it('同一输入对的输出幂等且与书写顺序无关（规范化形态相等）', () => {
    const a = rebaseSignatureToSpec(failure('.verify-run/def-0001.verify.spec.ts'), SPEC)
    const scrambled = failure('.verify-run/def-0001.verify.spec.ts')
    scrambled.signature = {
      ...scrambled.signature,
      semanticMarkers: [...scrambled.signature.semanticMarkers].reverse(),
    }
    const b = rebaseSignatureToSpec(scrambled, SPEC)
    expect(a).toEqual(b)
  })

  it('normalizeSpecPath 只剥开头 ./（路径中段不动）', () => {
    expect(normalizeSpecPath('./tests/repro/def-0001.spec.ts')).toBe('tests/repro/def-0001.spec.ts')
    expect(normalizeSpecPath('tests/repro/def-0001.spec.ts')).toBe('tests/repro/def-0001.spec.ts')
    expect(normalizeSpecPath('tests/./repro/def-0001.spec.ts')).toBe('tests/./repro/def-0001.spec.ts')
  })
})

// ---------------------------------------------------------------------------
// 端到端等价证明：同一份缺陷证据经 verify-run 判定入库的签名，与 CI 复现轨道
// 观测的签名经 compareSignatures 必须 matched（两侧消费同一共享原语）。
// ---------------------------------------------------------------------------

function b64(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64')
}

const RECEIPT = { requestSent: true, method: 'POST', path: '/enforcement-points', status: 201 }

/** verify-run 形态结果 JSON（file 在 .verify-run/ 树外位置，独立 verify 配置） */
function verifyRunResults(): unknown {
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
                status: 'unexpected',
                expectedStatus: 'failed',
                results: [
                  {
                    status: 'failed',
                    retry: 0,
                    errors: [{ message: ERROR_MESSAGE }],
                    attachments: [
                      {
                        name: EXECUTION_RECEIPT_NAME,
                        contentType: 'application/json',
                        body: b64(JSON.stringify({ schemaVersion: 1, ...RECEIPT })),
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
  }
}

/** 复现轨道形态结果 JSON（同一份缺陷证据在 repro 配置真跑；file 分量是 repro 路径） */
function reproResults(file: string): unknown {
  return {
    suites: [
      {
        title: file.split('/').pop(),
        file,
        specs: [
          {
            title: TITLE,
            file,
            tests: [
              {
                status: 'expected',
                expectedStatus: 'failed',
                results: [{ status: 'failed', retry: 0, errors: [{ message: ERROR_MESSAGE }], attachments: [] }],
              },
            ],
          },
        ],
      },
    ],
    stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
  }
}

describe('R1 等价证明 — 毕业入库签名 ≡ CI 观测签名（同一证据、同一共享原语）', () => {
  it('verify-run 入库签名与复现轨道观测签名 compareSignatures=matched，CI 判绿 expected-fail-match', () => {
    // ① 毕业第一段：verify-run 真跑判定 → 入库签名（rebased 到 repro 身份）
    const assertionId = `${SPEC}#${TITLE}#a1`
    const v = judgeVerifyRun({
      results: verifyRunResults(),
      expect: 'fail',
      specRel: SPEC,
      assertionId,
      request: { method: 'POST', path: '/enforcement-points' },
      expectStatus: 400,
    })
    expect(v.ok).toBe(true)
    expect(v.signature).not.toBeNull()
    const stored = v.signature

    // ② CI 复现轨道：同一份证据真跑，判定引擎逐条比对入库签名
    const verdict = judgeReproRun({
      results: reproResults(SPEC),
      defects: [{ id: 'DEF-0001', status: 'graduated', specPath: SPEC, failureSignature: stored }],
    })
    expect(verdict.cases).toHaveLength(1)
    expect(verdict.cases[0]?.branch).toBe('expected-fail-match')
    expect(verdict.cases[0]?.green).toBe(true)
    expect(verdict.green).toBe(true)

    // ③ 观测签名与入库签名逐字段相等（同一共享原语 → 同一规范化形态）
    const observed = verdict.cases[0]?.signature
    expect(observed).toEqual(stored)
    expect(compareSignatures(stored, observed).matched).toBe(true)
  })

  it('复现轨道结果 JSON 的 file 分量是 basename（真跑实证形态）→ 归一后仍 matched', () => {
    const assertionId = `${SPEC}#${TITLE}#a1`
    const v = judgeVerifyRun({
      results: verifyRunResults(),
      expect: 'fail',
      specRel: SPEC,
      assertionId,
      request: { method: 'POST', path: '/enforcement-points' },
      expectStatus: 400,
    })
    const verdict = judgeReproRun({
      results: reproResults('def-0001.spec.ts'), // repro 配置报告相对 testDir 的 basename
      defects: [{ id: 'DEF-0001', status: 'graduated', specPath: SPEC, failureSignature: v.signature }],
    })
    expect(verdict.cases[0]?.branch).toBe('expected-fail-match')
    expect(verdict.cases[0]?.green).toBe(true)
  })
})
