// 共享小工具（review 整改 R3）——此前同一实现复制于 cli.ts / graduate/command.ts /
// confirmfix/command.ts / retire/command.ts / signature/extract.ts / judger/matrix.ts /
// session-sheet.ts / triage.ts，逐份漂移风险；本模块是唯一事实源。
// 纯函数、零基础设施（refuseParseErrors 只经 sink 输出协议行，不落盘）。
import { createHash } from 'node:crypto'
import { end, type OpSink } from './ops.js'
import { readIfExists, type DefectTree } from './tree.js'

/** unknown → 非数组对象（窄化失败返回 null，不编造） */
export function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

/** unknown → 非数组对象的类型守卫（与 asRecord 同一判定） */
export function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** unknown → 字符串（非字符串归空串，不编造） */
export function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}

/** 协议数据行压平（tab/换行会截断行协议；记录内保留原文，数据线只作宿主消费） */
export function flat(s: string): string {
  return s.replace(/[\t\r\n]+/g, ' ')
}

/** utf8 文本的 sha256 hex（记录绑定哈希：plan/transcribe ↔ commit 之间记录被改即拒） */
export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 事实源损坏即拒绝（exit 10）：不派生半成品，也不让查询静默跳过坏记录 */
export function refuseParseErrors(tree: DefectTree, sink: OpSink): number | null {
  const first = tree.parseErrors[0]
  if (!first) return null
  return end(sink, 'error', 10, `${first.file}: ${first.error}`)
}

/**
 * 编号绑定损坏即拒绝（exit 10；review2 P2）：文件名编号 ↔ record.id 失配，或不同
 * 文件持有同一 record.id —— 事实源已损坏，按 id 寻址必然指向错误文件（写者会把
 * 记录写回**别人**的文件，静默覆盖真记录）。
 *
 * 报告保留**全部**违规文件（不静默吞掉任何一方）；校验器侧另有 index:id-mismatch /
 * numbering:duplicate 违规（verify 走违规集，不在此处拒绝）。
 */
export function refuseIdIntegrity(tree: DefectTree, sink: OpSink): number | null {
  const parts: string[] = []
  if (tree.idMismatches.length > 0) {
    const detail = tree.idMismatches.map((m) => `${m.file}（文件名=${m.fileId}／记录=${m.recordId}）`).join('；')
    parts.push(`文件名编号 ↔ record.id 失配 ${tree.idMismatches.length} 处：${detail}`)
  }
  if (tree.duplicateIds.length > 0) {
    const detail = tree.duplicateIds.map((d) => `${d.id}：${d.files.join(' + ')}`).join('；')
    parts.push(`record.id 撞号 ${tree.duplicateIds.length} 处：${detail}`)
  }
  if (parts.length === 0) return null
  return end(sink, 'error', 10, `事实源损坏：${parts.join('；')}`)
}

/**
 * 记录绑定哈希（review2 P2(d)）：目标文件缺失 → 返回 null（**判不符**，不得恒真）。
 * 旧实现 `sha256(readIfExists(...) ?? '')` 在文件缺失时退化为 sha256("")，与空载荷
 * 相等 → 「绑定校验」恒真，形同没有。
 */
export function recordBindingSha(tree: DefectTree, relPath: string): string | null {
  const text = readIfExists(tree, relPath)
  if (text === undefined) return null
  return sha256(text)
}
