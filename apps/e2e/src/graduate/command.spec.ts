// 毕业命令决策面单测（#110）——CLI 接缝，mkdtemp 临时树，零基础设施。
// 只测外部行为：argv + stdin → 退出码 / 协议 op / 数据线 / 落账记录形态。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../cli.js'
import type { OpSink } from '../ops.js'
import { PLACEHOLDER_ASSERT, DRAFT_FAIL_MARKER, DRAFT_TRACK_PREFIX, DRAFT_TRACK_SUFFIX, countFailLines, transcribeMechanical } from './transcribe.js'

const temps: string[] = []
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-graduate-cmd-'))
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

// fast-check 机械记录（与 DEF-0001 同形：门禁基线签名携 http.status.expected=400）
function mechanicalRecord(id: string, status = 'reported'): string {
  return JSON.stringify({
    schemaVersion: 1, id, title: `点位名称纯空白被接受入库 ${id}`, summary: '摘要', status,
    engine: 'fast-check', layer: 'api', discoveredAt: '2026-11-28T00:00:00Z', discoveredBy: 'agent',
    charter: 'point-input-safety', suspectedArea: 'packages/contracts', severity: 'low',
    reproducibility: {
      kind: 'external-state', seed: '1590727704', path: '0:0',
      replayCommand: `node apps/e2e/replay/${id}.mjs`,
      counterexample: { property: 'point-name-nonblank', request: { method: 'POST', path: '/enforcement-points', body: { name: ' ', lat: 23.1291, lng: 113.2644 } } },
      gate: { attempts: 3, keySpaces: ['r1', 'r2', 'r3'], allFailed: true, baselineSignature: { errorClass: 'assertion', assertionId: 'post-enforcement-points.whitespace-name', semanticMarkers: [{ key: 'http.status.expected', value: '400' }, { key: 'http.status.actual', value: '201' }] } },
    },
    evidence: [], sanitized: true,
  })
}
function agentRecord(id: string, status = 'reported'): string {
  return JSON.stringify({
    schemaVersion: 1, id, title: `agent 会话发现 ${id}`, summary: '摘要', status,
    engine: 'agent-session', layer: 'api', discoveredAt: '2026-11-28T00:00:00Z', discoveredBy: 'agent',
    charter: 'point-input-safety', suspectedArea: 'packages/contracts', severity: 'low',
    reproducibility: { kind: 'external-state', replayCommand: `node apps/e2e/replay/${id}.mjs`, gate: { attempts: 3, keySpaces: ['r1', 'r2', 'r3'], allFailed: true } },
    evidence: [], sanitized: true,
  })
}
function seedMechanical(root: string, id = 'DEF-0001', status = 'reported'): void {
  put(root, `defects/${id}.json`, mechanicalRecord(id, status))
  put(root, `replay/${id}.mjs`, 'process.exit(0)\n')
}

const SIG = { errorClass: 'assertion', assertionId: 'tests/repro/def-0001.spec.ts#DEF-0001 点位名称纯空白被接受入库 DEF-0001#a1', semanticMarkers: [{ key: 'matcher', value: 'toBe' }, { key: 'expected', value: '400' }, { key: 'actual', value: '201' }] }

describe('graduate transcribe — 状态机与非法转移', () => {
  it('未知 ID → 10', () => {
    const root = tempTree()
    expect(run(root, ['graduate', 'transcribe', 'DEF-9999']).code).toBe(10)
  })
  it('重复毕业（graduated）→ 8', () => {
    const root = tempTree(); seedMechanical(root, 'DEF-0001', 'graduated')
    const r = run(root, ['graduate', 'transcribe', 'DEF-0001'])
    expect(r.code).toBe(8)
    expect(endOf(r.protocol)[3]).toMatch(/重复毕业/)
  })
  it('退役后毕业 → 8（终态）', () => {
    const root = tempTree(); seedMechanical(root, 'DEF-0001', 'retired')
    expect(run(root, ['graduate', 'transcribe', 'DEF-0001']).code).toBe(8)
  })
  it('复现脚本缺失 → 8（前置不符）', () => {
    const root = tempTree(); put(root, 'defects/DEF-0001.json', mechanicalRecord('DEF-0001'))
    expect(run(root, ['graduate', 'transcribe', 'DEF-0001']).code).toBe(8)
  })
  it('正式用例位被占用 → 8', () => {
    const root = tempTree(); seedMechanical(root)
    put(root, 'tests/repro/def-0001.spec.ts', '// defect: DEF-0001\n')
    expect(run(root, ['graduate', 'transcribe', 'DEF-0001']).code).toBe(8)
  })
  it('正式位被占但字节==重转写 final（先前毕业产物）→ 幂等重转写 ok（夹具 retrofit）', () => {
    const root = tempTree(); seedMechanical(root)
    const rec = JSON.parse(mechanicalRecord('DEF-0001'))
    put(root, 'tests/repro/def-0001.spec.ts', transcribeMechanical(rec, true))
    const r = run(root, ['graduate', 'transcribe', 'DEF-0001'])
    expect(r.code).toBe(0)
    expect(r.data.get('MODE')).toBe('mechanical')
  })
})

