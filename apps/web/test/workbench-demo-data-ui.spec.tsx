// 演示数据治理产品入口与存储异常提示（#213 / WB-STORE-03/04）：
// - 顶栏「演示数据」入口带可访问名称；确认弹窗、Esc 取消、焦点归还触发按钮与结果反馈；
// - 「清除我的草稿与界面偏好」只清当前演示 userId 的个人状态，不影响已保存内容/其他用户/认证键；
// - 「重置演示数据」只重置 ne:workbench-demo: 命名空间并重写种子，保留备份/actor/return-to/认证键；
// - 缺工作区键、键级解析失败与未知 schemaVersion 提示可重置，确认后保留隔离备份并恢复种子；
// - 清除后下次进入对话定位到底部。
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { WebProviders } from '../src/lib/root.js'
import { createAppStore } from '../src/store.js'
import { BusinessApp } from '../src/session/BusinessApp.js'
import { forgetAccessToken, rememberAccessToken } from '../src/session/memory.js'
import { setApiFetch } from '../src/api.js'
import { createWorkbenchDemoFetch } from '../src/workbench/demo-fetch.js'
import { bootstrapWorkbenchDemoStorage } from '../src/workbench/bootstrap.js'
import {
  clearWorkbenchPersonalDemoData,
  diagnoseWorkbenchDemoStorage,
  resetWorkbenchDemoData,
} from '../src/workbench/demo-governance.js'
import {
  WORKBENCH_DEMO_DATA_LABELS,
  WorkbenchDemoDataControls,
  WorkbenchDemoStorageAlert,
} from '../src/workbench/WorkbenchDemoDataControls.js'
import {
  DEMO_ACTOR_KEY,
  DEMO_BACKUP_PREFIX,
  DEMO_STORAGE_KEYS,
  readRawValue,
  scrollStorageKey,
  userDraftsStorageKey,
  userPrefsStorageKey,
  userUnreadStorageKey,
  workspaceStorageKey,
  writeRawValue,
} from '../src/workbench/storage.js'
import { readRecordsStore } from '../src/workbench/records-store.js'
import { readWorkspaceData } from '../src/workbench/workspace-store.js'
import {
  readConversationDraft,
  writeConversationDraft,
} from '../src/workbench/conversation-drafts.js'
import { writeConversationUnreadEntry } from '../src/workbench/conversation-unread.js'
import {
  readConversationScrollPosition,
  writeConversationScrollPosition,
} from '../src/workbench/conversation-scroll.js'
import {
  readDeliverableDraft,
  writeDeliverableDraft,
} from '../src/workbench/deliverable-drafts.js'
import { readUserPrefs, writeUserPrefs } from '../src/workbench/user-prefs.js'
import { writeWorkbenchListContext } from '../src/workbench/list-context.js'
import {
  WORKBENCH_ACTOR_IDS,
  WORKBENCH_DELIVERABLE_IDS,
  WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS,
  WORKBENCH_SEED_RECORDS,
  WORKBENCH_SEED_TIMESTAMPS,
  WORKBENCH_SEED_WORKSPACES,
  WORKBENCH_VERSION_IDS,
  WORKBENCH_WORKSPACE_IDS,
} from '../src/workbench/seeds.js'
import { SYSTEM_NAME } from '../src/ui/system-name.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

const D_WORKSPACE = WORKBENCH_WORKSPACE_IDS.d
const C_WORKSPACE = WORKBENCH_WORKSPACE_IDS.c
const D_DELIVERABLE = WORKBENCH_DELIVERABLE_IDS.d.material
const D_VERSION = WORKBENCH_VERSION_IDS.d.materialV3
const BOT_VERIFY = 'clue-verification' as const
const BOT_DRAFTING = 'document-drafting' as const
const NOW = WORKBENCH_SEED_TIMESTAMPS.metaInitializedAt

const prototypeRestores: Array<() => void> = []

