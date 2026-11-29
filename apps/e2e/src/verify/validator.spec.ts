// 防降级校验器（#116；Spec-e2e §8）：mkdtemp 临时树、零基础设施。
// 只测外部行为：给定事实源树 → 违规集合（rule/detail），不测内部实现。
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadTree } from '../tree.js'
import { verifyTree } from './validator.js'

const temps: string[] = []
function tempTree(): string {
  const root = mkdtempSync(join(tmpdir(), 'e2e-verify-'))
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

/** 最小合法 reported 记录（agent-session 非机械，pure 门禁 1 轮） */
function reportedRecord(id: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id,
    title: `缺陷 ${id}`,
    summary: '摘要',
    status: 'reported',
    engine: 'agent-session',
    layer: 'api',
    discoveredAt: '2026-11-29T00:00:00Z',
    discoveredBy: 'agent',
    charter: '创建点位输入空间全量安全',
    suspectedArea: 'packages/contracts',
    severity: 'low',
    reproducibility: {
      kind: 'pure',
      replayCommand: `node apps/e2e/replay/${id}.mjs`,
      gate: { attempts: 1, keySpaces: ['rep-1'], allFailed: true },
    },
    evidence: [],
    sanitized: true,
  }
}

const SIGNATURE = {
  errorClass: 'assertion',
  assertionId: 'tests/repro/def-0001.spec.ts#DEF-0001 缺陷 DEF-0001#a1',
  semanticMarkers: [
    { key: 'actual', value: '201' },
    { key: 'expected', value: '400' },
    { key: 'matcher', value: 'toBe' },
  ],
}

const CONFIRMATION = {
  at: '2026-11-29T00:00:00Z',
  by: 'human',
  evidenceSnapshot: '.artifacts/e2e/grad-test/verify-results.json',
  token: {
    verifyRunId: 'grad-test',
    evidenceHash: 'sha256:aa',
    sourceTreeHash: 'bb',
    appImageDigest: 'sha256:cc',
    executorImageDigest: 'sha256:dd',
    migrationVersion: 'sha256:ee',
  },
}

/** 合法 graduated 记录（expected-fail，带签名 + 确认记录——两段式唯一毕业路径） */
function graduatedRecord(id: string): Record<string, unknown> {
  return {
    ...reportedRecord(id),
    status: 'graduated',
    graduation: {
      at: '2026-11-29T00:00:00Z',
      by: 'human',
      specPath: `tests/repro/def-${id.slice(4)}.spec.ts`,
      mode: 'expected-fail',
      verifiedRun: { expect: 'fail', outcome: 'fail', at: '2026-11-29T00:00:00Z', runId: 'grad-test' },
      failureSignature: SIGNATURE,
      confirmation: CONFIRMATION,
    },
  }
}

function graduatedSpec(id: string): string {
  return [
    `// defect: ${id}`,
    `// track: repro — devenv e2e graduate 自 agent-session 反例机械转写（模板 v1）`,
    `// replay: node apps/e2e/replay/${id}.mjs`,
    `import { expect, test } from '@playwright/test'`,
    ``,
    `test("${id} 缺陷 ${id}", async ({ request }, testInfo) => {`,
    `  test.fail() // expected-fail：${id} 未修复；修复确认走 devenv e2e confirm-fix（摘除此行）`,
    `  const resp = await request.post("/enforcement-points", { data: {"name":" "} })`,
    `  expect(resp.status(), "契约内输入不应引发服务器错误").toBe(400)`,
    `})`,
    ``,
  ].join('\n')
}

function seedGraduated(root: string, id: string): void {
  put(root, `defects/${id}.json`, JSON.stringify(graduatedRecord(id)))
  put(root, `replay/${id}.mjs`, 'process.exit(0)\n')
  put(root, `tests/repro/def-${id.slice(4)}.spec.ts`, graduatedSpec(id))
}

