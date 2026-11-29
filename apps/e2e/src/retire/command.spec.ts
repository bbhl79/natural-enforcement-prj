// retire 命令面单测（#116；Spec-e2e §9）：mkdtemp 临时树、零基础设施。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../cli.js'
import type { OpSink } from '../ops.js'
import { REGISTRY_FILE } from '../registry.js'

const temps: string[] = []
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-retire-'))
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
function run(root: string, args: string[], stdin = ''): { code: number; protocol: string[]; humanLines: string[] } {
  const c = capture()
  const code = runCli(['--root', root, ...args], c.sink, () => stdin)
  return { code, protocol: c.protocol, humanLines: c.humanLines }
}
function endFields(protocol: string[]): string[] {
  return (protocol[protocol.length - 1] ?? '').split('\t')
}
function ops(protocol: string[]): { kind: string; path: string; content?: string }[] {
  return protocol
    .filter((l) => /^[WD]\t/.test(l))
    .map((l) => {
      const [kind, path, b64] = l.split('\t')
      return { kind: kind ?? '', path: path ?? '', content: b64 ? Buffer.from(b64, 'base64').toString('utf8') : undefined }
    })
}

function graduatedRecord(id: string): Record<string, unknown> {
  return {
    schemaVersion: 1, id, title: `缺陷 ${id}`, summary: '摘要', status: 'graduated',
    engine: 'agent-session', layer: 'api', discoveredAt: '2026-11-29T00:00:00Z', discoveredBy: 'agent',
    charter: '创建点位输入空间全量安全', suspectedArea: 'packages/contracts', severity: 'low',
    reproducibility: { kind: 'pure', replayCommand: `node apps/e2e/replay/${id}.mjs`, gate: { attempts: 1, keySpaces: ['rep-1'], allFailed: true } },
    evidence: [], sanitized: true,
    graduation: {
      at: '2026-11-29T00:00:00Z', by: 'human', specPath: `tests/repro/def-${id.slice(4)}.spec.ts`, mode: 'expected-fail',
      verifiedRun: { expect: 'fail', outcome: 'fail', at: '2026-11-29T00:00:00Z', runId: 'grad-test' },
      failureSignature: { errorClass: 'assertion', assertionId: 'a1', semanticMarkers: [{ key: 'actual', value: '201' }] },
      confirmation: { at: '2026-11-29T00:00:00Z', by: 'human', evidenceSnapshot: 'x', token: { verifyRunId: 'g', evidenceHash: 'a', sourceTreeHash: 'b', appImageDigest: 'c', executorImageDigest: 'd', migrationVersion: 'e' } },
    },
  }
}
function seedGraduated(root: string, id: string): void {
  put(root, `defects/${id}.json`, JSON.stringify(graduatedRecord(id)))
  put(root, `replay/${id}.mjs`, 'process.exit(0)\n')
  put(root, `tests/repro/def-${id.slice(4)}.spec.ts`, `// defect: ${id}\n  test.fail() // expected-fail\n`)
}

const PAYLOAD = JSON.stringify({ reason: '误报：环境漂移非产品缺陷', by: 'human', at: '2026-11-29T02:00:00Z' })

