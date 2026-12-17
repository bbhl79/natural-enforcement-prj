// 工作台浏览器验收（#217）：断点两侧、抽屉与焦点、跳过链接、缩放/矮视口、长内容压力与减少动效。
import { expect, test, type Page } from '@playwright/test'
import { WEB_BASE } from '../common.js'
import { provisionFieldUser } from './provision.js'
import {
  RECORDS_KEY,
  SEED,
  activeElementInside,
  activeElementTestId,
  advanceClock,
  chooseDeliverable,
  computedStyle,
  expectActiveTestId,
  expectFocusRing,
  expectListReady,
  expectNoHorizontalOverflow,
  freezeClock,
  loginFirstTime,
  mutateStorageEnvelope,
  resumeClock,
  switchDemoActor,
  workspacePath,
  workspaceStorageKey,
} from './workbench-support.js'

const LONG_TITLE =
  '黄埔区新龙镇违法占用林地建设堆场历史遗留问题及多年度卫片图斑比对复核线索'
const LONG_BOT_NAME =
  '线索核查辅助与多源证据比对及法规适用性分析助手（超长名称压力夹具）'

async function buttonBox(page: Page, testId: string): Promise<{
  x: number
  y: number
  width: number
  height: number
}> {
  const box = await page.getByTestId(testId).boundingBox()
  expect(box, `${testId} 没有可见布局盒`).not.toBeNull()
  return box!
}

