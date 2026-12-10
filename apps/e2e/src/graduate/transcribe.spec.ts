// 毕业转写模板单测（#110；Spec-e2e §6 / ADR 双轨 §4）——零基础设施、mkdtemp 无关。
// 只测外部行为：缺陷记录 → 转写产物字节（final/verify 两形态、草稿骨架、转正、
// 摘注解、curl 解析、断言标识、执行回执）。模板是毕业事务的机械安全面。
import { describe, expect, it } from 'vitest'
import type { DefectRecord } from '../defect/schema.js'
import {
  activateDraft,
  countFailLines,
  expectedAssertionId,
  headerDefectId,
  parseCurl,
  PLACEHOLDER_ASSERT,
  DRAFT_FAIL_MARKER,
  resolveTranscription,
  stripFailLine,
  transcribeDraft,
  transcribeMechanical,
} from './transcribe.js'

// 与 dev 首条入库记录 DEF-0001 同形（fast-check 机械、external-state、门禁基线签名
// 携 http.status.expected=400）：纯空白点名被接受（201）应被契约拒绝（400）。
const mechanical: DefectRecord = {
  schemaVersion: 1,
  id: 'DEF-0001',
  title: '点位名称纯空白被接受入库（契约 nonblank 规则缺席）',
  summary: 'POST /enforcement-points 接受 name=" " 并入库（201 + 数字 id）',
  status: 'reported',
  engine: 'fast-check',
  layer: 'api',
  discoveredAt: '2026-11-28T16:01:50Z',
  discoveredBy: 'hulei815-agent',
  charter: 'point-input-safety',
  suspectedArea: 'packages/contracts/src/enforcement-point.ts',
  severity: 'low',
  reproducibility: {
    kind: 'external-state',
    seed: '1590727704',
    path: '0:0',
    replayCommand: 'node apps/e2e/replay/DEF-0001.mjs',
    counterexample: {
      property: 'P0/GAP-PT-NAME-01/point-name-nonblank',
      request: { method: 'POST', path: '/enforcement-points', body: { name: ' ', lat: 23.1291, lng: 113.2644 } },
      input: [' '],
    },
    gate: {
      attempts: 3,
      keySpaces: ['r1', 'r2', 'r3'],
      allFailed: true,
      baselineSignature: {
        errorClass: 'assertion',
        assertionId: 'post-enforcement-points.whitespace-name',
        semanticMarkers: [
          { key: 'http.status.expected', value: '400' },
          { key: 'http.status.actual', value: '201' },
          { key: 'body.id', value: 'number' },
        ],
      },
    },
  },
  evidence: [],
  sanitized: true,
}

const agentSession: DefectRecord = {
  ...mechanical,
  id: 'DEF-0002',
  engine: 'agent-session',
  title: 'agent 会话发现（无机械反例）',
  reproducibility: {
    kind: 'external-state',
    replayCommand: 'node apps/e2e/replay/DEF-0002.mjs',
    gate: { attempts: 3, keySpaces: ['r1', 'r2', 'r3'], allFailed: true },
  },
}

describe('resolveTranscription（机械直通 vs 草稿区的判定）', () => {
  it('机械引擎 + counterexample.request → 机械直通（反例来源）', () => {
    const r = resolveTranscription(mechanical)
    expect(r.kind).toBe('mechanical')
    if (r.kind === 'mechanical') {
      expect(r.source).toBe('counterexample')
      expect(r.request.method).toBe('POST')
      expect(r.request.path).toBe('/enforcement-points')
    }
  })
  it('非机械引擎（agent-session）→ 草稿区', () => {
    expect(resolveTranscription(agentSession).kind).toBe('draft')
  })
  it('机械引擎但只有 input（纯函数反例，无 request）→ 草稿区（黑盒 API 不可机械转写）', () => {
    const d: DefectRecord = {
      ...mechanical,
      reproducibility: {
        ...mechanical.reproducibility,
        counterexample: { property: 'p', input: [' '] },
      },
    }
    expect(resolveTranscription(d).kind).toBe('draft')
  })
  it('schemathesis + curl（无 request）→ 机械直通（契约 curl 来源）', () => {
    const d: DefectRecord = {
      ...mechanical,
      engine: 'schemathesis',
      reproducibility: {
        ...mechanical.reproducibility,
        counterexample: { property: '契约内输入不应引发服务器错误' },
        curl: "curl -X POST http://api:3000/enforcement-points -H 'content-type: application/json' -d '{\"name\":\" \"}'",
      },
    }
    const r = resolveTranscription(d)
    expect(r.kind).toBe('mechanical')
    if (r.kind === 'mechanical') {
      expect(r.source).toBe('curl')
      expect(r.request.method).toBe('POST')
      expect(r.request.path).toBe('/enforcement-points')
      expect(r.request.body).toEqual({ name: ' ' })
    }
  })
})

