// defect: DEF-0001
// track: repro — devenv e2e graduate 自 fast-check 反例机械转写（模板 v1）
// replay: node apps/e2e/replay/DEF-0001.mjs
// seed: 1590727704 path: 0:0
import { expect, test } from '@playwright/test'
import { signInFieldScope } from '../field-session.js'

test("DEF-0001 点位名称纯空白被接受入库（契约 nonblank 规则缺席）", async ({ request }, testInfo) => {
  const field = await signInFieldScope(request)
  const resp = await request.post("/enforcement-points", { headers: {"authorization":`Bearer ${field.accessToken}`}, data: { ...field.scope, "name":" ","lat":23.1291,"lng":113.2644} })
  await testInfo.attach("execution-receipt", { body: JSON.stringify({ schemaVersion: 1, requestSent: true, method: "POST", path: "/enforcement-points", status: resp.status() }), contentType: 'application/json' })
  expect(resp.status(), "P0/GAP-PT-NAME-01/point-name-nonblank").toBe(400)
})
