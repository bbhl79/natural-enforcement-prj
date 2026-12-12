// 探索 charter（#70）：完整 UI 旅程——浏览器经 e2e-web 的 preview proxy 打本 run 的
// api/worker（零宿主端口，容器内网同源）。本文件是隔离/服务绑定自检（不是业务 charter），
// 验证「每 run 前端/API/后台处理」都是本 run 实例，不是测试脚本自己换 URL 指向共享服务。
//
// 定位一律走 data-testid，不断言整句提示（#165、#166）：状态与终态都用元素上的属性表达，
// 文案改了这条旅程也不该红。
import { expect, test, type Locator } from '@playwright/test'
import { RUN_ID, WEB_BASE, sha256Hex, uniqueName } from '../common.js'

/** 页面只在选择变化时把作用域和组织写入提交值。先清空再选，保证这次变化发生。 */
async function chooseListed(select: Locator): Promise<void> {
  const value = await select.locator('option').nth(1).getAttribute('value')
  if (!value) throw new Error('没有可选项')
  await select.selectOption('')
  await select.selectOption(value)
}

// 地理背景：广州市中心（项目为广州市自然资源部门开发）
const CENTER = { lat: 23.1291, lng: 113.2644 }

test('UI 旅程：种子一线用户登录 → 创建点位 + 上传证据 → 带令牌下载字节一致', async ({
  page,
}, testInfo) => {
  const loginName = process.env.NE_SEED_FIELD_LOGIN
  const password = process.env.NE_SEED_FIELD_PASSWORD
  if (!loginName || !password) throw new Error('缺少 NE_SEED_FIELD_LOGIN 或 NE_SEED_FIELD_PASSWORD')
  const name = uniqueName(testInfo, '界面点位')
  const fileName = `界面证据-${RUN_ID}.bin`
  const payload = Buffer.from(`ui-journey-${RUN_ID}-${name}`)

  await page.goto(`${WEB_BASE}/`)
  await page.getByTestId('login-name').fill(loginName)
  await page.getByTestId('login-password').fill(password)
  await page.getByTestId('login-submit').click()
  await expect(page.getByTestId('business-shell')).toBeVisible({ timeout: 30_000 })
  // 接口通不通看状态属性，不认「api 在线」这句提示。
  await expect(page.getByTestId('api-status')).toHaveAttribute('data-online', 'true', { timeout: 30_000 })

  const scope = page.getByTestId('point-scope')
  await expect(scope.locator('option').nth(1)).toBeAttached()
  await chooseListed(scope)
  const org = page.getByTestId('point-org')
  await expect(org.locator('option').nth(1)).toBeAttached()
  await chooseListed(org)
  await page.getByTestId('point-name').fill(name)
  await page.getByTestId('point-lat').fill(String(CENTER.lat))
  await page.getByTestId('point-lng').fill(String(CENTER.lng))
  await page.getByTestId('point-create').click()

  // 读路径回表才算全链闭环（写 → API → PostGIS → nearby 重查 → 表格）。
  // 按 testid 加点位名定位新建的那一行，不按列位置也不按整句提示。
  await expect(
    page.locator(`[data-testid="point-name-cell"][data-point-name="${name}"]`),
  ).toBeVisible({ timeout: 20_000 })

  // 证据 UI：切 tab → 原始字节上传 → 后台轮询 → ready。唯一作用域由页面自己选中。
  await page.getByTestId('tab-evidence').click()
  await expect(page.getByTestId('evidence-scope')).not.toHaveValue('', { timeout: 10_000 })
  await page.getByTestId('evidence-file-input').setInputFiles({
    name: fileName,
    mimeType: 'application/octet-stream',
    buffer: payload,
  })
  await page.getByTestId('evidence-upload').click()

  // 终态看状态属性：pending → ready，页面自己不再轮询。
  await expect(page.getByTestId('evidence-status')).toHaveAttribute('data-status', 'ready', {
    timeout: 30_000,
  })
  await expect(page.getByTestId('evidence-file-name')).toHaveText(fileName)

  // 下载按钮取回字节再保存。页面内存里的访问令牌经同源代理带给本 run api。
  const content = page.waitForResponse(
    (response) => /\/evidence\/[^/]+\/content$/.test(new URL(response.url()).pathname),
  )
  await page.getByTestId('evidence-download').click()
  const downloaded = Buffer.from(await (await content).body())
  expect(sha256Hex(downloaded)).toBe(sha256Hex(payload))
})