describe('transcribeMechanical（反例 → API 复现用例）', () => {
  it('final 形态：expected-fail 行 + 文件头链接 + seed 溯源 + 反例请求 + 执行回执', () => {
    const spec = transcribeMechanical(mechanical, true)
    expect(spec).toContain('// defect: DEF-0001')
    expect(spec).toContain('// seed: 1590727704')
    expect(countFailLines(spec)).toBe(1)
    expect(spec).toContain('request.post("/enforcement-points"')
    expect(spec).toContain(`...field.scope, ${JSON.stringify({ name: ' ', lat: 23.1291, lng: 113.2644 }).slice(1)}`)
    expect(spec).toContain('testInfo.attach("execution-receipt"')
    expect(headerDefectId(spec)).toBe('DEF-0001')
  })
  it('断言由门禁基线签名 http.status.expected 机械派生（400），非裸 <500', () => {
    const spec = transcribeMechanical(mechanical, true)
    expect(spec).toContain('.toBe(400)')
    expect(spec).not.toContain('.toBeLessThan(500)')
    // 断言消息 = property（断言标识雏形；措辞不进签名）
    expect(spec).toContain('P0/GAP-PT-NAME-01/point-name-nonblank')
  })
  it('verify 形态：同一用例去掉 expected-fail 行（毕业真跑用）', () => {
    const spec = transcribeMechanical(mechanical, false)
    expect(countFailLines(spec)).toBe(0)
    expect(spec).toContain('.toBe(400)')
    expect(spec).toContain('testInfo.attach("execution-receipt"')
  })
  it('无 http.status.expected 基线标记 → 回落契约安全断言 <500', () => {
    const d: DefectRecord = {
      ...mechanical,
      reproducibility: {
        ...mechanical.reproducibility,
        gate: { attempts: 1, keySpaces: ['r1'], allFailed: true },
      },
    }
    expect(transcribeMechanical(d, true)).toContain('.toBeLessThan(500)')
  })
  it('阶段 2 之后的机械转写带访问令牌和种子一线作用域，反例请求仍发出', () => {
    const spec = transcribeMechanical(mechanical, true)
    expect(spec).toContain("import { signInFieldScope } from '../field-session.js'")
    expect(spec).toContain('const field = await signInFieldScope(request)')
    expect(spec).toContain('"authorization":`Bearer ${field.accessToken}`')
    expect(spec).toContain(`...field.scope, ${JSON.stringify({ name: ' ', lat: 23.1291, lng: 113.2644 }).slice(1)}`)
    expect(spec).not.toMatch(/1380000000[1-4]/)
    expect(spec).not.toContain("'field'")
    const get = transcribeMechanical(
      {
        ...mechanical,
        id: 'DEF-0099',
        reproducibility: {
          ...mechanical.reproducibility,
          counterexample: {
            property: 'P0/GAP-PT-NAME-04/nearby-auth',
            request: { method: 'GET', path: '/enforcement-points/nearby' },
          },
        },
      },
      true,
    )
    expect(get).toContain('request.get("/enforcement-points/nearby"')
    expect(get).toContain('"authorization":`Bearer ${field.accessToken}`')
    expect(get).not.toContain('...field.scope')
    const upload = transcribeMechanical(
      {
        ...mechanical,
        id: 'DEF-0098',
        reproducibility: {
          ...mechanical.reproducibility,
          counterexample: {
            property: 'P0/EV-BYTES-01/upload-byte-provenance',
            request: {
              method: 'POST',
              path: '/evidence',
              headers: { 'content-type': 'application/octet-stream', 'x-original-name': 'a' },
              bodyBase64: 'YQ==',
            },
          },
        },
      },
      true,
    )
    expect(upload).toContain('"x-scope-kind":field.scope.scopeKind')
    expect(upload).toContain('"x-scope-id":field.scope.scopeId')
    expect(upload).toContain('"x-org-id":field.scope.orgId')
    expect(upload).toContain('"content-type":"application/octet-stream"')
    expect(upload).toContain("Buffer.from(\"YQ==\", 'base64')")
  })
  it('缺 request 的机械记录转写报错（输入不可机械转写）', () => {
    const d: DefectRecord = {
      ...mechanical,
      reproducibility: { ...mechanical.reproducibility, counterexample: { input: [' '] } },
    }
    expect(() => transcribeMechanical(d, true)).toThrow(/request/)
  })
})

describe('expectedAssertionId（签名 rebased 到复现轨道身份）', () => {
  it('repro 路径 + 测试标题 + 首断言序号', () => {
    expect(expectedAssertionId(mechanical, 'tests/repro/def-0001.spec.ts')).toBe(
      'tests/repro/def-0001.spec.ts#DEF-0001 点位名称纯空白被接受入库（契约 nonblank 规则缺席）#a1',
    )
  })
})

describe('parseCurl（契约 curl 重现器 → 请求）', () => {
  it('标准 schemathesis 形态：-X / -H / -d / URL', () => {
    const req = parseCurl("curl -X POST -H 'content-type: application/json' -d '{\"name\":\"x\"}' http://api:3000/enforcement-points")
    expect(req).not.toBeNull()
    expect(req?.method).toBe('POST')
    expect(req?.path).toBe('/enforcement-points')
    expect(req?.headers).toEqual({ 'content-type': 'application/json' })
    expect(req?.body).toEqual({ name: 'x' })
  })
  it('URL 在前、--request/--data 长选项亦支持', () => {
    const req = parseCurl('curl http://api:3000/health --request GET')
    expect(req?.method).toBe('GET')
    expect(req?.path).toBe('/health')
  })
  it('不可解析（无 URL）→ null（不编造）', () => {
    expect(parseCurl('curl -X POST')).toBeNull()
  })
})

