// 同一名三员连续两次交给页面（#182 遗留）。
//
// 页面接手会话时会自己发一次 POST /auth/refresh 把会话恢复出来，服务端随即轮换
// 刷新 Cookie，并把刚用过的那枚记成 previousRefreshHash。同一枚刷新 Cookie 再交
// 一次，页面恢复会话的那次刷新就会被当成重放：服务端结束那条会话并回 401，
// 页面掉回登录页。
//
// 帮手因此在会话缓存里记下「这枚刷新 Cookie 已经交给过页面」，再交之前换一条
// 新会话：页面仍在会话里，上一条会话也不会被重放保护结束。
import { expect, test, type Page } from '@playwright/test'
import { API_BASE, WEB_BASE } from '../common.js'
import { seedAdminSession } from './seed-admin.js'

test('同一名三员第二次交给页面时页面仍在会话里，上一条会话也没被结束', async ({ page }) => {
  // 会话可能要现建（动态口令一格一格用），给足时间。
  test.slow()

  const first = await seedAdminSession(page, 'sysadmin', { browser: true })
  await openAdmin(page)

  // 第二次交给页面：这时缓存里那枚刷新 Cookie 已经被服务端轮换过。
  const second = await seedAdminSession(page, 'sysadmin', { browser: true })
  await openAdmin(page)

  // 页面仍持会话，没有被踢回登录页。
  await expect(page.getByTestId('admin-session-bar')).toBeVisible({ timeout: 15_000 })
  // 上一条会话没有被重放保护结束。
  expect(await statusOfMe(page, first.accessToken)).toBe(200)
  expect(await statusOfMe(page, second.accessToken)).toBe(200)
})

/** 页面接手帮手建好的管理会话：刷新 Cookie 在这个浏览器上下文里，落地后自己恢复会话。 */
async function openAdmin(page: Page): Promise<void> {
  await page.goto(`${WEB_BASE}/admin`)
}

async function statusOfMe(page: Page, accessToken: string): Promise<number> {
  const response = await page.request.get(`${API_BASE}/auth/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  })
  return response.status()
}
