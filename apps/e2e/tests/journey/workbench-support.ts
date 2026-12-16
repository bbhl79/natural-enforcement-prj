// 工作台浏览器验收共享帮手（#217）：
// - 真实业务账号首次登录（强制改密 + 绑定动态口令 + 恢复码继续）；
// - 演示身份切换、弹窗单选/下拉、右栏成果操作与下载；
// - 文档化演示存储键读写（只改写文档化键做夹具，不碰实现内部）；
// - 响应式计算样式、WCAG 对比度、焦点环/横向溢出断言。
import { readFile } from 'node:fs/promises'
import { expect, type Locator, type Page } from '@playwright/test'
import { totp } from '@ne/auth-testkit'
import { WEB_BASE } from '../common.js'
import type { ProvisionedPerson } from './provision.js'

export const NEXT_PASSWORD = 'Field-Pass2!'

export const SEED = {
  actorIds: {
    supervisor: 'a0000000-0000-4000-8000-000000000001',
    handler1: 'a0000000-0000-4000-8000-000000000002',
    handler2: 'a0000000-0000-4000-8000-000000000003',
  },
  actorLabels: {
    supervisor: '林海涛（主管）',
    handler1: '周敏（办案人员）',
    handler2: '吴磊（办案人员）',
  },
  clueIds: {
    a: 'b0000000-0000-4000-8000-000000000001',
    b: 'b0000000-0000-4000-8000-000000000002',
    c: 'b0000000-0000-4000-8000-000000000003',
    d: 'b0000000-0000-4000-8000-000000000004',
    e: 'b0000000-0000-4000-8000-000000000005',
    f1: 'b0000000-0000-4000-8000-000000000006',
    f2: 'b0000000-0000-4000-8000-000000000007',
  },
  caseIds: {
    e: 'c0000000-0000-4000-8000-000000000001',
  },
  workspaceIds: {
    c: 'd0000000-0000-4000-8000-000000000001',
    d: 'd0000000-0000-4000-8000-000000000002',
    e: 'd0000000-0000-4000-8000-000000000003',
    f2: 'd0000000-0000-4000-8000-000000000004',
  },
  deliverableIds: {
    c: { material: 'f1000000-0000-4000-8000-000000000001' },
    e: { material: 'f1000000-0000-4000-8000-000000000002' },
    f2: { material: 'f1000000-0000-4000-8000-000000000003' },
    d: {
      material: 'f1000000-0000-4000-8000-000000000004',
      points: 'f1000000-0000-4000-8000-000000000005',
      filingForm: 'f1000000-0000-4000-8000-000000000006',
    },
  },
  versionIds: {
    c: { materialV1: 'f2000000-0000-4000-8000-000000000001' },
    e: { materialV1: 'f2000000-0000-4000-8000-000000000002' },
    f2: { materialV1: 'f2000000-0000-4000-8000-000000000003' },
    d: {
      materialV1: 'f2000000-0000-4000-8000-000000000004',
      materialV2: 'f2000000-0000-4000-8000-000000000005',
      materialV3: 'f2000000-0000-4000-8000-000000000006',
      pointsV1: 'f2000000-0000-4000-8000-000000000007',
      pointsV2: 'f2000000-0000-4000-8000-000000000008',
      filingFormV1: 'f2000000-0000-4000-8000-000000000009',
      filingFormV2: 'f2000000-0000-4000-8000-000000000010',
    },
  },
  clueNos: {
    a: 'XS-2026-0001',
    b: 'XS-2026-0002',
    c: 'XS-2026-0003',
    d: 'XS-2026-0004',
    e: 'XS-2026-0005',
    f1: 'XS-2026-0006',
    f2: 'XS-2026-0007',
  },
  caseNos: {
    e: 'AJ-2026-0001',
  },
  titles: {
    a: '越秀区流花街道违法占用耕地建设厂房线索',
    b: '海珠区南洲街道居民反映夜间施工噪声扰民线索',
    c: '白云区太和镇疑似非法开采砂石线索',
    d: '黄埔区新龙镇违法占用林地建设堆场线索',
    eClue: '番禺区石碁镇非法采砂案线索',
    eCase: '番禺区石碁镇非法采砂案',
  },
  dMaterialV3CreatedAt: '2026-03-01T05:00:00.000Z',
  dMaterialV2CreatedAt: '2026-02-24T03:00:00.000Z',
  dPointsV2CreatedAt: '2026-03-03T04:00:00.000Z',
} as const

