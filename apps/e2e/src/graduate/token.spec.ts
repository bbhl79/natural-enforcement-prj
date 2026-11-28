// 确认令牌纯引擎单测（#111）——零基础设施，只测外部行为（构造/解析/重验）。
// 接缝 = token.ts 公开函数（encodeConfirmationToken/parseConfirmationToken/verifyConfirmationToken）。
// 期望值来自独立事实源（已知六元组字面量 / spec §6 口径），不复算实现。
import { describe, expect, it } from 'vitest'
import {
  TOKEN_PREFIX,
  encodeConfirmationToken,
  parseConfirmationToken,
  verifyConfirmationToken,
  type TokenLiveFacts,
} from './token.js'
import type { ConfirmationToken } from '../defect/schema.js'

// 已知良好六元组（spec §6：verify-run 编号 + 证据哈希 + 树哈希 + 应用镜像 digest +
// 执行器镜像 digest + 迁移版本校验和）——独立字面量，非由实现派生。
const TOKEN: ConfirmationToken = {
  verifyRunId: 'grad-d618a98a-1795884174-22860',
  evidenceHash: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
  sourceTreeHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  appImageDigest: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
  executorImageDigest: 'sha256:3333333333333333333333333333333333333333333333333333333333333333',
  migrationVersion: 'sha256:4444444444444444444444444444444444444444444444444444444444444444',
}

// 与令牌一致的登记册条目 + 现场事实（重验通过的基线）
function liveOk(): TokenLiveFacts {
  return {
    sourceTreeHash: TOKEN.sourceTreeHash,
    evidenceHash: TOKEN.evidenceHash,
    newerVerifyRuns: [],
    registry: {
      status: 'ok',
      evidenceHash: TOKEN.evidenceHash,
      runtime: {
        appImageDigest: TOKEN.appImageDigest,
        executorImageDigest: TOKEN.executorImageDigest,
        migrationChecksum: TOKEN.migrationVersion,
        sourceTreeHash: TOKEN.sourceTreeHash,
      },
    },
  }
}

describe('确认令牌构造/解析（round-trip）', () => {
  it('encode 产 grd1. 前缀 + base64url；parse 还原同一六元组', () => {
    const s = encodeConfirmationToken(TOKEN)
    expect(s.startsWith(TOKEN_PREFIX)).toBe(true)
    // base64url 不含 +/=（URL 安全，可作 CLI 参数）
    expect(s.slice(TOKEN_PREFIX.length)).toMatch(/^[A-Za-z0-9_-]+$/)
    const p = parseConfirmationToken(s)
    expect(p.ok).toBe(true)
    if (p.ok) expect(p.token).toEqual(TOKEN)
  })
  it('parse 拒绝错误前缀', () => {
    const p = parseConfirmationToken('xxx.' + Buffer.from(JSON.stringify(TOKEN)).toString('base64url'))
    expect(p.ok).toBe(false)
  })
  it('parse 拒绝非法 base64url / 非 JSON / 缺字段', () => {
    expect(parseConfirmationToken(TOKEN_PREFIX + '!!!not-base64!!!').ok).toBe(false)
    expect(parseConfirmationToken(TOKEN_PREFIX + Buffer.from('not json').toString('base64url')).ok).toBe(false)
    const partial: Record<string, unknown> = { ...TOKEN }
    delete partial.migrationVersion
    expect(parseConfirmationToken(TOKEN_PREFIX + Buffer.from(JSON.stringify(partial)).toString('base64url')).ok).toBe(false)
  })
  it('parse 拒绝空串', () => {
    expect(parseConfirmationToken('').ok).toBe(false)
  })
})

describe('确认令牌重验（六元组逐元 + 登记册一致 + 无更新运行）', () => {
  it('全部一致 → ok', () => {
    expect(verifyConfirmationToken(TOKEN, liveOk()).ok).toBe(true)
  })
  it('源码树哈希不符 → 拒（改一行代码后旧令牌失效）', () => {
    const live = liveOk()
    live.sourceTreeHash = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const r = verifyConfirmationToken(TOKEN, live)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.element).toBe('sourceTreeHash')
  })
  it('证据内容哈希不符 → 拒', () => {
    const live = liveOk()
    live.evidenceHash = 'sha256:9999999999999999999999999999999999999999999999999999999999999999'
    const r = verifyConfirmationToken(TOKEN, live)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.element).toBe('evidenceHash')
  })
  it('存在更新 verify-run → 拒', () => {
    const live = liveOk()
    live.newerVerifyRuns = ['grad-d618a98a-1795884999-11111']
    const r = verifyConfirmationToken(TOKEN, live)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.element).toBe('verifyRunId')
  })
  it('登记册缺失 → 拒', () => {
    const live = liveOk()
    live.registry = null
    expect(verifyConfirmationToken(TOKEN, live).ok).toBe(false)
  })
  it('登记册状态非 ok → 拒', () => {
    const live = liveOk()
    live.registry!.status = 'aborted'
    expect(verifyConfirmationToken(TOKEN, live).ok).toBe(false)
  })
  it('应用镜像 digest 与登记册不符 → 拒', () => {
    const live = liveOk()
    live.registry!.runtime!.appImageDigest = 'sha256:dead'
    const r = verifyConfirmationToken(TOKEN, live)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.element).toBe('appImageDigest')
  })
  it('执行器镜像 digest 与登记册不符 → 拒', () => {
    const live = liveOk()
    live.registry!.runtime!.executorImageDigest = 'sha256:dead'
    const r = verifyConfirmationToken(TOKEN, live)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.element).toBe('executorImageDigest')
  })
  it('迁移版本校验和与登记册不符 → 拒', () => {
    const live = liveOk()
    live.registry!.runtime!.migrationChecksum = 'sha256:dead'
    const r = verifyConfirmationToken(TOKEN, live)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.element).toBe('migrationVersion')
  })
  it('登记册树哈希/证据哈希与令牌不符 → 拒（登记册一致性）', () => {
    const a = liveOk()
    a.registry!.runtime!.sourceTreeHash = 'cccccccccccccccccccccccccccccccccccccccc'
    expect(verifyConfirmationToken(TOKEN, a).ok).toBe(false)
    const b = liveOk()
    b.registry!.evidenceHash = 'sha256:dead'
    expect(verifyConfirmationToken(TOKEN, b).ok).toBe(false)
  })
})
