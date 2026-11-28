// 毕业第二段 confirm 决策面单测（#111）——CLI 接缝，mkdtemp 临时树，零基础设施。
// 只测外部行为：argv + stdin 载荷 → 退出码 / 落账 op / 确认记录形态 / 拒绝定位。
// 接缝 = runCli(['graduate','confirm'])（宿主编排见 devenv/lib/e2e-graduate.sh）。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../cli.js'
import type { OpSink } from '../ops.js'
import { encodeConfirmationToken } from './token.js'
import { transcribeMechanical } from './transcribe.js'
import type { ConfirmationToken, DefectRecord } from '../defect/schema.js'

const temps: string[] = []
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-confirm-'))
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
function run(root: string, args: string[], stdin = ''): { code: number; protocol: string[]; ops: string[] } {
  const c = capture()
  const code = runCli(['--root', root, ...args], c.sink, () => stdin)
  return { code, protocol: c.protocol, ops: c.protocol.filter((l) => /^[WDV]\t/.test(l)) }
}
function endOf(protocol: string[]): string[] {
  return (protocol[protocol.length - 1] ?? '').split('\t')
}
function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

const TITLE = '点位名称纯空白被接受入库'
function record(id: string, status = 'reported'): DefectRecord {
  return {
    schemaVersion: 1, id, title: `${TITLE} ${id}`, summary: '摘要', status,
    engine: 'fast-check', layer: 'api', discoveredAt: '2026-11-28T00:00:00Z', discoveredBy: 'agent',
    charter: 'point-input-safety', suspectedArea: 'packages/contracts', severity: 'low',
    reproducibility: {
      kind: 'external-state', seed: '1590727704', path: '0:0',
      replayCommand: `node apps/e2e/replay/${id}.mjs`,
      counterexample: { property: 'point-name-nonblank', request: { method: 'POST', path: '/enforcement-points', body: { name: ' ', lat: 23.1291, lng: 113.2644 } } },
      gate: { attempts: 3, keySpaces: ['r1', 'r2', 'r3'], allFailed: true, baselineSignature: { errorClass: 'assertion', assertionId: 'post-enforcement-points.whitespace-name', semanticMarkers: [{ key: 'http.status.expected', value: '400' }, { key: 'http.status.actual', value: '201' }] } },
    },
    evidence: [], sanitized: true,
  } as unknown as DefectRecord
}
function seed(root: string, id = 'DEF-0001', status = 'reported'): string {
  const text = JSON.stringify(record(id, status), null, 2) + '\n'
  put(root, `defects/${id}.json`, text)
  put(root, `replay/${id}.mjs`, 'process.exit(0)\n')
  return sha256(text)
}

const TOKEN: ConfirmationToken = {
  verifyRunId: 'grad-wt-1795884174-22860',
  evidenceHash: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
  sourceTreeHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  appImageDigest: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
  executorImageDigest: 'sha256:3333333333333333333333333333333333333333333333333333333333333333',
  migrationVersion: 'sha256:4444444444444444444444444444444444444444444444444444444444444444',
}

// 真实形态的 verify-results.json（expect=fail：预期断言失败 400≠201 + 执行回执）
function evidenceResults(id: string, title: string, opts: { pass?: boolean } = {}): unknown {
  const specTitle = `${id} ${title}`
  const receipt = Buffer.from(JSON.stringify({ schemaVersion: 1, requestSent: true, method: 'POST', path: '/enforcement-points', status: opts.pass ? 400 : 201 })).toString('base64')
  const failed = !opts.pass
  return {
    suites: [{
      title: `def-${id.slice(4)}.verify.spec.ts`, file: `.verify-run/def-${id.slice(4)}.verify.spec.ts`,
      specs: [{
        title: specTitle, file: `.verify-run/def-${id.slice(4)}.verify.spec.ts`,
        tests: [{
          status: failed ? 'unexpected' : 'expected', expectedStatus: failed ? 'failed' : 'passed',
          results: [{
            status: failed ? 'failed' : 'passed', retry: 0,
            errors: failed ? [{ message: 'expect(received).toBe(expected)\n\nExpected: 400\nReceived: 201' }] : [],
            attachments: [{ name: 'execution-receipt', contentType: 'application/json', body: receipt }],
          }],
        }],
      }],
    }],
    stats: { expected: failed ? 0 : 1, unexpected: failed ? 1 : 0, flaky: 0, skipped: 0 },
  }
}