describe('graduate transcribe — 转写产物', () => {
  it('机械直通：MODE=mechanical + V 载荷 + expect=fail + 断言标识 + 两形态字节', () => {
    const root = tempTree(); seedMechanical(root)
    const r = run(root, ['graduate', 'transcribe', 'DEF-0001'])
    expect(r.code).toBe(0)
    expect(r.data.get('MODE')).toBe('mechanical')
    expect(r.data.get('EXPECT')).toBe('fail')
    expect(r.data.get('SPEC_REL')).toBe('tests/repro/def-0001.spec.ts')
    expect(r.data.get('ASSERTION_ID')).toContain('tests/repro/def-0001.spec.ts#')
    expect(r.data.get('EXPECT_STATUS')).toBe('400')
    expect(r.ops.some((l) => l.startsWith('V\t0001\tfail\t'))).toBe(true)
    const verify = Buffer.from(r.data.get('VERIFY_B64') ?? '', 'base64').toString('utf8')
    const final = Buffer.from(r.data.get('FINAL_B64') ?? '', 'base64').toString('utf8')
    expect(countFailLines(verify)).toBe(0)
    expect(countFailLines(final)).toBe(1)
  })
  it('--fixed（fixImmediate）：expect=pass，final 无 fail 行（生来绿）', () => {
    const root = tempTree(); seedMechanical(root)
    const r = run(root, ['graduate', 'transcribe', 'DEF-0001', '--fixed'])
    expect(r.data.get('EXPECT')).toBe('pass')
    expect(r.data.get('FIXED')).toBe('1')
    const final = Buffer.from(r.data.get('FINAL_B64') ?? '', 'base64').toString('utf8')
    expect(countFailLines(final)).toBe(0)
    expect(r.ops.some((l) => l.startsWith('V\t0001\tpass\t'))).toBe(true)
  })
  it('非机械无草稿 → MODE=draft，骨架字节，无 V 载荷（CI 不收集）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0002.json', agentRecord('DEF-0002'))
    put(root, 'replay/DEF-0002.mjs', 'process.exit(0)\n')
    const r = run(root, ['graduate', 'transcribe', 'DEF-0002'])
    expect(r.code).toBe(0)
    expect(r.data.get('MODE')).toBe('draft')
    expect(r.ops.some((l) => l.startsWith('V\t'))).toBe(false)
    const draft = Buffer.from(r.data.get('DRAFT_B64') ?? '', 'base64').toString('utf8')
    expect(draft).toContain(PLACEHOLDER_ASSERT)
    expect(draft).toContain('// defect: DEF-0002')
  })
  it('非机械有补完草稿 → MODE=promote（转正）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0002.json', agentRecord('DEF-0002'))
    put(root, 'replay/DEF-0002.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/_drafts/def-0002.draft.spec.ts', `// defect: DEF-0002\n${DRAFT_TRACK_PREFIX}devenv e2e graduate 生成（agent-session 无机械转写${DRAFT_TRACK_SUFFIX}\nimport { expect, test } from '@playwright/test'\ntest("x", async ({ request }, testInfo) => {\n  expect(1).toBe(2)\n  ${DRAFT_FAIL_MARKER}\n})\n`)
    const r = run(root, ['graduate', 'transcribe', 'DEF-0002'])
    expect(r.code).toBe(0)
    expect(r.data.get('MODE')).toBe('promote')
  })
  it('草稿仍含占位断言 → 8（不可转正）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0002.json', agentRecord('DEF-0002'))
    put(root, 'replay/DEF-0002.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/_drafts/def-0002.draft.spec.ts', `// defect: DEF-0002\n${PLACEHOLDER_ASSERT}\n${DRAFT_FAIL_MARKER}\n`)
    expect(run(root, ['graduate', 'transcribe', 'DEF-0002']).code).toBe(8)
  })
})

