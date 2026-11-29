// CI 判定命令决策面（#112；Spec-e2e §7 / §13）。宿主编排见 devenv/lib/e2e-ci.sh。
//
//   ci judge   stdin {results, runId?} + 事实源树（入库 graduation.failureSignature）
//              → 逐条判定（纯引擎 judgeReproRun）→ VERDICT 数据线（单行紧凑 JSON）
//
// 判定权在本引擎（不在 Playwright 的裸 expected-fail 语义，也不在宿主编排）：
// `devenv ci` 与 GHA CI（#72 接线）经同一入口同一实现判定——本地与 CI 同一判定器。
// 判红是**数据**（VERDICT.green=false），不是引擎错误：END 仍 ok 0，宿主据此翻译 exit 4。
// 结果 JSON 非法 → END error 2（输入契约）；事实源损坏 → 10。
import { end, human, type OpSink } from '../ops.js'
import { loadTree, type DefectTree } from '../tree.js'
import { judgeReproRun, type JudgerDefectInput } from './matrix.js'
import { z } from 'zod'

const CiJudgePayloadSchema = z.strictObject({
  results: z.unknown(),
  runId: z.string().min(1).optional(),
})

/** 事实源 → 判定输入（签名取入库那份：毕业 verify-run 经人确认的证据） */
export function judgerDefectsOf(tree: DefectTree): JudgerDefectInput[] {
  return [...tree.defects.values()]
    .map((d) => d.record)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((r) => ({
      id: r.id,
      status: r.status,
      specPath: r.graduation?.specPath ?? null,
      failureSignature: r.graduation?.failureSignature ?? null,
    }))
}

export function cmdCiJudge(sink: OpSink, readStdin: () => string, root: string): number {
  let raw: unknown
  try {
    raw = JSON.parse(readStdin())
  } catch (e) {
    return end(sink, 'error', 2, `ci judge 载荷 JSON 解析失败：${String(e instanceof Error ? e.message : e)}`)
  }
  const parsed = CiJudgePayloadSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return end(sink, 'error', 2, `ci judge 载荷形态不符：${first?.path.join('.') ?? ''} ${first?.message ?? ''}`.trim())
  }
  const tree = loadTree(root)
  const firstError = tree.parseErrors[0]
  if (firstError) return end(sink, 'error', 10, `${firstError.file}: ${firstError.error}`)
  const verdict = judgeReproRun({ results: parsed.data.results, defects: judgerDefectsOf(tree) })
  sink.protocol(`VERDICT\t${JSON.stringify(verdict)}`)
  const s = verdict.summary
  human(
    sink,
    `复现轨道逐条判定：${verdict.green ? '绿' : '红'}（${s.cases} 用例：${s.green} 绿 / ${s.red} 红；` +
      `预期失败匹配 ${s.expectedFailMatched}、常绿通过 ${s.evergreenPass}、基础设施 ${s.infrastructure}、` +
      `定位待判断 ${s.locator}、签名不符 ${s.signatureMismatch}、预期失败却通过 ${s.unexpectedPass}、证据不足 ${s.unknown}）`,
  )
  return end(
    sink,
    'ok',
    0,
    `CI 判定完成：green=${verdict.green}（${s.green} 绿 / ${s.red} 红，缺失用例 ${verdict.missingCases.length}）`,
  )
}

/** ci 子命令路由（判定动作 judge）；未知动作 → 用法错误 2 */
export function cmdCi(args: string[], root: string, sink: OpSink, readStdin: () => string): number {
  const action = args[0]
  if (action === 'judge') return cmdCiJudge(sink, readStdin, root)
  human(sink, '用法：ci judge（stdin {results,runId?}；事实源树经 --root）')
  return end(sink, 'error', 2, `未知 ci 动作：${action ?? '缺'}（当前：judge）`)
}