export const BOT_IDS = ['clue-verification', 'document-drafting', 'regulation-search'] as const
export type WorkbenchBotId = (typeof BOT_IDS)[number]

export const STORAGE_PREFIX = 'ne:workbench-demo:v1:'
export const DEMO_ACTOR_KEY = 'ne:workbench-demo-actor'
export const BUSINESS_RETURN_TO_KEY = 'ne:auth:return-to:business'
export const META_KEY = `${STORAGE_PREFIX}meta`
export const RECORDS_KEY = `${STORAGE_PREFIX}records`

export function workspaceStorageKey(workspaceId: string): string {
  return `${STORAGE_PREFIX}workspace:${workspaceId}`
}

export function userPrefsStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}user:${userId}:prefs`
}

export function userDraftsStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}user:${userId}:drafts`
}

export function userUnreadStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}user:${userId}:unread`
}

export function scrollStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}scroll:${userId}`
}

export function listContextStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}list-context:${userId}`
}

export function recentViewedStorageKey(userId: string): string {
  return `${STORAGE_PREFIX}list-context:${userId}:recent-viewed`
}

export function cluePath(clueId: string): string {
  return `/workbench/clues/${clueId}`
}

export function workspacePath(workspaceId: string, botId?: WorkbenchBotId): string {
  return botId
    ? `/workbench/workspaces/${workspaceId}/bots/${botId}`
    : `/workbench/workspaces/${workspaceId}`
}

export function decodeBase32(input: string): Uint8Array {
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

/** 已在登录页（含深链替换到登录页）时走完完整首次登录流程。 */
export async function completeFirstLogin(
  page: Page,
  person: ProvisionedPerson,
  options: { newPassword?: string } = {},
): Promise<void> {
  await expect(page.getByTestId('login-form')).toBeVisible()
  await page.getByTestId('login-name').fill(person.loginName)
  await page.getByTestId('login-password').fill(person.password)
  await page.getByTestId('login-submit').click()
  await expect(page).toHaveURL(/\/login\/password$/)
  await page.getByTestId('login-new-password').fill(options.newPassword ?? NEXT_PASSWORD)
  await page.getByTestId('login-password-submit').click()
  await expect(page).toHaveURL(/\/login\/bind$/)
  const secret = (await page.getByTestId('login-totp-secret').innerText()).trim()
  await page.getByTestId('login-bind-totp').fill(totp(decodeBase32(secret), Date.now()))
  await page.getByTestId('login-bind-submit').click()
  await expect(page).toHaveURL(/\/login\/recovery-codes$/)
  await page.getByTestId('recovery-codes-continue').click()
  await expect(page.getByTestId('business-shell')).toBeVisible()
}

export async function loginFirstTime(
  page: Page,
  person: ProvisionedPerson,
  options: { newPassword?: string } = {},
): Promise<void> {
  await page.goto(`${WEB_BASE}/login`)
  await completeFirstLogin(page, person, options)
}

export async function switchDemoActor(page: Page, actorKey: keyof typeof SEED.actorLabels): Promise<void> {
  const label = SEED.actorLabels[actorKey]
  const switcher = page.getByTestId('workbench-actor-switcher')
  await expect(switcher).toBeVisible()
  await switcher.getByText(label, { exact: true }).click()
  await expect(switcher.getByRole('radio', { name: label })).toBeChecked()
  await expect
    .poll(async () => {
      const raw = await sessionStorageValue(page, DEMO_ACTOR_KEY)
      // 新标签页 / 未写入时缺省即默认主管（WB-STORE-05），点击已选中的默认主管不会触发 onChange。
      if (raw === null && actorKey === 'supervisor') return SEED.actorIds[actorKey]
      return raw
    })
    .toBe(SEED.actorIds[actorKey])
}

export function chooseRadio(dialog: Locator, text: string): Locator {
  return dialog.locator('.ant-radio-wrapper').filter({ hasText: text }).first()
}

export async function clickRadio(dialog: Locator, text: string): Promise<void> {
  const wrapper = chooseRadio(dialog, text)
  await expect(wrapper).toBeVisible()
  await wrapper.click()
  await expect(wrapper.locator('input[type="radio"]')).toBeChecked()
}

export async function chooseSelectOption(
  page: Page,
  combobox: Locator,
  label: string,
): Promise<void> {
  await combobox.click()
  const option = page.locator('.ant-select-item-option:visible').filter({ hasText: label }).first()
  await expect(option).toBeVisible()
  await option.click()
}

export async function openDeliverablesPanel(page: Page): Promise<Locator> {
  const panel = page.getByTestId('workbench-deliverables')
  if (!(await panel.isVisible())) {
    await page.getByTestId('workbench-deliverables-toggle').click()
  }
  await expect(panel).toBeVisible()
  return panel
}

export async function chooseDeliverable(panel: Locator, deliverableId: string): Promise<void> {
  await panel.getByTestId('deliverable-switcher-trigger').click()
  const list = panel.getByTestId('deliverable-switcher-list')
  await expect(list).toBeVisible()
  await panel.getByTestId(`deliverable-option-${deliverableId}`).click()
  await expect(list).toBeHidden()
}

export async function expectNoHorizontalOverflow(page: Page, where: string): Promise<void> {
  const overflow = await page.evaluate<number>(
    'Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0) - window.innerWidth',
  )
  expect(overflow, `${where} 横向溢出 ${overflow}px`).toBeLessThanOrEqual(0)
}

export async function scrollTopOf(page: Page, selector: string): Promise<number> {
  return page.evaluate<number>(
    `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? el.scrollTop : -1; })()`,
  )
}

export async function readLocalStorage(page: Page, key: string): Promise<string | null> {
  return page.evaluate<string | null>(
    `window.localStorage.getItem(${JSON.stringify(key)})`,
  )
}

export async function writeLocalStorage(page: Page, key: string, value: string): Promise<void> {
  await page.evaluate(
    `window.localStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`,
  )
}

export async function removeLocalStorage(page: Page, key: string): Promise<void> {
  await page.evaluate(`window.localStorage.removeItem(${JSON.stringify(key)})`)
}

export async function sessionStorageValue(page: Page, key: string): Promise<string | null> {
  return page.evaluate<string | null>(
    `window.sessionStorage.getItem(${JSON.stringify(key)})`,
  )
}

export async function writeSessionStorage(page: Page, key: string, value: string): Promise<void> {
  await page.evaluate(
    `window.sessionStorage.setItem(${JSON.stringify(key)}, ${JSON.stringify(value)})`,
  )
}

export async function removeSessionStorage(page: Page, key: string): Promise<void> {
  await page.evaluate(`window.sessionStorage.removeItem(${JSON.stringify(key)})`)
}

export async function storageKeys(page: Page, area: 'local' | 'session'): Promise<string[]> {
  const store = area === 'local' ? 'localStorage' : 'sessionStorage'
  return page.evaluate<string[]>(
    `Array.from({ length: window.${store}.length }, (_, index) => window.${store}.key(index) || '')`,
  )
}

export interface DemoEnvelope<T> {
  schemaVersion: number
  revision: number
  updatedAt: string
  data: T
}

export async function mutateStorageEnvelope<T>(
  page: Page,
  key: string,
  mutate: (data: T) => void,
): Promise<DemoEnvelope<T>> {
  const raw = await readLocalStorage(page, key)
  if (raw === null) throw new Error(`本地存储缺少文档化键 ${key}`)
  const envelope = JSON.parse(raw) as DemoEnvelope<T>
  mutate(envelope.data)
  envelope.revision = (envelope.revision ?? 0) + 1
  envelope.updatedAt = new Date().toISOString()
  await writeLocalStorage(page, key, JSON.stringify(envelope))
  return envelope
}

export async function readJsonStorage<T>(page: Page, key: string): Promise<T | null> {
  const raw = await readLocalStorage(page, key)
  return raw === null ? null : (JSON.parse(raw) as T)
}

export async function readDemoData<T>(
  page: Page,
  key: string,
): Promise<T> {
  const envelope = await readJsonStorage<DemoEnvelope<T>>(page, key)
  if (envelope === null) throw new Error(`本地存储缺少文档化键 ${key}`)
  return envelope.data
}

export interface Rgb {
  r: number
  g: number
  b: number
  a: number
}

export function parseCssColor(raw: string): Rgb {
  const match = /rgba?\(([^)]+)\)/i.exec(raw)
  if (!match) throw new Error(`无法解析颜色：${raw}`)
  const parts = match[1]!
    .split(/[,/\s]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(Number)
  return {
    r: parts[0] ?? 0,
    g: parts[1] ?? 0,
    b: parts[2] ?? 0,
    a: parts[3] ?? 1,
  }
}

export function rgbTuple(color: Rgb): [number, number, number] {
  return [color.r, color.g, color.b]
}

export function relativeLuminance(color: Rgb): number {
  const channel = (value: number): number => {
    const s = value / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b)
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a)
  const l2 = relativeLuminance(b)
  const high = Math.max(l1, l2)
  const low = Math.min(l1, l2)
  return (high + 0.05) / (low + 0.05)
}

export interface StyleSnapshot {
  exists: boolean
  color: string
  backgroundColor: string
  foreground: Rgb
  effectiveBackground: Rgb
  borderTopColor: string
  borderTopWidth: string
  outlineWidth: string
  outlineStyle: string
  outlineColor: string
  outlineOffset: string
  boxShadow: string
  fontSize: string
  fontWeight: string
  lineHeight: string
  whiteSpace: string
  textOverflow: string
  overflow: string
  animationName: string
  animationDuration: string
  transitionDuration: string
  scrollBehavior: string
  webkitLineClamp: string
  width: number
  height: number
}

export async function computedStyle(page: Page, selector: string): Promise<StyleSnapshot> {
  return page.evaluate<StyleSnapshot>(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) {
      return {
        exists: false,
        color: '', backgroundColor: '', foreground: { r: 0, g: 0, b: 0, a: 1 },
        effectiveBackground: { r: 255, g: 255, b: 255, a: 1 },
        borderTopColor: '', borderTopWidth: '', outlineWidth: '', outlineStyle: '',
        outlineColor: '', outlineOffset: '', boxShadow: '', fontSize: '', fontWeight: '',
        lineHeight: '', whiteSpace: '', textOverflow: '', overflow: '',
        animationName: '', animationDuration: '', transitionDuration: '', scrollBehavior: '',
        webkitLineClamp: '', width: 0, height: 0,
      };
    }
    const parse = (raw) => {
      const match = /rgba?\\(([^)]+)\\)/i.exec(raw || '');
      if (!match) return { r: 0, g: 0, b: 0, a: 0 };
      const parts = match[1].split(/[,/\\s]+/).map((part) => Number(part.trim())).filter((value) => Number.isFinite(value));
      return { r: parts[0] || 0, g: parts[1] || 0, b: parts[2] || 0, a: parts.length > 3 ? parts[3] : 1 };
    };
    const blend = (top, bottom) => ({
      r: top.r * top.a + bottom.r * (1 - top.a),
      g: top.g * top.a + bottom.g * (1 - top.a),
      b: top.b * top.a + bottom.b * (1 - top.a),
      a: 1,
    });
    const cs = getComputedStyle(el);
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      const bg = parse(getComputedStyle(node).backgroundColor);
      if (bg.a > 0) layers.push(bg);
    }
    let background = { r: 255, g: 255, b: 255, a: 1 };
    for (let index = layers.length - 1; index >= 0; index -= 1) {
      background = blend(layers[index], background);
    }
    const fgRaw = parse(cs.color);
    const foreground = fgRaw.a < 1 ? blend(fgRaw, background) : { r: fgRaw.r, g: fgRaw.g, b: fgRaw.b, a: 1 };
    const rect = el.getBoundingClientRect();
    return {
      exists: true,
      color: cs.color,
      backgroundColor: cs.backgroundColor,
      foreground,
      effectiveBackground: background,
      borderTopColor: cs.borderTopColor,
      borderTopWidth: cs.borderTopWidth,
      outlineWidth: cs.outlineWidth,
      outlineStyle: cs.outlineStyle,
      outlineColor: cs.outlineColor,
      outlineOffset: cs.outlineOffset,
      boxShadow: cs.boxShadow,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      lineHeight: cs.lineHeight,
      whiteSpace: cs.whiteSpace,
      textOverflow: cs.textOverflow,
      overflow: cs.overflow,
      animationName: cs.animationName,
      animationDuration: cs.animationDuration,
      transitionDuration: cs.transitionDuration,
      scrollBehavior: cs.scrollBehavior,
      webkitLineClamp: cs.webkitLineClamp || cs.getPropertyValue('-webkit-line-clamp') || '',
      width: rect.width,
      height: rect.height,
    };
  })()`)
}