test('断点两侧 1200/1199 与 761/760、320：三栏/抽屉、跳过链接、焦点环与触控区', async ({ page }) => {
  test.setTimeout(300_000)
  const person = await provisionFieldUser(page, 20)
  await loginFirstTime(page, person)
  await expectListReady(page)
  await page.setViewportSize({ width: 1280, height: 800 })

  // 跳过链接：外壳 DOM 中首个可聚焦元素，平时隐藏、聚焦后可见，目标是带 tabindex=-1 的 main。
  const firstTabbableClass = await page.evaluate<string>(`(() => {
    const candidates = Array.from(
      document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]'),
    ).filter((el) => {
      if (el.tabIndex < 0 || el.hasAttribute('disabled') || el.closest('[inert]')) return false;
      const style = getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden';
    });
    return candidates[0]?.getAttribute('class') ?? '';
  })()`)
  expect(firstTabbableClass).toContain('ne-skip-link')
  // 重置顺序焦点起点到文档开头，再以 Tab 命中首个可聚焦元素（页面加载时 h1 会被主动聚焦）。
  await page.evaluate(`(() => {
    const body = document.body;
    body.tabIndex = -1;
    body.focus();
    body.removeAttribute('tabindex');
  })()`)
  await page.keyboard.press('Tab')
  const skip = page.locator('.ne-skip-link')
  await expect(skip).toBeFocused()
  const skipBox = await skip.boundingBox()
  expect(skipBox).not.toBeNull()
  expect(skipBox!.width).toBeGreaterThan(20)
  const href = (await skip.getAttribute('href')) ?? ''
  expect(href).toMatch(/^#ne-main-/)
  const mainInfo = await page.evaluate<string>(
    `(() => { const el = document.querySelector(${JSON.stringify(href)}); return el ? JSON.stringify({ tag: el.tagName, tabIndex: el.tabIndex }) : ''; })()`,
  )
  expect(JSON.parse(mainInfo) as { tag: string; tabIndex: number }).toEqual({
    tag: 'MAIN',
    tabIndex: -1,
  })
  await page.keyboard.press('Enter')
  await expect.poll(() => new URL(page.url()).hash).toBe(href)

  await switchDemoActor(page, 'handler1')
  const workspaceId = SEED.workspaceIds.d
  await page.goto(`${WEB_BASE}${workspacePath(workspaceId, 'clue-verification')}`)
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)
  await expectActiveTestId(page, 'workbench-title')

  // 桌面 1280：键盘 Tab 焦点环 2px brand offset 2 且不被裁切；开关焦点留开关。
  await page.keyboard.press('Tab')
  await expectActiveTestId(page, 'back-to-workbench')
  await expectFocusRing(page, '桌面页头「返回工作台」')
  await page.keyboard.press('Tab')
  await expectActiveTestId(page, 'workbench-deliverables-toggle')
  await expectFocusRing(page, '桌面「成果」开关')
  await page.keyboard.press('Space')
  const toggle = page.getByTestId('workbench-deliverables-toggle')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await expect(toggle).toBeFocused()
  const panel = page.getByTestId('workbench-deliverables')
  await expect(panel).toBeVisible()
  const railBox = await buttonBox(page, 'workbench-rail')
  const panelBox = await panel.boundingBox()
  expect(panelBox).not.toBeNull()
  expect(Math.round(railBox.width)).toBe(272)
  expect(panelBox!.width).toBeGreaterThanOrEqual(383)
  expect(panelBox!.width).toBeLessThanOrEqual(481)
  await page.keyboard.press('Space')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(panel).toHaveCount(0)
  await expect(toggle).toBeFocused()

  // 1200 边界：三栏并排，不出现抽屉入口。
  await page.setViewportSize({ width: 1200, height: 800 })
  await expect(page.getByTestId('workbench-left-drawer-trigger')).toHaveCount(0)
  await expect(page.getByTestId('workbench-rail')).toBeVisible()
  await toggle.click()
  await expect(page.getByTestId('workbench-deliverables')).toBeVisible()
  await toggle.click()
  await expect(page.getByTestId('workbench-deliverables')).toHaveCount(0)

  // 1199 边界：左右栏改抽屉，模态语义、背景 inert、焦点陷阱、Esc/遮罩/关闭归还。
  await page.setViewportSize({ width: 1199, height: 800 })
  const leftTrigger = page.getByTestId('workbench-left-drawer-trigger')
  await expect(leftTrigger).toBeVisible()
  await expect(page.getByTestId('workbench-rail')).toHaveCount(0)
  await expect(page.getByTestId('workbench-deliverables')).toHaveCount(0)
  await expect(toggle).toHaveText('成果（3）')
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')

  await leftTrigger.click()
  const leftDrawer = page.getByTestId('workbench-left-drawer')
  await expect(leftDrawer).toBeVisible()
  await expect(leftDrawer).toHaveAttribute('aria-modal', 'true')
  await expectActiveTestId(page, 'workbench-left-drawer-title')
  const backgroundInert = await page.evaluate<boolean>(
    "document.querySelector('.ne-workbench__workspace')?.hasAttribute('inert') === true && document.querySelector('.ne-shell__header')?.hasAttribute('inert') === true",
  )
  expect(backgroundInert).toBe(true)
  await page.keyboard.press('Tab')
  const ring = await expectFocusRing(page, '抽屉关闭按钮')
  expect(ring.text).toContain('关闭')
  for (let index = 0; index < 15; index += 1) {
    await page.keyboard.press('Tab')
    expect(await activeElementInside(page, 'workbench-left-drawer'), `Tab ${index} 逃出抽屉`).toBe(
      true,
    )
  }
  for (let index = 0; index < 5; index += 1) {
    await page.keyboard.press('Shift+Tab')
    expect(
      await activeElementInside(page, 'workbench-left-drawer'),
      `Shift+Tab ${index} 逃出抽屉`,
    ).toBe(true)
  }
  await page.keyboard.press('Escape')
  await expect(leftDrawer).toHaveCount(0)
  await expectActiveTestId(page, 'workbench-left-drawer-trigger')
  expect(
    await page.evaluate<boolean>(
      "document.querySelector('.ne-workbench__workspace')?.hasAttribute('inert') === false && document.querySelector('.ne-shell__header')?.hasAttribute('inert') === false",
    ),
  ).toBe(true)

  await leftTrigger.click()
  await expect(leftDrawer).toBeVisible()
  await page.getByTestId('workbench-left-drawer-backdrop').click()
  await expect(leftDrawer).toHaveCount(0)
  await expectActiveTestId(page, 'workbench-left-drawer-trigger')

  await leftTrigger.click()
  await expect(leftDrawer).toBeVisible()
  await expectActiveTestId(page, 'workbench-left-drawer-title')
  await leftDrawer.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(leftDrawer).toHaveCount(0)
  await expectActiveTestId(page, 'workbench-left-drawer-trigger')

  // 右抽屉：模态、焦点进入成果标题、Esc 关闭后归还「成果（n）」入口，不改写 URL。
  const urlBeforeDrawer = page.url()
  await toggle.click()
  const rightDrawer = page.getByTestId('workbench-right-drawer')
  await expect(rightDrawer).toBeVisible()
  await expect(rightDrawer).toHaveAttribute('aria-modal', 'true')
  await expectActiveTestId(page, 'workbench-deliverables-title')
  expect(
    await page.evaluate<boolean>(
      "document.querySelector('.ne-workbench__workspace')?.hasAttribute('inert') === true",
    ),
  ).toBe(true)
  await page.keyboard.press('Escape')
  await expect(rightDrawer).toHaveCount(0)
  await expectActiveTestId(page, 'workbench-deliverables-toggle')
  expect(page.url()).toBe(urlBeforeDrawer)

  // 跨断点：焦点位于已开左抽屉内时放大到桌面，抽屉关闭并聚焦中栏标题。
  await leftTrigger.click()
  await expect(leftDrawer).toBeVisible()
  await expectActiveTestId(page, 'workbench-left-drawer-title')
  await page.setViewportSize({ width: 1200, height: 800 })
  await expect(leftDrawer).toHaveCount(0)
  await expect(page.getByTestId('workbench-rail')).toBeVisible()
  await expectActiveTestId(page, 'workbench-title')

  // 761 / 760 边界与移动端触控区、间距、16px 输入。
  await page.setViewportSize({ width: 761, height: 800 })
  await expect(page.getByTestId('workbench-left-drawer-trigger')).toBeVisible()
  await expect(toggle).toHaveText('成果（3）')
  const narrowInput = await computedStyle(page, '[data-testid="workbench-conversation-input"]')
  expect(narrowInput.fontSize).toBe('16px')
  await expectNoHorizontalOverflow(page, '761px 工作区')

  await page.setViewportSize({ width: 760, height: 800 })
  await expectNoHorizontalOverflow(page, '760px 工作区')
  const gapInfo = await page.evaluate<string>(`(() => {
    const el = document.querySelector('.ne-workbench__ws-actions');
    if (!el) return '';
    const cs = getComputedStyle(el);
    return JSON.stringify({ rowGap: cs.rowGap, columnGap: cs.columnGap });
  })()`)
  expect(JSON.parse(gapInfo) as { rowGap: string; columnGap: string }).toEqual({
    rowGap: '8px',
    columnGap: '8px',
  })
  for (const testId of [
    'back-to-workbench',
    'workbench-left-drawer-trigger',
    'workbench-deliverables-toggle',
  ]) {
    const box = await buttonBox(page, testId)
    expect(box.width, `${testId} 触控宽`).toBeGreaterThanOrEqual(40)
    expect(box.height, `${testId} 触控高`).toBeGreaterThanOrEqual(40)
  }
  const mobileInput = await computedStyle(page, '[data-testid="workbench-conversation-input"]')
  expect(parseFloat(mobileInput.fontSize)).toBeGreaterThanOrEqual(16)
  await page.getByTestId('workbench-left-drawer-trigger').click()
  await expect(page.getByTestId('workbench-left-drawer')).toBeVisible()
  const drawerCloseBox = await page
    .getByTestId('workbench-left-drawer')
    .getByRole('button', { name: '关闭', exact: true })
    .boundingBox()
  expect(drawerCloseBox).not.toBeNull()
  expect(drawerCloseBox!.width).toBeGreaterThanOrEqual(40)
  expect(drawerCloseBox!.height).toBeGreaterThanOrEqual(40)
  const railButtonBox = await page.getByTestId('workbench-rail-bot-document-drafting').boundingBox()
  expect(railButtonBox).not.toBeNull()
  expect(railButtonBox!.height).toBeGreaterThanOrEqual(40)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('workbench-left-drawer')).toHaveCount(0)

  // 320 最小宽度：无页面横向溢出，顶部动作触控区仍可点，抽屉宽度符合约束。
  await page.setViewportSize({ width: 320, height: 844 })
  await expectNoHorizontalOverflow(page, '320px 工作区')
  for (const testId of [
    'back-to-workbench',
    'workbench-left-drawer-trigger',
    'workbench-deliverables-toggle',
  ]) {
    const box = await buttonBox(page, testId)
    expect(box.x, `${testId} 左边界`).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, `${testId} 右边界`).toBeLessThanOrEqual(320.5)
    expect(box.width, `${testId} 触控宽`).toBeGreaterThanOrEqual(40)
    expect(box.height, `${testId} 触控高`).toBeGreaterThanOrEqual(40)
  }
  const tinyInput = await computedStyle(page, '[data-testid="workbench-conversation-input"]')
  expect(parseFloat(tinyInput.fontSize)).toBeGreaterThanOrEqual(16)
  await page.getByTestId('workbench-left-drawer-trigger').click()
  const tinyLeftDrawer = page.getByTestId('workbench-left-drawer')
  await expect(tinyLeftDrawer).toBeVisible()
  const tinyLeftBox = await tinyLeftDrawer.boundingBox()
  expect(tinyLeftBox).not.toBeNull()
  expect(tinyLeftBox!.width).toBeLessThanOrEqual(Math.min(0.86 * 320, 300) + 1)
  await expectNoHorizontalOverflow(page, '320px 左抽屉')
  await page.keyboard.press('Escape')
  await expect(tinyLeftDrawer).toHaveCount(0)

  await toggle.click()
  const tinyRightDrawer = page.getByTestId('workbench-right-drawer')
  await expect(tinyRightDrawer).toBeVisible()
  const tinyRightBox = await tinyRightDrawer.boundingBox()
  expect(tinyRightBox).not.toBeNull()
  expect(tinyRightBox!.width).toBeLessThanOrEqual(Math.min(0.94 * 320, 420) + 1)
  await expectNoHorizontalOverflow(page, '320px 右抽屉')
  await page.keyboard.press('Escape')
  await expect(tinyRightDrawer).toHaveCount(0)
})

