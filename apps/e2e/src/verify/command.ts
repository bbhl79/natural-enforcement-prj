// 防降级校验命令面（#116；Spec-e2e §8）——devenv verify 聚合的生命周期校验段。
// 宿主编排见 devenv/lib/e2e-verify.sh（质量门 + 本校验 + 可选 diff 级）。
//
//   verify   只读事实源 → verifyTree 违规集合；违规 → VIOLATION 数据线 + END error 7
//            （零落盘）；全绿 → 始终重建注册表（W .registry.json）+ END ok 0。
//            注册表漂移仅 WARN（派生缓存，不入库；原型实证「漂移即红」死锁）。
//
// 本地与 CI **同一校验器**：本命令是唯一的生命周期静态校验入口。diff 级（对基线
// 分支的删记录/删用例检查）在宿主侧用 git 做，不在本纯引擎内（容器无 git 历史）。
import { emit, end, human, type OpSink } from '../ops.js'
import { REGISTRY_FILE, rebuildRegistry, registryDrifted } from '../registry.js'
import { loadTree, type DefectTree } from '../tree.js'
import { formatViolations, verifyTree, violationCategories } from './validator.js'

/**
 * verify：校验事实源树。违规 → 数据线逐条输出 + END error 7（零落盘）；
 * 全绿 → 始终重建注册表 + END ok 0。漂移仅 WARN，不作硬门禁。
 * 无旗标——注册表**始终**重建（派生缓存语义固定）；曾接受的 `--write-registry`
 * 是被静默忽略的死旗标（review 整改 R8 移除），传入即用法错误 2。
 */
export function cmdVerify(args: string[], root: string, sink: OpSink): number {
  if (args.length > 0) {
    return end(sink, 'error', 2, `未知参数：${args[0]}（用法：verify——注册表始终重建，无旗标）`)
  }
  const tree: DefectTree = loadTree(root)
  const vs = verifyTree(tree)
  const drifted = registryDrifted(tree)
  if (drifted) {
    human(sink, 'WARN: 注册表缓存过期或被手改（漂移），已自动重建；完整性以入库缺陷记录（apps/e2e/defects/*.json）与 git 历史为准')
  }
  if (vs.length > 0) {
    // 违规逐条走数据线（宿主解析输出类别）；人类摘要走 stderr
    for (const x of vs) sink.protocol(`VIOLATION\t${x.rule}\t${x.detail.replace(/[\t\r\n]+/g, ' ')}`)
    human(sink, `生命周期校验失败（${vs.length} 项）：\n${formatViolations(vs)}`)
    const cats = violationCategories(vs).join('/')
    return end(sink, 'error', 7, `生命周期校验失败：${vs.length} 项违规（类别：${cats}）`)
  }
  // 全绿：始终重建注册表（派生缓存，不入库；#106 定型口径）
  emit(sink, { op: 'W', path: REGISTRY_FILE, content: rebuildRegistry(tree) })
  human(sink, `生命周期校验通过：${tree.defects.size} 条记录，索引/注解/编号/门禁全绿`)
  return end(sink, 'ok', 0, `verify 全绿（${tree.defects.size} 条记录；漂移：${drifted ? '是' : '否'}）`)
}