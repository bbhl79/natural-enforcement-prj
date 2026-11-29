// 编号机械重排命令面（#116；Spec-e2e §4「撞号由后合入方机械重排」）。
// 宿主编排见 devenv/lib/e2e-verify.sh（cmd_e2e_renumber：写锁临界区 + 原子应用）。
//
//   renumber   只读事实源 → 按文件名编号升序收敛为 DEF-0001..n（唯一 + 连续无洞）；
//              连带 spec/draft/replay 改名改引用 + 记录 id 字段同步 + 缓存重建。
//
// 多 agent 并发取号（本地 max+1）撞号后，由**后合入方**跑本命令机械收敛。
// 锚定 defects/ **文件名编号**（git 同目录不可能同名文件；撞号表现为 record.id
// 重复或文件名↔记录 id 失配或断号）。升序遍历只向下改名，目标位必空（W 新名在前、
// D 旧名在后，宿主按序应用）。内容不变——仅机械改名改引用（split(oldId).join(newId)）。
//
// 退出码：0 成功（含「无事可做」）| 10 事实源损坏（非法记录不可机械重排）。
import { parseDefectJson, type DefectRecord } from '../defect/schema.js'
import { emit, end, human, type OpSink } from '../ops.js'
import { REGISTRY_FILE, rebuildRegistry } from '../registry.js'
import {
  defectJsonRel,
  draftRel,
  loadTree,
  readIfExists,
  replayRel,
  specRel,
  type DefectTree,
} from '../tree.js'

/** 文件名编号锚：defects/DEF-NNNN.json → 数字（非法文件名跳过，由校验器报 schema） */
function fileNumber(f: string): number | null {
  const m = /^DEF-(\d{4})\.json$/.exec(f)
  return m?.[1] !== undefined ? Number.parseInt(m[1], 10) : null
}

function formatId(n: number): string {
  return `DEF-${String(n).padStart(4, '0')}`
}

/**
 * renumber：按文件名编号升序收敛为 1..n。逐文件重解析（loadTree 按 record.id
 * 去重会掩盖撞号——本命令必须看见**全部**文件）。非法记录 → 10（不可机械重排）。
 */
