// 退役命令面（#116；Spec-e2e §9 / ADR 双轨 §9）——缺陷生命周期的合法出口。
// 宿主编排见 devenv/lib/e2e-verify.sh（cmd_e2e_retire：写锁临界区 + 原子应用）。
//
//   retire <ID>   stdin {reason, by, at, issue?} → 写锁内重预检 → 同事务删用例
//                 （正式 + 草稿）+ 记录 status=retired（永久留档）+ 缓存重建。
//
// reason 必填（误报/spec 债务/功能下线共用此出口）；不设审批门——PR review 即控制点。
// 退役是唯一合法的用例移除出口；退役后毕业被拒（graduate precheck status=retired → 8）。
// 记录永久保留：graduation/fix 保留为历史（retired 是从任意状态的合法终态）。
//
// 退出码：0 成功 | 2 reason 缺失/载荷不符 | 8 已退役（终态）| 10 缺陷不存在/schema。
import { createHash } from 'node:crypto'
import type { DefectRecord } from '../defect/schema.js'
import { emit, end, human, type OpSink } from '../ops.js'
import { REGISTRY_FILE, rebuildRegistry } from '../registry.js'
import { defectJsonRel, loadTree, readIfExists, type DefectTree } from '../tree.js'
import { z } from 'zod'

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function refuseParseErrors(tree: DefectTree, sink: OpSink): number | null {
  const first = tree.parseErrors[0]
  if (!first) return null
  return end(sink, 'error', 10, `${first.file}: ${first.error}`)
}

const RetirePayloadSchema = z.strictObject({
  reason: z.string().min(1),
  by: z.string().min(1),
  at: z.string().min(1),
  issue: z.number().int().positive().optional(),
  recordSha: z.string().min(1).optional(),
})

/**
 * retire：写锁内重预检 → 同事务删用例 + 记录 retired + 缓存重建。
 * 记录绑定哈希（recordSha）可选：宿主在写锁内采集，引擎重核（退役与采集之间记录被改即拒）。
 */
export function cmdRetire(args: string[], root: string, sink: OpSink, readStdin: () => string): number {
  const id = args[0]
  if (id === undefined || !/^DEF-\d{4}$/.test(id)) return end(sink, 'error', 10, `ID 格式应为 DEF-NNNN：${id ?? '缺'}`)
  if (args.length !== 1) return end(sink, 'error', 2, `多余参数：${args[1]}（用法：retire <DEF-NNNN>，载荷走 stdin）`)

  let raw: unknown
  try {
    raw = JSON.parse(readStdin())
  } catch (e) {
    return end(sink, 'error', 2, `retire 载荷 JSON 解析失败：${String(e instanceof Error ? e.message : e)}`)
  }
  const parsed = RetirePayloadSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    const path = first?.path.join('.') ?? ''
    // reason 缺失/空白 → 2（必填，误报/spec 债务/功能下线共用出口）
    if (path === 'reason') return end(sink, 'error', 2, `retire 需要 reason（必填）：${first?.message ?? ''}`.trim())
    return end(sink, 'error', 2, `retire 载荷形态不符：${path} ${first?.message ?? ''}`.trim())
  }
  const p = parsed.data

  const tree = loadTree(root)
  const refused = refuseParseErrors(tree, sink)
  if (refused !== null) return refused
  const loaded = tree.defects.get(id)
  if (!loaded) return end(sink, 'error', 10, `缺陷不存在：${id}（defects/ 下无对应 JSON）`)
  const r = loaded.record
  if (r.status === 'retired') return end(sink, 'error', 8, `${id} 已退役（终态，记录永久留档）；退役不可重复`)

  // 记录绑定（可选）：写锁采集与引擎重核之间记录被改 → 拒绝
  if (p.recordSha !== undefined) {
    const currentSha = sha256(readIfExists(tree, defectJsonRel(id)) ?? '')
    if (currentSha !== p.recordSha) {
      return end(sink, 'error', 8, '缺陷记录在退役采集后被改动（sha256 不符）——重跑 retire')
    }
  }

  // 同事务删用例（正式 + 草稿）——退役是唯一合法的用例移除出口
  const specs = tree.reproSpecs.get(id) ?? []
  const drafts = tree.draftSpecs.get(id) ?? []
  for (const rel of specs) emit(sink, { op: 'D', path: rel })
  for (const rel of drafts) emit(sink, { op: 'D', path: rel })

  // 记录永久留档：status=retired + retirement（graduation/fix 保留为历史）
  const newRecord: DefectRecord = {
    ...r,
    status: 'retired',
    retirement: { at: p.at, by: p.by, reason: p.reason, ...(p.issue === undefined ? {} : { issue: p.issue }) },
  }
  emit(sink, { op: 'W', path: defectJsonRel(id), content: `${JSON.stringify(newRecord, null, 2)}\n` })

  // 派生缓存同事务重建（用例已删 → specPath=null）
  const withRetired: DefectTree = {
    ...tree,
    defects: new Map([...tree.defects, [id, { file: defectJsonRel(id), record: newRecord }]]),
    reproSpecs: new Map([...tree.reproSpecs].filter(([k]) => k !== id)),
    draftSpecs: new Map([...tree.draftSpecs].filter(([k]) => k !== id)),
  }
  emit(sink, { op: 'W', path: REGISTRY_FILE, content: rebuildRegistry(withRetired) })

  const removed = specs.length + drafts.length
  human(sink, `退役落账：${id} → retired（reason="${p.reason}"）；同事务移除 ${removed} 个用例/草稿；记录永久留档`)
  return end(sink, 'ok', 0, `已退役 ${id}（retired；reason 必填已记录；用例同事务删除 ${removed} 个；记录永久留档）`)
}