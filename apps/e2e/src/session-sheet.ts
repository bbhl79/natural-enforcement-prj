// 探索会话记录（session sheet；#114，Spec-e2e §15/§16）。
//
// 会话产出**结构化** session sheet，必须回答「被检验的规则是否被违反」，而非只
// 罗列技术异常：
//   - 规则判定来自 #107 属性附件（property-finding = 违反；property-run 绿跑摘要
//     = 该轮未违反），按 RULE-ID 逐条归因——业务规则正确性优先于技术噪声；
//   - 无规则附件的失败归**技术异常**单列（经 #108 同一错误分类原语判档），
//     不作为规则判定依据；
//   - 没有任何规则证据（规则属性未行使/仅技术异常/空结果）→ **证据不足**
//     （inconclusive），不得据此宣称规则在场；补证路径指向 needs-info（§16）。
//
// 纯函数、零基础设施：输入是宿主装配的载荷（charter 标识 + run 坐标 +
// results.json），输出 JSON sheet 与 markdown 渲染（落盘由 devenv 宿主侧执行）。
import { PropertyFindingSchema } from './report/finding.js'
import { classifyErrorMessage } from './signature/extract.js'
import { z } from 'zod'

export const SESSION_SHEET_QUESTION = '被检验的规则是否被违反'

export const SessionSheetPayloadSchema = z.strictObject({
  charter: z.strictObject({
    issue: z.number().int().positive(),
    title: z.string().min(1),
    url: z.string().min(1).optional(),
  }),
  runId: z.string().min(1),
  artifactsDir: z.string().min(1),
  rulesUnderTest: z.string().optional(), // charter「被检验的规则」小节原文（语境）
  results: z.unknown(), // Playwright results.json（探索轨道产物）
})
export type SessionSheetPayload = z.infer<typeof SessionSheetPayloadSchema>

export interface RuleVerdict {
  rule: string
  property: string
  violated: true
  seed: number
  counterexample: unknown
  counterexamplePath: string | null
  numRuns: number
  numShrinks: number
  evidence: string[]
}

export interface GreenProperty {
  rule: string
  property: string
  seed: number
  numRuns: number
}

export interface TechnicalAnomaly {
  test: string
  file: string
  status: string
  errorClass: string
}

export interface SessionSheet {
  schemaVersion: 1
  charter: { issue: number; title: string; url?: string }
  runId: string
  generatedAt: string
  question: string
  rulesUnderTest?: string
  verdict: 'violated' | 'not-violated' | 'inconclusive'
  answer: string
  ruleVerdicts: RuleVerdict[]
  greenProperties: GreenProperty[]
  technicalAnomalies: TechnicalAnomaly[]
  skipped: { test: string; file: string }[]
  evidencePointers: string[]
  nextActions: string[]
}