export function cmdRenumber(args: string[], root: string, sink: OpSink): number {
  if (args.length !== 0) return end(sink, 'error', 2, `多余参数：${args[0]}（用法：renumber）`)
  const tree = loadTree(root)
  const firstErr = tree.parseErrors[0]
  if (firstErr) return end(sink, 'error', 10, `${firstErr.file}: ${firstErr.error}`)

  // 逐文件重解析（保留撞号记录——文件名是锚，record.id 可能重复/失配）
  interface Entry {
    file: string
    oldNum: number
    oldId: string // 文件名锚 id
    record: DefectRecord
  }
  const entries: Entry[] = []
  for (const f of tree.defectFiles) {
    const num = fileNumber(f)
    if (num === null) continue
    const rel = `defects/${f}`
    const text = readIfExists(tree, rel) ?? ''
    const parsed = parseDefectJson(text)
    if (!parsed.ok) return end(sink, 'error', 10, `${rel}: ${parsed.error}`)
    entries.push({ file: rel, oldNum: num, oldId: formatId(num), record: parsed.record })
  }
  if (entries.length === 0) return end(sink, 'ok', 0, '无缺陷记录，无事可做')

  // 确定性排序：文件名编号升序；同编号（不可能同文件名）按 record.id/title 稳定
  entries.sort((a, b) =>
    a.oldNum !== b.oldNum
      ? a.oldNum - b.oldNum
      : a.record.id < b.record.id
        ? -1
        : a.record.id > b.record.id
          ? 1
          : a.record.title < b.record.title
            ? -1
            : 1,
  )

  let changed = 0
  const renumbered = new Map<string, { file: string; record: DefectRecord }>()
  const newReproSpecs = new Map<string, string[]>()
  const newDraftSpecs = new Map<string, string[]>()
  const newReplayScripts = new Set<string>()

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]
    if (e === undefined) continue
    const newId = formatId(i + 1)
    // 需要改名的条件：文件名锚 ≠ 新编号，或 record.id ≠ 新编号（失配/撞号）
    const needsChange = e.oldId !== newId || e.record.id !== newId
    if (!needsChange) {
      renumbered.set(newId, { file: defectJsonRel(newId), record: e.record })
      for (const [k, v] of tree.reproSpecs) if (k === e.oldId) newReproSpecs.set(newId, v)
      for (const [k, v] of tree.draftSpecs) if (k === e.oldId) newDraftSpecs.set(newId, v)
      if (tree.replayScripts.has(`${e.oldId}.mjs`)) newReplayScripts.add(`${newId}.mjs`)
      continue
    }
    changed++
    // 内容改写：oldId（文件名锚）与 record.id（若失配）都替换为 newId；
    // **小写形态同样改写**（review2 P4）：用例文件名/def-NNNN.spec.ts、记录的
    // graduation.specPath、失败签名 assertionId 的 file 分量都是小写路径段——
    // 只改大写会让 specPath 指向旧名（判定器按 specPath 归属 → 签名永不匹配 +
    // missingCases 永久假红，而 verify 还绿着）。
    const rewrite = (content: string): string => {
      let out = content.split(e.oldId).join(newId)
      if (e.record.id !== e.oldId) out = out.split(e.record.id).join(newId)
      out = out.split(e.oldId.toLowerCase()).join(newId.toLowerCase())
      if (e.record.id !== e.oldId) out = out.split(e.record.id.toLowerCase()).join(newId.toLowerCase())
      return out
    }

    // spec/draft/replay 改名改引用（W 新名在前，D 旧名在后；路径不变时只 W 不 D）
    for (const rel of tree.reproSpecs.get(e.oldId) ?? []) {
      const c = readIfExists(tree, rel)
      const newRel = specRel(newId)
      if (c !== undefined) {
        emit(sink, { op: 'W', path: newRel, content: rewrite(c).replace(/defect:\s*DEF-\d{4}/, `defect: ${newId}`) })
        const list = newReproSpecs.get(newId) ?? []
        list.push(newRel)
        newReproSpecs.set(newId, list)
      }
      if (rel !== newRel) emit(sink, { op: 'D', path: rel })
    }
    for (const rel of tree.draftSpecs.get(e.oldId) ?? []) {
      const c = readIfExists(tree, rel)
      const newRel = draftRel(newId)
      if (c !== undefined) {
        emit(sink, { op: 'W', path: newRel, content: rewrite(c).replace(/defect:\s*DEF-\d{4}/, `defect: ${newId}`) })
        const list = newDraftSpecs.get(newId) ?? []
        list.push(newRel)
        newDraftSpecs.set(newId, list)
      }
      if (rel !== newRel) emit(sink, { op: 'D', path: rel })
    }
    const replayOld = replayRel(e.oldId)
    const replayNew = replayRel(newId)
    const replayContent = readIfExists(tree, replayOld)
    if (replayContent !== undefined) {
      emit(sink, { op: 'W', path: replayNew, content: rewrite(replayContent) })
      newReplayScripts.add(`${newId}.mjs`)
    }
    if (tree.replayScripts.has(`${e.oldId}.mjs`) && replayOld !== replayNew) emit(sink, { op: 'D', path: replayOld })

    // 记录 JSON：id 字段同步 + 内容引用改写（路径不变时只 W 不 D）
    const newRecord: DefectRecord = { ...e.record, id: newId }
    const newJson = `${JSON.stringify(newRecord, null, 2)}\n`
    const newFile = defectJsonRel(newId)
    emit(sink, { op: 'W', path: newFile, content: rewrite(newJson) })
    if (newFile !== e.file) emit(sink, { op: 'D', path: e.file })
    renumbered.set(newId, { file: defectJsonRel(newId), record: newRecord })
    human(sink, `${e.oldId} → ${newId}${e.record.id !== e.oldId ? `（record.id ${e.record.id} 失配已修正）` : ''}`)
  }

  if (changed === 0) return end(sink, 'ok', 0, '编号已唯一连续，无事可做')

  // 派生缓存同事务重建（重排后的树）
  const newTree: DefectTree = {
    ...tree,
    defects: renumbered,
    defectFiles: [...renumbered.keys()].map((id) => `${id}.json`).sort(),
    // 重排后的树是**自洽**的：编号与文件名一一对应（review2 P2 的绑定规则）
    idMismatches: [],
    duplicateIds: [],
    reproSpecs: newReproSpecs,
    draftSpecs: newDraftSpecs,
    replayScripts: newReplayScripts,
  }
  emit(sink, { op: 'W', path: REGISTRY_FILE, content: rebuildRegistry(newTree) })
  return end(sink, 'ok', 0, `重排 ${changed} 条（编号收敛为 DEF-0001..DEF-${String(entries.length).padStart(4, '0')}；仅机械改名改引用，内容不变）`)
}