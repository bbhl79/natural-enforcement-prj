// 生命周期树装载（#106）：宿主树经 stdin tar 只读进容器，CLI 以 --root 指向该目录。
// 单测用 mkdtemp 临时目录树，零基础设施（不碰容器/数据库）。
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  defectJsonRel,
  draftRel,
  loadTree,
  readIfExists,
  replayRel,
  specRel,
} from './tree.js'
import { recordBindingSha } from './util.js'

const temps: string[] = []
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-lifecycle-tree-'))
  temps.push(root)
  return root
}
afterEach(() => {
  while (temps.length > 0) {
    const dir = temps.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function put(root: string, rel: string, content: string): void {
  const abs = join(root, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

const reported = (id: string, engine = 'agent-session'): string =>
  JSON.stringify({
    schemaVersion: 1,
    id,
    title: `缺陷 ${id}`,
    summary: '摘要',
    status: 'reported',
    engine,
    layer: 'api',
    discoveredAt: '2026-11-28T00:00:00Z',
    discoveredBy: 'agent',
    charter: '创建点位输入空间全量安全',
    suspectedArea: 'packages/contracts',
    severity: 'low',
    reproducibility: {
      kind: 'pure',
      replayCommand: `node apps/e2e/replay/${id}.mjs`,
      gate: { attempts: 1, keySpaces: ['rep-1'], allFailed: true },
      ...(engine === 'fast-check'
        ? { counterexample: { request: { method: 'POST', path: '/enforcement-points' } } }
        : {}),
    },
    evidence: [],
    sanitized: true,
  })

describe('生命周期树装载（只读）', () => {
  it('空目录 → 空树（绿地无缺陷记录是合法状态）', () => {
    const root = tempTree()
    const tree = loadTree(root)
    expect(tree.defects.size).toBe(0)
    expect(tree.parseErrors).toEqual([])
    expect(tree.defectFiles).toEqual([])
    expect(tree.replayScripts.size).toBe(0)
  })

  it('装载缺陷记录 / replay 脚本 / 复现用例 / 草稿（目录表达轨道归属）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reported('DEF-0001', 'fast-check'))
    put(root, 'defects/DEF-0002.json', reported('DEF-0002'))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'replay/DEF-0002.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0001.spec.ts', '// defect: DEF-0001\n')
    put(root, 'tests/repro/_drafts/def-0002.draft.spec.ts', '// defect: DEF-0002\n')
    const tree = loadTree(root)
    expect([...tree.defects.keys()].sort()).toEqual(['DEF-0001', 'DEF-0002'])
    expect(tree.defects.get('DEF-0001')?.file).toBe('defects/DEF-0001.json')
    expect([...tree.replayScripts].sort()).toEqual(['DEF-0001.mjs', 'DEF-0002.mjs'])
    expect(tree.reproSpecs.get('DEF-0001')).toEqual(['tests/repro/def-0001.spec.ts'])
    expect(tree.draftSpecs.get('DEF-0002')).toEqual(['tests/repro/_drafts/def-0002.draft.spec.ts'])
    expect(tree.parseErrors).toEqual([])
  })

  it('非法记录进 parseErrors（可定位），合法记录仍装载——不因一条坏记录崩溃', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reported('DEF-0001'))
    put(root, 'defects/DEF-0002.json', '{"schemaVersion":1,')
    put(root, 'defects/DEF-0003.json', JSON.stringify({ schemaVersion: 1, id: 'DEF-0003' }))
    const tree = loadTree(root)
    expect(tree.defects.size).toBe(1)
    expect(tree.parseErrors.map((e) => e.file)).toEqual(['defects/DEF-0002.json', 'defects/DEF-0003.json'])
    expect(tree.parseErrors[0]?.error).toContain('JSON 解析失败')
    expect(tree.parseErrors[1]?.error).toContain('schema 不符')
    expect(tree.defectFiles).toHaveLength(3)
  })

  it('路径约定：defects/<ID>.json、tests/repro/def-<n>.spec.ts、_drafts、replay/<ID>.mjs', () => {
    expect(defectJsonRel('DEF-0001')).toBe('defects/DEF-0001.json')
    expect(specRel('DEF-0001')).toBe('tests/repro/def-0001.spec.ts')
    expect(draftRel('DEF-0001')).toBe('tests/repro/_drafts/def-0001.draft.spec.ts')
    expect(replayRel('DEF-0001')).toBe('replay/DEF-0001.mjs')
  })

  it('readIfExists 读相对路径内容；不存在返回 undefined', () => {
    const root = tempTree()
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    const tree = loadTree(root)
    expect(readIfExists(tree, 'replay/DEF-0001.mjs')).toBe('process.exit(0)\n')
    expect(readIfExists(tree, 'replay/DEF-9999.mjs')).toBeUndefined()
  })

  it('装载只读：不创建/修改树内任何文件（写盘只能经 op 协议由宿主执行）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reported('DEF-0001'))
    const before = readdirSync(root).sort()
    loadTree(root)
    expect(readdirSync(root).sort()).toEqual(before)
    expect(readdirSync(join(root, 'defects'))).toEqual(['DEF-0001.json'])
  })
})