test('缩放与矮视口：640×400 与 320×200 无横向溢出，纵向滚动可达顶部入口和输入区', async ({
  page,
}) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 21)
  await loginFirstTime(page, person)
  await switchDemoActor(page, 'handler1')
  await page.goto(`${WEB_BASE}${workspacePath(SEED.workspaceIds.d, 'clue-verification')}`)
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)

  const checkViewport = async (width: number, height: number, label: string): Promise<void> => {
    await page.setViewportSize({ width, height })
    await expectNoHorizontalOverflow(page, label)
    const scrollable = await page.evaluate<boolean>(
      'document.documentElement.scrollHeight > window.innerHeight',
    )
    expect(scrollable, `${label} 应允许纵向滚动`).toBe(true)
    const overlap = await page.evaluate<boolean>(`(() => {
      const els = Array.from(document.querySelectorAll('.ne-workbench__ws-actions > *')).filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      });
      for (let i = 0; i < els.length; i += 1) {
        for (let j = i + 1; j < els.length; j += 1) {
          const a = els[i].getBoundingClientRect();
          const b = els[j].getBoundingClientRect();
          if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) return true;
        }
      }
      return false;
    })()`)
    expect(overlap, `${label} 页头动作重叠`).toBe(false)

    await page.evaluate('window.scrollTo(0, 0)')
    const back = page.getByTestId('back-to-workbench')
    await back.scrollIntoViewIfNeeded()
    await expect(back).toBeVisible()
    const backBox = await back.boundingBox()
    expect(backBox).not.toBeNull()
    expect(backBox!.y).toBeGreaterThanOrEqual(0)
    expect(backBox!.y + backBox!.height).toBeLessThanOrEqual(height + 1)

    const input = page.getByTestId('workbench-conversation-input')
    await input.scrollIntoViewIfNeeded()
    await expect(input).toBeVisible()
    if (width === 640) await input.fill('640×400 矮视口输入')
    const send = page
      .getByRole('region', { name: '对话' })
      .getByRole('button', { name: '发送', exact: true })
    await expect(send).toBeEnabled()
    await send.scrollIntoViewIfNeeded()
    const inputBox = await input.boundingBox()
    const sendBox = await send.boundingBox()
    expect(inputBox).not.toBeNull()
    expect(sendBox).not.toBeNull()
    for (const [name, box] of [
      ['输入区', inputBox!],
      ['发送按钮', sendBox!],
    ] as const) {
      expect(box.y, `${label} ${name} 顶部可见`).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height, `${label} ${name} 底部可见`).toBeLessThanOrEqual(height + 1)
      expect(box.x, `${label} ${name} 左边界`).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width, `${label} ${name} 右边界`).toBeLessThanOrEqual(width + 1)
    }
    expect(inputBox!.x + inputBox!.width).toBeLessThanOrEqual(sendBox!.x + 1)
    const inputStyle = await computedStyle(page, '[data-testid="workbench-conversation-input"]')
    expect(parseFloat(inputStyle.fontSize)).toBeGreaterThanOrEqual(16)
    expect(sendBox!.width).toBeGreaterThanOrEqual(40)
    expect(sendBox!.height).toBeGreaterThanOrEqual(40)
  }

  await checkViewport(640, 400, '640×400（200% 缩放）')
  await expect(page.getByTestId('workbench-conversation-input')).toHaveValue('640×400 矮视口输入')
  await checkViewport(320, 200, '320×200（400% 缩放）')
  await expect(page.getByTestId('workbench-conversation-input')).toHaveValue('640×400 矮视口输入')
})