describe('防降级校验器：干净树', () => {
  it('graduated 记录 + 唯一用例 + 签名 + 确认记录 → 零违规', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    const vs = verifyTree(loadTree(root))
    expect(vs).toEqual([])
  })

  it('reported 记录（无正式用例，草稿允许）+ replay 脚本 → 零违规', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(reportedRecord('DEF-0001')))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/_drafts/def-0001.draft.spec.ts', `// defect: DEF-0001\n// test.fail()\n`)
    expect(verifyTree(loadTree(root))).toEqual([])
  })

  it('retired 记录（无残留用例/草稿，graduation 保留为历史）→ 零违规', () => {
    const root = tempTree()
    const r = {
      ...graduatedRecord('DEF-0001'),
      status: 'retired',
      retirement: { at: '2026-11-29T01:00:00Z', by: 'human', reason: '误报' },
    }
    put(root, 'defects/DEF-0001.json', JSON.stringify(r))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    expect(verifyTree(loadTree(root))).toEqual([])
  })

  it('空树 → 零违规', () => {
    expect(verifyTree(loadTree(tempTree()))).toEqual([])
  })
})

describe('防降级校验器：索引一致性（index）', () => {
  it('graduated 缺用例 → index 违规（降级或丢失）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(graduatedRecord('DEF-0001')))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index' && x.detail.includes('缺 tests/repro'))).toBe(true)
  })

  it('用例无记录背书（私搭）→ index 违规（反向匹配）', () => {
    const root = tempTree()
    put(root, 'tests/repro/def-0009.spec.ts', `// defect: DEF-0009\ntest("x", () => {})\n`)
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index' && x.detail.includes('无 DEF-0009 缺陷记录'))).toBe(true)
  })

  it('文件头 defect 链接失配 → index 违规（双向匹配）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001').replace('// defect: DEF-0001', '// defect: DEF-0002'))
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index' && x.detail.includes('文件头 defect 链接'))).toBe(true)
  })

  it('reported 出现正式用例 → index 违规（毕业是唯一合法写入路径）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(reportedRecord('DEF-0001')))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0001.spec.ts', `// defect: DEF-0001\ntest("x", () => {})\n`)
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index' && x.detail.includes('reported 状态出现正式用例'))).toBe(true)
  })

  it('retired 残留正式用例 → index 违规（退役必须同事务删用例）', () => {
    const root = tempTree()
    const r = {
      ...graduatedRecord('DEF-0001'),
      status: 'retired',
      retirement: { at: '2026-11-29T01:00:00Z', by: 'human', reason: '误报' },
    }
    put(root, 'defects/DEF-0001.json', JSON.stringify(r))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001'))
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index' && x.detail.includes('retired 残留正式用例'))).toBe(true)
  })

  it('graduated 残留草稿 → index 违规', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/_drafts/def-0001.draft.spec.ts', `// defect: DEF-0001\n// test.fail()\n`)
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index' && x.detail.includes('已毕业仍残留草稿'))).toBe(true)
  })
})