describe('意外用例面（review 整改 R2：索引层不可被静默绕过）', () => {
  it('非 def-NNNN 命名的 spec 文件进 unexpectedSpecFiles（repro 配置会收集它，索引却看不见）', () => {
    const root = tempTree()
    put(root, 'tests/repro/random.spec.ts', 'test("x", () => {})\n')
    const tree = loadTree(root)
    expect(tree.unexpectedSpecFiles).toEqual(['tests/repro/random.spec.ts'])
  })

  it('嵌套子目录内的 spec 文件同样收集（CI 递归收集，索引只扫顶层）', () => {
    const root = tempTree()
    put(root, 'tests/repro/sub/def-0001.spec.ts', '// defect: DEF-0001\n')
    const tree = loadTree(root)
    expect(tree.unexpectedSpecFiles).toEqual(['tests/repro/sub/def-0001.spec.ts'])
    expect(tree.reproSpecs.size).toBe(0) // 顶层索引看不见它——正是盲区
  })

  it('顶层正式用例 def-NNNN.spec.ts 不算意外（合法写入路径产物）', () => {
    const root = tempTree()
    put(root, 'tests/repro/def-0001.spec.ts', '// defect: DEF-0001\n')
    const tree = loadTree(root)
    expect(tree.unexpectedSpecFiles).toEqual([])
    expect(tree.reproSpecs.get('DEF-0001')).toEqual(['tests/repro/def-0001.spec.ts'])
  })

  it('.test.ts / .spec.tsx / .test.mts 等 Playwright testMatch 形态同样识别', () => {
    const root = tempTree()
    put(root, 'tests/repro/evil.test.ts', 'test("x", () => {})\n')
    put(root, 'tests/repro/evil.spec.tsx', 'test("x", () => {})\n')
    const tree = loadTree(root)
    expect(tree.unexpectedSpecFiles).toEqual(['tests/repro/evil.spec.tsx', 'tests/repro/evil.test.ts'])
  })

  it('_drafts/ 豁免（CI 不收集）；非 spec 文件不算（CI 不收集 .ts 辅助文件）', () => {
    const root = tempTree()
    put(root, 'tests/repro/_drafts/def-0001.draft.spec.ts', '// defect: DEF-0001\n')
    put(root, 'tests/repro/_drafts/anything.spec.ts', 'test("x", () => {})\n')
    put(root, 'tests/repro/helper.ts', 'export {}\n')
    put(root, 'tests/repro/.gitkeep', '')
    put(root, 'tests/repro/README.md', '# repro\n')
    const tree = loadTree(root)
    expect(tree.unexpectedSpecFiles).toEqual([])
  })

  it('非 spec 扩展名的近似文件不误报（def-0001.spec.ts.bak / spec.js 无 x/t 后缀边界）', () => {
    const root = tempTree()
    put(root, 'tests/repro/def-0001.spec.ts.bak', '// backup\n')
    put(root, 'tests/repro/random.spec.jsx', 'test("x", () => {})\n')
    const tree = loadTree(root)
    expect(tree.unexpectedSpecFiles).toEqual(['tests/repro/random.spec.jsx'])
  })
})

// ---------------------------------------------------------------------------
// review2 P2：文件名编号 ↔ record.id 强制绑定（编号的锚是文件名，不是记录里的 id）
// ---------------------------------------------------------------------------
describe('编号绑定（review2 P2：文件名 ↔ record.id）', () => {
  it('文件名编号 ≠ record.id → 记为失配（事实源损坏），文件仍装载不丢', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reported('DEF-0001'))
    put(root, 'defects/DEF-0002.json', reported('DEF-0007')) // 文件名 0002，记录写 0007
    const tree = loadTree(root)
    expect(tree.idMismatches).toEqual([{ file: 'defects/DEF-0002.json', fileId: 'DEF-0002', recordId: 'DEF-0007' }])
    // 记录仍装载（不静默丢弃）——但按 id 寻址不再可信 → 命令面据实源损坏拒绝
    expect(tree.defects.has('DEF-0007')).toBe(true)
    expect(tree.defects.get('DEF-0007')?.file).toBe('defects/DEF-0002.json')
  })

  it('多个文件同时失配 → 全部保留（报告不吞掉任何一方）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reported('DEF-0009'))
    put(root, 'defects/DEF-0002.json', reported('DEF-0008'))
    const tree = loadTree(root)
    expect(tree.idMismatches.map((m) => m.file)).toEqual(['defects/DEF-0001.json', 'defects/DEF-0002.json'])
  })

  it('不同文件名、同一 record.id → 撞号双方都留档，Map 先读先得（不覆盖真记录）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reported('DEF-0001'))
    put(root, 'defects/DEF-0002.json', reported('DEF-0001')) // 撞号
    const tree = loadTree(root)
    expect(tree.duplicateIds).toEqual([{ id: 'DEF-0001', files: ['defects/DEF-0001.json', 'defects/DEF-0002.json'] }])
    // 先读先得：真记录（DEF-0001.json）不被 DEF-0002.json 覆盖
    expect(tree.defects.get('DEF-0001')?.file).toBe('defects/DEF-0001.json')
  })

  it('正常树 → 无失配、无撞号', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reported('DEF-0001'))
    put(root, 'defects/DEF-0002.json', reported('DEF-0002'))
    const tree = loadTree(root)
    expect(tree.idMismatches).toEqual([])
    expect(tree.duplicateIds).toEqual([])
  })

  it('绑定哈希：目标文件缺失 → null（不得退化成 sha256("") 恒真）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reported('DEF-0001'))
    const tree = loadTree(root)
    expect(recordBindingSha(tree, 'defects/DEF-0001.json')).toMatch(/^[0-9a-f]{64}$/)
    expect(recordBindingSha(tree, 'defects/DEF-9999.json')).toBeNull()
  })
})