export const TOKEN_RGB = {
  brand: { r: 47, g: 107, b: 94, a: 1 },
  brandStrong: { r: 31, g: 78, b: 68, a: 1 },
  brandSoft: { r: 232, g: 240, b: 237, a: 1 },
  page: { r: 245, g: 247, b: 246, a: 1 },
  surface: { r: 255, g: 255, b: 255, a: 1 },
  textSecondary: { r: 76, g: 91, b: 87, a: 1 },
  textMuted: { r: 88, g: 102, b: 97, a: 1 },
  warning: { r: 135, g: 88, b: 16, a: 1 },
} as const

export async function expectContrast(
  page: Page,
  selector: string,
  label: string,
  minimum: number,
): Promise<{ snapshot: StyleSnapshot; ratio: number }> {
  const snapshot = await computedStyle(page, selector)
  expect(snapshot.exists, `${label} 元素不存在：${selector}`).toBe(true)
  const ratio = contrastRatio(snapshot.foreground, snapshot.effectiveBackground)
  expect(
    ratio,
    `${label} 对比度 ${ratio.toFixed(2)} 低于 ${minimum}（前景 ${snapshot.color}，合成底色 rgb(${snapshot.effectiveBackground.r}, ${snapshot.effectiveBackground.g}, ${snapshot.effectiveBackground.b})）`,
  ).toBeGreaterThanOrEqual(minimum)
  return { snapshot, ratio }
}

