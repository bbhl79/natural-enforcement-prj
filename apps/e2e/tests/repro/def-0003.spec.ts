// defect: DEF-0003
// track: repro — devenv e2e graduate 自 fast-check 反例机械转写（模板 v1）
// replay: node apps/e2e/replay/DEF-0003.mjs
// seed: 676207566 path: 0:0:24:0
import { expect, test } from '@playwright/test'
import { signInFieldScope } from '../field-session.js'

test("DEF-0003 点位名称非空白控制字符被接受入库（契约输入卫生规则缺席）", async ({ request }, testInfo) => {
  const field = await signInFieldScope(request)
  const resp = await request.post("/enforcement-points", { headers: {"authorization":`Bearer ${field.accessToken}`}, data: { ...field.scope, "name":"点位卫生-0000\u000100","lat":23.1291,"lng":113.2644} })
  await testInfo.attach("execution-receipt", { body: JSON.stringify({ schemaVersion: 1, requestSent: true, method: "POST", path: "/enforcement-points", status: resp.status() }), contentType: 'application/json' })
  expect(resp.status(), "P0/GAP-PT-NAME-03/point-name-control-chars").toBe(400)
})
