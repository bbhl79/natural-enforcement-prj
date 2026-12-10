// 非默认 charter 缺口探针（#107）——编码「缺席的业务规则」，是真缺陷素材而非常绿不变量。
//
// 纪律（票面口径）：
// - 默认 skip（E2E_CHARTER_GAPS != 1），不参与默认探索绿跑；仅 charter 会话显式启用。
// - 本票不修 api 规则；探针失败 = 探索产出（exit 4 + 结构化反例），登记/修复归
//   charter 票（#114 认领）与后续修复票（#117 演练素材）。
//
// GAP-PT-NAME-01（DEF-0002 同类 spec 债务）：点位名称应非空白。
//   现状：nameSchema 只有 min(1)/max(200)/regex-NUL，无 trim/nonblank——纯空白名
//   过契约并入库（201）。对照：证据展示名 validateOriginalName 有纯空白拒绝，
//   两模块口径不一致。是否收紧契约属业务决策，不在 e2e 票顺手改。
//
// GAP-PT-NAME-02（#114；记录完整性——查重失效）：首尾空白填充名应与基准名视为
//   同一点位（查重 409）。现状：契约无 trim/规范化，DB 唯一约束按字节精确匹配——
//   基准名创建后，填充名（基准名+首尾空白）仍 201 入库，产生视觉同名重复记录。
//   与 GAP-01 同根因（空白处理缺席）但**不同规则**：01=非空白契约，02=查重/唯一性
//   规范化（Spec-e2e §15 高价值清单「记录完整性：查重失效」）。重复提交类测试
//   故意复用业务标识（Spec §11）：基准名即重复提交的业务标识锚点。
//
// 已知缺口（无公开 API 探测路径，仅记录不编码）：终态吸收——
//   evidence.repo markReady/markFailed 仅按 id UPDATE、无 WHERE status 守卫，
//   重复/乱序 job 理论上可改写终态（worker 注释明确想避免 failed→ready，靠时序
//   而非守卫）。公开 API 无再触发处理路径，构造重复 job 需队列级访问（charter
//   会话特权面，归 #114）；届时以独立键空间重放验证。
import { expect, test } from '@playwright/test'
import fc from 'fast-check'
import { ENFORCEMENT_POINT_ROUTES } from '@ne/contracts'
import { API_BASE } from '../../common.js'
import { authorizationHeader, signInFieldScope } from '../../field-session.js'
import { whitespaceNameArb } from './arbitraries.js'
import { runProperty } from './harness.js'

const GZ = { lat: 23.1291, lng: 113.2644 }
const REF = {
  property: 'P0/GAP-PT-NAME-01/point-name-nonblank',
  rule: 'GAP-PT-NAME-01',
  charter: 'point-input-safety',
} as const

test('GAP-PT-NAME-01 点位名称非空白规则（缺席——charter 发现素材，非默认）', async ({ request }, testInfo) => {
  test.skip(process.env.E2E_CHARTER_GAPS !== '1', '非默认缺口探针：仅 charter 会话启用（E2E_CHARTER_GAPS=1）')
  const field = await signInFieldScope(request)
  await runProperty(
    testInfo,
    REF,
    fc.asyncProperty(whitespaceNameArb, async (name) => {
      const res = await request.post(`${API_BASE}${ENFORCEMENT_POINT_ROUTES.base}`, {
        headers: authorizationHeader(field.accessToken),
        data: { name, lat: GZ.lat, lng: GZ.lng, ...field.scope },
      })
      expect(res.status(), '纯空白名称应被契约拒绝（规则缺席：当前 201 入库）').toBe(400)
    }),
    {
      numRuns: 10,
      requestOf: (counterexample) => {
        const [name] = counterexample as [string]
        return {
          method: 'post',
          path: ENFORCEMENT_POINT_ROUTES.base,
          headers: authorizationHeader(field.accessToken),
          body: { name, lat: GZ.lat, lng: GZ.lng, ...field.scope },
        }
      },
    },
  )
})

const REF_DEDUP = {
  property: 'P0/GAP-PT-NAME-02/point-name-dedup-normalization',
  rule: 'GAP-PT-NAME-02',
  charter: 'point-input-safety',
} as const

