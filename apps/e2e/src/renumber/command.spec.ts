// renumber 命令面单测（#116；Spec-e2e §4 撞号机械重排）：mkdtemp 临时树、零基础设施。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../cli.js'
import type { OpSink } from '../ops.js'
import { REGISTRY_FILE } from '../registry.js'

const temps: string[] = []
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-renumber-'))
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
function run(root: string, args: string[]): { code: number; protocol: string[]; humanLines: string[] } {
  const c = capture()
  const code = runCli(['--root', root, ...args], c.sink)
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
/** 宿主原子应用模拟：按序 W/D（验证重排后树状态） */
function applyOps(root: string, protocol: string[]): void {
  for (const o of ops(protocol)) {
    const abs = join(root, o.path)
    if (o.kind === 'W') {
      mkdirSync(join(abs, '..'), { recursive: true })
      writeFileSync(abs, o.content ?? '', 'utf8')
    } else {
      rmSync(abs, { force: true })
    }
  }
}

function record(id: string, status = 'reported'): Record<string, unknown> {
  return {
    schemaVersion: 1, id, title: `缺陷 ${id}`, summary: '摘要', status,
    engine: 'agent-session', layer: 'api', discoveredAt: '2026-11-29T00:00:00Z', discoveredBy: 'agent',
    charter: '创建点位输入空间全量安全', suspectedArea: 'packages/contracts', severity: 'low',
    reproducibility: { kind: 'pure', replayCommand: `node apps/e2e/replay/${id}.mjs`, gate: { attempts: 1, keySpaces: ['rep-1'], allFailed: true } },
    evidence: [], sanitized: true,
  }
}

/** 合法 graduated 记录（带 specPath + 失败签名 + 确认记录——两段式唯一毕业路径） */
function graduatedRecord(id: string, num: string): Record<string, unknown> {
  return {
    ...record(id, 'graduated'),
    graduation: {
      at: '2026-11-29T00:00:00Z', by: 'human', specPath: `tests/repro/def-${num}.spec.ts`, mode: 'expected-fail',
      verifiedRun: { expect: 'fail', outcome: 'fail', at: '2026-11-29T00:00:00Z', runId: 'grad-test' },
      failureSignature: {
        errorClass: 'assertion',
        assertionId: `tests/repro/def-${num}.spec.ts#${id} 缺陷 ${id}#a1`,
        semanticMarkers: [{ key: 'actual', value: '201' }],
      },
      confirmation: {
        at: '2026-11-29T00:00:00Z', by: 'human', evidenceSnapshot: 'x',
        token: { verifyRunId: 'g', evidenceHash: 'a', sourceTreeHash: 'b', appImageDigest: 'c', executorImageDigest: 'd', migrationVersion: 'e' },
      },
    },
  }
}

describe('renumber：断号收敛', () => {
  it('DEF-0001 + DEF-0003（缺 0002）→ 收敛为 0001 + 0002；连带 replay/spec 改名改引用', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(record('DEF-0001')))
    put(root, 'defects/DEF-0003.json', JSON.stringify(record('DEF-0003')))
    put(root, 'replay/DEF-0001.mjs', '// DEF-0001\nprocess.exit(0)\n')
    put(root, 'replay/DEF-0003.mjs', '// DEF-0003\nprocess.exit(0)\n')
    put(root, 'tests/repro/def-0003.spec.ts', '// defect: DEF-0003\ntest("DEF-0003 x", () => {})\n')
    const r = run(root, ['renumber'])
    expect(r.code).toBe(0)
    expect(endFields(r.protocol)[3]).toContain('重排 1 条')
    applyOps(root, r.protocol)
    // 收敛后：0001 不变，0003 → 0002
    expect(existsSync(join(root, 'defects/DEF-0001.json'))).toBe(true)
    expect(existsSync(join(root, 'defects/DEF-0002.json'))).toBe(true)
    expect(existsSync(join(root, 'defects/DEF-0003.json'))).toBe(false)
    const rec2 = JSON.parse(readFileSync(join(root, 'defects/DEF-0002.json'), 'utf8')) as Record<string, unknown>
    expect(rec2.id).toBe('DEF-0002')
    expect(rec2.reproducibility).toBeDefined()
    expect((rec2.reproducibility as Record<string, unknown>).replayCommand).toBe('node apps/e2e/replay/DEF-0002.mjs')
    // replay 脚本改名 + 内容引用改写
    expect(existsSync(join(root, 'replay/DEF-0002.mjs'))).toBe(true)
    expect(existsSync(join(root, 'replay/DEF-0003.mjs'))).toBe(false)
    expect(readFileSync(join(root, 'replay/DEF-0002.mjs'), 'utf8')).toContain('DEF-0002')
    // spec 改名 + 文件头 + 标题引用改写
    expect(existsSync(join(root, 'tests/repro/def-0002.spec.ts'))).toBe(true)
    expect(existsSync(join(root, 'tests/repro/def-0003.spec.ts'))).toBe(false)
    const spec = readFileSync(join(root, 'tests/repro/def-0002.spec.ts'), 'utf8')
    expect(spec).toContain('// defect: DEF-0002')
    expect(spec).toContain('DEF-0002 x')
    // 缓存重建
    expect(existsSync(join(root, REGISTRY_FILE))).toBe(true)
  })

  it('编号已唯一连续 → 无事可做（零 op）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(record('DEF-0001')))
    put(root, 'defects/DEF-0002.json', JSON.stringify(record('DEF-0002')))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'replay/DEF-0002.mjs', 'process.exit(0)\n')
    const r = run(root, ['renumber'])
    expect(r.code).toBe(0)
    expect(endFields(r.protocol)[3]).toContain('无事可做')
    expect(ops(r.protocol)).toEqual([])
  })

  it('空树 → 无事可做', () => {
    const r = run(tempTree(), ['renumber'])
    expect(r.code).toBe(0)
    expect(ops(r.protocol)).toEqual([])
  })
})

