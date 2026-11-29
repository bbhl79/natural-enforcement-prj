// defect: DEF-0004
// track: repro-draft — devenv e2e graduate 生成（agent-session 无机械转写；补完断言后重跑 graduate 转正）
// replay: node apps/e2e/replay/DEF-0004.mjs
import { expect, test } from '@playwright/test'

test("DEF-0004 nearby 查询空坐标参数被静默当作 0（契约数值语义的空串语义缺席）", async ({ request }, testInfo) => {
  // 补完断言（agent 会话发现 → 非机械路径补全，#117 项 11）：
  // 复现步骤 = 缺陷报告反例原样行使——GET nearby 携空 lat 参数（键名在手、值为空串）。
  // 被检验规则：空坐标参数不是合法数字字面量，契约应拒绝（400；对照 lat=abc → 400 invalid_type）。
  // 缺陷语义：空串经 z.coerce.number() 静默当作 0 → 200 且 center.lat=0（查询落到原点）。
  const resp = await request.get("/enforcement-points/nearby?lat=&lng=113.2644&radiusM=5000")
  await testInfo.attach("execution-receipt", { body: JSON.stringify({ schemaVersion: 1, requestSent: true, method: "GET", path: "/enforcement-points/nearby", status: resp.status() }), contentType: 'application/json' })
  // test.fail() 必须在断言**之前**执行：Playwright 预期失败标记在调用时生效——
  // 断言先抛错则标记永不执行，用例失去预期失败豁免（#117 ci117-final 实证 regression-fail）。
  test.fail() // expected-fail：DEF-0004 未修复；修复确认走 devenv e2e confirm-fix（摘除此行）
  expect(resp.status(), "空坐标参数应被契约拒绝（400）——空串静默 coercion 缺席规则").toBe(400)
})
