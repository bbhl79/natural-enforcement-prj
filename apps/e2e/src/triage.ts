// triage 衔接（#114；Spec-e2e §16：过门禁缺陷 → needs-triage 进 issue tracker，
// 缺陷 JSON issue 字段回链；证据不全 → needs-info，补证责任明确）。
//
// 纯决策：本模块只产出 issue 文案计划与回链后的记录对象；gh 创建 issue 由宿主
// （devenv/lib/e2e-charter.sh 经 devenv gh 入口，App 身份）执行，落盘经 op 协议
// 宿主侧原子应用。前置判定与回链重核共用同一口径（写锁临界区内不信任计划结论）。
//
// 拒绝口径：8 = 前置条件不合法（门禁未过/状态不符/已回链）；2 = 输入契约违规。
// 缺陷不存在/schema 不符（10）由 cli 树装载层拒绝。
import {
  EvidenceSchema,
  minGateAttempts,
  type DefectRecord,
} from './defect/schema.js'
import { flat as flatProtocol } from './util.js'
import { z } from 'zod'

export type TriagePlan =
  | { ok: true; title: string; body: string }
  | { ok: false; code: 2 | 8; error: string }

export type LinkResult =
  | { ok: true; record: DefectRecord }
  | { ok: false; code: 2 | 8; error: string }

/** 过门禁判定（与 #109 judgeGate 同口径的登记后复核：reported + 实测门禁通过） */
function gatePassed(rec: DefectRecord): boolean {
  const g = rec.reproducibility.gate
  return g.allFailed === true && g.attempts >= minGateAttempts(rec.reproducibility.kind)
}

function triagePrecondition(rec: DefectRecord): string | null {
  if (rec.status !== 'reported' && rec.status !== 'graduated') {
    return `状态不符：triage 衔接发生在 reported（过门禁登记后）或 graduated（毕业未回链的存量补登），当前 ${rec.status}（fixed/retired 豁免——修复/退役后无待裁决业务决策，不走 triage 入口；DEF-0001 先例）`
  }
  if (!gatePassed(rec)) {
    return `门禁未过（allFailed=${rec.reproducibility.gate.allFailed}，attempts=${rec.reproducibility.gate.attempts}，下限 ${minGateAttempts(rec.reproducibility.kind)}）——证据不全的发现走 needs-info，不得冒充过门禁缺陷进 needs-triage`
  }
  if (rec.issue !== undefined) {
    return `已回链 issue #${rec.issue}（不重复创建；核对既有 issue 或人工处置）`
  }
  return null
}

/** issue 标题压平 + trim（共享 flat 之上补首尾空白收敛；行协议安全由 flat 保证） */
function flat(s: string): string {
  return flatProtocol(s).trim()
}

/** needs-triage issue 计划（标题 = 缺陷标题；正文 = 记录回链 + 复现面 + 证据 URI） */
export function planTriage(rec: DefectRecord): TriagePlan {
  const refusal = triagePrecondition(rec)
  if (refusal !== null) return { ok: false, code: 8, error: refusal }
  const g = rec.reproducibility.gate
  const lines: string[] = []
  lines.push('## 过门禁缺陷 → needs-triage（Spec-e2e §16）')
  lines.push('')
  lines.push(`- 缺陷记录：\`apps/e2e/defects/${rec.id}.json\`（事实源，status=${rec.status}；记录 issue 字段回链本 issue）`)
  if (rec.status === 'graduated') {
    lines.push(
      '- 补登说明：本缺陷于 graduated 状态补登 triage（毕业先于回链的存量缺口；review-round3 放宽 #114 前置）——缺陷仍未修复，业务决策锚点即本 issue。豁免口径：fixed/retired 不走 triage（DEF-0001 已修复，无待裁决决策，不回链）。',
    )
  }
  lines.push(`- 探索任务书：${rec.charter}`)
  lines.push(`- 复现：\`${rec.reproducibility.replayCommand}\`（exit 0 = 复现；零第三方依赖脚本随记录入库）`)
  lines.push(
    `- 复现门禁：kind=${rec.reproducibility.kind}，${g.attempts} 轮独立键空间实测通过（allFailed=true，signatureMatched=${g.signatureMatched ?? 'n/a'}；门禁由命令实测回填，非自查申报）`,
  )
  lines.push(`- 疑似位置：${rec.suspectedArea}`)
  lines.push(`- 发现：${rec.discoveredAt} by ${rec.discoveredBy}`)
  lines.push(`- 严重度：${rec.severity}｜引擎：${rec.engine}/${rec.layer}`)
  lines.push('')
  lines.push('## 摘要')
  lines.push('')
  lines.push(rec.summary)
  lines.push('')
  lines.push('## 证据（只存 URI；证据本体在 gitignored 证据区）')
  lines.push('')
  if (rec.evidence.length === 0) lines.push('（记录未附证据 URI）')
  for (const e of rec.evidence) lines.push(`- [${e.type}] ${e.uri}`)
  lines.push('')
  lines.push('---')
  lines.push('由 `devenv e2e triage` 以 GitHub App 身份创建（bbhl79-agent）。triage 收敛为可执行工单时标题改 `Task-` 前缀（docs/agents/issue-tracker.md）。')
  return { ok: true, title: flat(rec.title), body: lines.join('\n') + '\n' }
}

