// 修复确认命令决策面（#112；Spec-e2e §7「confirm-fix：真跑验证 → 摘注解转 fixed」）。
// 宿主编排见 devenv/lib/e2e-confirm-fix.sh（三段式，镜像 #110 graduate）。
//
//   confirm-fix plan <ID>    只读事实源：状态机预检（仅 graduated）+ 用例在场 + 预期失败
//                            注解恰一行 → **精确行匹配**摘除该行产 verify 形态 + V 载荷
//                            （expect=pass）；零落盘
//   confirm-fix commit       stdin {id,by,at,runId?,recordSha,specRel,finalB64,verdict}
//                            → 写锁内重预检（状态/记录绑定/摘除后字节与真跑字节一致/
//                            判定证据 ok+executed）→ 用例 + 记录（fixed）+ 缓存同一事务
//
// 真跑判定复用 #110 同一判定器（graduate judge → judgeVerifyRun expect=pass）：必须真通过
// 且**执行回执在场**（断言真实行使被测路径，非空转）。判定不符 → 宿主 exit 9 零落盘。
// 状态机：仅 graduated 可确认；reported/fixed/retired → 8；未知 ID/用例缺失 → 10。
// 修复本体（应用代码 + 单测）不在本命令内——本命令只验证修复并摘注解（#117 项 8）。
import { FailureSignatureSchema, type DefectRecord } from '../defect/schema.js'
import { emit, end, human, type OpSink } from '../ops.js'
import { REGISTRY_FILE, rebuildRegistry } from '../registry.js'
import { loadTree, readIfExists, specRel, type DefectTree } from '../tree.js'
import {
  FAIL_LINE_PREFIX,
  countFailLines,
  expectedAssertionId,
  resolveTranscription,
  stripFailLine,
} from '../graduate/transcribe.js'
import { flat, recordBindingSha, refuseIdIntegrity, refuseParseErrors, sha256 } from '../util.js'
import { z } from 'zod'

/** 状态机预检：只有 graduated（预期失败在监控中）可确认修复 */
function precheck(r: DefectRecord, sink: OpSink): number | null {
  if (r.status !== 'graduated') {
    const why =
      r.status === 'fixed'
        ? '已是 fixed；修复确认不可重复（预期失败注解已摘除，用例在常绿回归中）'
        : r.status === 'retired'
          ? '已退役（终态，记录永久留档）；退役后不可确认修复'
          : '尚未毕业（reported 无复现轨道用例与预期失败注解）；先 devenv e2e graduate'
    return end(sink, 'error', 8, why)
  }
  if (!r.graduation) return end(sink, 'error', 8, 'graduated 记录缺 graduation 元数据（事实源不符，毕业是唯一合法写入路径）')
  return null
}

/**
 * plan：只读事实源 → 摘注解后的 verify 形态（数据线 + V 载荷）。零落盘。
 * 摘除是**精确行匹配**（首个 trimStart 后以 test.fail() 起始的行整行删除），非正则改写。
 */