describe('防降级校验器：注解纪律（annotation）', () => {
  it('用例含 test.skip → annotation 违规（降级后门）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001').replace('test.fail()', 'test.skip()'))
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'annotation' && x.detail.includes('禁用'))).toBe(true)
  })

  it('用例含 test.fixme → annotation 违规', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001').replace('test.fail()', 'test.fixme()'))
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'annotation' && x.detail.includes('禁用'))).toBe(true)
  })

  it('用例含 test.only → annotation 违规（forbidOnly）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001').replace('test("DEF-0001', 'test.only("DEF-0001'))
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'annotation' && x.detail.includes('禁用'))).toBe(true)
  })

  it('graduated 缺 test.fail 行 → annotation 违规（当且仅当 graduated）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001').split('\n').filter((l) => !l.includes('test.fail()')).join('\n'))
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'annotation' && x.detail.includes('必须（且仅）1 个'))).toBe(true)
  })

  it('graduated 多行 test.fail → annotation 违规', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    const spec = graduatedSpec('DEF-0001')
    put(root, 'tests/repro/def-0001.spec.ts', spec.replace('  test.fail()', '  test.fail()\n  test.fail()'))
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'annotation' && x.detail.includes('实际 2'))).toBe(true)
  })

  it('草稿启用 test.fail → annotation 违规（转正时由 graduate 启用）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(reportedRecord('DEF-0001')))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/_drafts/def-0001.draft.spec.ts', `// defect: DEF-0001\n  test.fail() // 启用\n`)
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'annotation' && x.detail.includes('草稿不得启用'))).toBe(true)
  })

  it('graduation.specPath ≠ 唯一用例路径 → index:spec-path 违规（review2 P4：重排后残留旧名）', () => {
    const root = tempTree()
    // 重排后的症状：用例文件已改名为 def-0002.spec.ts，记录里的 specPath 还指着
    // 旧名 def-0003.spec.ts（重排只改大写 id 时就会这样）——判定器按 specPath 归属
    // → 签名永不匹配 + missingCases 永久假红，而 verify 却绿着。
    const r = graduatedRecord('DEF-0002') as Record<string, unknown>
    const g = { ...(r.graduation as Record<string, unknown>) }
    g.specPath = 'tests/repro/def-0003.spec.ts'
    r.graduation = g
    put(root, 'defects/DEF-0002.json', JSON.stringify(r))
    put(root, 'replay/DEF-0002.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0002.spec.ts', graduatedSpec('DEF-0002'))
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index:spec-path' && x.detail.includes('def-0003.spec.ts'))).toBe(true)
  })

  it('expected-fail graduated 缺失败签名 → annotation 违规（签名背书）', () => {
    const root = tempTree()
    const r = graduatedRecord('DEF-0001') as Record<string, unknown>
    const g = { ...(r.graduation as Record<string, unknown>) }
    delete g.failureSignature
    r.graduation = g
    put(root, 'defects/DEF-0001.json', JSON.stringify(r))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001'))
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'annotation' && x.detail.includes('failureSignature'))).toBe(true)
  })

  it('graduated 缺确认记录 → annotation 违规（两段式唯一毕业路径）', () => {
    const root = tempTree()
    const r = graduatedRecord('DEF-0001') as Record<string, unknown>
    const g = { ...(r.graduation as Record<string, unknown>) }
    delete g.confirmation
    r.graduation = g
    put(root, 'defects/DEF-0001.json', JSON.stringify(r))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001'))
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'annotation' && x.detail.includes('confirmation'))).toBe(true)
  })

  it('fixImmediate fixed 无签名但有确认记录 → 零违规（生来绿无需签名）', () => {
    const root = tempTree()
    const r = graduatedRecord('DEF-0001') as Record<string, unknown>
    const g: Record<string, unknown> = { ...(r.graduation as Record<string, unknown>), mode: 'fixImmediate' }
    delete g.failureSignature
    g.verifiedRun = { expect: 'pass', outcome: 'pass', at: '2026-11-29T00:00:00Z', runId: 'grad-test' }
    r.graduation = g
    r.status = 'fixed'
    r.fix = { at: '2026-11-29T00:00:00Z', by: 'human' }
    put(root, 'defects/DEF-0001.json', JSON.stringify(r))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001').split('\n').filter((l) => !l.includes('test.fail()')).join('\n'))
    expect(verifyTree(loadTree(root))).toEqual([])
  })
})

describe('防降级校验器：编号纪律（numbering）', () => {
  it('断号（DEF-0002 缺号）→ numbering:hole 违规', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(reportedRecord('DEF-0001')))
    put(root, 'defects/DEF-0003.json', JSON.stringify(reportedRecord('DEF-0003')))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'replay/DEF-0003.mjs', 'process.exit(0)\n')
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'numbering:hole' && x.detail.includes('DEF-0002'))).toBe(true)
  })

  it('撞号（不同文件名、相同 record.id）→ numbering:duplicate + index:id-mismatch（review2 P2：旧断言把盲区固化成「必须为空」）', () => {
    const root = tempTree()
    // 文件名集合查重看不见「不同文件名、同一 record.id」——按 record.id 查重才看得见；
    // 且该文件名的 record.id 与文件名失配 → 事实源损坏（编号的锚是文件名）。
    put(root, 'defects/DEF-0001.json', JSON.stringify(reportedRecord('DEF-0001')))
    put(root, 'defects/DEF-0002.json', JSON.stringify({ ...reportedRecord('DEF-0002'), id: 'DEF-0001' }))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'numbering:duplicate' && x.detail.includes('DEF-0001'))).toBe(true)
    expect(vs.some((x) => x.rule === 'index:id-mismatch' && x.detail.includes('defects/DEF-0002.json'))).toBe(true)
  })

  it('文件名编号 ≠ record.id（无撞号）→ index:id-mismatch 违规（编号以文件名为锚）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(reportedRecord('DEF-0001')))
    put(root, 'defects/DEF-0002.json', JSON.stringify({ ...reportedRecord('DEF-0002'), id: 'DEF-0009' }))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index:id-mismatch' && x.detail.includes('DEF-0009'))).toBe(true)
  })
})