afterEach(() => {
  cleanup()
  forgetAccessToken()
  setApiFetch(undefined)
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.history.replaceState(null, '', '/')
  document.title = SYSTEM_NAME
  while (prototypeRestores.length > 0) prototypeRestores.pop()?.()
})

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function installRealFetch(): typeof fetch {
  return async (input) => {
    const pathname = new URL(new Request(input).url).pathname
    if (pathname === '/auth/me') {
      return json({
        loginName: 'demo-governance-officer',
        displayName: '演示治理测试用户',
        portal: 'business',
        mfaBound: false,
        stepUpExpiresAt: null,
        permissions: ['business:enter'],
      })
    }
    if (pathname === '/health') return json({ status: 'ok', uptime: 1 })
    if (pathname === '/auth/logout' || pathname === '/auth/logout-all') {
      return new Response(null, { status: 204 })
    }
    return json({})
  }
}

function renderDemo(path = '/workbench', actorId?: string): void {
  if (actorId) window.sessionStorage.setItem(DEMO_ACTOR_KEY, actorId)
  rememberAccessToken('demo-governance-token')
  window.history.replaceState(null, '', path)
  const fetchImpl = createWorkbenchDemoFetch({ realFetch: installRealFetch() })
  render(
    <WebProviders store={createAppStore()}>
      <BusinessApp fetchImpl={fetchImpl} demo />
    </WebProviders>,
  )
}

function listKeys(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => storage.key(index) ?? '')
}

function messagesContainer(): HTMLElement {
  return document.querySelector('.ne-workbench__messages') as HTMLElement
}

function overridePrototypeScroll(input: {
  scrollHeight: number
  clientHeight: number
  offsetTop?: number
}): void {
  const tops = new WeakMap<HTMLElement, number>()
  const proto = HTMLElement.prototype
  const originalScrollHeight = Object.getOwnPropertyDescriptor(proto, 'scrollHeight')
  const originalClientHeight = Object.getOwnPropertyDescriptor(proto, 'clientHeight')
  const originalScrollTop = Object.getOwnPropertyDescriptor(proto, 'scrollTop')
  const originalOffsetTop = Object.getOwnPropertyDescriptor(proto, 'offsetTop')
  Object.defineProperty(proto, 'scrollHeight', {
    configurable: true,
    get: () => input.scrollHeight,
  })
  Object.defineProperty(proto, 'clientHeight', {
    configurable: true,
    get: () => input.clientHeight,
  })
  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
      return tops.get(this) ?? 0
    },
    set(this: HTMLElement, value: number) {
      tops.set(this, value)
    },
  })
  if (input.offsetTop !== undefined) {
    Object.defineProperty(proto, 'offsetTop', {
      configurable: true,
      get: () => input.offsetTop,
    })
  }
  prototypeRestores.push(() => {
    if (originalScrollHeight) Object.defineProperty(proto, 'scrollHeight', originalScrollHeight)
    else delete (proto as unknown as Record<string, unknown>)['scrollHeight']
    if (originalClientHeight) Object.defineProperty(proto, 'clientHeight', originalClientHeight)
    else delete (proto as unknown as Record<string, unknown>)['clientHeight']
    if (originalScrollTop) Object.defineProperty(proto, 'scrollTop', originalScrollTop)
    else delete (proto as unknown as Record<string, unknown>)['scrollTop']
    if (originalOffsetTop) Object.defineProperty(proto, 'offsetTop', originalOffsetTop)
    else delete (proto as unknown as Record<string, unknown>)['offsetTop']
  })
}

async function waitForConversationMessagesLoaded(): Promise<void> {
  await waitFor(() => {
    expect(document.querySelector('.ne-workbench__messages')).not.toBeNull()
    expect(screen.queryByText('正在加载对话…')).toBeNull()
  })
}

async function openDemoDialog(trigger: HTMLElement): Promise<HTMLElement> {
  trigger.focus()
  fireEvent.click(trigger)
  return screen.findByRole('dialog', { name: WORKBENCH_DEMO_DATA_LABELS.dialogTitle })
}