export function cmdConfirmFixPlan(args: string[], root: string, sink: OpSink): number {
  const id = args[0]
  if (id === undefined || !/^DEF-\d{4}$/.test(id)) return end(sink, 'error', 10, `ID 格式应为 DEF-NNNN：${id ?? '缺'}`)
  if (args.length !== 1) return end(sink, 'error', 2, `多余参数：${args[1]}（用法：confirm-fix plan <DEF-NNNN>）`)
  const tree = loadTree(root)
  const refused = refuseParseErrors(tree, sink)
  if (refused !== null) return refused
  // 编号绑定损坏即拒（review2 P2）：按 id 寻址会写到别的文件
  const idRefused = refuseIdIntegrity(tree, sink)
  if (idRefused !== null) return idRefused
  const loaded = tree.defects.get(id)
  if (!loaded) return end(sink, 'error', 10, `缺陷不存在：${id}（defects/ 下无对应 JSON）`)
  const r = loaded.record
  const pre = precheck(r, sink)
  if (pre !== null) return pre

  const spec = r.graduation?.specPath ?? specRel(id)
  const content = readIfExists(tree, spec)
  if (content === undefined) {
    return end(sink, 'error', 10, `复现用例缺失：apps/e2e/${spec}（graduated 记录必须恰有一个用例；索引一致性校验归 #116）`)
  }
  const failLines = countFailLines(content)
  if (failLines !== 1) {
    return end(
      sink,
      'error',
      8,
      `预期失败注解纪律不符：${spec} 含 ${failLines} 行 test.fail()（graduated 必须恰一行；0 行=已被摘除或模板被改，多行=违规）`,
    )
  }
  const stripped = stripFailLine(content)
  if (!stripped.ok) return end(sink, 'error', 8, `摘除预期失败行失败：${stripped.error}`)
  const failLine = content.split('\n').find((l) => l.trimStart().startsWith(FAIL_LINE_PREFIX)) ?? ''

  // 请求事实（执行回执核对）：机械记录取反例请求；非机械（草稿转正）非机械可知 → 空
  const t = resolveTranscription(r)
  const method = t.kind === 'mechanical' ? t.request.method : ''
  const path = t.kind === 'mechanical' ? t.request.path : ''
  // 绑定哈希取**实际文件**（review2 P2(c)）；文件缺失 → 无从绑定（不得退化成 sha256("") 恒真）
  const recordText = readIfExists(tree, loaded.file)
  if (recordText === undefined) return end(sink, 'error', 10, `缺陷记录文件缺失：${loaded.file}`)
  const recordSha = sha256(recordText)
  const out = (s: string): void => sink.protocol(s)
  out(`SPEC_REL\t${spec}`)
  out(`ASSERTION_ID\t${expectedAssertionId(r, spec)}`)
  out(`REQUEST_METHOD\t${method}`)
  out(`REQUEST_PATH\t${path}`)
  out(`RECORD_SHA\t${recordSha}`)
  out(`TITLE\t${flat(r.title)}`)
  out(`FAIL_LINE\t${flat(failLine)}`)
  out(`VERIFY_B64\t${Buffer.from(stripped.content, 'utf8').toString('base64')}`)
  // V 校验载荷（#106 op 协议）：宿主据此真跑一次（verify 形态，expect=pass）
  emit(sink, { op: 'V', id: id.slice(4), expect: 'pass', content: stripped.content })
  return end(sink, 'ok', 0, `修复确认计划：${id}（摘除预期失败行，verify 形态 expect=pass）——宿主真跑核对断言真实执行后落账`)
}

/** 真跑判定证据（#110 judgeVerifyRun 输出形态；commit 重核 ok + executed） */
const VerdictEvidenceSchema = z.strictObject({
  ok: z.boolean(),
  verdict: z.string().min(1),
  reason: z.string(),
  signature: FailureSignatureSchema.nullable(),
  executed: z.boolean(),
  errorClass: z.string().nullable(),
})

const CommitPayloadSchema = z.strictObject({
  id: z.string().regex(/^DEF-\d{4}$/),
  by: z.string().min(1),
  at: z.string().min(1),
  runId: z.string().min(1).optional(),
  recordSha: z.string().min(1),
  specRel: z.string().min(1),
  finalB64: z.string().min(1),
  verdict: VerdictEvidenceSchema,
})

/**
 * commit：写锁内重预检 → 落账 op（用例摘注解 + 记录 fixed + 派生缓存）。
 * 绑定核对：记录哈希（plan 后记录被改即拒）、摘除后字节与真跑字节一致、判定证据
 * ok=true 且 executed=true（断言真实执行）——任一不符零落盘。
 */
