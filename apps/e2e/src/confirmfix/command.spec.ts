// 修复确认命令决策面单测（#112）——CLI 接缝，mkdtemp 临时树，零基础设施。
// 只测外部行为：argv + stdin → 退出码 / 协议 op / 数据线 / 落账记录与用例形态。
// 关键口径：摘注解是**精确行匹配**；落账字节必须与真跑字节一致；判定证据须 ok+executed。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../cli.js'
import type { OpSink } from '../ops.js'
import { countFailLines } from '../graduate/transcribe.js'

const temps: string[] = []
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-confirm-fix-'))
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
function capture(): { sink: OpSink; protocol: string[] } {
  const protocol: string[] = []
  return { sink: { protocol: (l) => protocol.push(l), human: () => {} }, protocol }
}
function run(root: string, args: string[], stdin = ''): { code: number; protocol: string[]; data: Map<string, string>; ops: string[] } {
  const c = capture()
  const code = runCli(['--root', root, ...args], c.sink, () => stdin)
  const data = new Map<string, string>()
  for (const l of c.protocol) {
    if (/^(W|D|V|END)\t/.test(l)) continue
    const idx = l.indexOf('\t')
    if (idx > 0) data.set(l.slice(0, idx), l.slice(idx + 1))
  }
  return { code, protocol: c.protocol, data, ops: c.protocol.filter((l) => /^[WDV]\t/.test(l)) }
}
function endOf(protocol: string[]): string[] {
  return (protocol[protocol.length - 1] ?? '').split('\t')
}
function b64decode(s: string): string {
  return Buffer.from(s, 'base64').toString('utf8')
}
function sha256(s: string): string {
  // 与引擎同口径（node:crypto）；测试独立计算，不复用实现
  return createHash('sha256').update(s, 'utf8').digest('hex')
}

const SPEC = 'tests/repro/def-0001.spec.ts'
const TITLE = 'DEF-0001 点位名称纯空白被接受入库'
const FAIL_LINE = '  test.fail() // expected-fail：DEF-0001 未修复；修复确认走 devenv e2e confirm-fix（摘除此行）'
const CASE = [
  '// defect: DEF-0001',
  '// track: repro — devenv e2e graduate 自 fast-check 反例机械转写（模板 v1）',
  '// replay: node apps/e2e/replay/DEF-0001.mjs',
  "import { expect, test } from '@playwright/test'",
  '',
  `test(${JSON.stringify(TITLE)}, async ({ request }, testInfo) => {`,
  FAIL_LINE,
  '  const resp = await request.post("/enforcement-points", { data: {"name":" ","lat":23.1291,"lng":113.2644} })',
  '  await testInfo.attach("execution-receipt", { body: JSON.stringify({ schemaVersion: 1, requestSent: true, method: "POST", path: "/enforcement-points", status: resp.status() }), contentType: \'application/json\' })',
  '  expect(resp.status(), "point-name-nonblank").toBe(400)',
  '})',
  '',
].join('\n')
const STRIPPED = CASE.split('\n').filter((l) => l !== FAIL_LINE).join('\n')

const SIG = {
  errorClass: 'assertion',
  assertionId: `${SPEC}#${TITLE}#a1`,
  semanticMarkers: [{ key: 'actual', value: '201' }, { key: 'expected', value: '400' }, { key: 'matcher', value: 'toBe' }],
}

