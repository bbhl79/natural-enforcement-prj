// 生命周期树装载（#106）：devenv 经 stdin tar 把 apps/e2e/{defects,replay,tests}
// 打进容器解包到 /tmp/in，CLI 以 --root 指向该目录**只读**工作（无 bind 架构的
// 读取通道）。写盘一律经 op 行协议由 devenv 宿主侧原子应用——本模块不落盘。
//
// 目录表达轨道归属（Spec-e2e §3）：defects/ 是事实源；tests/repro/ 是复现轨道；
// tests/repro/_drafts/ 是草稿区（CI 不收集）；replay/ 是零依赖复现脚本。
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseDefectJson, type DefectRecord } from './defect/schema.js'

export interface LoadedDefect {
  file: string // defects/DEF-NNNN.json（相对 root）
  record: DefectRecord
}

/**
 * 文件名编号 ↔ record.id 失配（事实源损坏；review2 P2）。
 * file   违规文件（相对 root）
 * fileId 文件名隐含的 id（DEF-NNNN）
 * recordId 记录内的 id（与 fileId 不符）
 */
export interface IdMismatch {
  file: string
  fileId: string
  recordId: string
}

/**
 * 同一 record.id 出现在多个缺陷文件（撞号；review2 P2）。
 * id    撞号的 record.id
 * files 涉及的全部文件（**双方都保留**——不静默吞掉任何一方）
 */
export interface DuplicateId {
  id: string
  files: string[]
}

export interface DefectTree {
  root: string
  /**
   * record.id → 记录（**先读先得**：撞号时不覆盖先读到的记录——review2 P2；
   * 撞号双方见 duplicateIds）。
   */
  defects: Map<string, LoadedDefect>
  defectFiles: string[] // defects/ 下全部 .json 文件名（含解析失败的，供报错定位）
  /** 文件名编号 ↔ record.id 失配的全部文件（事实源损坏；保留全部供报告） */
  idMismatches: IdMismatch[]
  /** record.id 撞号（双方文件都列出） */
  duplicateIds: DuplicateId[]
  replayScripts: Set<string> // replay/DEF-NNNN.mjs 文件名
  reproSpecs: Map<string, string[]> // tests/repro/def-NNNN.spec.ts（相对 root）
  draftSpecs: Map<string, string[]> // tests/repro/_drafts/def-NNNN.draft.spec.ts
  /**
   * 意外用例面（review 整改 R2）：tests/repro/ 下（任意深度、`_drafts/` 豁免）
   * 所有 Playwright testMatch 形态（*.{spec,test}.?(c|m)[jt]s?(x)）但**不是**顶层
   * `def-NNNN.spec.ts` 的文件——repro 配置递归收集执行它们，而索引层（reproSpecs
   * 只扫顶层）看不见：绕过毕业/退役/注解纪律的静默通道，校验器按违规收口。
   * 非 spec 文件（.ts/.tsx 辅助模块、.gitkeep、README 等）不在此列——CI 不收集它们。
   */
  unexpectedSpecFiles: string[]
  parseErrors: { file: string; error: string }[]
}

function listFiles(dir: string, suffix: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith(suffix))
    .sort()
}

/** Playwright 默认 testMatch `**\/*.@(spec|test).?(c|m)[jt]s?(x)` 的文件名形态 */
const SPEC_FILE_RE = /\.(?:spec|test)\.(?:c|m)?[jt]sx?$/

/** 顶层正式用例的合法形态（毕业唯一合法写入路径的产物） */
const EXPECTED_SPEC_RE = /^tests\/repro\/def-\d{4}\.spec\.ts$/

/** 递归收集 tests/repro/ 下的 spec 文件（任意深度 `_drafts/` 豁免——CI testIgnore 同口径） */
function collectSpecFiles(dir: string, relBase: string, out: string[]): void {
  if (!existsSync(dir)) return
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  )
  for (const entry of entries) {
    const rel = `${relBase}/${entry.name}`
    if (entry.isDirectory()) {
      if (entry.name !== '_drafts') collectSpecFiles(join(dir, entry.name), rel, out)
      continue
    }
    if (entry.isFile() && SPEC_FILE_RE.test(entry.name)) out.push(rel)
  }
}