function payload(root: string, over: Record<string, unknown> = {}, liveOver: Record<string, unknown> = {}, propOver: Record<string, unknown> = {}): string {
  const id = (over.id as string) ?? 'DEF-0001'
  const recordSha = sha256(readFileSync(join(root, `defects/${id}.json`), 'utf8'))
  const fixed = (propOver.fixed as boolean) ?? false
  const token = (over.token as ConfirmationToken) ?? TOKEN
  return JSON.stringify({
    id, confirm: encodeConfirmationToken(token), by: 'human-commander', at: '2026-11-29T01:00:00Z',
    proposal: {
      recordSha, runId: token.verifyRunId, token: encodeConfirmationToken(token),
      mode: 'mechanical', fixed, specRel: `tests/repro/def-${id.slice(4)}.spec.ts`,
      draftRel: `tests/repro/_drafts/def-${id.slice(4)}.draft.spec.ts`, verifyAt: '2026-11-29T00:30:00Z',
      ...propOver,
    },
    live: {
      sourceTreeHash: token.sourceTreeHash, evidenceHash: token.evidenceHash,
      evidenceResults: evidenceResults(id, `${TITLE} ${id}`, { pass: fixed }),
      registry: { status: 'ok', evidenceHash: token.evidenceHash, runtime: { appImageDigest: token.appImageDigest, executorImageDigest: token.executorImageDigest, migrationChecksum: token.migrationVersion, sourceTreeHash: token.sourceTreeHash } },
      newerVerifyRuns: [],
      ...liveOver,
    },
    ...over,
  })
}
function landedRecord(ops: string[], id = 'DEF-0001') {
  const line = ops.find((l) => l.startsWith(`W\tdefects/${id}.json\t`)) ?? ''
  return JSON.parse(Buffer.from(line.split('\t')[2] ?? '', 'base64').toString('utf8'))
}

describe('graduate confirm — 两段式落账（确认记录 + 六元组）', () => {
  it('令牌与现场一致 → exit 0；W 用例 + W 记录（graduated + confirmation + 六元组）+ W 缓存', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['graduate', 'confirm'], payload(root))
    expect(r.code).toBe(0)
    expect(r.ops.some((l) => l.startsWith('W\ttests/repro/def-0001.spec.ts\t'))).toBe(true)
    expect(r.ops.some((l) => l.startsWith('W\t.registry.json\t'))).toBe(true)
    const rec = landedRecord(r.ops)
    expect(rec.status).toBe('graduated')
    expect(rec.graduation.mode).toBe('expected-fail')
    expect(rec.graduation.failureSignature.errorClass).toBe('assertion')
    expect(rec.graduation.verifiedRun.runId).toBe(TOKEN.verifyRunId)
    const c = rec.graduation.confirmation
    expect(c.by).toBe('human-commander')
    expect(c.at).toBe('2026-11-29T01:00:00Z')
    expect(c.evidenceSnapshot).toContain(TOKEN.verifyRunId)
    expect(c.token).toEqual(TOKEN)
  })
  it('fixImmediate（fixed）：记录 fixed + fix + confirmation，无失败签名，用例无 fail 行', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['graduate', 'confirm'], payload(root, {}, {}, { fixed: true }))
    expect(r.code).toBe(0)
    const rec = landedRecord(r.ops)
    expect(rec.status).toBe('fixed')
    expect(rec.graduation.mode).toBe('fixImmediate')
    expect(rec.graduation.failureSignature).toBeUndefined()
    expect(rec.graduation.confirmation.token).toEqual(TOKEN)
    expect(rec.fix.by).toBe('human-commander')
    const specLine = r.ops.find((l) => l.startsWith('W\ttests/repro/def-0001.spec.ts\t')) ?? ''
    const spec = Buffer.from(specLine.split('\t')[2] ?? '', 'base64').toString('utf8')
    expect(spec).not.toContain('test.fail()')
  })
})

