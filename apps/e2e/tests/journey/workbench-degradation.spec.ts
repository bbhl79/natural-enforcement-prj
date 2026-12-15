// 工作台存储降级浏览器烟测（#214 / WB-DELIV-08）：
// 真实业务账号登录后，用 page.evaluate 改写已文档化的演示存储键（单条成果版本正文损坏），
// 刷新后工作台仍可用、不白屏，列表保留成果并标「已损坏」，选中显示损坏占位。
import { expect, test } from '@playwright/test'
import { totp } from '@ne/auth-testkit'
import { WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'

const NEXT_PASSWORD = 'Field-Pass2!'
const WORKSPACE_ID = 'd0000000-0000-4000-8000-000000000001'
const WORKSPACE_KEY = `ne:workbench-demo:v1:workspace:${WORKSPACE_ID}`

test('改写文档化存储键造成单条版本损坏后刷新不白屏', async ({ page }) => {
  test.slow()
  const person = await provisionFieldUser(page, 9)

  await page.goto(`${WEB_BASE}/login`)
  await expect(page.getByTestId('login-form')).toBeVisible()
  await page.getByTestId('login-name').fill(person.loginName)
  await page.getByTestId('login-password').fill(person.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/login\/password$/)
  await page.getByTestId('login-new-password').fill(NEXT_PASSWORD)
  await page.getByTestId('login-password-submit').click()
  await expect(page).toHaveURL(/\/login\/bind$/)
  const secret = (await page.getByTestId('login-totp-secret').innerText()).trim()
  await page.getByTestId('login-bind-totp').fill(totp(decodeBase32(secret), Date.now()))
  await page.getByTestId('login-bind-submit').click()
  await expect(page).toHaveURL(/\/login\/recovery-codes$/)
  await page.getByTestId('recovery-codes-continue').click()
  await expect(page.getByTestId('business-shell')).toBeVisible()

  // 进入种子工作区 C（演示身份默认主管，只读可见）；首次工作台请求会写入完整种子。
  await page.goto(
    `${WEB_BASE}/workbench/workspaces/${WORKSPACE_ID}/bots/clue-verification`,
  )
  await expect(
    page.getByRole('heading', { level: 1, name: /白云区太和镇疑似非法开采砂石线索/ }),
  ).toBeVisible()
  const panel = page.getByTestId('workbench-deliverables')
  if (!(await panel.isVisible())) {
    await page.getByTestId('workbench-deliverables-toggle').click()
  }
  await expect(panel).toBeVisible()
  await expect(panel.getByTestId('deliverable-switcher-trigger')).toContainText('核查材料')

  // 经已文档化存储键改写单条成果的最新版本正文（非法类型），不随机注入。
  const raw = await page.evaluate<string | null>(
    `window.localStorage.getItem(${JSON.stringify(WORKSPACE_KEY)})`,
  )
  expect(raw, '种子工作区键未写入').not.toBeNull()
  const parsed = JSON.parse(raw ?? '{}') as {
    data: { versions: Array<{ content: Record<string, unknown> }> }
  }
  parsed.data.versions[0]!.content['markdown'] = 123
  await page.evaluate(
    `window.localStorage.setItem(${JSON.stringify(WORKSPACE_KEY)}, ${JSON.stringify(JSON.stringify(parsed))})`,
  )

  await page.reload()
  await expect(
    page.getByRole('heading', { level: 1, name: /白云区太和镇疑似非法开采砂石线索/ }),
  ).toBeVisible()
  const reopenedPanel = page.getByTestId('workbench-deliverables')
  if (!(await reopenedPanel.isVisible())) {
    await page.getByTestId('workbench-deliverables-toggle').click()
  }
  await expect(reopenedPanel).toBeVisible()
  await expect(reopenedPanel.getByTestId('deliverable-switcher-trigger')).toContainText(
    '核查材料',
  )
  await expect(reopenedPanel.getByTestId('deliverable-corrupted-badge')).toContainText(
    '已损坏',
  )
  await expect(reopenedPanel.getByTestId('deliverable-corrupted')).toContainText(
    '本地成果数据已损坏',
  )
  await expect(page.getByTestId('business-shell')).toBeVisible()
})

function decodeBase32(input: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  const normalized = input.replace(/=+$/u, '').toUpperCase()
  let bits = 0
  let value = 0
  const bytes: number[] = []
  for (const char of normalized) {
    const index = alphabet.indexOf(char)
    if (index < 0) throw new Error('绑定页上的动态口令密钥不是 Base32')
    value = (value << 5) | index
    bits += 5
    if (bits >= 8) {
      bits -= 8
      bytes.push((value >>> bits) & 0xff)
    }
  }
  return Uint8Array.from(bytes)
}