describe('演示数据产品入口：清除我的草稿与界面偏好', () => {
  it('可发现入口带可访问名称；Esc/取消不执行且焦点归还；确认后仅清当前用户个人状态并反馈', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage, now: NOW })

    writeUserPrefs(
      handler1,
      {
        lastBotByWorkspace: { [D_WORKSPACE]: BOT_DRAFTING },
        deliverablePanelByWorkspace: {
          [D_WORKSPACE]: { isOpen: true, selectedDeliverableId: D_DELIVERABLE },
        },
      },
      window.localStorage,
    )
    writeConversationDraft(
      handler1,
      { workspaceId: D_WORKSPACE, botId: BOT_VERIFY, content: '未发送草稿', updatedAt: NOW },
      window.localStorage,
    )
    writeDeliverableDraft(
      handler1,
      {
        workspaceId: D_WORKSPACE,
        deliverableId: D_DELIVERABLE,
        baseVersionId: D_VERSION,
        baseVersionNumber: 3,
        content: { kind: 'markdown', markdown: '# 未保存草稿' },
        updatedAt: NOW,
      },
      window.localStorage,
    )
    writeConversationUnreadEntry(
      handler1,
      {
        workspaceId: D_WORKSPACE,
        botId: BOT_DRAFTING,
        count: 2,
        firstUnreadMessageId: WORKBENCH_SEED_D_DRAFTING_MESSAGE_IDS.failedAssistant,
        updatedAt: NOW,
      },
      { storage: window.localStorage },
    )
    writeConversationScrollPosition(handler1, D_WORKSPACE, BOT_VERIFY, 150, window.sessionStorage)
    writeWorkbenchListContext(handler1, '/workbench?page=2', window.sessionStorage)
    writeUserPrefs(
      supervisor,
      { lastBotByWorkspace: { [D_WORKSPACE]: BOT_VERIFY }, deliverablePanelByWorkspace: {} },
      window.localStorage,
    )
    writeConversationScrollPosition(supervisor, D_WORKSPACE, BOT_VERIFY, 70, window.sessionStorage)

    window.localStorage.setItem('ne.loginName', '13900001111')
    window.localStorage.setItem('ne-refresh-claim-1', 'claim-1')
    window.sessionStorage.setItem('ne:auth:return-to:business', '/workbench?q=x')
    const backupKey = `${DEMO_BACKUP_PREFIX}${NOW}:${DEMO_STORAGE_KEYS.records}`
    window.localStorage.setItem(backupKey, 'backup-raw')
    const recordsBefore = readRawValue(DEMO_STORAGE_KEYS.records, window.localStorage)
    const workspacesBefore = new Map(
      Object.values(WORKBENCH_WORKSPACE_IDS).map((workspaceId) => [
        workspaceId,
        readRawValue(workspaceStorageKey(workspaceId), window.localStorage),
      ]),
    )

    renderDemo('/workbench', handler1)
    await screen.findByTestId('workbench-list')
    const trigger = await screen.findByRole('button', {
      name: WORKBENCH_DEMO_DATA_LABELS.trigger,
    })
    expect(trigger).toBeInTheDocument()

    // 打开弹窗 → 选择清除 → 确认弹窗 Esc 取消：不执行、焦点归还触发按钮
    const dialog = await openDemoDialog(trigger)
    fireEvent.click(
      within(dialog).getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.clearPersonal }),
    )
    const confirmDialog = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.clearConfirmTitle,
    })
    fireEvent.keyDown(confirmDialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(window.localStorage.getItem(userPrefsStorageKey(handler1))).not.toBeNull()
    expect(window.localStorage.getItem(userDraftsStorageKey(handler1))).not.toBeNull()
    expect(window.localStorage.getItem(userUnreadStorageKey(handler1))).not.toBeNull()
    expect(window.sessionStorage.getItem(scrollStorageKey(handler1))).not.toBeNull()

    // 再次打开 → 取消按钮同样不执行并归还焦点
    const dialogAgain = await openDemoDialog(trigger)
    fireEvent.click(
      within(dialogAgain).getByRole('button', {
        name: WORKBENCH_DEMO_DATA_LABELS.clearPersonal,
      }),
    )
    const cancelDialog = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.clearConfirmTitle,
    })
    fireEvent.click(
      within(cancelDialog).getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.cancel }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(window.localStorage.getItem(userPrefsStorageKey(handler1))).not.toBeNull()

    // 确认清除：只清当前用户个人状态并给出反馈
    const dialogFinal = await openDemoDialog(trigger)
    fireEvent.click(
      within(dialogFinal).getByRole('button', {
        name: WORKBENCH_DEMO_DATA_LABELS.clearPersonal,
      }),
    )
    const confirmFinal = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.clearConfirmTitle,
    })
    fireEvent.click(
      within(confirmFinal).getByRole('button', {
        name: WORKBENCH_DEMO_DATA_LABELS.confirmClear,
      }),
    )
    const feedback = await screen.findByTestId('workbench-demo-data-feedback')
    expect(feedback).toHaveTextContent(WORKBENCH_DEMO_DATA_LABELS.clearDone)
    expect(feedback).toHaveAttribute('role', 'status')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())

    // 显式关闭按钮：提示消失且焦点归还触发按钮
    fireEvent.click(
      within(feedback).getByRole('button', {
        name: WORKBENCH_DEMO_DATA_LABELS.dismissFeedback,
      }),
    )
    expect(screen.queryByTestId('workbench-demo-data-feedback')).toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())

    expect(window.localStorage.getItem(userPrefsStorageKey(handler1))).toBeNull()
    expect(window.localStorage.getItem(userDraftsStorageKey(handler1))).toBeNull()
    expect(window.localStorage.getItem(userUnreadStorageKey(handler1))).toBeNull()
    expect(window.sessionStorage.getItem(scrollStorageKey(handler1))).toBeNull()
    expect(readUserPrefs(handler1, window.localStorage).lastBotByWorkspace).toEqual({})

    // 其他用户、已保存内容、列表上下文、认证键、备份、actor、回跳记录保持
    expect(readUserPrefs(supervisor, window.localStorage).lastBotByWorkspace[D_WORKSPACE]).toBe(
      BOT_VERIFY,
    )
    expect(
      readConversationScrollPosition(supervisor, D_WORKSPACE, BOT_VERIFY, window.sessionStorage),
    ).toBe(70)
    expect(readRawValue(DEMO_STORAGE_KEYS.records, window.localStorage)).toBe(recordsBefore)
    for (const [workspaceId, before] of workspacesBefore) {
      expect(readRawValue(workspaceStorageKey(workspaceId), window.localStorage)).toBe(before)
    }
    expect(readWorkspaceData(D_WORKSPACE, { storage: window.localStorage }).data?.deliverables).toHaveLength(3)
    expect(window.sessionStorage.getItem('ne:auth:return-to:business')).toBe('/workbench?q=x')
    expect(window.sessionStorage.getItem(DEMO_ACTOR_KEY)).toBe(handler1)
    expect(window.localStorage.getItem('ne.loginName')).toBe('13900001111')
    expect(window.localStorage.getItem('ne-refresh-claim-1')).toBe('claim-1')
    expect(window.localStorage.getItem(backupKey)).toBe('backup-raw')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('演示数据产品入口：重置演示数据', () => {
  it('Esc 取消不重写；确认后只重置演示命名空间并重写种子，保留备份/actor/return-to/认证键', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    const supervisor = WORKBENCH_ACTOR_IDS.supervisor
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage, now: NOW })
    writeUserPrefs(
      supervisor,
      { lastBotByWorkspace: { [D_WORKSPACE]: BOT_DRAFTING }, deliverablePanelByWorkspace: {} },
      window.localStorage,
    )
    writeRawValue(
      workspaceStorageKey(C_WORKSPACE),
      JSON.stringify({
        schemaVersion: 1,
        revision: 9,
        updatedAt: NOW,
        data: { ...WORKBENCH_SEED_WORKSPACES[C_WORKSPACE] },
      }),
      window.localStorage,
    )
    window.localStorage.setItem(
      `ne:workbench-demo:v1:custom`,
      'custom-raw',
    )
    window.localStorage.setItem(`${DEMO_BACKUP_PREFIX}${NOW}:x`, 'backup-raw')
    window.localStorage.setItem('ne.loginName', '13900001111')
    window.localStorage.setItem('ne-refresh-claim-2', 'claim-2')
    window.sessionStorage.setItem(DEMO_ACTOR_KEY, handler1)
    window.sessionStorage.setItem('ne:auth:return-to:business', '/workbench?page=2')
    window.sessionStorage.setItem(
      `ne:workbench-demo:v1:scroll:${handler1}`,
      '{"schemaVersion":1,"revision":1,"updatedAt":"2026-12-01T00:00:00.000Z","data":{"positions":{}}}',
    )
    const backupKey = `${DEMO_BACKUP_PREFIX}${NOW}:x`

    renderDemo('/workbench', handler1)
    await screen.findByTestId('workbench-list')
    const trigger = await screen.findByRole('button', {
      name: WORKBENCH_DEMO_DATA_LABELS.trigger,
    })

    // Esc 取消：数据保持原样
    const dialog = await openDemoDialog(trigger)
    fireEvent.click(
      within(dialog).getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.reset }),
    )
    const confirmDialog = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.resetConfirmTitle,
    })
    fireEvent.keyDown(confirmDialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(window.localStorage.getItem(`ne:workbench-demo:v1:custom`)).toBe('custom-raw')
    expect(window.localStorage.getItem(userPrefsStorageKey(supervisor))).not.toBeNull()
    expect(window.sessionStorage.getItem('ne:workbench-demo:v1:scroll:' + handler1)).not.toBeNull()

    // 确认重置
    const dialog2 = await openDemoDialog(trigger)
    fireEvent.click(
      within(dialog2).getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.reset }),
    )
    const confirmDialog2 = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.resetConfirmTitle,
    })
    fireEvent.click(
      within(confirmDialog2).getByRole('button', {
        name: WORKBENCH_DEMO_DATA_LABELS.confirmReset,
      }),
    )
    expect(await screen.findByTestId('workbench-demo-data-feedback')).toHaveTextContent(
      WORKBENCH_DEMO_DATA_LABELS.resetDone,
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(trigger).toHaveFocus())

    // 种子恢复（records/workspace/C 种子内容与元数据）
    const records = readRecordsStore({ storage: window.localStorage })
    expect(records.status).toBe('ok')
    expect(records.data).toEqual(WORKBENCH_SEED_RECORDS)
    const workspaceC = readWorkspaceData(C_WORKSPACE, { storage: window.localStorage })
    expect(workspaceC.status).toBe('ok')
    expect(workspaceC.data).toEqual(WORKBENCH_SEED_WORKSPACES[C_WORKSPACE])
    for (const workspaceId of Object.values(WORKBENCH_WORKSPACE_IDS)) {
      expect(window.localStorage.getItem(workspaceStorageKey(workspaceId))).not.toBeNull()
    }
    expect(window.localStorage.getItem(`ne:workbench-demo:v1:custom`)).toBeNull()
    expect(window.localStorage.getItem(userPrefsStorageKey(supervisor))).toBeNull()
    expect(window.sessionStorage.getItem('ne:workbench-demo:v1:scroll:' + handler1)).toBeNull()

    // 备份、actor、return-to、认证键保留
    expect(window.localStorage.getItem(backupKey)).toBe('backup-raw')
    expect(window.sessionStorage.getItem(DEMO_ACTOR_KEY)).toBe(handler1)
    expect(window.sessionStorage.getItem('ne:auth:return-to:business')).toBe('/workbench?page=2')
    expect(window.localStorage.getItem('ne.loginName')).toBe('13900001111')
    expect(window.localStorage.getItem('ne-refresh-claim-2')).toBe('claim-2')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('存储损坏/缺工作区键的产品提示与重置', () => {
  it('缺工作区键提示可重置；Esc 取消保留缺失；确认重置后恢复种子且不覆盖备份与认证键', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage, now: NOW })
    window.localStorage.removeItem(workspaceStorageKey(C_WORKSPACE))
    window.localStorage.setItem('ne.loginName', '13900001111')
    window.localStorage.setItem('ne-refresh-claim-3', 'claim-3')
    window.sessionStorage.setItem('ne:auth:return-to:business', '/workbench')
    window.sessionStorage.setItem(DEMO_ACTOR_KEY, WORKBENCH_ACTOR_IDS.supervisor)

    renderDemo('/workbench')
    const alert = await screen.findByTestId('workbench-demo-storage-alert')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert).toHaveTextContent(/可重置演示数据/)
    expect(window.localStorage.getItem(workspaceStorageKey(C_WORKSPACE))).toBeNull()
    expect(diagnoseWorkbenchDemoStorage({ storage: window.localStorage }).resetNeeded).toBe(true)

    const resetButton = within(alert).getByRole('button', {
      name: WORKBENCH_DEMO_DATA_LABELS.reset,
    })
    resetButton.focus()
    fireEvent.click(resetButton)
    const confirmDialog = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.resetConfirmTitle,
    })
    fireEvent.keyDown(confirmDialog, { key: 'Escape', code: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(resetButton).toHaveFocus())
    expect(window.localStorage.getItem(workspaceStorageKey(C_WORKSPACE))).toBeNull()

    fireEvent.click(resetButton)
    const confirmDialog2 = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.resetConfirmTitle,
    })
    fireEvent.click(
      within(confirmDialog2).getByRole('button', {
        name: WORKBENCH_DEMO_DATA_LABELS.confirmReset,
      }),
    )
    await waitFor(() =>
      expect(screen.queryByTestId('workbench-demo-storage-alert')).not.toBeInTheDocument(),
    )
    expect(await screen.findByTestId('workbench-demo-storage-feedback')).toHaveTextContent(
      WORKBENCH_DEMO_DATA_LABELS.resetDone,
    )
    const restored = readWorkspaceData(C_WORKSPACE, { storage: window.localStorage })
    expect(restored.status).toBe('ok')
    expect(restored.data).toEqual(WORKBENCH_SEED_WORKSPACES[C_WORKSPACE])
    expect(diagnoseWorkbenchDemoStorage({ storage: window.localStorage }).resetNeeded).toBe(false)
    expect(window.localStorage.getItem('ne.loginName')).toBe('13900001111')
    expect(window.localStorage.getItem('ne-refresh-claim-3')).toBe('claim-3')
    expect(window.sessionStorage.getItem('ne:auth:return-to:business')).toBe('/workbench')
    expect(window.sessionStorage.getItem(DEMO_ACTOR_KEY)).toBe(WORKBENCH_ACTOR_IDS.supervisor)
  }, SLOW_QEMU_TIMEOUT_MS)

  it('键级 JSON 解析失败与未知 schemaVersion：诊断提示可重置并隔离备份，重置不删除备份', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage, now: NOW })
    window.localStorage.setItem(workspaceStorageKey(C_WORKSPACE), '{broken-json')
    const rawRecords = window.localStorage.getItem(DEMO_STORAGE_KEYS.records) ?? ''
    window.localStorage.setItem(
      DEMO_STORAGE_KEYS.records,
      JSON.stringify({ ...JSON.parse(rawRecords), schemaVersion: 99 }),
    )
    window.localStorage.setItem('ne.loginName', '13900001111')

    renderDemo('/workbench')
    const alert = await screen.findByTestId('workbench-demo-storage-alert')
    expect(alert).toHaveTextContent(/可重置演示数据/)
    await waitFor(() => {
      const backupKeys = listKeys(window.localStorage).filter((key) =>
        key.startsWith(DEMO_BACKUP_PREFIX),
      )
      expect(backupKeys.some((key) => window.localStorage.getItem(key) === '{broken-json')).toBe(
        true,
      )
      expect(
        backupKeys.some((key) => (window.localStorage.getItem(key) ?? '').includes('"schemaVersion":99')),
      ).toBe(true)
    })
    expect(window.localStorage.getItem(workspaceStorageKey(C_WORKSPACE))).toBe('{broken-json')
    expect(
      (window.localStorage.getItem(DEMO_STORAGE_KEYS.records) ?? '').includes('"schemaVersion":99'),
    ).toBe(true)
    const existingBackupKeys = listKeys(window.localStorage).filter((key) =>
      key.startsWith(DEMO_BACKUP_PREFIX),
    )

    const resetButton = within(alert).getByRole('button', {
      name: WORKBENCH_DEMO_DATA_LABELS.reset,
    })
    fireEvent.click(resetButton)
    const confirmDialog = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.resetConfirmTitle,
    })
    fireEvent.click(
      within(confirmDialog).getByRole('button', {
        name: WORKBENCH_DEMO_DATA_LABELS.confirmReset,
      }),
    )
    await waitFor(() =>
      expect(screen.queryByTestId('workbench-demo-storage-alert')).not.toBeInTheDocument(),
    )
    const records = readRecordsStore({ storage: window.localStorage })
    expect(records.status).toBe('ok')
    expect(records.data).toEqual(WORKBENCH_SEED_RECORDS)
    for (const key of existingBackupKeys) expect(window.localStorage.getItem(key)).not.toBeNull()
    expect(window.localStorage.getItem('ne.loginName')).toBe('13900001111')
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('个人清理后的对话定位', () => {
  it('清除我的草稿与界面偏好后，下次进入对话定位到底部', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage, now: NOW })
    overridePrototypeScroll({ scrollHeight: 1200, clientHeight: 300 })
    writeConversationScrollPosition(handler1, D_WORKSPACE, BOT_VERIFY, 180, window.sessionStorage)
    const path = `/workbench/workspaces/${D_WORKSPACE}/bots/${BOT_VERIFY}`

    renderDemo(path, handler1)
    await waitForConversationMessagesLoaded()
    await waitFor(() => expect(messagesContainer().scrollTop).toBe(180))

    clearWorkbenchPersonalDemoData(handler1, {
      localStorage: window.localStorage,
      sessionStorage: window.sessionStorage,
    })
    expect(
      readConversationScrollPosition(handler1, D_WORKSPACE, BOT_VERIFY, window.sessionStorage),
    ).toBeNull()

    // 模拟下次进入：重新挂载应用，读取不到滚动位置与未读 → 定位到底部（1200 - 300 = 900）
    cleanup()
    forgetAccessToken()
    setApiFetch(undefined)
    renderDemo(path, handler1)
    await waitForConversationMessagesLoaded()
    await waitFor(() => expect(messagesContainer().scrollTop).toBe(900))
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('WorkbenchDemoDataControls / WorkbenchDemoStorageAlert 组件可独立渲染', () => {
  it('无 Provider 也可渲染入口与提示组件（dispatch 可选）', () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage, now: NOW })
    render(<WorkbenchDemoDataControls actorId={WORKBENCH_ACTOR_IDS.supervisor} />)
    expect(
      screen.getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.trigger }),
    ).toBeInTheDocument()
    cleanup()
    window.localStorage.removeItem(workspaceStorageKey(C_WORKSPACE))
    render(<WorkbenchDemoStorageAlert pathname="/workbench" />)
    expect(screen.getByTestId('workbench-demo-storage-alert')).toBeInTheDocument()
  })

  it('成功提示超时后自动消失；关闭按钮可立即隐藏提示且卸载清理定时器', async () => {
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage, now: NOW })
    const view = render(
      <WorkbenchDemoDataControls
        actorId={WORKBENCH_ACTOR_IDS.supervisor}
        feedbackAutoDismissMs={200}
      />,
    )
    const trigger = screen.getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.trigger })
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.dialogTitle,
    })
    fireEvent.click(
      within(dialog).getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.reset }),
    )
    const confirm = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.resetConfirmTitle,
    })
    fireEvent.click(
      within(confirm).getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.confirmReset }),
    )
    expect(await screen.findByTestId('workbench-demo-data-feedback')).toHaveTextContent(
      WORKBENCH_DEMO_DATA_LABELS.resetDone,
    )
    await waitFor(
      () => expect(screen.queryByTestId('workbench-demo-data-feedback')).toBeNull(),
      { timeout: SLOW_QEMU_TIMEOUT_MS },
    )

    // 再次操作后立即卸载组件：定时器清理，不抛错
    fireEvent.click(trigger)
    const dialog2 = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.dialogTitle,
    })
    fireEvent.click(
      within(dialog2).getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.reset }),
    )
    const confirm2 = await screen.findByRole('dialog', {
      name: WORKBENCH_DEMO_DATA_LABELS.resetConfirmTitle,
    })
    fireEvent.click(
      within(confirm2).getByRole('button', { name: WORKBENCH_DEMO_DATA_LABELS.confirmReset }),
    )
    expect(await screen.findByTestId('workbench-demo-data-feedback')).toBeInTheDocument()
    view.unmount()
  })
})