export interface FocusRingSnapshot {
  tag: string
  testId: string | null
  text: string
  outlineWidth: string
  outlineStyle: string
  outlineColor: string
  outlineOffset: string
  clipped: boolean
  clippingAncestor: string | null
  rect: { left: number; right: number; top: number; bottom: number }
  viewport: { width: number; height: number }
}

export async function focusRingSnapshot(page: Page): Promise<FocusRingSnapshot> {
  return page.evaluate<FocusRingSnapshot>(`(() => {
    const el = document.activeElement;
    if (!el) throw new Error('当前没有焦点元素');
    const cs = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    let clipped = false;
    let clippingAncestor = null;
    // position: fixed 的元素会脱离非包含块祖先的 overflow 裁剪（如满屏抽屉层及其外壳）。
    let fixedBranch = cs.position === 'fixed';
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const ps = getComputedStyle(parent);
      const fixedContainingBlock =
        ps.transform !== 'none' ||
        ps.perspective !== 'none' ||
        ps.filter !== 'none' ||
        (ps.backdropFilter && ps.backdropFilter !== 'none') ||
        /(paint|layout|strict|content)/.test(ps.contain || '') ||
        /transform|perspective|filter/.test(ps.willChange || '');
      if (fixedBranch && !fixedContainingBlock) continue;
      fixedBranch = false;
      const overflow = (ps.overflow || '') + (ps.overflowX || '') + (ps.overflowY || '');
      if (/(hidden|auto|scroll|clip)/.test(overflow)) {
        const pr = parent.getBoundingClientRect();
        if (
          rect.left - 2 < pr.left - 0.5 ||
          rect.right + 2 > pr.right + 0.5 ||
          rect.top - 2 < pr.top - 0.5 ||
          rect.bottom + 2 > pr.bottom + 0.5
        ) {
          clipped = true;
          clippingAncestor = parent.getAttribute('data-testid') || parent.className || parent.tagName;
        }
      }
      if (ps.position === 'fixed') fixedBranch = true;
    }
    return {
      tag: el.tagName,
      testId: el.getAttribute('data-testid'),
      text: (el.textContent || '').trim().slice(0, 80),
      outlineWidth: cs.outlineWidth,
      outlineStyle: cs.outlineStyle,
      outlineColor: cs.outlineColor,
      outlineOffset: cs.outlineOffset,
      clipped,
      clippingAncestor,
      rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  })()`)
}

