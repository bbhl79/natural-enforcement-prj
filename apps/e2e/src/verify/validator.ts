// 防降级校验器（#116；Spec-e2e §8 / ADR 双轨 §6）——本地与 CI **同一校验器**。
//
// 规则集（违规类别 → rule 前缀）：
//   schema      事实源 JSON 解析/zod 失败（逐文件报）
//   numbering   编号唯一（duplicate）+ 连续无洞（hole）——审计底线
//   status      状态条件字段（reported 无生命周期字段；graduated 必带 graduation 等）
//   gate        门禁证据（attempts ≥ 被测路径下限且 allFailed）
//   replay      复现脚本存在（全部状态——永久留档的复现面）
//   transcribe  机械引擎必带 counterexample
//   index       索引一致性：graduated/fixed ⇔ 唯一用例双向匹配；reported 仅草稿；
//               retired 无残留；反向：无记录背书的用例/草稿 → 红；文件头双向匹配
//   annotation  注解纪律：skip/fixme/only 全禁；test.fail() 当且仅当 graduated；
//               expected-fail 毕业记录必含失败签名；graduated/fixed 必含确认记录
//               （两段式是唯一毕业路径，#111；required-ness 校验由 #106  deferred 至本票）
//
// 注册表（派生缓存）**不在违规集内**：漂移仅 WARN + 始终重建（原型实证「漂移即红」
// 会死锁）；完整性锚在入库记录与 git 历史。diff 级（删记录无条件红/删用例须伴随退役）
// 在宿主侧用 git 做（devenv/lib/e2e-verify.sh），不在本纯函数内。
//
// 本模块是**纯函数**：零基础设施、零副作用——mkdtemp 临时树即可单测。
import { minGateAttempts, MECHANICAL_ENGINES, type DefectRecord } from '../defect/schema.js'
import { countFailLines, headerDefectId } from '../graduate/transcribe.js'
import { normalizeSpecPath } from '../signature/rebase.js'
import { readIfExists, type DefectTree } from '../tree.js'

export interface Violation {
  rule: string
  detail: string
}

/** 状态条件字段（schema 之上的语义校验；与原型 invariantErrors 同口径） */
function invariantErrors(d: DefectRecord): string[] {
  const errs: string[] = []
  const has = (x: unknown): boolean => x !== undefined
  if (d.status === 'reported') {
    if (has(d.graduation) || has(d.fix) || has(d.retirement)) errs.push('reported 不得带生命周期字段')
  } else if (d.status === 'graduated') {
    if (!has(d.graduation)) errs.push('缺 graduation')
    if (has(d.fix)) errs.push('graduated 不得带 fix（修复确认走 confirm-fix）')
    if (has(d.retirement)) errs.push('graduated 不得带 retirement')
  } else if (d.status === 'fixed') {
    if (!has(d.graduation)) errs.push('缺 graduation')
    if (!has(d.fix)) errs.push('缺 fix')
    if (has(d.retirement)) errs.push('fixed 不得带 retirement')
  } else if (d.status === 'retired') {
    if (!has(d.retirement)) errs.push('缺 retirement')
    // graduation/fix 保留为历史（retired 是从任意状态的合法终态，记录永不删除）
  }
  return errs
}

/**
 * 校验事实源树 → 违规集合（空 = 全绿）。
 * 编号纪律按 defects/ **文件名集合**查重（loadTree 按 record.id 去重会掩盖撞号）。
 */