export function cmdConfirmFixCommit(sink: OpSink, readStdin: () => string, root: string): number {
  let raw: unknown
  try {
    raw = JSON.parse(readStdin())
  } catch (e) {
    return end(sink, 'error', 2, `confirm-fix commit 载荷 JSON 解析失败：${String(e instanceof Error ? e.message : e)}`)
  }
  const parsed = CommitPayloadSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return end(sink, 'error', 2, `confirm-fix commit 载荷形态不符：${first?.path.join('.') ?? ''} ${first?.message ?? ''}`.trim())
  }
  const p = parsed.data
  const tree = loadTree(root)
  const refused = refuseParseErrors(tree, sink)
  if (refused !== null) return refused
  // 编号绑定损坏即拒（review2 P2）
  const idRefused = refuseIdIntegrity(tree, sink)
  if (idRefused !== null) return idRefused
  const loaded = tree.defects.get(p.id)
  if (!loaded) return end(sink, 'error', 10, `缺陷不存在：${p.id}`)
  const r = loaded.record
  const pre = precheck(r, sink)
  if (pre !== null) return pre
  // 记录绑定：计划与提交之间记录被改（或缺失）→ 拒绝（review2 P2(d)：缺失判不符，不得恒真）
  const currentSha = recordBindingSha(tree, loaded.file)
  if (currentSha === null || currentSha !== p.recordSha) {
    return end(sink, 'error', 8, '缺陷记录在计划后被改动或缺失（sha256 不符）——重跑 confirm-fix（证据须对应入库那份记录）')
  }
  const spec = r.graduation?.specPath ?? specRel(p.id)
  if (p.specRel !== spec) {
    return end(sink, 'error', 8, `用例路径与记录不符（${p.specRel} ≠ ${spec}）——零落盘`)
  }
  const content = readIfExists(tree, spec)
  if (content === undefined) return end(sink, 'error', 10, `复现用例缺失：apps/e2e/${spec}`)
  if (countFailLines(content) !== 1) {
    return end(sink, 'error', 8, `预期失败注解纪律不符：${spec} 的 test.fail() 行数已变化（用例被改？重跑 confirm-fix）`)
  }
  const stripped = stripFailLine(content)
  if (!stripped.ok) return end(sink, 'error', 8, `摘除预期失败行失败：${stripped.error}`)
  const finalContent = Buffer.from(p.finalB64, 'base64').toString('utf8')
  if (finalContent !== stripped.content) {
    return end(sink, 'error', 8, '真跑所用字节与当前用例摘除注解后的字节不符（用例在真跑后被改动）——重跑 confirm-fix')
  }
  if (!p.verdict.ok || !p.verdict.executed || p.verdict.verdict !== 'passed') {
    return end(
      sink,
      'error',
      9,
      `真跑判定证据不符（verdict=${p.verdict.verdict}，ok=${p.verdict.ok}，executed=${p.verdict.executed}）——通过须断言真实执行，零落盘`,
    )
  }

  const newRecord: DefectRecord = { ...r, status: 'fixed', fix: { at: p.at, by: p.by } }
  emit(sink, { op: 'W', path: spec, content: finalContent })
  emit(sink, { op: 'W', path: loaded.file, content: `${JSON.stringify(newRecord, null, 2)}\n` })
  const withNew: DefectTree = {
    ...tree,
    defects: new Map([...tree.defects, [p.id, { file: loaded.file, record: newRecord }]]),
  }
  emit(sink, { op: 'W', path: REGISTRY_FILE, content: rebuildRegistry(withNew) })
  human(sink, `修复确认落账：${p.id} → fixed（预期失败注解已摘除，用例进入常绿回归）`)
  return end(sink, 'ok', 0, `已确认修复 ${p.id}（fixed；verify-run expect=pass 真通过且断言真实执行）`)
}

/** confirm-fix 子命令路由（plan/commit）；未知动作 → 用法错误 2 */
export function cmdConfirmFix(args: string[], root: string, sink: OpSink, readStdin: () => string): number {
  const action = args[0]
  if (action === 'plan') return cmdConfirmFixPlan(args.slice(1), root, sink)
  if (action === 'commit') return cmdConfirmFixCommit(sink, readStdin, root)
  human(sink, '用法：confirm-fix <plan <DEF-NNNN> | commit>')
  return end(sink, 'error', 2, `未知 confirm-fix 动作：${action ?? '缺'}（当前：plan | commit）`)
}