describe('graduate commit — 落账 op 与记录形态', () => {
  function commitPayload(root: string, over: Record<string, unknown> = {}): string {
    const tr = run(root, ['graduate', 'transcribe', 'DEF-0001'])
    return JSON.stringify({
      id: 'DEF-0001', mode: 'mechanical', fixed: false, by: 'agent', at: '2026-11-29T00:00:00Z',
      runId: 'grad-1', signature: SIG, recordSha: tr.data.get('RECORD_SHA'),
      specRel: tr.data.get('SPEC_REL'), draftRel: tr.data.get('DRAFT_REL'), finalB64: tr.data.get('FINAL_B64'),
      ...over,
    })
  }
  it('expected-fail：W 用例 + W 记录（graduated + 签名）+ W 缓存；记录可解析', () => {
    const root = tempTree(); seedMechanical(root)
    const r = run(root, ['graduate', 'commit'], commitPayload(root))
    expect(r.code).toBe(0)
    expect(r.ops.some((l) => l.startsWith('W\ttests/repro/def-0001.spec.ts\t'))).toBe(true)
    expect(r.ops.some((l) => l.startsWith('W\tdefects/DEF-0001.json\t'))).toBe(true)
    const recLine = r.ops.find((l) => l.startsWith('W\tdefects/DEF-0001.json\t')) ?? ''
    const rec = JSON.parse(Buffer.from(recLine.split('\t')[2] ?? '', 'base64').toString('utf8'))
    expect(rec.status).toBe('graduated')
    expect(rec.graduation.mode).toBe('expected-fail')
    expect(rec.graduation.failureSignature.errorClass).toBe('assertion')
    expect(rec.graduation.verifiedRun).toMatchObject({ expect: 'fail', outcome: 'fail', runId: 'grad-1' })
    expect(rec.fix).toBeUndefined()
  })
  it('fixImmediate：记录 fixed + fix，无签名，用例无 fail 行', () => {
    const root = tempTree(); seedMechanical(root)
    const tr = run(root, ['graduate', 'transcribe', 'DEF-0001', '--fixed'])
    const payload = JSON.stringify({ id: 'DEF-0001', mode: 'mechanical', fixed: true, by: 'agent', at: '2026-11-29T00:00:00Z', runId: 'grad-1', signature: null, recordSha: tr.data.get('RECORD_SHA'), specRel: tr.data.get('SPEC_REL'), draftRel: tr.data.get('DRAFT_REL'), finalB64: tr.data.get('FINAL_B64') })
    const r = run(root, ['graduate', 'commit'], payload)
    expect(r.code).toBe(0)
    const recLine = r.ops.find((l) => l.startsWith('W\tdefects/DEF-0001.json\t')) ?? ''
    const rec = JSON.parse(Buffer.from(recLine.split('\t')[2] ?? '', 'base64').toString('utf8'))
    expect(rec.status).toBe('fixed')
    expect(rec.graduation.mode).toBe('fixImmediate')
    expect(rec.graduation.failureSignature).toBeUndefined()
    expect(rec.fix).toMatchObject({ by: 'agent' })
  })
  it('expected-fail 缺签名 → 8（无证据零落盘）', () => {
    const root = tempTree(); seedMechanical(root)
    expect(run(root, ['graduate', 'commit'], commitPayload(root, { signature: null })).code).toBe(8)
  })
  it('记录绑定哈希不符 → 8（转写后记录被改，要求重跑）', () => {
    const root = tempTree(); seedMechanical(root)
    expect(run(root, ['graduate', 'commit'], commitPayload(root, { recordSha: 'deadbeef' })).code).toBe(8)
  })
  it('draft 模式：W 草稿骨架，状态保持 reported', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0002.json', agentRecord('DEF-0002'))
    put(root, 'replay/DEF-0002.mjs', 'process.exit(0)\n')
    const tr = run(root, ['graduate', 'transcribe', 'DEF-0002'])
    const payload = JSON.stringify({ id: 'DEF-0002', mode: 'draft', fixed: false, by: 'agent', at: '2026-11-29T00:00:00Z', recordSha: tr.data.get('RECORD_SHA'), specRel: 'tests/repro/def-0002.spec.ts', draftRel: tr.data.get('DRAFT_REL'), draftB64: tr.data.get('DRAFT_B64') })
    const r = run(root, ['graduate', 'commit'], payload)
    expect(r.code).toBe(0)
    expect(r.ops.some((l) => l.startsWith('W\ttests/repro/_drafts/def-0002.draft.spec.ts\t'))).toBe(true)
    expect(r.ops.some((l) => l.startsWith('W\tdefects/DEF-0002.json\t'))).toBe(false) // reported 不改记录
  })
})

describe('graduate judge — 真跑判定数据线', () => {
  it('非法载荷 → 2；合法载荷 → VERDICT 数据线 + END ok', () => {
    const root = tempTree()
    expect(run(root, ['graduate', 'judge'], 'not json').code).toBe(2)
    const results = { suites: [{ title: 'def-0001.verify.spec.ts', file: '.verify-run/def-0001.verify.spec.ts', specs: [{ title: 'T', file: '.verify-run/def-0001.verify.spec.ts', tests: [{ status: 'unexpected', expectedStatus: 'failed', results: [{ status: 'failed', retry: 0, errors: [{ message: 'expect(received).toBe(expected)\n\nExpected: 400\nReceived: 201' }], attachments: [{ name: 'execution-receipt', contentType: 'application/json', body: Buffer.from(JSON.stringify({ schemaVersion: 1, requestSent: true, method: 'POST', path: '/enforcement-points', status: 201 })).toString('base64') }] }] }] }] }], stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0 } }
    const payload = JSON.stringify({ results, expect: 'fail', specRel: 'tests/repro/def-0001.spec.ts', assertionId: 'tests/repro/def-0001.spec.ts#T#a1', request: { method: 'POST', path: '/enforcement-points' }, expectStatus: 400 })
    const r = run(root, ['graduate', 'judge'], payload)
    expect(r.code).toBe(0)
    const v = JSON.parse(r.data.get('VERDICT') ?? '{}')
    expect(v.ok).toBe(true)
    expect(v.verdict).toBe('reproduced')
  })
})