test('GAP-PT-NAME-02 点位名称查重应规范化首尾空白（缺席——填充名绕过唯一约束）', async ({ request }, testInfo) => {
  test.skip(process.env.E2E_CHARTER_GAPS !== '1', '非默认缺口探针：仅 charter 会话启用（E2E_CHARTER_GAPS=1）')
  const field = await signInFieldScope(request)
  await runProperty(
    testInfo,
    REF_DEDUP,
    fc.asyncProperty(
      // 基准名后缀（每输入唯一，收缩确定性：integer 收缩至 0 → '000000'）× 首尾空白填充变体（含全角空格）
      fc.integer({ min: 0, max: 0xffffff }).map((n) => n.toString(16).padStart(6, '0')),
      fc.constantFrom(' ', '  ', '\t', '\n', '\u3000'),
      async (suffix, pad) => {
        const base = `点位查重-${suffix}`
        // 前置：基准点在场（201 新建；409 = 先前收缩轮已建，前置同样满足——幂等）
        const first = await request.post(`${API_BASE}${ENFORCEMENT_POINT_ROUTES.base}`, {
          headers: authorizationHeader(field.accessToken),
          data: { name: base, lat: GZ.lat, lng: GZ.lng, ...field.scope },
        })
        expect([201, 409], '基准点位前置建立（201 新建或 409 已在场）').toContain(first.status())
        // 被检验规则：填充名与基准名视觉同名，查重应拒绝（409）
        const second = await request.post(`${API_BASE}${ENFORCEMENT_POINT_ROUTES.base}`, {
          headers: authorizationHeader(field.accessToken),
          data: { name: `${base}${pad}`, lat: GZ.lat, lng: GZ.lng, ...field.scope },
        })
        expect(second.status(), '首尾空白填充名应被查重拒绝（409）——规则缺席：当前 201 入库，查重失效').toBe(409)
      },
    ),
    {
      numRuns: 10,
      requestOf: (counterexample) => {
        const [suffix, pad] = counterexample as [string, string]
        return {
          method: 'post',
          path: ENFORCEMENT_POINT_ROUTES.base,
          headers: authorizationHeader(field.accessToken),
          body: { name: `点位查重-${suffix}${pad}`, lat: GZ.lat, lng: GZ.lng, ...field.scope },
        }
      },
    },
  )
})

const REF_CTRL = {
  property: 'P0/GAP-PT-NAME-03/point-name-control-chars',
  rule: 'GAP-PT-NAME-03',
  charter: 'point-input-safety',
} as const

// GAP-PT-NAME-03（#117 charter #130）：点位名称应排除控制字符（输入卫生）。
//   现状：nameSchema 正则只排除 NUL（#66 先例）；其余 C0/C1 控制字符（响铃/转义/删除符/
//   制表/换行等）201 入库。对照：证据展示名 validateOriginalName 显式拒绝
//   C0/C1 控制符 + 行段分隔符 + 双向控制符——同一系统两个人读名称字段口径不一致。
//   注意边界：NUL 已被 #66 拒绝（400），探针域显式不含 NUL，不得以已拦字符冒充新发现。
// 域只取**非空白**控制字符：\t\n\r\x0b\x0c 属空白族（与 DEF-0001/0002 的 trim 修复纠缠，
//   缺陷独立性不保）；NUL（\x00）#66 已拦。非空白 C0/C1 在 item 8 trim 修复后仍稳定复现。
const CTRL_CHARS = ['\x01', '\x07', '\x0e', '\x1b', '\x1f', '\x7f', '\u0080', '\u0085'] as const

test('GAP-PT-NAME-03 点位名称应排除控制字符（缺席——输入卫生缺口，charter #130）', async ({ request }, testInfo) => {
  test.skip(process.env.E2E_CHARTER_GAPS !== '1', '非默认缺口探针：仅 charter 会话启用（E2E_CHARTER_GAPS=1）')
  const field = await signInFieldScope(request)
  await runProperty(
    testInfo,
    REF_CTRL,
    fc.asyncProperty(
      // 控制字符变体（不含 NUL——#66 已拦）× 位置形态（内嵌/独占）；基准名含唯一后缀防跨收缩轮撞名
      fc.constantFrom(...CTRL_CHARS),
      fc.integer({ min: 0, max: 0xffffff }).map((n) => n.toString(16).padStart(6, '0')),
      fc.constantFrom('inner', 'only'),
      async (ctrl, suffix, shape) => {
        const name = shape === 'only' ? ctrl : `点位卫生-${suffix.slice(0, 4)}${ctrl}${suffix.slice(4)}`
        const res = await request.post(`${API_BASE}${ENFORCEMENT_POINT_ROUTES.base}`, {
          headers: authorizationHeader(field.accessToken),
          data: { name, lat: GZ.lat, lng: GZ.lng, ...field.scope },
        })
        // 409 = 撞名（先前收缩轮同字节已建）——不是「被接受」的证据，跳过该输入
        if (res.status() === 409) return
        expect(res.status(), '控制字符名称应被契约拒绝（400）——规则缺席：当前 201 入库，输入卫生口径不一致').toBe(400)
      },
    ),
    {
      numRuns: 12,
      requestOf: (counterexample) => {
        const [ctrl, suffix, shape] = counterexample as [string, string, string]
        const name = shape === 'only' ? ctrl : `点位卫生-${suffix.slice(0, 4)}${ctrl}${suffix.slice(4)}`
        return {
          method: 'post',
          path: ENFORCEMENT_POINT_ROUTES.base,
          headers: authorizationHeader(field.accessToken),
          body: { name, lat: GZ.lat, lng: GZ.lng, ...field.scope },
        }
      },
    },
  )
})