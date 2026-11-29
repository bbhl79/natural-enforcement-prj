// verify 命令面单测（#116）：mkdtemp 临时树、零基础设施。
// 只测外部行为：argv + 树 → 退出码 / 协议行 / 数据线。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../cli.js'
import type { OpSink } from '../ops.js'
import { REGISTRY_FILE } from '../registry.js'

const temps: string[] = []
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-verify-cmd-'))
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
function capture(): { sink: OpSink; protocol: string[]; humanLines: string[] } {
  const protocol: string[] = []
  const humanLines: string[] = []
  return { sink: { protocol: (l) => protocol.push(l), human: (l) => humanLines.push(l) }, protocol, humanLines }
}
function run(root: string, args: string[]): { code: number; protocol: string[]; humanLines: string[]; data: string[] } {
  const c = capture()
  const code = runCli(['--root', root, ...args], c.sink)
  const data = c.protocol.filter((l) => !/^(W|D|V|END)\t/.test(l))
  return { code, protocol: c.protocol, humanLines: c.humanLines, data }
}
function endFields(protocol: string[]): string[] {
  return (protocol[protocol.length - 1] ?? '').split('\t')
}

function reportedRecord(id: string): string {
  return JSON.stringify({
    schemaVersion: 1, id, title: `缺陷 ${id}`, summary: '摘要', status: 'reported',
    engine: 'agent-session', layer: 'api', discoveredAt: '2026-11-29T00:00:00Z', discoveredBy: 'agent',
    charter: '创建点位输入空间全量安全', suspectedArea: 'packages/contracts', severity: 'low',
    reproducibility: { kind: 'pure', replayCommand: `node apps/e2e/replay/${id}.mjs`, gate: { attempts: 1, keySpaces: ['rep-1'], allFailed: true } },
    evidence: [], sanitized: true,
  })
}

describe('verify 命令：全绿路径', () => {
  it('干净树 → END ok 0 + W 注册表（始终重建）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reportedRecord('DEF-0001'))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    const r = run(root, ['verify'])
    expect(r.code).toBe(0)
    expect(endFields(r.protocol).slice(0, 3)).toEqual(['END', 'ok', '0'])
    const w = r.protocol.filter((l) => l.startsWith(`W\t${REGISTRY_FILE}\t`))
    expect(w).toHaveLength(1)
  })

  it('注册表漂移 → WARN（人类通道）但仍 END ok 0 + 重建（漂移不硬门禁）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reportedRecord('DEF-0001'))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, REGISTRY_FILE, '{"defects":[{"id":"DEF-0001","status":"retired","engine":"monkey","specPath":null}]}\n')
    const r = run(root, ['verify'])
    expect(r.code).toBe(0)
    expect(r.humanLines.some((l) => l.includes('WARN') && l.includes('漂移'))).toBe(true)
  })

  it('空树 → END ok 0（无记录无违规）', () => {
    const r = run(tempTree(), ['verify'])
    expect(r.code).toBe(0)
  })
})

describe('verify 命令：违规路径（exit 7 + 类别输出）', () => {
  it('graduated 缺用例 → END error 7 + VIOLATION 数据线含 index 类别', () => {
    const root = tempTree()
    const r = JSON.parse(reportedRecord('DEF-0001')) as Record<string, unknown>
    r.status = 'graduated'
    r.graduation = {
      at: '2026-11-29T00:00:00Z', by: 'human', specPath: 'tests/repro/def-0001.spec.ts', mode: 'expected-fail',
      verifiedRun: { expect: 'fail', outcome: 'fail', at: '2026-11-29T00:00:00Z' },
      failureSignature: { errorClass: 'assertion', assertionId: 'a1', semanticMarkers: [{ key: 'actual', value: '201' }] },
      confirmation: { at: '2026-11-29T00:00:00Z', by: 'human', evidenceSnapshot: 'x', token: { verifyRunId: 'g', evidenceHash: 'a', sourceTreeHash: 'b', appImageDigest: 'c', executorImageDigest: 'd', migrationVersion: 'e' } },
    }
    put(root, 'defects/DEF-0001.json', JSON.stringify(r))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    const res = run(root, ['verify'])
    expect(res.code).toBe(7)
    expect(endFields(res.protocol).slice(0, 3)).toEqual(['END', 'error', '7'])
    expect(res.data.some((l) => l.startsWith('VIOLATION\tindex\t'))).toBe(true)
    // 违规 → 零落盘（无 W 注册表）
    expect(res.protocol.filter((l) => l.startsWith('W\t'))).toEqual([])
  })

  it('编号断号 → END error 7 + numbering 类别', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reportedRecord('DEF-0001'))
    put(root, 'defects/DEF-0003.json', reportedRecord('DEF-0003'))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'replay/DEF-0003.mjs', 'process.exit(0)\n')
    const res = run(root, ['verify'])
    expect(res.code).toBe(7)
    expect(res.data.some((l) => l.startsWith('VIOLATION\tnumbering:hole\t'))).toBe(true)
    expect(endFields(res.protocol)[3]).toContain('numbering')
  })

  it('注解违规（skip）→ END error 7 + annotation 类别', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reportedRecord('DEF-0001'))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/_drafts/def-0001.draft.spec.ts', '// defect: DEF-0001\ntest.skip("x", () => {})\n')
    const res = run(root, ['verify'])
    expect(res.code).toBe(7)
    expect(res.data.some((l) => l.startsWith('VIOLATION\tannotation\t'))).toBe(true)
  })

  it('意外用例面（review 整改 R2）：非 def-NNNN 的 spec 文件 → END error 7 + index:unexpected 数据线', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reportedRecord('DEF-0001'))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/stray.spec.ts', 'test("x", () => {})\n')
    const res = run(root, ['verify'])
    expect(res.code).toBe(7)
    expect(endFields(res.protocol).slice(0, 3)).toEqual(['END', 'error', '7'])
    expect(res.data.some((l) => l.startsWith('VIOLATION\tindex:unexpected\t') && l.includes('tests/repro/stray.spec.ts'))).toBe(true)
    // 违规 → 零落盘（无 W 注册表）
    expect(res.protocol.filter((l) => l.startsWith('W\t'))).toEqual([])
  })

  it('意外用例面嵌套形态（review 整改 R2）：子目录内 spec 文件 → END error 7', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', reportedRecord('DEF-0001'))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/nested/deep/evil.spec.ts', 'test("x", () => {})\n')
    const res = run(root, ['verify'])
    expect(res.code).toBe(7)
    expect(res.data.some((l) => l.startsWith('VIOLATION\tindex:unexpected\t') && l.includes('nested/deep/evil.spec.ts'))).toBe(true)
  })
})

describe('verify 命令：旗标纪律（review 整改 R8b）', () => {
  it('--write-registry 死旗标已移除 → END error 2（注册表始终重建，旗标不再静默忽略）', () => {
    const root = tempTree()
    const res = run(root, ['verify', '--write-registry'])
    expect(res.code).toBe(2)
    expect(endFields(res.protocol).slice(0, 3)).toEqual(['END', 'error', '2'])
  })

  it('任意未知参数 → END error 2', () => {
    const root = tempTree()
    const res = run(root, ['verify', '--bogus'])
    expect(res.code).toBe(2)
  })
})