function record(status = 'graduated'): string {
  const base: Record<string, unknown> = {
    schemaVersion: 1, id: 'DEF-0001', title: TITLE, summary: '摘要', status,
    engine: 'fast-check', layer: 'api', discoveredAt: '2026-11-28T00:00:00Z', discoveredBy: 'agent',
    charter: 'point-input-safety', suspectedArea: 'packages/contracts', severity: 'low',
    reproducibility: {
      kind: 'external-state', replayCommand: 'node apps/e2e/replay/DEF-0001.mjs',
      counterexample: { property: 'point-name-nonblank', request: { method: 'POST', path: '/enforcement-points', body: { name: ' ', lat: 23.1291, lng: 113.2644 } } },
      gate: { attempts: 3, keySpaces: ['r1', 'r2', 'r3'], allFailed: true },
    },
    evidence: [], sanitized: true,
  }
  if (status === 'graduated' || status === 'fixed') {
    base.graduation = {
      at: '2026-11-28T16:42:54Z', by: 'agent', specPath: SPEC, mode: 'expected-fail',
      verifiedRun: { expect: 'fail', outcome: 'fail', at: '2026-11-28T16:42:54Z' },
      failureSignature: SIG,
    }
  }
  if (status === 'fixed') base.fix = { at: '2026-11-29T00:00:00Z', by: 'agent' }
  if (status === 'retired') base.retirement = { at: '2026-11-29T00:00:00Z', by: 'agent', reason: '误报' }
  return JSON.stringify(base)
}

function seed(root: string, status = 'graduated', caseContent: string | null = CASE): void {
  put(root, 'defects/DEF-0001.json', record(status))
  put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
  if (caseContent !== null) put(root, SPEC, caseContent)
}

const VERDICT_PASS = { ok: true, verdict: 'passed', reason: '真通过且断言真实执行', signature: null, executed: true, errorClass: null }

function commitPayload(root: string, over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: 'DEF-0001', by: 'agent', at: '2026-11-29T01:00:00Z', runId: 'fix-test-1',
    recordSha: sha256(readFileSync(join(root, 'defects/DEF-0001.json'), 'utf8')),
    specRel: SPEC, finalB64: Buffer.from(STRIPPED, 'utf8').toString('base64'), verdict: VERDICT_PASS,
    ...over,
  })
}

describe('confirm-fix plan — 摘注解（精确行匹配）与状态机', () => {
  it('graduated + 注解恰一行 → verify 形态（该行整行删除）+ V 载荷 expect=pass', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['confirm-fix', 'plan', 'DEF-0001'])
    expect(r.code).toBe(0)
    expect(r.data.get('SPEC_REL')).toBe(SPEC)
    expect(r.data.get('FAIL_LINE')).toBe(FAIL_LINE)
    expect(r.data.get('REQUEST_METHOD')).toBe('POST')
    expect(r.data.get('REQUEST_PATH')).toBe('/enforcement-points')
    const verify = b64decode(r.data.get('VERIFY_B64') ?? '')
    expect(verify).toBe(STRIPPED)
    expect(countFailLines(verify)).toBe(0)
    const v = r.ops.find((l) => l.startsWith('V\t'))
    expect(v).toBeDefined()
    expect(v?.split('\t')[2]).toBe('pass')
  })
  it('未知 ID → 10', () => {
    const root = tempTree()
    expect(run(root, ['confirm-fix', 'plan', 'DEF-9999']).code).toBe(10)
  })
  it('reported（尚未毕业）→ 8', () => {
    const root = tempTree(); seed(root, 'reported', null)
    const r = run(root, ['confirm-fix', 'plan', 'DEF-0001'])
    expect(r.code).toBe(8)
    expect(endOf(r.protocol)[3]).toMatch(/尚未毕业/)
  })
  it('fixed（已确认）→ 8（不可重复）', () => {
    const root = tempTree(); seed(root, 'fixed', STRIPPED)
    expect(run(root, ['confirm-fix', 'plan', 'DEF-0001']).code).toBe(8)
  })
  it('retired（终态）→ 8', () => {
    const root = tempTree(); seed(root, 'retired', null)
    expect(run(root, ['confirm-fix', 'plan', 'DEF-0001']).code).toBe(8)
  })
  it('用例缺失 → 10（事实源完整性）', () => {
    const root = tempTree(); seed(root, 'graduated', null)
    expect(run(root, ['confirm-fix', 'plan', 'DEF-0001']).code).toBe(10)
  })
  it('注解已被摘除（0 行）→ 8', () => {
    const root = tempTree(); seed(root, 'graduated', STRIPPED)
    const r = run(root, ['confirm-fix', 'plan', 'DEF-0001'])
    expect(r.code).toBe(8)
    expect(endOf(r.protocol)[3]).toMatch(/注解纪律/)
  })
  it('注解多行（2 行）→ 8', () => {
    const root = tempTree(); seed(root, 'graduated', CASE.replace(FAIL_LINE, `${FAIL_LINE}\n${FAIL_LINE}`))
    expect(run(root, ['confirm-fix', 'plan', 'DEF-0001']).code).toBe(8)
  })
})