/** results.json  walker 收集到的单条用例终态（retries=0，取最后一个 result） */
interface TestEntry {
  file: string
  title: string
  status: string
  attachments: { name?: unknown; body?: unknown }[]
  errorMessage: string
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** 递归遍历 suites（对嵌套层级不敏感），收集 specs→tests→results 终态 */
function collectEntries(node: unknown, file: string, out: TestEntry[]): void {
  if (Array.isArray(node)) {
    for (const n of node) collectEntries(n, file, out)
    return
  }
  if (!isObj(node)) return
  const f = typeof node['file'] === 'string' ? node['file'] : file
  if (Array.isArray(node['specs'])) {
    for (const spec of node['specs']) {
      if (!isObj(spec)) continue
      const title = typeof spec['title'] === 'string' ? spec['title'] : '(未命名用例)'
      const tests = Array.isArray(spec['tests']) ? spec['tests'] : []
      for (const t of tests) {
        if (!isObj(t)) continue
        const results = Array.isArray(t['results']) ? t['results'] : []
        const last = results.length > 0 ? results[results.length - 1] : undefined
        if (!isObj(last)) continue
        const attachments = Array.isArray(last['attachments']) ? (last['attachments'] as { name?: unknown; body?: unknown }[]) : []
        const err = isObj(last['error']) && typeof last['error']['message'] === 'string' ? last['error']['message'] : ''
        out.push({
          file: f,
          title,
          status: typeof last['status'] === 'string' ? last['status'] : 'unknown',
          attachments,
          errorMessage: err,
        })
      }
    }
  }
  if (Array.isArray(node['suites'])) collectEntries(node['suites'], f, out)
}

function attachmentJson(att: { name?: unknown; body?: unknown }): unknown | null {
  if (typeof att.body !== 'string') return null
  try {
    return JSON.parse(Buffer.from(att.body, 'base64').toString('utf8'))
  } catch {
    return null
  }
}

const GreenRunSchema = z.strictObject({
  schemaVersion: z.literal(1),
  engine: z.literal('fast-check'),
  property: z.string().min(1),
  rule: z.string().min(1),
  charter: z.string().min(1),
  seed: z.number().int(),
  numRuns: z.number().int().min(0),
  failed: z.literal(false),
})

export function buildSessionSheet(rawPayload: unknown): SessionSheet {
  const p = SessionSheetPayloadSchema.parse(rawPayload)
  const entries: TestEntry[] = []
  collectEntries(p.results, '', entries)

  const rel = `.artifacts/e2e/${p.runId}`
  const resultsUri = `${rel}/results.json`
  const traceUri = `${rel}/test-results/`
  const evidencePointers = [resultsUri, traceUri, `${rel}/logs/`, `${rel}/run.json`]

  const ruleVerdicts: RuleVerdict[] = []
  const greenProperties: GreenProperty[] = []
  const technicalAnomalies: TechnicalAnomaly[] = []
  const skipped: { test: string; file: string }[] = []
  const violatedProperties = new Set<string>()
  const seenGreen = new Set<string>()

  for (const e of entries) {
    let hasRuleEvidence = false
    for (const att of e.attachments) {
      if (att.name === 'property-finding') {
        const parsed = PropertyFindingSchema.safeParse(attachmentJson(att))
        if (parsed.success) {
          const f = parsed.data
          hasRuleEvidence = true
          if (!violatedProperties.has(f.property)) {
            violatedProperties.add(f.property)
            ruleVerdicts.push({
              rule: f.rule,
              property: f.property,
              violated: true,
              seed: f.seed,
              counterexample: f.counterexample,
              counterexamplePath: f.counterexamplePath,
              numRuns: f.numRuns,
              numShrinks: f.numShrinks,
              evidence: [resultsUri, traceUri],
            })
          }
        } else {
          technicalAnomalies.push({ test: e.title, file: e.file, status: e.status, errorClass: 'unknown' })
        }
      } else if (att.name === 'property-run') {
        const parsed = GreenRunSchema.safeParse(attachmentJson(att))
        if (parsed.success) {
          const g = parsed.data
          hasRuleEvidence = true
          if (!seenGreen.has(g.property)) {
            seenGreen.add(g.property)
            greenProperties.push({ rule: g.rule, property: g.property, seed: g.seed, numRuns: g.numRuns })
          }
        }
      }
    }
    if (e.status === 'skipped') {
      skipped.push({ test: e.title, file: e.file })
      continue
    }
    if ((e.status === 'failed' || e.status === 'timedOut') && !hasRuleEvidence) {
      const cls = e.errorMessage === '' ? 'unknown' : classifyErrorMessage(e.errorMessage).errorClass
      technicalAnomalies.push({ test: e.title, file: e.file, status: e.status, errorClass: cls })
    }
  }

  // 同一属性既违反又绿跑（重试/多轮）：违反优先，绿跑留档但剔除同属性
  const green = greenProperties.filter((g) => !violatedProperties.has(g.property))

  let verdict: SessionSheet['verdict']
  let answer: string
  const nextActions: string[] = []
  if (ruleVerdicts.length > 0) {
    verdict = 'violated'
    const rules = ruleVerdicts.map((r) => r.rule).join('、')
    answer = `是——${ruleVerdicts.length} 条被检验规则被违反（${rules}）；逐规则反例与证据见 ruleVerdicts。技术异常单列，不作为规则判定依据。`
    for (const r of ruleVerdicts) {
      nextActions.push(
        `登记违反：devenv e2e report --finding <payload.json> --from-results ${resultsUri} --property ${r.property}（过门禁后 devenv e2e triage <DEF-ID> → needs-triage 回链）`,
      )
    }
  } else if (green.length > 0) {
    verdict = 'not-violated'
    answer = `否——本轮行使的 ${green.length} 条规则属性全部通过（${green.map((g) => g.property).join('、')}）；未见被检验规则被违反。`
    nextActions.push('本轮无违反：session sheet 留档，charter issue 评论回链后会话可收口')
  } else {
    verdict = 'inconclusive'
    answer = '证据不足——本轮没有可归因到被检验规则的证据（规则属性未行使，或仅技术异常/基础设施错误）；不得据此宣称规则在场。'
    nextActions.push(
      `补证后重跑 devenv explore --charter ${p.charter.issue}；证据不全的发现走 devenv e2e triage --needs-info --finding <file.json> --missing "<缺证描述>"（补证责任明确）`,
    )
  }

  return {
    schemaVersion: 1,
    charter: p.charter,
    runId: p.runId,
    generatedAt: new Date().toISOString(),
    question: SESSION_SHEET_QUESTION,
    ...(p.rulesUnderTest === undefined ? {} : { rulesUnderTest: p.rulesUnderTest }),
    verdict,
    answer,
    ruleVerdicts,
    greenProperties: green,
    technicalAnomalies,
    skipped,
    evidencePointers,
    nextActions,
  }
}

/** markdown 渲染（宿主落盘 session-sheet.md；设问即 Spec-e2e §15 的必须回答项） */
export function renderSessionSheetMarkdown(s: SessionSheet): string {
  const lines: string[] = []
  lines.push(`# 探索会话记录（session sheet）— charter #${s.charter.issue} ${s.charter.title}`)
  lines.push('')
  lines.push(`- run：\`${s.runId}\``)
  lines.push(`- 生成时间：${s.generatedAt}`)
  if (s.charter.url !== undefined) lines.push(`- charter issue：${s.charter.url}`)
  if (s.rulesUnderTest !== undefined) {
    lines.push('')
    lines.push('## 被检验的规则（charter 原文）')
    lines.push('')
    lines.push(s.rulesUnderTest)
  }
  lines.push('')
  lines.push(`## ${s.question}`)
  lines.push('')
  lines.push(`**${s.answer}**`)
  lines.push('')
  lines.push('## 规则判定（逐条）')
  lines.push('')
  if (s.ruleVerdicts.length === 0 && s.greenProperties.length === 0) {
    lines.push('（本轮无规则属性证据——见技术异常与未行使清单）')
  } else {
    lines.push('| 规则 | 属性 | 判定 | seed | 证据 |')
    lines.push('|---|---|---|---|---|')
    for (const r of s.ruleVerdicts) {
      lines.push(`| ${r.rule} | ${r.property} | **违反** | ${r.seed} | ${r.evidence.join(' ; ')} |`)
    }
    for (const g of s.greenProperties) {
      lines.push(`| ${g.rule} | ${g.property} | 未违反（${g.numRuns} 轮通过） | ${g.seed} | ${s.evidencePointers[0]} |`)
    }
  }
  lines.push('')
  lines.push('## 技术异常（单列，不作为规则判定依据）')
  lines.push('')
  if (s.technicalAnomalies.length === 0) lines.push('（无）')
  for (const a of s.technicalAnomalies) {
    lines.push(`- ${a.test}（${a.file}）status=${a.status} errorClass=${a.errorClass}`)
  }
  lines.push('')
  lines.push('## 未行使（skip）')
  lines.push('')
  if (s.skipped.length === 0) lines.push('（无）')
  for (const k of s.skipped) lines.push(`- ${k.test}（${k.file}）`)
  lines.push('')
  lines.push('## 证据指针')
  lines.push('')
  for (const e of s.evidencePointers) lines.push(`- ${e}`)
  lines.push('')
  lines.push('## 下一步')
  lines.push('')
  for (const n of s.nextActions) lines.push(`- ${n}`)
  lines.push('')
  return lines.join('\n')
}