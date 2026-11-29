// defect: DEF-0003
// track: repro — devenv e2e graduate 自 fast-check 反例机械转写（模板 v1）
// replay: node apps/e2e/replay/DEF-0003.mjs
// seed: 676207566 path: 0:0:24:0
import { expect, test } from '@playwright/test'

test("DEF-0003 点位名称非空白控制字符被接受入库（契约输入卫生规则缺席）", async ({ request }, testInfo) => {
  test.fail() // expected-fail：DEF-0003 未修复；修复确认走 devenv e2e confirm-fix（摘除此行）
  const resp = await request.post("/enforcement-points", { data: {"name":"点位卫生-0000\u000100","lat":23.1291,"lng":113.2644} })
  await testInfo.attach("execution-receipt", { body: JSON.stringify({ schemaVersion: 1, requestSent: true, method: "POST", path: "/enforcement-points", status: resp.status() }), contentType: 'application/json' })
  expect(resp.status(), "P0/GAP-PT-NAME-03/point-name-control-chars").toBe(400)
})