describe('retire：合法退役（同事务删用例 + 记录留档）', () => {
  it('graduated 缺陷退役 → D 用例 + W 记录 retired + W 缓存；END ok 0', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    const r = run(root, ['retire', 'DEF-0001'], PAYLOAD)
    expect(r.code).toBe(0)
    expect(endFields(r.protocol).slice(0, 3)).toEqual(['END', 'ok', '0'])
    const o = ops(r.protocol)
    expect(o.some((x) => x.kind === 'D' && x.path === 'tests/repro/def-0001.spec.ts')).toBe(true)
    const rec = o.find((x) => x.kind === 'W' && x.path === 'defects/DEF-0001.json')
    expect(rec).toBeDefined()
    const parsed = JSON.parse(rec?.content ?? '{}') as Record<string, unknown>
    expect(parsed.status).toBe('retired')
    expect((parsed.retirement as Record<string, unknown>).reason).toBe('误报：环境漂移非产品缺陷')
    // graduation 保留为历史（记录永久留档）
    expect(parsed.graduation).toBeDefined()
    expect(o.some((x) => x.kind === 'W' && x.path === REGISTRY_FILE)).toBe(true)
  })

  it('reported 缺陷（含草稿）退役 → D 草稿 + W 记录 retired', () => {
    const root = tempTree()
    const rec = { ...graduatedRecord('DEF-0001'), status: 'reported' } as Record<string, unknown>
    delete rec.graduation
    put(root, 'defects/DEF-0001.json', JSON.stringify(rec))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/_drafts/def-0001.draft.spec.ts', '// defect: DEF-0001\n// test.fail()\n')
    const r = run(root, ['retire', 'DEF-0001'], PAYLOAD)
    expect(r.code).toBe(0)
    const o = ops(r.protocol)
    expect(o.some((x) => x.kind === 'D' && x.path === 'tests/repro/_drafts/def-0001.draft.spec.ts')).toBe(true)
  })

  it('退役后毕业被拒（状态机单向：retired 终态 → graduate precheck 8）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    run(root, ['retire', 'DEF-0001'], PAYLOAD)
    // 模拟退役落账后的树：记录 retired，用例已删
    const retired = { ...graduatedRecord('DEF-0001'), status: 'retired', retirement: { at: '2026-11-29T02:00:00Z', by: 'human', reason: '误报' } }
    put(root, 'defects/DEF-0001.json', JSON.stringify(retired))
    rmSync(join(root, 'tests/repro/def-0001.spec.ts'), { force: true })
    const g = run(root, ['graduate', 'transcribe', 'DEF-0001'])
    expect(g.code).toBe(8)
    expect(endFields(g.protocol)[3]).toContain('退役')
  })
})

describe('retire：拒绝路径', () => {
  it('缺 reason → END error 2（必填）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    const r = run(root, ['retire', 'DEF-0001'], JSON.stringify({ by: 'human', at: '2026-11-29T02:00:00Z' }))
    expect(r.code).toBe(2)
    expect(endFields(r.protocol)[3]).toContain('reason')
    expect(ops(r.protocol)).toEqual([])
  })

  it('reason 空白 → END error 2', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    const r = run(root, ['retire', 'DEF-0001'], JSON.stringify({ reason: '', by: 'human', at: 'x' }))
    expect(r.code).toBe(2)
  })

  it('已退役 → END error 8（终态不可重复）', () => {
    const root = tempTree()
    const retired = { ...graduatedRecord('DEF-0001'), status: 'retired', retirement: { at: 'x', by: 'human', reason: '误报' } }
    put(root, 'defects/DEF-0001.json', JSON.stringify(retired))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    const r = run(root, ['retire', 'DEF-0001'], PAYLOAD)
    expect(r.code).toBe(8)
    expect(ops(r.protocol)).toEqual([])
  })

  it('未知 ID → END error 10', () => {
    const r = run(tempTree(), ['retire', 'DEF-9999'], PAYLOAD)
    expect(r.code).toBe(10)
  })

  it('撞号（不同文件名、同一 record.id）→ END error 10 + 零落盘（不得覆盖真记录；review2 P2）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    // DEF-0002.json 里写的是 DEF-0001 —— 按 id 寻址会落到别的文件（覆盖真 DEF-0001.json）
    put(root, 'defects/DEF-0002.json', JSON.stringify(graduatedRecord('DEF-0001')))
    const r = run(root, ['retire', 'DEF-0001'], PAYLOAD)
    expect(r.code).toBe(10)
    expect(endFields(r.protocol)[3]).toContain('撞号')
    expect(ops(r.protocol)).toEqual([]) // 零落盘：真 DEF-0001.json 不被覆盖
  })

  it('文件名编号 ≠ record.id → END error 10 + 零落盘（事实源损坏；review2 P2）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    // DEF-0002.json 内写 DEF-0009 —— 编号的锚是文件名，失配即事实源损坏
    put(root, 'defects/DEF-0002.json', JSON.stringify(graduatedRecord('DEF-0009')))
    const r = run(root, ['retire', 'DEF-0001'], PAYLOAD)
    expect(r.code).toBe(10)
    expect(endFields(r.protocol)[3]).toContain('失配')
    expect(ops(r.protocol)).toEqual([])
  })

  it('记录绑定哈希不符 → END error 8（零落盘）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    const r = run(root, ['retire', 'DEF-0001'], JSON.stringify({ reason: '误报', by: 'human', at: 'x', recordSha: 'deadbeef' }))
    expect(r.code).toBe(8)
    expect(ops(r.protocol)).toEqual([])
  })
})