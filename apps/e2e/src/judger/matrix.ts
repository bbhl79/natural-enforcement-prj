// CI 预期失败判定矩阵（#112；Spec-e2e §7 / ADR 双轨 §5）——**判定引擎**。
//
// 判绿不再依赖裸 expected-fail 语义（Playwright 把「预期失败且失败」计为 passed，
// 环境故障/断言弱化都会伪装成「已知缺陷仍在监控」）。判定权收归本引擎：读复现轨道
// 结果 JSON **逐条**比对入库 `graduation.failureSignature`——那份签名来自毕业第一段
// verify-run、经人确认的失败证据（人核对的证据与 CI 比对的签名是同一份）。
//
// 判定矩阵（Spec-e2e §7）：
//   失败且签名匹配 → 绿；基础设施错误（连接/超时/不健康）→ 红；
//   测试定位失败（元素找不到）→ 红 + 标明「需要人判断是 UI 改版还是缺陷」；
//   其他签名不符 → 红；预期失败却通过 → 红（触发 confirm-fix）。
//   errorClass=unknown（证据不足档）**永不判绿**（#108 保守档）。
//
// 本模块是**纯函数库**：零基础设施、零副作用，消费 #108 同一提取/比对原语——
// `devenv ci` 与 GHA CI（#72 接线）经同一份实现判定（本地与 CI 同一判定器）。
import { compareSignatures, type SignatureDifference } from '../signature/compare.js'
import { extractPlaywrightSignatures, type PlaywrightFailure } from '../signature/extract.js'
import type { FailureErrorClass, FailureSignature } from '../signature/model.js'
import type { DefectStatus } from '../defect/schema.js'

/** 判定分支（机器可消费；绿两支 + 红各支，证据不足档单列） */
export type CaseBranch =
  | 'expected-fail-match' // 绿：预期失败且签名匹配
  | 'evergreen-pass' // 绿：常绿回归通过（无预期失败注解）
  | 'infrastructure' // 红：基础设施错误
  | 'locator' // 红 + 待判断（UI 改版还是缺陷）
  | 'unknown-class' // 红：证据不足档，永不判绿
  | 'signature-mismatch' // 红：其他签名不符
  | 'missing-signature' // 红：预期失败但入库签名缺失（无证据不得判绿）
  | 'unexpected-pass' // 红：预期失败却通过（触发 confirm-fix）
  | 'regression-fail' // 红：常绿用例失败
  | 'flaky' // 红：重试后时好时坏（非确定终态，不得判绿）
  | 'skipped' // 红：复现轨道禁 skip（注解纪律归 #116，判定侧不给绿）
  | 'no-result' // 红：用例无结果（未执行/被中断）

/** 判定引擎消费的缺陷事实（由 CLI 从事实源树装载；签名是入库那份） */
export interface JudgerDefectInput {
  id: string
  status: DefectStatus
  specPath: string | null // graduation.specPath（相对 apps/e2e）
  failureSignature: FailureSignature | null
}

export interface JudgerInput {
  results: unknown // 复现轨道 Playwright 结果 JSON（全量，无 onlyFailures）
  defects: JudgerDefectInput[]
}

export interface CaseVerdict {
  file: string
  title: string
  defectId: string | null
  expectedFail: boolean // 用例带预期失败注解（Playwright expectedStatus=failed）
  testStatus: string
  branch: CaseBranch
  green: boolean
  errorClass: FailureErrorClass | null
  signatureMatched: boolean | null // 无从比对（通过/无签名）→ null
  needsHumanJudgment: boolean // 定位失败：需要人判断是 UI 改版还是缺陷
  confirmFix: boolean // 预期失败却通过：触发 confirm-fix
  reason: string
  assertionId: string | null
  signature: FailureSignature | null // 本次观测签名（首条失败断言）
  expectedSignature: FailureSignature | null // 入库签名（比对基线）
  differences: SignatureDifference[]
}

export interface MissingCase {
  defectId: string
  specPath: string
  status: DefectStatus
}

export interface VerdictSummary {
  cases: number
  green: number
  red: number
  expectedFailMatched: number
  evergreenPass: number
  unexpectedPass: number
  infrastructure: number
  locator: number
  signatureMismatch: number
  unknown: number
  needsHumanJudgment: number
  confirmFix: number
}