export function verifyTree(tree: DefectTree): Violation[] {
  const v: Violation[] = []
  const push = (rule: string, detail: string): void => {
    v.push({ rule, detail })
  }

  // schema：解析/zod 失败逐文件报
  for (const p of tree.parseErrors) push('schema', `${p.file}: ${p.error}`)

  // numbering：唯一（文件名集合）+ 连续无洞（1..max 全在）
  const fileIds = tree.defectFiles
    .map((f) => /^DEF-(\d{4})\.json$/.exec(f)?.[1])
    .filter((x): x is string => x !== undefined)
    .map((n) => Number.parseInt(n, 10))
  const seen = new Set<number>()
  for (const n of fileIds) {
    if (seen.has(n)) push('numbering:duplicate', `DEF-${String(n).padStart(4, '0')} 出现多个文件`)
    seen.add(n)
  }
  const max = fileIds.length > 0 ? Math.max(...fileIds) : 0
  for (let n = 1; n <= max; n++) {
    if (!seen.has(n)) push('numbering:hole', `DEF-${String(n).padStart(4, '0')} 缺号（连续无洞是审计底线）`)
  }

  // numbering:duplicate（review2 P2）：**record.id** 撞号——不同文件名持有同一 id。
  // 文件名查重看不见它（文件名天然唯一），旧实现按 id 覆盖 Map 还会静默吞掉真记录。
  for (const d of tree.duplicateIds) {
    push('numbering:duplicate', `${d.id} 出现在多个缺陷文件（record.id 撞号）：${d.files.join(' + ')}`)
  }

  // index:id-mismatch（review2 P2）：编号的锚是文件名——文件名编号必须 == record.id。
  for (const m of tree.idMismatches) {
    push(
      'index:id-mismatch',
      `${m.file}: 文件名编号 ${m.fileId} ≠ record.id ${m.recordId}（编号以文件名为锚——按 id 寻址会写到别的文件）`,
    )
  }

  // 逐缺陷：status / gate / replay / transcribe / index / annotation
  for (const { record: d } of tree.defects.values()) {
    for (const e of invariantErrors(d)) push('status', `${d.id}: ${e}`)

    // 门禁证据（登记后常态：report 已实测回填；未回填 = 未过门禁的裸文件）
    const min = minGateAttempts(d.reproducibility.kind)
    if (d.reproducibility.gate.attempts < min)
      push('gate', `${d.id}: attempts=${d.reproducibility.gate.attempts} < ${min}（${d.reproducibility.kind}）`)
    if (!d.reproducibility.gate.allFailed) push('gate', `${d.id}: allFailed=false`)

    // replay 脚本存在（全部状态——永久留档的复现面）
    if (!tree.replayScripts.has(`${d.id}.mjs`)) push('replay', `${d.id}: replay/${d.id}.mjs 缺失`)

    // 机械转写引擎必须带反例
    if (MECHANICAL_ENGINES.has(d.engine) && d.reproducibility.counterexample === undefined)
      push('transcribe', `${d.id}: engine=${d.engine} 需 counterexample（机械转写输入）`)

    // 索引一致性
    const specs = tree.reproSpecs.get(d.id) ?? []
    const drafts = tree.draftSpecs.get(d.id) ?? []
    if (d.status === 'graduated' || d.status === 'fixed') {
      if (specs.length === 0) push('index', `${d.id}: ${d.status} 缺 tests/repro/def-*.spec.ts（降级或丢失）`)
      if (specs.length > 1) push('index', `${d.id}: 复现用例多于一个（${specs.join(', ')}）`)
      if (drafts.length > 0) push('index', `${d.id}: 已毕业仍残留草稿（${drafts.join(', ')}）`)
      // index:spec-path（review2 P4）：graduation.specPath 必须就是**唯一**用例路径。
      // 重排（renumber）改了用例文件名却不改 specPath → 判定器按 specPath 归属，
      // 签名永不匹配 + missingCases 永久假红（verify 却绿）。
      const specPath = d.graduation?.specPath
      const only = specs.length === 1 ? specs[0] : undefined
      if (specPath !== undefined && only !== undefined && normalizeSpecPath(specPath) !== normalizeSpecPath(only)) {
        push(
          'index:spec-path',
          `${d.id}: graduation.specPath=${specPath} ≠ 唯一用例路径 ${only}（用例改名/重排后须同步改写）`,
        )
      }
    } else if (d.status === 'reported') {
      if (specs.length > 0) push('index', `${d.id}: reported 状态出现正式用例（毕业是唯一合法写入路径）`)
    } else if (d.status === 'retired') {
      if (specs.length > 0) push('index', `${d.id}: retired 残留正式用例（退役必须同事务删用例）`)
      if (drafts.length > 0) push('index', `${d.id}: retired 残留草稿`)
    }

    // 注解纪律（正式用例 + 草稿都查）
    for (const rel of [...specs, ...drafts]) {
      const content = readIfExists(tree, rel)
      if (content === undefined) continue
      if (/test\.skip\(|test\.fixme\(|\.fixme\(|\.skip\(|\.only\(/.test(content))
        push('annotation', `${rel}: 禁用 test.skip/test.fixme/test.only（降级后门；偶发失败 = 新缺陷或退役）`)
      const fails = countFailLines(content)
      if (rel.includes('/_drafts/')) {
        if (fails > 0) push('annotation', `${rel}: 草稿不得启用 test.fail（转正时由 graduate 启用）`)
      } else if (d.status === 'graduated') {
        if (fails !== 1) push('annotation', `${rel}: graduated 必须（且仅）1 个 test.fail()（实际 ${fails}）`)
      } else {
        if (fails > 0) push('annotation', `${rel}: test.fail() 仅限 graduated（当前 ${d.status}）`)
      }
      const headerId = headerDefectId(content)
      if (headerId !== d.id) push('index', `${rel}: 文件头 defect 链接 ${headerId ?? '缺失'} ≠ ${d.id}（双向匹配）`)
    }

    // 毕业记录 required-ness（#106 deferred → #116；两段式是唯一毕业路径，#111）
    if (d.status === 'graduated' || d.status === 'fixed') {
      const g = d.graduation
      if (g) {
        if (!g.confirmation)
          push('annotation', `${d.id}: ${d.status} 记录缺 graduation.confirmation（两段式确认落账是唯一毕业路径，#111）`)
        if (g.mode === 'expected-fail' && !g.failureSignature)
          push('annotation', `${d.id}: expected-fail 毕业记录缺 graduation.failureSignature（预期失败注解须有签名背书）`)
      }
    }
  }

  // 反向索引：无缺陷记录背书的用例/草稿（绕过 graduate 的私搭用例）
  const known = new Set(tree.defects.keys())
  for (const [id, rels] of [...tree.reproSpecs, ...tree.draftSpecs]) {
    if (!known.has(id)) push('index', `${rels.join(',')}: 无 ${id} 缺陷记录（毕业是唯一合法写入路径）`)
  }

  // 意外用例面（review 整改 R2）：tests/repro/ 下非顶层 def-NNNN.spec.ts 的 spec
  // 文件——repro 配置递归收集执行它们，而索引层（reproSpecs 只扫顶层）看不见：
  // 索引一致性/注解纪律/退役同事务删除全部被静默绕过。无豁免（`_drafts/` 已除外）。
  for (const rel of tree.unexpectedSpecFiles) {
    push(
      'index:unexpected',
      `${rel}: 意外用例文件——repro 配置会收集执行，但索引一致性/注解纪律看不见它（静默绕过毕业与退役）；` +
        '须以 devenv e2e graduate 产出顶层 def-NNNN.spec.ts，或删除/移出 tests/repro/（含嵌套子目录）',
    )
  }

  return v
}

/** 违规格式化（人类可读，stderr 输出用） */
export function formatViolations(vs: Violation[]): string {
  return vs.map((x) => `  [${x.rule}] ${x.detail}`).join('\n')
}

/** 违规类别去重集合（终值/事件输出用：index/annotation/numbering/…） */
export function violationCategories(vs: Violation[]): string[] {
  const cats = new Set<string>()
  for (const x of vs) cats.add(x.rule.split(':')[0] ?? x.rule)
  return [...cats].sort()
}