/** 文件名锚 id：defects/DEF-NNNN.json → DEF-NNNN；非该形态 → null（事实源损坏） */
function fileIdOf(file: string): string | null {
  const m = /^DEF-(\d{4})\.json$/.exec(file)
  return m?.[1] !== undefined ? `DEF-${m[1]}` : null
}

export function loadTree(root: string): DefectTree {
  const defects = new Map<string, LoadedDefect>()
  const parseErrors: { file: string; error: string }[] = []
  const idMismatches: IdMismatch[] = []
  const duplicateIds: DuplicateId[] = []
  const defectFiles = listFiles(join(root, 'defects'), '.json')
  for (const f of defectFiles) {
    const rel = `defects/${f}`
    const parsed = parseDefectJson(readFileSync(join(root, rel), 'utf8'))
    if (!parsed.ok) {
      parseErrors.push({ file: rel, error: parsed.error })
      continue
    }
    // 文件名编号 ↔ record.id 强制绑定（review2 P2）：编号的**唯一锚是文件名**，
    // 记录内 id 与文件名不一致 = 事实源损坏——不得「以 record.id 为准」静默吞掉
    // 另一个文件里的真记录（旧实现按 id 覆盖 Map，后者被前者吃掉）。
    const fileId = fileIdOf(f)
    if (fileId !== parsed.record.id) {
      idMismatches.push({ file: rel, fileId: fileId ?? '(文件名非 DEF-NNNN.json)', recordId: parsed.record.id })
    }
    // 撞号（不同文件名、同一 record.id）：**先读先得**——不覆盖先读到的记录；
    // 双方文件都留档（duplicateIds），供校验器报 numbering:duplicate。
    const prev = defects.get(parsed.record.id)
    if (prev !== undefined) {
      const dup = duplicateIds.find((d) => d.id === parsed.record.id)
      if (dup) dup.files.push(rel)
      else duplicateIds.push({ id: parsed.record.id, files: [prev.file, rel] })
      continue
    }
    defects.set(parsed.record.id, { file: rel, record: parsed.record })
  }

  const replayScripts = new Set<string>(listFiles(join(root, 'replay'), '.mjs'))

  const reproSpecs = new Map<string, string[]>()
  for (const f of listFiles(join(root, 'tests/repro'), '.spec.ts')) {
    const m = /^def-(\d{4})\.spec\.ts$/.exec(f)
    if (!m) continue
    const id = `DEF-${m[1]}`
    const list = reproSpecs.get(id) ?? []
    list.push(`tests/repro/${f}`)
    reproSpecs.set(id, list)
  }

  const draftSpecs = new Map<string, string[]>()
  for (const f of listFiles(join(root, 'tests/repro/_drafts'), '.spec.ts')) {
    const m = /^def-(\d{4})\.draft\.spec\.ts$/.exec(f)
    if (!m) continue
    const id = `DEF-${m[1]}`
    const list = draftSpecs.get(id) ?? []
    list.push(`tests/repro/_drafts/${f}`)
    draftSpecs.set(id, list)
  }

  // 意外用例面（R2）：递归收集全部 spec 文件（`_drafts/` 豁免），凡不是顶层
  // `def-NNNN.spec.ts` 的都是盲区——CI 递归收集执行，索引层看不见。
  const allSpecs: string[] = []
  collectSpecFiles(join(root, 'tests/repro'), 'tests/repro', allSpecs)
  const unexpectedSpecFiles = allSpecs.filter((rel) => !EXPECTED_SPEC_RE.test(rel)).sort()

  return {
    root,
    defects,
    defectFiles,
    idMismatches,
    duplicateIds,
    replayScripts,
    reproSpecs,
    draftSpecs,
    unexpectedSpecFiles,
    parseErrors,
  }
}

export function readIfExists(tree: DefectTree, relPath: string): string | undefined {
  const abs = join(tree.root, relPath)
  return existsSync(abs) ? readFileSync(abs, 'utf8') : undefined
}

export function defectJsonRel(id: string): string {
  return `defects/${id}.json`
}

export function specRel(id: string): string {
  return `tests/repro/def-${id.slice(4)}.spec.ts`
}

export function draftRel(id: string): string {
  return `tests/repro/_drafts/def-${id.slice(4)}.draft.spec.ts`
}

export function replayRel(id: string): string {
  return `replay/${id}.mjs`
}