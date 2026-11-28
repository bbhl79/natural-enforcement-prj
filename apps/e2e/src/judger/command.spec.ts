// CI 判定命令决策面单测（#112）——CLI 接缝，mkdtemp 临时树，零基础设施。
// 只测外部行为：argv + stdin → 退出码 / VERDICT 数据线（判定结果）。
// 判红是**数据**（green=false）不是引擎错误：END 仍 ok 0，宿主据此翻译 exit 4。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../cli.js'
import type { OpSink } from '../ops.js'

/** 构造单用例复现轨道结果 JSON（与 matrix.spec 的夹具同形；避免跨 spec 文件导入） */
function reproReport(opts: { title?: string; errors?: string[]; testStatus?: string; expectedStatus?: string; resultStatus?: string } = {}): unknown {
  const title = opts.title ?? 'DEF-0001 点位名称纯空白被接受入库'
  const errors = opts.errors ?? ['expect(received).toBe(expected)\n\nExpected: 400\nReceived: 201']
  return {
    suites: [
      {
        title: 'def-0001.spec.ts',
        file: 'tests/repro/def-0001.spec.ts',
        specs: [
          {
            title,
            file: 'tests/repro/def-0001.spec.ts',
            tests: [
              {
                status: opts.testStatus ?? 'expected',
                expectedStatus: opts.expectedStatus ?? 'failed',
                results: [{ status: opts.resultStatus ?? 'failed', retry: 0, errors: errors.map((message) => ({ message })), attachments: [] }],
              },
            ],
          },
        ],
      },
    ],
    stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0 },
  }
}

const temps: string[] = []
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-ci-cmd-'))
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
function run(root: string, args: string[], stdin = ''): { code: number; protocol: string[]; verdict: Record<string, unknown> | null } {
  const c = capture()
  const code = runCli(['--root', root, ...args], c.sink, () => stdin)
  const line = c.protocol.find((l) => l.startsWith('VERDICT\t'))
  const verdict = line === undefined ? null : (JSON.parse(line.slice('VERDICT\t'.length)) as Record<string, unknown>)
  return { code, protocol: c.protocol, verdict }
}

const FILE = 'tests/repro/def-0001.spec.ts'
const TITLE = 'DEF-0001 点位名称纯空白被接受入库'
const SIG = {
  errorClass: 'assertion',
  assertionId: `${FILE}#${TITLE}#a1`,
  semanticMarkers: [{ key: 'actual', value: '201' }, { key: 'expected', value: '400' }, { key: 'matcher', value: 'toBe' }],
}

/** graduated 记录（含入库失败签名——CI 比对的那份经人确认的毕业证据） */
function graduatedRecord(id = 'DEF-0001', signature: unknown = SIG): string {
  return JSON.stringify({
    schemaVersion: 1, id, title: TITLE, summary: '摘要', status: 'graduated',
    engine: 'fast-check', layer: 'api', discoveredAt: '2026-11-28T00:00:00Z', discoveredBy: 'agent',
    charter: 'point-input-safety', suspectedArea: 'packages/contracts', severity: 'low',
    reproducibility: {
      kind: 'external-state', replayCommand: `node apps/e2e/replay/${id}.mjs`,
      counterexample: { request: { method: 'POST', path: '/enforcement-points', body: { name: ' ' } } },
      gate: { attempts: 3, keySpaces: ['r1', 'r2', 'r3'], allFailed: true },
    },
    graduation: {
      at: '2026-11-28T16:42:54Z', by: 'agent', specPath: FILE, mode: 'expected-fail',
      verifiedRun: { expect: 'fail', outcome: 'fail', at: '2026-11-28T16:42:54Z' },
      failureSignature: signature,
    },
    evidence: [], sanitized: true,
  })
}

function seed(root: string, signature: unknown = SIG): void {
  put(root, 'defects/DEF-0001.json', graduatedRecord('DEF-0001', signature))
  put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
}

const matchedResults = reproReport([{ title: TITLE }])

describe('ci judge — 判定结果走 VERDICT 数据线', () => {
  it('预期失败且签名匹配 → END ok 0 + green=true（判绿不是静默：逐条可见）', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['ci', 'judge'], JSON.stringify({ results: matchedResults, runId: 'ci-test-1' }))
    expect(r.code).toBe(0)
    expect(r.verdict?.green).toBe(true)
    expect((r.verdict?.cases as unknown[])?.length).toBe(1)
    expect(r.protocol[r.protocol.length - 1]).toMatch(/^END\tok\t0\t/)
  })
  it('签名不符 → END ok 0 但 green=false（判红是数据，宿主翻译 exit 4）', () => {
    const root = tempTree(); seed(root)
    const weakened = reproReport([{ title: TITLE, errors: ['expect(received).toBe(expected)\n\nExpected: 500\nReceived: 201'] }])
    const r = run(root, ['ci', 'judge'], JSON.stringify({ results: weakened }))
    expect(r.code).toBe(0)
    expect(r.verdict?.green).toBe(false)
  })
  it('基础设施错误 → green=false 且 branch=infrastructure', () => {
    const root = tempTree(); seed(root)
    const infra = reproReport([{ title: TITLE, errors: ['apiRequestContext.post: fetch failed'] }])
    const r = run(root, ['ci', 'judge'], JSON.stringify({ results: infra }))
    expect(r.verdict?.green).toBe(false)
    const cases = r.verdict?.cases as { branch: string }[]
    expect(cases[0]?.branch).toBe('infrastructure')
  })
  it('结果 JSON 非法 → green=false + errors（不编造判定）', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['ci', 'judge'], JSON.stringify({ results: { nope: true } }))
    expect(r.code).toBe(0)
    expect(r.verdict?.green).toBe(false)
    expect((r.verdict?.errors as string[]).length).toBeGreaterThan(0)
  })
})

describe('ci judge — 输入契约与事实源完整性', () => {
  it('载荷非 JSON → 2', () => {
    const root = tempTree()
    expect(run(root, ['ci', 'judge'], '{bad').code).toBe(2)
  })
  it('载荷缺 results 字段仍可判定（results=undefined → 非法结果，红）', () => {
    const root = tempTree(); seed(root)
    const r = run(root, ['ci', 'judge'], JSON.stringify({ runId: 'x' }))
    expect(r.code).toBe(0)
    expect(r.verdict?.green).toBe(false)
  })
  it('事实源含非法记录 → 10（不派生半成品判定）', () => {
    const root = tempTree(); seed(root)
    put(root, 'defects/DEF-0002.json', '{"schemaVersion":1}')
    expect(run(root, ['ci', 'judge'], JSON.stringify({ results: matchedResults })).code).toBe(10)
  })
  it('未知 ci 动作 → 2', () => {
    const root = tempTree()
    expect(run(root, ['ci', 'nope']).code).toBe(2)
  })
})