describe('草稿区与转正', () => {
  it('草稿骨架：占位断言（自毁）+ 注释态锚行 + 文件头链 reported 缺陷', () => {
    const draft = transcribeDraft(agentSession)
    expect(draft).toContain('// defect: DEF-0002')
    expect(draft).toContain(PLACEHOLDER_ASSERT)
    expect(draft).toContain(DRAFT_FAIL_MARKER)
    expect(countFailLines(draft)).toBe(0) // 锚行是注释态，不算启用
    expect(headerDefectId(draft)).toBe('DEF-0002')
  })
  it('锚行必须在占位断言之前（test.fail() 调用时生效——#117 ci117-final regression-fail 实证）', () => {
    const draft = transcribeDraft(agentSession)
    expect(draft.indexOf(DRAFT_FAIL_MARKER)).toBeLessThan(draft.indexOf(PLACEHOLDER_ASSERT))
  })
  it('占位断言未替换 → 拒绝转正', () => {
    expect(activateDraft(transcribeDraft(agentSession), true).ok).toBe(false)
  })
  it('缺锚行 → 拒绝转正', () => {
    const draft = transcribeDraft(agentSession).replace(PLACEHOLDER_ASSERT, 'expect(1).toBe(2)').replace(DRAFT_FAIL_MARKER, '')
    expect(activateDraft(draft, true).ok).toBe(false)
  })
  it('补完后转正启用 fail 行（final）；verify 形态删除锚行', () => {
    const draft = transcribeDraft(agentSession).replace(PLACEHOLDER_ASSERT, 'expect(1).toBe(2)')
    const final = activateDraft(draft, true)
    expect(final.ok).toBe(true)
    if (final.ok) expect(countFailLines(final.content)).toBe(1)
    const verify = activateDraft(draft, false)
    expect(verify.ok).toBe(true)
    if (verify.ok) expect(countFailLines(verify.content)).toBe(0)
  })
  it('转正改写 track 行：repro-draft → repro（草稿转正）——转正用例不再自称草稿（review-round3）', () => {
    const draft = transcribeDraft(agentSession).replace(PLACEHOLDER_ASSERT, 'expect(1).toBe(2)')
    const final = activateDraft(draft, true)
    expect(final.ok).toBe(true)
    if (!final.ok) return
    expect(final.content).toContain('// track: repro — devenv e2e graduate 生成（agent-session 无机械转写；草稿转正）')
    expect(final.content).not.toContain('repro-draft')
    // verify 形态同一份草稿派生，track 行同样改写（两形态不分叉）
    const verify = activateDraft(draft, false)
    expect(verify.ok).toBe(true)
    if (!verify.ok) return
    expect(verify.content).toContain('// track: repro — devenv e2e graduate 生成（agent-session 无机械转写；草稿转正）')
    expect(verify.content).not.toContain('repro-draft')
  })
  it('重跑转正幂等：同一草稿重复 activateDraft 字节一致（正式位占用字节比对语义不破）', () => {
    const draft = transcribeDraft(agentSession).replace(PLACEHOLDER_ASSERT, 'expect(1).toBe(2)')
    const first = activateDraft(draft, true)
    const second = activateDraft(draft, true)
    expect(first.ok && second.ok).toBe(true)
    if (first.ok && second.ok) expect(second.content).toBe(first.content)
  })
  it('缺 repro-draft track 行 → 拒绝转正（模板标记与锚行同纪律，不得静默放行）', () => {
    const draft = transcribeDraft(agentSession)
      .replace(PLACEHOLDER_ASSERT, 'expect(1).toBe(2)')
      .split('\n')
      .filter((l) => !l.startsWith('// track: repro-draft — '))
      .join('\n')
    const r = activateDraft(draft, true)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('track')
  })
  it('机械直通路径 track 行不变（repro — 机械转写（模板 v1），与转正路径同源不同形）', () => {
    const spec = transcribeMechanical(mechanical, true)
    expect(spec).toContain('// track: repro — devenv e2e graduate 自 fast-check 反例机械转写（模板 v1）')
    expect(spec).not.toContain('repro-draft')
    expect(spec).not.toContain('草稿转正')
  })
})

describe('stripFailLine（confirm-fix 摘注解，#111 消费）', () => {
  it('摘除唯一 fail 行后计数 0，再摘报错', () => {
    const spec = transcribeMechanical(mechanical, true)
    const stripped = stripFailLine(spec)
    expect(stripped.ok).toBe(true)
    if (stripped.ok) {
      expect(countFailLines(stripped.content)).toBe(0)
      expect(stripFailLine(stripped.content).ok).toBe(false)
    }
  })
})