test('390/320 长内容压力：长标题、长 Bot 名夹具、60 条对话、100 行要点表、成果编辑/版本/警示/切换', async ({
  page,
}) => {
  test.setTimeout(360_000)
  const person = await provisionFieldUser(page, 22)
  await loginFirstTime(page, person)
  await switchDemoActor(page, 'handler1')
  await page.setViewportSize({ width: 390, height: 844 })
  const workspaceId = SEED.workspaceIds.d
  await page.goto(`${WEB_BASE}${workspacePath(workspaceId, 'clue-verification')}`)
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)
  await expect(page.locator('.ne-workbench__message')).toHaveCount(20)

  // 文档化存储夹具：长线索标题 + 核查要点表最多 100 行。
  await mutateStorageEnvelope<{ clues: Array<{ id: string; title: string }> }>(
    page,
    RECORDS_KEY,
    (data) => {
      const clue = data.clues.find((item) => item.id === SEED.clueIds.d)
      if (!clue) throw new Error('种子线索 D 不在 records 中')
      clue.title = LONG_TITLE
    },
  )
  await mutateStorageEnvelope<{
    versions: Array<{ id: string; content: unknown }>
  }>(page, workspaceStorageKey(workspaceId), (data) => {
    const version = data.versions.find((item) => item.id === SEED.versionIds.d.pointsV2)
    if (!version) throw new Error('种子核查要点表 v2 不在工作区 D 中')
    version.content = {
      kind: 'table',
      template: 'verification_points',
      rows: Array.from({ length: 100 }, (_, index) => ({
        id: `row-${index + 1}`,
        item: `核查事项 ${index + 1}`,
        finding: `核查情况 ${index + 1}`,
        remark: `备注 ${index + 1}`,
      })),
    }
  })

  await page.reload()
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  const heading = page.getByTestId('workbench-title')
  await expect(heading).toHaveText(LONG_TITLE)
  await expect(heading).toHaveAttribute('title', LONG_TITLE)
  const headingStyle = await computedStyle(page, '[data-testid="workbench-title"]')
  expect(headingStyle.webkitLineClamp).toBe('2')
  await heading.focus()
  await expect(page.getByTestId('workbench-title-full')).toHaveText(LONG_TITLE)
  await page.evaluate('document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined')
  await expect(page.getByTestId('workbench-title-full')).toHaveCount(0)
  await heading.click()
  await expect(page.getByTestId('workbench-title-full')).toHaveText(LONG_TITLE)
  await expectNoHorizontalOverflow(page, '390px 长标题工作区')

  // 左抽屉：长工作区标题两行截断 + 全文可达；长 Bot 名夹具单行省略 + 徽标不被隐藏。
  await page.getByTestId('workbench-left-drawer-trigger').click()
  const leftDrawer = page.getByTestId('workbench-left-drawer')
  await expect(leftDrawer).toBeVisible()
  const railWorkspace = page.getByTestId(`workbench-rail-workspace-${workspaceId}`)
  const fullWorkspaceLabel = `${SEED.clueNos.d} ${LONG_TITLE}`
  await expect(railWorkspace).toHaveAttribute('title', fullWorkspaceLabel)
  await expect(railWorkspace).toHaveAttribute('aria-label', fullWorkspaceLabel)
  await railWorkspace.focus()
  await expect(page.getByTestId(`workbench-rail-workspace-full-${workspaceId}`)).toHaveText(
    fullWorkspaceLabel,
  )
  const railTitleStyle = await computedStyle(page, '.ne-workbench__rail-workspace-title')
  expect(railTitleStyle.webkitLineClamp).toBe('2')
  await page.evaluate('document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined')

  const draftingBot = page.getByTestId('workbench-rail-bot-document-drafting')
  // 种子 D 的文书起草辅助预置 failed 回复：按「生成中 > 失败警示 > 未读 > 草稿」显示失败徽标。
  await expect(page.getByTestId('workbench-rail-bot-status-document-drafting')).toHaveText('失败')
  await expect(page.getByTestId('workbench-rail-bot-status-document-drafting')).toHaveAttribute(
    'data-status',
    'failed',
  )
  await draftingBot.focus()
  await expect(page.getByTestId('workbench-rail-bot-full-document-drafting')).toHaveText(
    '文书起草辅助',
  )
  await page.evaluate('document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined')
  const botFixture = await page.evaluate<string>(`(() => {
    const button = document.querySelector('[data-testid="workbench-rail-bot-document-drafting"]');
    if (!button) return '';
    const name = button.querySelector('.ne-workbench__rail-bot-name');
    const badge = button.querySelector('[data-testid="workbench-rail-bot-status-document-drafting"]');
    name.textContent = ${JSON.stringify(LONG_BOT_NAME)};
    button.setAttribute('title', ${JSON.stringify(LONG_BOT_NAME)});
    button.setAttribute('aria-label', ${JSON.stringify(LONG_BOT_NAME)} + '，回复生成失败');
    if (badge) badge.setAttribute('aria-label', ${JSON.stringify(LONG_BOT_NAME)} + '：回复生成失败');
    const cs = getComputedStyle(name);
    const badgeStyle = badge ? getComputedStyle(badge) : null;
    const badgeRect = badge ? badge.getBoundingClientRect() : null;
    return JSON.stringify({
      whiteSpace: cs.whiteSpace,
      textOverflow: cs.textOverflow,
      overflow: cs.overflow,
      scrollWidth: name.scrollWidth,
      clientWidth: name.clientWidth,
      title: button.getAttribute('title'),
      ariaLabel: button.getAttribute('aria-label'),
      badgeText: badge ? (badge.textContent || '').trim() : '',
      badgeDisplay: badgeStyle ? badgeStyle.display : 'none',
      badgeWidth: badgeRect ? badgeRect.width : 0,
      badgeHeight: badgeRect ? badgeRect.height : 0,
    });
  })()`)
  const botStyle = JSON.parse(botFixture) as {
    whiteSpace: string
    textOverflow: string
    overflow: string
    scrollWidth: number
    clientWidth: number
    title: string
    ariaLabel: string
    badgeText: string
    badgeDisplay: string
    badgeWidth: number
    badgeHeight: number
  }
  expect(botStyle.whiteSpace).toBe('nowrap')
  expect(botStyle.textOverflow).toBe('ellipsis')
  expect(botStyle.overflow).toBe('hidden')
  expect(botStyle.scrollWidth).toBeGreaterThan(botStyle.clientWidth)
  expect(botStyle.title).toBe(LONG_BOT_NAME)
  expect(botStyle.ariaLabel).toContain(LONG_BOT_NAME)
  expect(botStyle.badgeText).toBe('失败')
  expect(botStyle.badgeDisplay).not.toBe('none')
  expect(botStyle.badgeWidth).toBeGreaterThan(0)
  expect(botStyle.badgeHeight).toBeGreaterThan(0)
  await expectNoHorizontalOverflow(page, '390px 左抽屉长文本')
  await leftDrawer.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(leftDrawer).toHaveCount(0)

  // 60 条历史对话：初始 20 条，加载更早保持视口锚点、焦点与滚动位置，直到没有更早消息。
  const messageAnchor = async (
    messageId?: string,
  ): Promise<{ id: string; top: number; scrollTop: number; count: number }> => {
    const raw = await page.evaluate<string>(`(() => {
      const container = document.querySelector('.ne-workbench__messages');
      if (!container) return '';
      const first = ${messageId ? `document.querySelector('.ne-workbench__messages [data-message-id="${messageId}"]')` : `container.querySelector('.ne-workbench__message')`};
      if (!first) return '';
      const cr = container.getBoundingClientRect();
      const fr = first.getBoundingClientRect();
      return JSON.stringify({
        id: first.getAttribute('data-message-id'),
        top: fr.top - cr.top,
        scrollTop: container.scrollTop,
        count: container.querySelectorAll('.ne-workbench__message').length,
      });
    })()`)
    return JSON.parse(raw) as { id: string; top: number; scrollTop: number; count: number }
  }
  const clickLoadEarlier = async (): Promise<void> => {
    const clicked = await page.evaluate<boolean>(`(() => {
      const button = document.querySelector('[data-testid="workbench-load-earlier"]');
      if (!button) return false;
      button.focus({ preventScroll: true });
      button.click();
      return true;
    })()`)
    expect(clicked).toBe(true)
  }
  await expect
    .poll(() =>
      page.evaluate<number>(
        "(() => { const el = document.querySelector('.ne-workbench__messages'); return el ? el.scrollTop : -1; })()",
      ),
    )
    .toBeGreaterThan(0)
  const initialAnchor = await messageAnchor()
  expect(initialAnchor.count).toBe(20)
  await clickLoadEarlier()
  await expect(page.locator('.ne-workbench__message')).toHaveCount(40)
  const anchorId = initialAnchor.id
  await expect
    .poll(async () => {
      const next = await messageAnchor(anchorId)
      return {
        stable: Math.abs(next.top - initialAnchor.top) <= 2,
        scrolled: next.scrollTop > initialAnchor.scrollTop,
      }
    })
    .toEqual({ stable: true, scrolled: true })
  expect(await activeElementTestId(page)).toBe('workbench-load-earlier')

  const secondAnchor = await messageAnchor(anchorId)
  await clickLoadEarlier()
  await expect(page.locator('.ne-workbench__message')).toHaveCount(60)
  await expect
    .poll(async () => {
      const next = await messageAnchor(anchorId)
      return {
        stable: Math.abs(next.top - secondAnchor.top) <= 2,
        scrolled: next.scrollTop > secondAnchor.scrollTop,
      }
    })
    .toEqual({ stable: true, scrolled: true })
  const loadEarlier = page.getByTestId('workbench-load-earlier')
  await expect(loadEarlier).toHaveText('没有更早的消息了')
  await expect(loadEarlier).toHaveAttribute('aria-disabled', 'true')
  await expectNoHorizontalOverflow(page, '390px 60 条对话')

  // 右抽屉：100 行核查要点表以卡片降级展示并可编辑；Markdown 编辑、版本列表、草稿警示与切换器可用。
  const toggle = page.getByTestId('workbench-deliverables-toggle')
  await toggle.click()
  const rightDrawer = page.getByTestId('workbench-right-drawer')
  await expect(rightDrawer).toBeVisible()
  await expectActiveTestId(page, 'workbench-deliverables-title')
  const panel = page.getByTestId('workbench-deliverables')
  await chooseDeliverable(panel, SEED.deliverableIds.d.points)
  await expect(panel.getByTestId('deliverable-title')).toHaveText('核查要点表')
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v2')
  const pointsPreview = panel.getByTestId('verification-points-preview')
  await expect(pointsPreview).toHaveAttribute('data-layout', 'cards')
  await expect(pointsPreview.locator('li')).toHaveCount(100)
  await expect(pointsPreview.locator('table')).toHaveCount(0)
  await expectNoHorizontalOverflow(page, '390px 100 行要点表预览')
  await panel.getByTestId('deliverable-edit-button').click()
  const tableEditor = panel.getByTestId('verification-points-editor')
  await expect(tableEditor.getByTestId('table-editor-row-1')).toBeVisible()
  await expect(tableEditor.locator('[data-testid^="table-editor-row-"]')).toHaveCount(100)
  await expect(panel.getByTestId('table-add-row')).toBeDisabled()
  await expect(panel.getByText('已达到 100 行上限')).toBeVisible()
  const tableInputStyle = await computedStyle(
    page,
    '[data-testid="verification-points-editor"] input',
  )
  expect(parseFloat(tableInputStyle.fontSize)).toBeGreaterThanOrEqual(16)
  await expectNoHorizontalOverflow(page, '390px 100 行要点表编辑')

  await chooseDeliverable(panel, SEED.deliverableIds.d.material)
  await expect(panel.getByTestId('deliverable-title')).toHaveText('核查材料')
  await expect(panel.getByTestId('deliverable-version')).toHaveText('v3')
  await expect(panel.getByTestId('deliverable-preview')).toContainText('核查要点')
  await panel.getByTestId('deliverable-edit-button').click()
  await page.evaluate(`(() => {
    const original = Storage.prototype.setItem;
    window.__neOriginalSetItem = original;
    Storage.prototype.setItem = function (key, value) {
      if (String(key).includes(':drafts')) {
        throw new DOMException('quota exceeded', 'QuotaExceededError');
      }
      return original.call(this, key, value);
    };
  })()`)
  const markdownEditor = panel.getByLabel('Markdown 正文')
  await markdownEditor.fill('# 核查材料\n\n草稿暂存失败时内容仍留在内存编辑态。')
  const draftWarning = panel.getByTestId('deliverable-draft-save-warning')
  await expect(draftWarning).toBeVisible()
  await expect(draftWarning).toHaveText('草稿暂存失败，刷新页面将丢失当前修改')
  await expect(markdownEditor).toHaveValue('# 核查材料\n\n草稿暂存失败时内容仍留在内存编辑态。')
  await expect(panel.getByTestId('deliverable-versions')).toBeVisible()
  await expect(panel.locator('[data-testid^="deliverable-version-row-"]')).toHaveCount(3)
  await expect(panel.getByTestId('deliverable-switcher-trigger')).toContainText('核查材料')
  await expect(panel.getByTestId('deliverable-recovery-actions')).toBeVisible()
  await expectNoHorizontalOverflow(page, '390px Markdown 编辑与警示')

  // 320 最小宽度下同一长内容夹具仍可用且无页面横向滚动。
  await page.setViewportSize({ width: 320, height: 844 })
  await expect(draftWarning).toBeVisible()
  await expect(panel.getByTestId('deliverable-switcher-trigger')).toContainText('核查材料')
  await expect(panel.getByTestId('deliverable-versions')).toBeVisible()
  await expectNoHorizontalOverflow(page, '320px Markdown 编辑与警示')
  const tinyRightBox = await rightDrawer.boundingBox()
  expect(tinyRightBox).not.toBeNull()
  expect(tinyRightBox!.width).toBeLessThanOrEqual(Math.min(0.94 * 320, 420) + 1)

  await chooseDeliverable(panel, SEED.deliverableIds.d.points)
  await expect(panel.getByTestId('verification-points-preview')).toHaveAttribute(
    'data-layout',
    'cards',
  )
  await expect(panel.getByTestId('verification-points-preview').locator('li')).toHaveCount(100)
  await expectNoHorizontalOverflow(page, '320px 100 行要点表预览')
  await panel.getByTestId('deliverable-edit-button').click()
  await expect(
    panel.getByTestId('verification-points-editor').locator('[data-testid^="table-editor-row-"]'),
  ).toHaveCount(100)
  await expectNoHorizontalOverflow(page, '320px 100 行要点表编辑')
  await panel.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(rightDrawer).toHaveCount(0)
  await expect(heading).toBeVisible()
  await expectNoHorizontalOverflow(page, '320px 长标题工作区')
  await page.getByTestId('workbench-left-drawer-trigger').click()
  await expect(leftDrawer).toBeVisible()
  await expectNoHorizontalOverflow(page, '320px 左抽屉')
  await leftDrawer.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(leftDrawer).toHaveCount(0)
})

