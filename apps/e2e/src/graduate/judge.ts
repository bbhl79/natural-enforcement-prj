// 毕业真跑判定（#110；Spec-e2e §6/§7 / ADR 双轨 §4/§5）。
//
// **两个方向都核对证据真实执行**——这是 #109 ADR 明记盲区的兜底：签名比对只核
// 「同一断言同一原因」，不核断言是否真的行使了被测路径（空转脚本 + 标记会伪过）。
// 本判定在签名之上叠加**执行回执**核对（转写模板经 testInfo.attach 写入 results JSON
// 的真实请求事实）：
//   - expect=fail（未修）：必须是**预期断言失败**（errorClass=assertion，非基础设施/
//     定位/unknown），断言标识匹配，且回执证请求真发出、观测 status 与签名 actual 标记
//     一致（断言确实对着真实响应失败，不是空转或环境故障）。
//   - expect=pass（fixImmediate）：必须真通过（unexpected=0）且**回执在场**（断言真实
//     执行而非空转）。
// 判定不符 → 宿主 exit 9、零落盘。前置健康检查失败由宿主按环境错误报（v1 归因盲区接受）。
//
// 签名 rebased 到**复现轨道身份**（specRel）：verify-run 的 file 分量是 .verify-run/…，
// 而 CI（#112）比对的是复现轨道真跑提取的签名——入库 graduation.failureSignature 必须
// 是后者形态（同一份证据，同一判定器）。
//
// 本模块是**纯函数**：零基础设施、零副作用，消费 #108 同一提取原语。
import { extractPlaywrightSignatures, type PlaywrightFailure } from '../signature/extract.js'
import { canonicalizeSignature, type FailureSignature } from '../signature/model.js'
import { EXECUTION_RECEIPT_NAME } from './transcribe.js'
import { z } from 'zod'

export { EXECUTION_RECEIPT_NAME }

/** 执行回执（转写模板写入；请求已发出 + 观测响应状态——断言真实行使被测路径的证据） */
export const ExecutionReceiptSchema = z.strictObject({
  schemaVersion: z.literal(1),
  requestSent: z.literal(true),
  method: z.string().min(1),
  path: z.string().min(1),
  status: z.number().int(),
})
export type ExecutionReceipt = z.infer<typeof ExecutionReceiptSchema>

export type VerifyVerdictKind =
  | 'reproduced'
  | 'passed'
  | 'did-not-fail'
  | 'still-failing'
  | 'not-executed'
  | 'wrong-error-class'
  | 'assertion-mismatch'
  | 'execution-mismatch'
  | 'invalid-results'
  | 'no-test'

export interface VerifyJudgeInput {
  results: unknown // Playwright 结果 JSON（verify config 全量报告，无 onlyFailures）
  expect: 'fail' | 'pass'
  specRel: string // 复现轨道用例路径（签名 rebased 目标）
  assertionId: string // 预期断言标识（repro 身份）
  request: { method: string; path: string } // 反例请求事实（回执核对）
  expectStatus?: number | null // 派生期望状态码（断言弱化核对；null = 回落 <500 不核）
}