describe('防降级校验器：门禁/复现面/状态（gate/replay/status）', () => {
  it('门禁轮次不足（external-state attempts=2 < 3）→ gate 违规', () => {
    const root = tempTree()
    const r = reportedRecord('DEF-0001') as Record<string, unknown>
    const repro: Record<string, unknown> = { ...(r.reproducibility as Record<string, unknown>), kind: 'external-state' }
    repro.gate = { attempts: 2, keySpaces: ['a', 'b'], allFailed: true }
    r.reproducibility = repro
    put(root, 'defects/DEF-0001.json', JSON.stringify(r))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'gate' && x.detail.includes('attempts=2 < 3'))).toBe(true)
  })

  it('allFailed=false → gate 违规', () => {
    const root = tempTree()
    const r = reportedRecord('DEF-0001') as Record<string, unknown>
    const repro: Record<string, unknown> = { ...(r.reproducibility as Record<string, unknown>) }
    repro.gate = { attempts: 1, keySpaces: ['a'], allFailed: false }
    r.reproducibility = repro
    put(root, 'defects/DEF-0001.json', JSON.stringify(r))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'gate' && x.detail.includes('allFailed=false'))).toBe(true)
  })

  it('replay 脚本缺失 → replay 违规（永久留档的复现面）', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', JSON.stringify(reportedRecord('DEF-0001')))
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'replay' && x.detail.includes('缺失'))).toBe(true)
  })

  it('graduated 缺 graduation → status 违规', () => {
    const root = tempTree()
    const r = { ...reportedRecord('DEF-0001'), status: 'graduated' }
    put(root, 'defects/DEF-0001.json', JSON.stringify(r))
    put(root, 'replay/DEF-0001.mjs', 'process.exit(0)\n')
    put(root, 'tests/repro/def-0001.spec.ts', graduatedSpec('DEF-0001'))
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'status' && x.detail.includes('缺 graduation'))).toBe(true)
  })

  it('非法 JSON → schema 违规', () => {
    const root = tempTree()
    put(root, 'defects/DEF-0001.json', '{bad json')
    expect(verifyTree(loadTree(root)).some((x) => x.rule === 'schema')).toBe(true)
  })
})

describe('防降级校验器：意外用例面（review 整改 R2——索引层不可被静默绕过）', () => {
  it('非 def-NNNN 命名的 spec 文件 → index:unexpected 违规（CI 收集执行但索引看不见）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/random.spec.ts', 'test("x", () => {})\n')
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index:unexpected' && x.detail.includes('tests/repro/random.spec.ts'))).toBe(true)
  })

  it('嵌套子目录的 def-NNNN.spec.ts → index:unexpected 违规（顶层索引盲区）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/sub/def-0002.spec.ts', '// defect: DEF-0002\ntest("x", () => {})\n')
    const vs = verifyTree(loadTree(root))
    expect(vs.some((x) => x.rule === 'index:unexpected' && x.detail.includes('tests/repro/sub/def-0002.spec.ts'))).toBe(true)
  })

  it('顶层正式用例 + _drafts 草稿 + 非 spec 辅助文件 → 无 unexpected 违规', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/_drafts/def-0002.draft.spec.ts', '// defect: DEF-0002\n')
    put(root, 'tests/repro/helper.ts', 'export {}\n')
    put(root, 'tests/repro/.gitkeep', '')
    const vs = verifyTree(loadTree(root))
    expect(vs.filter((x) => x.rule === 'index:unexpected')).toEqual([])
  })

  it('意外用例不影响合法树其余判定（违规逐条输出，互相独立）', () => {
    const root = tempTree()
    seedGraduated(root, 'DEF-0001')
    put(root, 'tests/repro/extra.spec.ts', 'test("x", () => {})\n')
    const vs = verifyTree(loadTree(root))
    expect(vs).toHaveLength(1)
    expect(vs[0]?.rule).toBe('index:unexpected')
  })
})