describe('confirm-fix commit — 落账（用例摘注解 + 记录 fixed + 缓存同一事务）', () => {
  it('判定证据 ok+executed → W 用例/W 记录/W 缓存；记录 fixed 且保留毕业签名历史', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['confirm-fix', 'commit'], commitPayload(root))
    expect(r.code).toBe(0)
    const writes = r.ops.filter((l) => l.startsWith('W\t')).map((l) => l.split('\t')[1])
    expect(writes).toEqual(expect.arrayContaining([SPEC, 'defects/DEF-0001.json', '.registry.json']))
    const specOp = r.ops.find((l) => l.startsWith(`W\t${SPEC}\t`))
    expect(b64decode(specOp?.split('\t')[2] ?? '')).toBe(STRIPPED)
    const recOp = r.ops.find((l) => l.startsWith('W\tdefects/DEF-0001.json\t'))
    const rec = JSON.parse(b64decode(recOp?.split('\t')[2] ?? '')) as Record<string, unknown>
    expect(rec.status).toBe('fixed')
    expect(rec.fix).toEqual({ at: '2026-11-29T01:00:00Z', by: 'agent' })
    expect((rec.graduation as Record<string, unknown>).failureSignature).toEqual(SIG)
  })
  it('真跑字节与摘除后字节不符（用例被改）→ 8 零落盘', () => {
    const root = tempTree(); seed(root)
    const tampered = Buffer.from(STRIPPED.replace('toBe(400)', 'toBe(201)'), 'utf8').toString('base64')
    const r = run(root, ['confirm-fix', 'commit'], commitPayload(root, { finalB64: tampered }))
    expect(r.code).toBe(8)
    expect(r.ops).toHaveLength(0)
  })
  it('记录绑定哈希不符（plan 后记录被改）→ 8 零落盘', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['confirm-fix', 'commit'], commitPayload(root, { recordSha: 'deadbeef' }))
    expect(r.code).toBe(8)
    expect(r.ops).toHaveLength(0)
  })
  it('判定证据 ok=false → 9 零落盘', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['confirm-fix', 'commit'], commitPayload(root, { verdict: { ...VERDICT_PASS, ok: false, verdict: 'still-failing' } }))
    expect(r.code).toBe(9)
    expect(r.ops).toHaveLength(0)
  })
  it('判定证据 executed=false（空转通过）→ 9 零落盘', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['confirm-fix', 'commit'], commitPayload(root, { verdict: { ...VERDICT_PASS, executed: false } }))
    expect(r.code).toBe(9)
    expect(r.ops).toHaveLength(0)
  })
  it('已 fixed（重复确认）→ 8', () => {
    const root = tempTree(); seed(root, 'fixed', STRIPPED)
    expect(run(root, ['confirm-fix', 'commit'], commitPayload(root)).code).toBe(8)
  })
  it('未知 ID → 10', () => {
    const root = tempTree(); seed(root)
    const payload = JSON.parse(commitPayload(root)) as Record<string, unknown>
    payload.id = 'DEF-9999'
    expect(run(root, ['confirm-fix', 'commit'], JSON.stringify(payload)).code).toBe(10)
  })
  it('载荷非法 JSON → 2', () => {
    const root = tempTree(); seed(root)
    expect(run(root, ['confirm-fix', 'commit'], '{bad').code).toBe(2)
  })
  it('未知动作 → 2', () => {
    const root = tempTree()
    expect(run(root, ['confirm-fix', 'nope']).code).toBe(2)
  })
})