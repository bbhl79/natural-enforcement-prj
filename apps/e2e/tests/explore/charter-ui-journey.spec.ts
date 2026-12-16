// 探索 charter（#70）：同源通道与隔离/服务绑定自检（不是业务 charter）。
// 验证浏览器经 e2e-web 的 preview proxy 同源请求打到本 run 的 api/worker：
// 种子一线用户登录后默认落 `/workbench`，`/auth/me` 与 `/health` 经 `${WEB_BASE}` 同源返回，
// 页面状态属性 `api-status[data-online]` 为 true；旧点位/证据主页已被工作台替换。
//
// #217 旧步骤迁移登记（本文件不再包含旧点位创建/证据上传下载 UI 步骤）：
// - 旧点位/证据组件测试（WB-LEGACY-02）：
//   `PATH="${PATH#/Users/hulei815/.minimax/shims:}" ./devenv/devenv test:unit`
//   直接覆盖 `apps/web/test/evidence-panel.spec.tsx`、`nearby-table.spec.tsx`、
//   `evidence-upload.spec.ts`、`form-uniqueness.spec.tsx`（`labels.spec.tsx` 仅显示名回归）。
// - 旧证据 UI 同源 smoke（WB-LEGACY-03，jsdom 非真实浏览器）：
//   `PATH="${PATH#/Users/hulei815/.minimax/shims:}" ./devenv/devenv up`
//   `PATH="${PATH#/Users/hulei815/.minimax/shims:}" ./devenv/devenv web`
//   `./devenv/test/evidence-ui-smoke.sh`（在 tools 容器内以 EVIDENCE_UI_BASE_URL=http://web:4173
//   跑 `vitest run test/evidence-ui-flow.spec.tsx`，完成后按记录 id 自清理）。
// - 既有点位/证据 API 集成（WB-LEGACY-04，真实后端）：
//   `PATH="${PATH#/Users/hulei815/.minimax/shims:}" ./devenv/devenv up`
//   `PATH="${PATH#/Users/hulei815/.minimax/shims:}" ./devenv/devenv test`
//   （含 `apps/api/test/evidence.spec.ts`、`point-guard.spec.ts`、`api-flow.spec.ts`、
//   `mark-assign.spec.ts`、`cross-role-matrix.spec.ts`）。
// 本文件位于 tests/explore，只由 `devenv explore` 运行，不随 `devenv journey`，也不在常规门禁中。
import { expect, test } from '@playwright/test'
import { WEB_BASE } from '../common.js'

test('UI 通道自检：种子一线用户经同源 proxy 登录后落入工作台，当前 run API 在线', async ({
  page,
}) => {
  const loginName = process.env.NE_SEED_FIELD_LOGIN
  const password = process.env.NE_SEED_FIELD_PASSWORD
  if (!loginName || !password) throw new Error('缺少 NE_SEED_FIELD_LOGIN 或 NE_SEED_FIELD_PASSWORD')

  const webOrigin = new URL(WEB_BASE).origin
  const mePromise = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' && new URL(response.url()).pathname === '/auth/me',
  )
  const healthPromise = page.waitForResponse(
    (response) => new URL(response.url()).pathname === '/health',
  )

  await page.goto(`${WEB_BASE}/`)
  await expect(page.getByTestId('login-form')).toBeVisible()
  await page.getByTestId('login-name').fill(loginName)
  await page.getByTestId('login-password').fill(password)
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('business-shell')).toBeVisible({ timeout: 30_000 })
  await expect(page).toHaveURL(`${WEB_BASE}/workbench`)
  await expect(page.getByTestId('workbench-list')).toBeVisible()

  // 接口通不通看状态属性，不认提示文案；请求必须走同一源 web proxy。
  await expect(page.getByTestId('api-status')).toHaveAttribute('data-online', 'true', {
    timeout: 30_000,
  })
  const me = await mePromise
  expect(new URL(me.url()).origin).toBe(webOrigin)
  expect(me.status()).toBe(200)
  const meBody = (await me.json()) as { loginName?: string; portal?: string }
  expect(meBody.loginName).toBe(loginName)
  expect(meBody.portal).toBe('business')

  const health = await healthPromise
  expect(new URL(health.url()).origin).toBe(webOrigin)
  expect(health.status()).toBe(200)
  const healthBody = (await health.json()) as { status?: string }
  expect(healthBody.status).toBe('ok')

  // 业务端不再挂载旧点位/证据主页，登录后工作台即落点。
  await expect(page.getByTestId('point-scope')).toHaveCount(0)
  await expect(page.getByTestId('tab-evidence')).toHaveCount(0)
})