describe('graduate confirm — 令牌重验拒绝（任一不符 → 8 零落盘）', () => {
  it('令牌前缀非法 → 8', () => {
    const root = tempTree(); seed(root)
    const p = JSON.parse(payload(root)); p.confirm = 'bogus.token'
    expect(run(root, ['graduate', 'confirm'], JSON.stringify(p)).code).toBe(8)
  })
  it('源码树哈希不符（改一行代码）→ 8，零落盘', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['graduate', 'confirm'], payload(root, {}, { sourceTreeHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }))
    expect(r.code).toBe(8)
    expect(r.ops.length).toBe(0)
    expect(endOf(r.protocol)[3]).toMatch(/源码树哈希/)
  })
  it('证据哈希不符 → 8', () => {
    const root = tempTree(); seed(root)
    expect(run(root, ['graduate', 'confirm'], payload(root, {}, { evidenceHash: 'sha256:dead' })).code).toBe(8)
  })
  it('存在更新 verify-run → 8', () => {
    const root = tempTree(); seed(root)
    expect(run(root, ['graduate', 'confirm'], payload(root, {}, { newerVerifyRuns: ['grad-wt-1795889999-9'] })).code).toBe(8)
  })
  it('登记册镜像 digest 不符 → 8', () => {
    const root = tempTree(); seed(root)
    const reg = { status: 'ok', evidenceHash: TOKEN.evidenceHash, runtime: { appImageDigest: 'sha256:dead', executorImageDigest: TOKEN.executorImageDigest, migrationChecksum: TOKEN.migrationVersion, sourceTreeHash: TOKEN.sourceTreeHash } }
    expect(run(root, ['graduate', 'confirm'], payload(root, {}, { registry: reg })).code).toBe(8)
  })
  it('登记册缺失 → 8', () => {
    const root = tempTree(); seed(root)
    expect(run(root, ['graduate', 'confirm'], payload(root, {}, { registry: null })).code).toBe(8)
  })
  it('记录绑定哈希不符（转写后记录被改）→ 8', () => {
    const root = tempTree(); seed(root)
    const p = JSON.parse(payload(root)); p.proposal.recordSha = 'deadbeef'
    expect(run(root, ['graduate', 'confirm'], JSON.stringify(p)).code).toBe(8)
  })
  it('呈现令牌与第一段签发令牌不符 → 8', () => {
    const root = tempTree(); seed(root)
    const p = JSON.parse(payload(root)); p.proposal.token = encodeConfirmationToken({ ...TOKEN, verifyRunId: 'grad-other' })
    expect(run(root, ['graduate', 'confirm'], JSON.stringify(p)).code).toBe(8)
  })
  it('重复毕业（已 graduated）→ 8', () => {
    const root = tempTree(); seed(root, 'DEF-0001', 'graduated')
    expect(run(root, ['graduate', 'confirm'], payload(root)).code).toBe(8)
  })
  it('draft 模式不可 confirm（无 verify-run/令牌）→ 8', () => {
    const root = tempTree(); seed(root)
    expect(run(root, ['graduate', 'confirm'], payload(root, {}, {}, { mode: 'draft' })).code).toBe(8)
  })
})

describe('graduate confirm — 幂等重转写（正式位被占）', () => {
  it('占用字节 == 重转写 final（同一缺陷先前毕业产物）→ 幂等落账 exit 0', () => {
    const root = tempTree(); const rsha = seed(root)
    const rec = JSON.parse(readFileSync(join(root, 'defects/DEF-0001.json'), 'utf8')) as DefectRecord
    put(root, 'tests/repro/def-0001.spec.ts', transcribeMechanical(rec, true))
    const r = run(root, ['graduate', 'confirm'], payload(root))
    expect(r.code).toBe(0)
    expect(landedRecord(r.ops).status).toBe('graduated')
    expect(rsha).toBeTruthy()
  })
  it('占用字节 != 重转写 final（外来用例）→ 8', () => {
    const root = tempTree(); seed(root)
    put(root, 'tests/repro/def-0001.spec.ts', '// defect: DEF-0001\n外来用例\n')
    const r = run(root, ['graduate', 'confirm'], payload(root))
    expect(r.code).toBe(8)
    expect(r.ops.length).toBe(0)
  })
})