describe('renumber：撞号收敛（record.id 重复/失配）', () => {
  it('两文件 record.id 撞号（DEF-0002.json 内 id=DEF-0001）→ 收敛为唯一连续', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(record('DEF-0001')))
    put(root, 'defects/DEF-0002.json', JSON.stringify({ ...record('DEF-0002'), id: 'DEF-0001' }))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'replay/DEF-0002.mjs', 'process.exit(0)\n')
    const r = run(root, ['renumber'])
    expect(r.code).toBe(0)
    applyOps(root, r.protocol)
    const rec1 = JSON.parse(readFileSync(join(root, 'defects/DEF-0001.json'), 'utf8')) as Record<string, unknown>
    const rec2 = JSON.parse(readFileSync(join(root, 'defects/DEF-0002.json'), 'utf8')) as Record<string, unknown>
    expect(rec1.id).toBe('DEF-0001')
    expect(rec2.id).toBe('DEF-0002')
  })

  it('文件名↔record.id 失配（DEF-0002.json 内 id=DEF-0005）→ 修正为文件名锚收敛', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(record('DEF-0001')))
    put(root, 'defects/DEF-0002.json', JSON.stringify({ ...record('DEF-0002'), id: 'DEF-0005' }))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'replay/DEF-0002.mjs', 'process.exit(0)\n')
    const r = run(root, ['renumber'])
    expect(r.code).toBe(0)
    applyOps(root, r.protocol)
    const rec2 = JSON.parse(readFileSync(join(root, 'defects/DEF-0002.json'), 'utf8')) as Record<string, unknown>
    expect(rec2.id).toBe('DEF-0002')
  })
})

describe('renumber：拒绝路径', () => {
  it('非法记录 → END error 10（不可机械重排）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', '{bad json')
    const r = run(root, ['renumber'])
    expect(r.code).toBe(10)
    expect(ops(r.protocol)).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// review2 P3/P4：真引擎 renumber → verify 跨闸（重排产物必须自身合规）
// ---------------------------------------------------------------------------
describe('renumber：小写用例路径引用改写（review2 P4）', () => {
  it('重排改写 graduation.specPath 与失败签名的 file 分量（不残留旧名）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(record('DEF-0001')))
    put(root, 'defects/DEF-0003.json', JSON.stringify(graduatedRecord('DEF-0003', '0003')))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'replay/DEF-0003.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0003.spec.ts', '// defect: DEF-0003\ntest.fail() // expected-fail\ntest("x", () => {})\n')
    const r = run(root, ['renumber'])
    expect(r.code).toBe(0)
    applyOps(root, r.protocol)
    const rec2 = JSON.parse(readFileSync(join(root, 'defects/DEF-0002.json'), 'utf8')) as Record<string, unknown>
    const g = rec2.graduation as Record<string, unknown>
    expect(g.specPath).toBe('tests/repro/def-0002.spec.ts')
    const sig = g.failureSignature as Record<string, unknown>
    expect(String(sig.assertionId).startsWith('tests/repro/def-0002.spec.ts#')).toBe(true)
    expect(String(sig.assertionId)).not.toContain('def-0003')
  })

  it('重排产物在引擎 verify 下全绿（真引擎 renumber → verify；编号/绑定/specPath 均无违规）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(record('DEF-0001')))
    put(root, 'defects/DEF-0003.json', JSON.stringify(graduatedRecord('DEF-0003', '0003')))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'replay/DEF-0003.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0003.spec.ts', '// defect: DEF-0003\ntest.fail() // expected-fail\ntest("x", () => {})\n')
    const r = run(root, ['renumber'])
    expect(r.code).toBe(0)
    applyOps(root, r.protocol)
    const v = run(root, ['verify'])
    expect(v.protocol.filter((l) => l.startsWith('VIOLATION'))).toEqual([])
    expect(v.code).toBe(0)
  })
})