/** 回链：写入 issue 字段（其余字段逐字节保留）；写锁临界区内重核前置 */
export function linkTriageIssue(rec: DefectRecord, issue: number): LinkResult {
  if (!Number.isInteger(issue) || issue <= 0) {
    return { ok: false, code: 2, error: `issue 编号需为正整数：${issue}` }
  }
  const refusal = triagePrecondition(rec)
  if (refusal !== null) return { ok: false, code: 8, error: refusal }
  return { ok: true, record: { ...rec, issue } }
}

/** needs-info 载荷（证据不全的发现；不要求完整 report 契约——缺证正是其本质） */
export const NeedsInfoPayloadSchema = z.strictObject({
  title: z.string().min(1),
  summary: z.string().min(1),
  missing: z.string().min(1), // 缺失证据描述（补证责任明确的核心字段）
  owner: z.string().min(1).optional(), // 补证责任人（缺省回退 discoveredBy/报告人）
  discoveredBy: z.string().min(1).optional(),
  charter: z.string().min(1).optional(),
  suspectedArea: z.string().min(1).optional(),
  evidence: z.array(EvidenceSchema).optional(),
  finding: z.unknown().optional(), // 自由证据载荷（session sheet 摘录等）
})
export type NeedsInfoPayload = z.infer<typeof NeedsInfoPayloadSchema>

/** needs-info issue 计划（零缺陷登记；补证完成后走 report → triage 正路） */
export function planNeedsInfo(raw: unknown): TriagePlan {
  const parsed = NeedsInfoPayloadSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return { ok: false, code: 2, error: `needs-info 载荷 schema 不符：${first?.path.join('.') ?? ''} ${first?.message ?? ''}`.trim() }
  }
  const p = parsed.data
  const missing = p.missing.trim()
  if (missing === '') {
    return { ok: false, code: 2, error: 'missing（缺失证据描述）不得为空白——补证责任必须明确' }
  }
  const owner = p.owner ?? p.discoveredBy ?? '报告人（charter 认领会话）'
  const lines: string[] = []
  lines.push('## 证据不全 → needs-info（Spec-e2e §16；补证责任明确）')
  lines.push('')
  lines.push(`- 补证责任人：**${owner}**`)
  lines.push(`- 缺失证据：${missing}`)
  lines.push(`- 探索任务书：${p.charter ?? '（未提供）'}`)
  if (p.suspectedArea !== undefined) lines.push(`- 疑似位置：${p.suspectedArea}`)
  lines.push('')
  lines.push('## 发现摘要')
  lines.push('')
  lines.push(p.summary)
  lines.push('')
  lines.push('## 现有证据（只存 URI）')
  lines.push('')
  if (p.evidence === undefined || p.evidence.length === 0) lines.push('（无——证据不全正是本 issue 的起因）')
  for (const e of p.evidence ?? []) lines.push(`- [${e.type}] ${e.uri}`)
  lines.push('')
  lines.push('## 补证完成后的路径')
  lines.push('')
  lines.push('1. 装配发现载荷（reproducibility.precondition / replayScript 等）→ `devenv e2e report --finding <file.json>`（实测门禁过才登记）')
  lines.push('2. `devenv e2e triage <DEF-ID>` → needs-triage + 缺陷 JSON issue 回链')
  lines.push('')
  lines.push('---')
  lines.push('由 `devenv e2e triage --needs-info` 以 GitHub App 身份创建（bbhl79-agent）；**零缺陷登记**（证据不全的发现不进缺陷账本）。')
  return { ok: true, title: flat(`证据不全待补：${p.title}`), body: lines.join('\n') + '\n' }
}