describe('清除我的草稿与界面偏好：已挂载视图内存草稿复位', () => {
  it('清除后对话输入与成果编辑区内存草稿复位为已保存内容，不把旧草稿写回存储', async () => {
    const handler2 = WORKBENCH_ACTOR_IDS.handler2
    const workspaceId = C_WORKSPACE
    const deliverableId = WORKBENCH_DELIVERABLE_IDS.c.material
    const botId = 'clue-verification' as const
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage, now: NOW })
    renderDemo(`/workbench/workspaces/${workspaceId}/bots/${botId}`, handler2)

    const input = (await screen.findByRole('textbox', { name: '输入消息' })) as HTMLTextAreaElement
    fireEvent.change(input, { target: { value: '未发送的旧对话草稿' } })
    const toggle = await screen.findByTestId('workbench-deliverables-toggle')
    fireEvent.click(toggle)
    const panel = await screen.findByTestId('workbench-deliverables')
    fireEvent.click(await within(panel).findByRole('button', { name: '编辑' }))
    const textarea = (await within(panel).findByLabelText(
      'Markdown 正文',
    )) as HTMLTextAreaElement
    const savedMarkdown = textarea.value
    fireEvent.change(textarea, { target: { value: '# 旧的成果草稿' } })
    await waitFor(() =>
      expect(readDeliverableDraft(handler2, workspaceId, deliverableId)?.content).toEqual({
        kind: 'markdown',
        markdown: '# 旧的成果草稿',
      }),
    )
    expect(readConversationDraft(handler2, workspaceId, botId)?.content).toBe(
      '未发送的旧对话草稿',
    )

    act(() => {
      clearWorkbenchPersonalDemoData(handler2, {
        localStorage: window.localStorage,
        sessionStorage: window.sessionStorage,
      })
    })

    expect(input.value).toBe('')
    expect(readConversationDraft(handler2, workspaceId, botId)).toBeNull()
    expect(readDeliverableDraft(handler2, workspaceId, deliverableId)).toBeNull()
    await waitFor(() => {
      const current = within(panel).queryByLabelText(
        'Markdown 正文',
      ) as HTMLTextAreaElement | null
      expect(current?.value ?? '').toBe(savedMarkdown)
    })
    expect(within(panel).getByLabelText('Markdown 正文')).not.toHaveValue('# 旧的成果草稿')

    // 清除后再输入只写回新内容，不会复活旧草稿
    fireEvent.change(input, { target: { value: '清除后的新草稿' } })
    await waitFor(() =>
      expect(readConversationDraft(handler2, workspaceId, botId)?.content).toBe(
        '清除后的新草稿',
      ),
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})

describe('重置演示数据：已打开工作区接受重置后的种子数据', () => {
  it('工作区 override 清空，DeliverableView 接受 revision 变小的种子数据并回到种子版本', async () => {
    const handler1 = WORKBENCH_ACTOR_IDS.handler1
    const workspaceId = D_WORKSPACE
    bootstrapWorkbenchDemoStorage({ storage: window.localStorage, now: NOW })
    renderDemo(`/workbench/workspaces/${workspaceId}/bots/${BOT_VERIFY}`, handler1)
    await waitForConversationMessagesLoaded()

    const toggle = await screen.findByTestId('workbench-deliverables-toggle')
    fireEvent.click(toggle)
    const panel = await screen.findByTestId('workbench-deliverables')
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v3'),
    )
    fireEvent.click(within(panel).getByRole('button', { name: '编辑' }))
    const textarea = (await within(panel).findByLabelText(
      'Markdown 正文',
    )) as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '# 重置前新增的版本正文' } })
    fireEvent.click(within(panel).getByRole('button', { name: '保存版本' }))
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v4'),
    )
    await within(panel).findByTestId('deliverable-version-row-4')

    act(() => {
      resetWorkbenchDemoData({
        localStorage: window.localStorage,
        sessionStorage: window.sessionStorage,
      })
    })

    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-version').textContent).toContain('v3'),
    )
    await waitFor(() =>
      expect(within(panel).queryByTestId('deliverable-version-row-4')).toBeNull(),
    )
    await waitFor(() =>
      expect(within(panel).getByTestId('deliverable-preview').textContent).toContain('核查材料'),
    )
    expect(within(panel).getByTestId('deliverable-preview').textContent).not.toContain(
      '重置前新增的版本正文',
    )
    expect(readWorkspaceData(workspaceId, { storage: window.localStorage }).data).toEqual(
      WORKBENCH_SEED_WORKSPACES[workspaceId],
    )
    expect(within(panel).getByTestId('deliverable-switcher-trigger').textContent).toContain(
      '核查材料',
    )
  }, SLOW_QEMU_TIMEOUT_MS)
})