export async function expectFocusRing(page: Page, label: string): Promise<FocusRingSnapshot> {
  const snapshot = await focusRingSnapshot(page)
  expect(snapshot.outlineStyle, `${label} 焦点环应为实线`).toBe('solid')
  expect(snapshot.outlineWidth, `${label} 焦点环宽度应为 2px`).toBe('2px')
  expect(snapshot.outlineOffset, `${label} 焦点环偏移应为 2px`).toBe('2px')
  expect(snapshot.outlineColor, `${label} 焦点环颜色应为 brand`).toBe('rgb(47, 107, 94)')
  expect(
    snapshot.clipped,
    `${label} 焦点环被 ${snapshot.clippingAncestor} 裁切（rect=${JSON.stringify(snapshot.rect)}）`,
  ).toBe(false)
  return snapshot
}

export async function activeElementTestId(page: Page): Promise<string> {
  return page.evaluate<string>(
    'document.activeElement ? (document.activeElement.getAttribute("data-testid") || "") : ""',
  )
}

export async function expectActiveTestId(page: Page, testId: string): Promise<void> {
  await expect.poll(() => activeElementTestId(page)).toBe(testId)
}

export async function activeElementInside(page: Page, containerTestId: string): Promise<boolean> {
  return page.evaluate<boolean>(`(() => {
    const root = document.querySelector('[data-testid="${containerTestId}"]');
    return Boolean(root && document.activeElement && root.contains(document.activeElement));
  })()`)
}