export interface VerifyVerdict {
  ok: boolean
  verdict: VerifyVerdictKind
  reason: string
  signature: FailureSignature | null // rebased 到 repro 身份；仅 expect=fail 且判定相符时非 null
  executed: boolean // 断言真实行使被测路径（回执核对）
  errorClass: string | null // 失败错误类别（诊断；通过/无失败为 null）
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

interface CollectedTest {
  testStatus: string
  attachments: Record<string, unknown>[]
}

/** 收集唯一用例的状态与附件（verify 载荷只含一个 test；遍历 suites 嵌套） */
function collectTest(results: unknown): CollectedTest | null {
  const root = asRecord(results)
  if (!root || !Array.isArray(root.suites)) return null
  let found: CollectedTest | null = null
  const walk = (suites: unknown[]): void => {
    for (const s of suites) {
      const suite = asRecord(s)
      if (!suite) continue
      if (Array.isArray(suite.specs)) {
        for (const sp of suite.specs) {
          const spec = asRecord(sp)
          if (!spec || !Array.isArray(spec.tests)) continue
          for (const t of spec.tests) {
            const test = asRecord(t)
            if (!test || found !== null) continue
            const attachments: Record<string, unknown>[] = []
            if (Array.isArray(test.results)) {
              for (const r of test.results) {
                const res = asRecord(r)
                if (!res || !Array.isArray(res.attachments)) continue
                for (const a of res.attachments) {
                  const att = asRecord(a)
                  if (att) attachments.push(att)
                }
              }
            }
            found = { testStatus: typeof test.status === 'string' ? test.status : '', attachments }
          }
        }
      }
      if (Array.isArray(suite.suites)) walk(suite.suites)
    }
  }
  walk(root.suites)
  return found
}

/** 从附件解出执行回执（base64 body → JSON → schema）；缺失/非法 → null（不编造） */
function findReceipt(attachments: Record<string, unknown>[]): ExecutionReceipt | null {
  for (const a of attachments) {
    if (a.name !== EXECUTION_RECEIPT_NAME) continue
    const body = typeof a.body === 'string' ? a.body : ''
    if (body === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(Buffer.from(body, 'base64').toString('utf8'))
    } catch {
      return null
    }
    const r = ExecutionReceiptSchema.safeParse(parsed)
    return r.success ? r.data : null
  }
  return null
}

/** 签名 rebased 到复现轨道身份：file 分量换成 specRel，保留标题路径与断言序号 */
function rebaseSignature(f: PlaywrightFailure, specRel: string): FailureSignature {
  const suffix = f.assertionId.split('#').pop() ?? 'a1'
  return canonicalizeSignature({
    errorClass: f.signature.errorClass,
    assertionId: `${specRel}#${f.titlePath.join(' > ')}#${suffix}`,
    semanticMarkers: f.signature.semanticMarkers,
  })
}

function marker(sig: FailureSignature, key: string): string | null {
  return sig.semanticMarkers.find((m) => m.key === key)?.value ?? null
}

/**
 * 回执核对：请求真发出（断言真实行使被测路径的必要证据）。机械转写另核方法/路径
 * 与反例一致；草稿转正的请求事实非机械可知（method/path 传空）→ 只核回执在场 +
 * requestSent + 观测 status（fail 方向仍与签名 actual 标记交叉核对）。
 */
function receiptExecutes(receipt: ExecutionReceipt | null, request: { method: string; path: string }): receipt is ExecutionReceipt {
  if (receipt === null || receipt.requestSent !== true) return false
  if (request.method === '' && request.path === '') return true
  return receipt.method === request.method && receipt.path === request.path
}

/**
 * 毕业真跑判定。expect=fail 须预期断言失败 + 真实执行；expect=pass 须真通过 + 真实执行。
 * 任一不符 → ok=false（宿主据此 exit 9 零落盘）。签名只在 fail 判定相符时产出（rebased）。
 */
export function judgeVerifyRun(input: VerifyJudgeInput): VerifyVerdict {
  const { results, expect, specRel, assertionId, request, expectStatus } = input
  const bad = (verdict: VerifyVerdictKind, reason: string, errorClass: string | null = null): VerifyVerdict => ({
    ok: false,
    verdict,
    reason,
    signature: null,
    executed: false,
    errorClass,
  })

  const extraction = extractPlaywrightSignatures(results)
  if (extraction.error !== undefined) return bad('invalid-results', `Playwright 结果 JSON 非法：${extraction.error}`)
  const test = collectTest(results)
  if (test === null) return bad('no-test', '结果 JSON 未含用例（校验运行未收集到载荷？）')
  const stats = extraction.stats
  const receipt = findReceipt(test.attachments)

  if (expect === 'fail') {
    if (stats === null || stats.unexpected !== 1 || extraction.failures.length === 0) {
      return bad('did-not-fail', 'expect=fail 却未产生预期失败（缺陷可能已修复或环境漂移）——判定不符，零落盘')
    }
    const f = extraction.failures[0]
    if (f === undefined) return bad('did-not-fail', 'expect=fail 却无失败断言')
    if (f.signature.errorClass !== 'assertion') {
      return bad(
        'wrong-error-class',
        `失败错误类别=${f.signature.errorClass}（非预期断言失败）：基础设施/定位/unknown 不得当作缺陷复现`,
        f.signature.errorClass,
      )
    }
    const rebased = rebaseSignature(f, specRel)
    if (rebased.assertionId !== assertionId) {
      return bad('assertion-mismatch', `失败断言标识不符（${rebased.assertionId} ≠ ${assertionId}）：不在预期断言处失败`)
    }
    if (!receiptExecutes(receipt, request)) {
      return bad('not-executed', '缺执行回执或请求事实不符——断言未真实行使被测路径（空转/标记伪过盲区兜底）')
    }
    const actual = marker(rebased, 'actual')
    if (actual === null || String(receipt.status) !== actual) {
      return bad('execution-mismatch', `回执观测 status=${receipt.status} 与签名 actual=${actual ?? '缺'} 不符——断言未对着真实响应失败`)
    }
    if (expectStatus !== null && expectStatus !== undefined) {
      const expected = marker(rebased, 'expected')
      if (expected !== String(expectStatus)) {
        return bad('assertion-mismatch', `断言期望值=${expected ?? '缺'} 与派生期望 ${expectStatus} 不符（断言被弱化？）`)
      }
    }
    return {
      ok: true,
      verdict: 'reproduced',
      reason: '未修缺陷在预期断言处因预期原因真实失败（执行回执核对一致）',
      signature: rebased,
      executed: true,
      errorClass: 'assertion',
    }
  }

  // expect === 'pass'（fixImmediate：生来绿）
  if (stats === null || stats.unexpected !== 0 || extraction.failures.length > 0 || test.testStatus === 'unexpected') {
    return bad('still-failing', 'expect=pass 却仍失败——修复未生效或环境漂移，判定不符，零落盘', extraction.failures[0]?.signature.errorClass ?? null)
  }
  if (!receiptExecutes(receipt, request)) {
    return bad('not-executed', '缺执行回执或请求事实不符——通过可能是空转（断言未真实执行），不得判 fixImmediate')
  }
  return {
    ok: true,
    verdict: 'passed',
    reason: 'fixImmediate 真通过且断言真实执行（执行回执核对一致）',
    signature: null,
    executed: true,
    errorClass: null,
  }
}