test('prefers-reduced-motion：关闭平滑滚动、流式动画、抽屉与弹窗过渡，流式仍正常更新', async ({
  page,
}) => {
  test.setTimeout(240_000)
  const person = await provisionFieldUser(page, 23)
  await loginFirstTime(page, person)
  await switchDemoActor(page, 'handler1')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(`${WEB_BASE}${workspacePath(SEED.workspaceIds.d, 'clue-verification')}`)
  await expect(page.getByTestId('workbench-workspace')).toBeVisible()
  await expect(page.getByTestId('workbench-title')).toHaveText(SEED.titles.d)
  await expect(page.locator('.ne-workbench__message')).toHaveCount(20)

  const scrollBehavior = await page.evaluate<string>(`(() => {
    const html = getComputedStyle(document.documentElement).scrollBehavior;
    const messages = document.querySelector('.ne-workbench__messages');
    return JSON.stringify({ html, messages: messages ? getComputedStyle(messages).scrollBehavior : '' });
  })()`)
  expect(JSON.parse(scrollBehavior) as { html: string; messages: string }).toEqual({
    html: 'auto',
    messages: 'auto',
  })

  await freezeClock(page)
  const conversation = page.getByTestId('workbench-conversation')
  await conversation.getByTestId('workbench-conversation-input').fill('这条线索需要重点核查哪些要点？')
  await conversation.getByRole('button', { name: '发送', exact: true }).click()
  await expect(conversation).toHaveAttribute('data-generation-status', 'streaming')
  const dot = conversation.locator('.ne-workbench__streaming-dot')
  await expect(dot).toBeVisible()
  const dotStyle = await computedStyle(page, '.ne-workbench__streaming-dot')
  expect(dotStyle.animationName).toBe('none')
  await advanceClock(page, 250)
  const assistant = conversation.locator('.ne-workbench__message--assistant').last()
  await expect(assistant).toContainText('建议重点核查以下要点')
  await conversation.getByRole('button', { name: '停止', exact: true }).click()
  await expect(conversation).toHaveAttribute('data-generation-status', 'idle')
  await expect(assistant).toHaveAttribute('data-reply-status', 'stopped')
  await resumeClock(page)

  // 抽屉与 AntD 弹窗过渡关闭。
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByTestId('workbench-left-drawer-trigger').click()
  const leftDrawer = page.getByTestId('workbench-left-drawer')
  await expect(leftDrawer).toBeVisible()
  const drawerMotion = await computedStyle(page, '.ne-workbench__drawer-layer')
  expect(drawerMotion.animationName).toBe('none')
  expect(Number.parseFloat(drawerMotion.transitionDuration)).toBeLessThanOrEqual(0.001)
  await page.keyboard.press('Escape')
  await expect(leftDrawer).toHaveCount(0)

  await page.getByTestId('workbench-demo-data-trigger').click()
  await expect(page.getByTestId('workbench-demo-data-dialog')).toBeVisible()
  const modalMotion = await computedStyle(page, '.ant-modal')
  expect(modalMotion.animationName).toBe('none')
  expect(Number.parseFloat(modalMotion.transitionDuration)).toBeLessThanOrEqual(0.001)
})