export async function freezeClock(
  page: Page,
  isoTimestamp = '2026-12-16T08:00:00.000Z',
): Promise<void> {
  await page.clock.install({ time: new Date(isoTimestamp) })
  await page.clock.pauseAt(new Date(Date.parse(isoTimestamp) + 5000))
}

export async function advanceClock(page: Page, milliseconds: number): Promise<void> {
  await page.clock.runFor(milliseconds)
}

export async function resumeClock(page: Page): Promise<void> {
  await page.clock.resume()
}

export function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** 与产品一致：本地时区 `YYYYMMDD-HHmm`。 */
export function localDownloadTimestamp(iso: string): string {
  const at = new Date(iso)
  return (
    `${at.getFullYear()}${pad2(at.getMonth() + 1)}${pad2(at.getDate())}-` +
    `${pad2(at.getHours())}${pad2(at.getMinutes())}`
  )
}

export interface DownloadedFile {
  suggestedFilename: string
  bytes: Buffer
  text: string
}

export async function downloadFrom(page: Page, trigger: Locator): Promise<DownloadedFile> {
  const [download] = await Promise.all([page.waitForEvent('download'), trigger.click()])
  const failure = await download.failure()
  if (failure !== null) throw new Error(`下载失败：${failure}`)
  const path = await download.path()
  if (path === null) throw new Error('下载没有落盘路径')
  const bytes = await readFile(path)
  return {
    suggestedFilename: download.suggestedFilename(),
    bytes,
    text: bytes.toString('utf8'),
  }
}

export function expectPngDownloadName(
  suggested: string,
  title: string,
  version: number,
  createdAt: string,
  extension: 'md' | 'csv',
): void {
  const expected = `${title}_v${version}_${localDownloadTimestamp(createdAt)}.${extension}`
  expect(suggested).toBe(expected)
}

/** 工作台列表等待某记录行可见。 */
export async function expectRow(page: Page, recordNo: string): Promise<Locator> {
  const row = page.getByTestId(`workbench-row-${recordNo}`)
  await expect(row).toBeVisible()
  return row
}

export async function expectListReady(page: Page): Promise<void> {
  await expect(page.getByTestId('workbench-list')).toBeVisible()
  await expect(page.getByTestId('workbench-list-loading')).toHaveCount(0)
}

export async function expectWorkspaceHeading(
  page: Page,
  title: string | RegExp,
): Promise<Locator> {
  const heading = page.getByTestId('workbench-title')
  await expect(heading).toBeVisible()
  await expect(heading).toHaveText(title)
  return heading
}