export interface ReproVerdict {
  schemaVersion: 1
  green: boolean
  cases: CaseVerdict[]
  missingCases: MissingCase[] // graduated/fixed 记录却无对应结果（回归保障缺失，不得判绿）
  orphanCases: string[] // 无缺陷记录背书的用例（索引一致性权威校验归 #116）
  summary: VerdictSummary
  errors: string[]
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

interface CollectedCase {
  file: string
  titlePath: string[]
  testStatus: string
  expectedStatus: string
  resultStatuses: string[]
}

/** 遍历结果 JSON 收集**全部**用例（含通过与预期失败——判定需要逐条，不只失败） */
function collectCases(results: unknown): CollectedCase[] {
  const root = asRecord(results)
  if (!root || !Array.isArray(root.suites)) return []
  const out: CollectedCase[] = []
  const walk = (suites: unknown[], titlePath: string[], fileHint: string): void => {
    for (const s of suites) {
      const suite = asRecord(s)
      if (!suite) continue
      const isFileSuite = typeof suite.file === 'string'
      const file = isFileSuite ? str(suite.file) : fileHint
      const nextPath = isFileSuite || str(suite.title) === '' ? titlePath : [...titlePath, str(suite.title)]
      if (Array.isArray(suite.specs)) {
        for (const sp of suite.specs) {
          const spec = asRecord(sp)
          if (!spec || !Array.isArray(spec.tests)) continue
          const specFile = str(spec.file) || file
          for (const t of spec.tests) {
            const test = asRecord(t)
            if (!test) continue
            const resultStatuses: string[] = []
            if (Array.isArray(test.results)) {
              for (const r of test.results) {
                const res = asRecord(r)
                if (res) resultStatuses.push(str(res.status))
              }
            }
            out.push({
              file: specFile,
              titlePath: [...nextPath, str(spec.title)],
              testStatus: str(test.status),
              expectedStatus: str(test.expectedStatus),
              resultStatuses,
            })
          }
        }
      }
      if (Array.isArray(suite.suites)) walk(suite.suites, nextPath, file)
    }
  }
  walk(root.suites, [], '')
  return out
}

function normalizePath(p: string): string {
  return p.replace(/^\.\//, '')
}

/** 用例 → 缺陷记录：specPath 全路径权威，其次 basename（结果 JSON 的 file 分量可能
 *  相对 testDir 只报 basename——真跑实证），最后文件命名约定 def-NNNN.spec.ts */
function findDefect(file: string, defects: JudgerDefectInput[]): JudgerDefectInput | null {
  const f = normalizePath(file)
  for (const d of defects) {
    if (d.specPath !== null && normalizePath(d.specPath) === f) return d
  }
  const base = f.split('/').pop() ?? f
  for (const d of defects) {
    if (d.specPath !== null && (normalizePath(d.specPath).split('/').pop() ?? '') === base) return d
  }
  const m = /(?:^|\/)def-(\d{4})\.spec\.ts$/.exec(f)
  if (m?.[1] !== undefined) {
    const id = `DEF-${m[1]}`
    for (const d of defects) if (d.id === id) return d
  }
  return null
}

/** 签名归一到复现轨道身份：file 分量换成记录的 specPath（与 #110 rebaseSignature 同口径）
 *  ——结果 JSON 的 file 相对 testDir，入库签名是仓库相对路径，二者须归一后才可比。 */
function rebaseSignature(f: PlaywrightFailure, specPath: string): FailureSignature {
  const suffix = f.assertionId.split('#').pop() ?? 'a1'
  return {
    errorClass: f.signature.errorClass,
    assertionId: `${normalizePath(specPath)}#${f.titlePath.join(' > ')}#${suffix}`,
    semanticMarkers: f.signature.semanticMarkers,
  }
}

function caseKey(file: string, titlePath: string[]): string {
  return `${normalizePath(file)}#${titlePath.join(' > ')}`
}

/**
 * 复现轨道逐条判定。绿 = 全部用例判绿且无缺失用例（fail-closed：回归保障缺失不得判绿）。
 * 基础设施/定位/证据不足档优先于注解语义——预期失败注解不能把环境故障洗成绿。
 */
export function judgeReproRun(input: JudgerInput): ReproVerdict {
  const errors: string[] = []
  const extraction = extractPlaywrightSignatures(input.results)
  if (extraction.error !== undefined) errors.push(extraction.error)
  const collected = collectCases(input.results)
  if (errors.length === 0 && collected.length === 0) {
    errors.push('复现轨道未收集到任何用例（results.json 无 specs）——无回归保障不得判绿')
  }

  // 失败断言按用例归组（一条用例可有多条 error；判定要求全部匹配）
  const failuresByCase = new Map<string, PlaywrightFailure[]>()
  for (const f of extraction.failures) {
    const k = caseKey(f.file, f.titlePath)
    const list = failuresByCase.get(k)
    if (list === undefined) failuresByCase.set(k, [f])
    else list.push(f)
  }

  const cases: CaseVerdict[] = []
  const orphanCases: string[] = []
  const seenFiles: string[] = []
  for (const c of collected) {
    const d = findDefect(c.file, input.defects)
    if (d === null) orphanCases.push(c.file)
    // 归一到复现轨道身份（记录 specPath 权威）：结果 JSON 的 file 分量可能只是 basename
    const canonicalFile = d?.specPath != null ? normalizePath(d.specPath) : normalizePath(c.file)
    seenFiles.push(canonicalFile)
    const failures = (failuresByCase.get(caseKey(c.file, c.titlePath)) ?? []).map((f) => ({
      ...f,
      signature: rebaseSignature(f, canonicalFile),
    }))
    const expectedFail = c.expectedStatus === 'failed'
    const observed = failures[0]?.signature ?? null
    const expected = d?.failureSignature ?? null
    const title = c.titlePath.join(' > ')
    const base = {
      file: canonicalFile,
      title,
      defectId: d?.id ?? null,
      expectedFail,
      testStatus: c.testStatus,
      errorClass: observed?.errorClass ?? null,
      assertionId: observed?.assertionId ?? null,
      signature: observed,
      expectedSignature: expected,
      needsHumanJudgment: false,
      confirmFix: false,
      signatureMatched: null as boolean | null,
      differences: [] as SignatureDifference[],
    }

    // 证据档优先于注解语义：预期失败注解**不得**把环境故障/定位失败/证据不足洗成绿。
    // 顺序即证据优先级（与 #108 分类器同口径）：基础设施 → 定位 → 证据不足。
    if (failures.length > 0) {
      const classes = new Set(failures.map((f) => f.signature.errorClass))
      if (classes.has('infrastructure')) {
        cases.push({
          ...base,
          branch: 'infrastructure',
          green: false,
          reason: '基础设施错误（连接失败/超时/服务不健康）——环境故障不是「已知缺陷仍在监控」，直接红；先按证据修运行环境',
        })
        continue
      }
      if (classes.has('locator')) {
        cases.push({
          ...base,
          branch: 'locator',
          green: false,
          needsHumanJudgment: true,
          reason: '测试定位失败（找不到元素/多命中）——红，且需要人判断是 UI 改版还是缺陷（UI 缺陷本身可能表现为元素缺失，不得一律归环境问题）',
        })
        continue
      }
      if (classes.has('unknown')) {
        cases.push({
          ...base,
          branch: 'unknown-class',
          green: false,
          reason: '错误类别=unknown（证据不足以分类）——保守档永不判绿，不得伪装成确定分类',
        })
        continue
      }
    }

    // 非确定终态：复现轨道禁 skip（注解纪律权威校验归 #116），判定侧一律不给绿
    if (c.testStatus === 'skipped' || c.expectedStatus === 'skipped') {
      cases.push({
        ...base,
        branch: 'skipped',
        green: false,
        reason: '用例被跳过——复现轨道全禁 skip/fixme，跳过不提供回归保障（注解纪律校验归 #116）',
      })
      continue
    }
    if (c.testStatus === 'flaky') {
      cases.push({
        ...base,
        branch: 'flaky',
        green: false,
        reason: '重试后时好时坏（flaky）——非确定终态，不得判绿；按偶发失败处理路径交人裁决',
      })
      continue
    }
    if (c.resultStatuses.length === 0) {
      cases.push({
        ...base,
        branch: 'no-result',
        green: false,
        reason: '用例无执行结果（未运行/被中断）——无证据不得判绿',
      })
      continue
    }

    if (expectedFail) {
      // 分支五：预期失败却通过 → 红（缺陷可能已修复，触发 confirm-fix）
      if (c.testStatus === 'unexpected') {
        cases.push({
          ...base,
          branch: 'unexpected-pass',
          green: false,
          confirmFix: true,
          reason: '预期失败却通过——缺陷可能已修复：走 devenv e2e confirm-fix 真跑验证（expect=pass + 核对断言真实执行）后摘注解转 fixed',
        })
        continue
      }
      if (c.testStatus !== 'expected' || failures.length === 0) {
        cases.push({
          ...base,
          branch: 'no-result',
          green: false,
          reason: `预期失败用例无失败证据（testStatus=${c.testStatus}）——无证据不得判绿`,
        })
        continue
      }
      // 分支一/四：签名比对（入库那份经人确认的毕业证据 vs 本次观测）
      if (expected === null) {
        cases.push({
          ...base,
          branch: 'missing-signature',
          green: false,
          reason: '预期失败用例缺入库失败签名（graduation.failureSignature）——无证据不得判绿（签名必填性校验归 #116）',
        })
        continue
      }
      if (expected.errorClass !== 'assertion') {
        cases.push({
          ...base,
          branch: 'unknown-class',
          green: false,
          reason: `入库签名错误类别=${expected.errorClass}（非 assertion）——只有预期断言失败才可判绿`,
        })
        continue
      }
      const comparisons = failures.map((f) => compareSignatures(expected, f.signature))
      const allMatched = comparisons.every((r) => r.matched)
      const differences = comparisons.flatMap((r) => r.differences)
      if (allMatched) {
        cases.push({
          ...base,
          branch: 'expected-fail-match',
          green: true,
          signatureMatched: true,
          reason: '预期失败且签名匹配（错误类别/断言标识/关键语义标记全同）——已知缺陷仍在监控，判绿',
        })
      } else {
        const first = comparisons.find((r) => !r.matched)
        cases.push({
          ...base,
          branch: 'signature-mismatch',
          green: false,
          signatureMatched: false,
          differences,
          reason: `失败签名与入库证据不符（${first?.reason ?? 'unknown'}）——不是同一断言处因同一原因失败（断言弱化/缺陷漂移/用例被改），红`,
        })
      }
      continue
    }

    // 常绿回归（无预期失败注解）：通过 → 绿；失败 → 红
    if (c.testStatus === 'expected' && failures.length === 0) {
      cases.push({
        ...base,
        branch: 'evergreen-pass',
        green: true,
        reason: '常绿回归用例通过（无预期失败注解）',
      })
      continue
    }
    cases.push({
      ...base,
      branch: 'regression-fail',
      green: false,
      signatureMatched: null,
      reason: '常绿回归用例失败（无预期失败注解，无签名豁免）——修复退化或新缺陷，红',
    })
  }

  // 缺失用例：graduated/fixed 记录却无结果（用例被删/未被收集）——回归保障缺失
  const seen = new Set(seenFiles)
  const missingCases: MissingCase[] = []
  for (const d of input.defects) {
    if ((d.status === 'graduated' || d.status === 'fixed') && d.specPath !== null && !seen.has(normalizePath(d.specPath))) {
      missingCases.push({ defectId: d.id, specPath: d.specPath, status: d.status })
    }
  }

  const summary: VerdictSummary = {
    cases: cases.length,
    green: cases.filter((c) => c.green).length,
    red: cases.filter((c) => !c.green).length,
    expectedFailMatched: cases.filter((c) => c.branch === 'expected-fail-match').length,
    evergreenPass: cases.filter((c) => c.branch === 'evergreen-pass').length,
    unexpectedPass: cases.filter((c) => c.branch === 'unexpected-pass').length,
    infrastructure: cases.filter((c) => c.branch === 'infrastructure').length,
    locator: cases.filter((c) => c.branch === 'locator').length,
    signatureMismatch: cases.filter((c) => c.branch === 'signature-mismatch' || c.branch === 'missing-signature').length,
    unknown: cases.filter((c) => c.branch === 'unknown-class').length,
    needsHumanJudgment: cases.filter((c) => c.needsHumanJudgment).length,
    confirmFix: cases.filter((c) => c.confirmFix).length,
  }
  return {
    schemaVersion: 1,
    green: errors.length === 0 && missingCases.length === 0 && cases.length > 0 && cases.every((c) => c.green),
    cases,
    missingCases,
    orphanCases,
    summary,
    errors,
  }
}