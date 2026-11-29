// 共享小工具（review 整改 R3）——此前同一实现复制于 cli.ts / graduate/command.ts /
// confirmfix/command.ts / retire/command.ts / signature/extract.ts / judger/matrix.ts /
// session-sheet.ts / triage.ts，逐份漂移风险；本模块是唯一事实源。
// 纯函数、零基础设施（refuseParseErrors 只经 sink 输出协议行，不落盘）。
import { createHash } from 'node:crypto'
import { end, type OpSink } from './ops.js'
import type { DefectTree } from './tree.js'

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
