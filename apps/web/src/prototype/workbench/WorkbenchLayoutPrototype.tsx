// PROTOTYPE(#188) — 办案工作页三栏布局与响应式原型入口（一次性分支专用，勿合入 dev）。
// 运行：./devenv/devenv web 后打开 http://localhost:<port>/prototype/workbench?variant=A
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Modal, Select, Space, Tag, Tooltip } from 'antd'
import { LogoutOutlined, SwapOutlined } from '@ant-design/icons'
import { App as AntApp } from 'antd'
import { AppShell } from '../../ui/AppShell.js'
import { EmptyState } from '../../ui/EmptyState.js'
import { SYSTEM_NAME } from '../../ui/system-name.js'
import {
  BOTS,
  DEMO_ACTORS,
  botById,
  createInitialState,
  isWorkspaceWritable,
  replyScriptFor,
  type ActorId,
  type BotId,
  type PrototypeState,
  type ScenarioId,
  type WorkbenchRecord,
} from './prototype-data.js'
import { PrototypeSwitcher, type VariantMeta } from './PrototypeSwitcher.js'
import { VariantA, VARIANT_A_META } from './VariantA.js'
import { VariantB, VARIANT_B_META } from './VariantB.js'
import { VariantC, VARIANT_C_META } from './VariantC.js'
import { ClueDetailView } from './ClueDetailView.js'
import { UnsavedLeaveModal } from './shared-ui.js'
import { WorkbenchListView } from './WorkbenchListView.js'
import type { WorkspaceVariantProps } from './variant-types.js'
import './prototype.css'

const VARIANTS: readonly VariantMeta[] = [VARIANT_A_META, VARIANT_B_META, VARIANT_C_META]

interface LocationState {
  pathname: string
  search: string
}

function readLocation(): LocationState {
  return { pathname: window.location.pathname, search: window.location.search }
}

function pushUrl(url: string): void {
  window.history.pushState(null, '', url)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

function replaceUrl(url: string): void {
  window.history.replaceState(null, '', url)
  window.dispatchEvent(new PopStateEvent('popstate'))
}

export function WorkbenchLayoutPrototype() {
  const { message } = AntApp.useApp()
  const [loc, setLoc] = useState(readLocation)
  const [actorId, setActorId] = useState<ActorId>('handler')
  const [scenario, setScenario] = useState<ScenarioId>('default')
  const actor = DEMO_ACTORS.find((a) => a.id === actorId) ?? DEMO_ACTORS[2]!
  const [state, setState] = useState<PrototypeState>(() => createInitialState(actor, scenario))
  const [leftCollapsed, setLeftCollapsed] = useState(false)
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth)
  const [listSearch, setListSearch] = useState('')
  const [leaveGuard, setLeaveGuard] = useState<{ action: () => void } | null>(null)
  const [convertOpen, setConvertOpen] = useState(false)
  const timersRef = useRef<ReturnType<typeof setInterval>[]>([])

  useEffect(() => {
    const sync = (): void => setLoc(readLocation())
    const onResize = (): void => setViewportWidth(window.innerWidth)
    window.addEventListener('popstate', sync)
    window.addEventListener('resize', onResize)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener('resize', onResize)
      for (const t of timersRef.current) clearInterval(t)
    }
  }, [])

  const params = new URLSearchParams(loc.search)
  const variantKey = params.get('variant') ?? 'A'
  const variant = VARIANTS.some((v) => v.key === variantKey) ? variantKey : 'A'

  const switchVariant = (next: string): void => {
    const p = new URLSearchParams(loc.search)
    p.set('variant', next)
    replaceUrl(`${loc.pathname}?${p.toString()}`)
  }

  const resetDemo = (nextActor: ActorId, nextScenario: ScenarioId): void => {
    for (const t of timersRef.current) clearInterval(t)
    timersRef.current = []
    const nextActorObj = DEMO_ACTORS.find((a) => a.id === nextActor) ?? DEMO_ACTORS[2]!
    setActorId(nextActor)
    setScenario(nextScenario)
    setState(createInitialState(nextActorObj, nextScenario))
    setLeaveGuard(null)
  }

  const hasUnsavedInWorkspace = (wsId: string | null): boolean => {
    if (!wsId) return false
    const ws = state.workspaces[wsId]
    return Boolean(ws?.deliverables.some((d) => d.draft !== null))
  }

  const requestGuarded = (wsId: string | null, action: () => void): void => {
    if (hasUnsavedInWorkspace(wsId)) {
      setLeaveGuard({ action })
    } else {
      action()
    }
  }

  // 解析 /prototype/workbench/workspaces/:workspaceId(/bots/:botId)
  const wsMatch = /^\/prototype\/workbench\/workspaces\/([^/]+)(?:\/bots\/([^/]+))?$/.exec(loc.pathname)
  const clueMatch = /^\/prototype\/workbench\/clues\/([^/]+)$/.exec(loc.pathname)
  const activeWorkspace = wsMatch ? state.workspaces[wsMatch[1]!] : undefined
  const rawBotId = wsMatch?.[2]
  const validBot = rawBotId && BOTS.some((b) => b.id === rawBotId) ? (rawBotId as BotId) : undefined

  // 缺省 / 非法 botId → 按 #189 replaceState 回退到该工作区记忆 Bot
  useEffect(() => {
    if (!wsMatch || !activeWorkspace) return
    if (!validBot) {
      const fallback = state.selectedBotByWorkspace[activeWorkspace.id] ?? 'bot-check'
      replaceUrl(`/prototype/workbench/workspaces/${activeWorkspace.id}/bots/${fallback}${loc.search}`)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loc.pathname, loc.search, activeWorkspace?.id, validBot])

  const updateWorkspace = useCallback(
    (wsId: string, updater: (ws: PrototypeState['workspaces'][string]) => PrototypeState['workspaces'][string]) => {
      setState((prev) => ({
        ...prev,
        workspaces: { ...prev.workspaces, [wsId]: updater(prev.workspaces[wsId]!) },
      }))
    },
    [],
  )

  const startStreaming = useCallback(
    (wsId: string, botId: BotId, opts?: { reuseMessageId?: string }) => {
      const turn = Date.now() % 7
      const fullText = replyScriptFor(botId, turn)
      let cursor = 0
      const botMsgId = opts?.reuseMessageId ?? `bot-${Date.now()}`
      updateWorkspace(wsId, (ws) => {
        const conv = ws.bots[botId]
        const messages = opts?.reuseMessageId
          ? conv.messages.map((m) =>
              m.id === botMsgId ? { ...m, text: '', status: 'streaming' as const } : m,
            )
          : [
              ...conv.messages,
              { id: botMsgId, role: 'bot' as const, text: '', status: 'streaming' as const, time: '11:10' },
            ]
        return {
          ...ws,
          bots: { ...ws.bots, [botId]: { ...conv, messages, status: 'streaming' } },
        }
      })
      const timer = setInterval(() => {
        cursor += 6
        const done = cursor >= fullText.length
        const slice = fullText.slice(0, cursor)
        updateWorkspace(wsId, (ws) => {
          const conv = ws.bots[botId]
          // 若已被停止，不再推进
          if (conv.status !== 'streaming') return ws
          return {
            ...ws,
            bots: {
              ...ws.bots,
              [botId]: {
                ...conv,
                status: done ? 'idle' : 'streaming',
                unread: done ? conv.unread + 1 : conv.unread,
                messages: conv.messages.map((m) =>
                  m.id === botMsgId ? { ...m, text: slice, status: done ? undefined : 'streaming' } : m,
                ),
              },
            },
          }
        })
        if (done) clearInterval(timer)
      }, 90)
      timersRef.current.push(timer)
    },
    [updateWorkspace],
  )

  if (wsMatch && activeWorkspace && !validBot) {
    return <span hidden data-testid="prototype-bot-redirect" />
  }

  const renderWorkspace = () => {
    if (!wsMatch) return null
    const ws = state.workspaces[wsMatch[1]!]
    const record = ws ? state.records.find((r) => r.id === ws.recordId) : undefined
    const canSee = record && (state.actor.isSupervisor || record.assigneeId === state.actor.userId)
    if (!ws || !record || !canSee) {
      return (
        <div className="wb-clue-detail">
          <Button onClick={() => requestGuarded(ws?.id ?? null, () => pushUrl(`/prototype/workbench${listSearch}`))}>
            返回工作台
          </Button>
          <div className="ne-card" style={{ marginTop: 16 }}>
            <EmptyState>无权访问或记录不存在</EmptyState>
          </div>
        </div>
      )
    }
    const botId = validBot ?? 'bot-check'
    const writable = isWorkspaceWritable(state.actor, record, Boolean(ws.readOnlyTrace))
    const readOnly = !writable

    const selectWorkspace = (nextWsId: string): void => {
      if (nextWsId === ws.id) return
      const targetBot = state.selectedBotByWorkspace[nextWsId] ?? 'bot-check'
      requestGuarded(ws.id, () =>
        pushUrl(`/prototype/workbench/workspaces/${nextWsId}/bots/${targetBot}${loc.search}`),
      )
    }

    const selectBot = (nextBot: BotId): void => {
      if (nextBot === botId) return
      setState((prev) => ({
        ...prev,
        selectedBotByWorkspace: { ...prev.selectedBotByWorkspace, [ws.id]: nextBot },
      }))
      pushUrl(`/prototype/workbench/workspaces/${ws.id}/bots/${nextBot}${loc.search}`)
    }

    const variantProps: WorkspaceVariantProps = {
      state,
      workspace: ws,
      record,
      botId,
      botConv: ws.bots[botId],
      writable,
      readOnly,
      leftCollapsed,
      onToggleLeft: () => setLeftCollapsed((v) => !v),
      onBack: () => requestGuarded(ws.id, () => pushUrl(`/prototype/workbench${listSearch}`)),
      onSelectBot: selectBot,
      onSelectWorkspace: selectWorkspace,
      onTogglePanel: () => updateWorkspace(ws.id, (prev) => ({ ...prev, panelOpen: !prev.panelOpen })),
      onOpenDeliverable: (deliverableId) =>
        updateWorkspace(ws.id, (prev) => ({ ...prev, panelOpen: true, selectedDeliverableId: deliverableId })),
      onLoadEarlier: () =>
        updateWorkspace(ws.id, (prev) => ({
          ...prev,
          bots: { ...prev.bots, [botId]: { ...prev.bots[botId], loadedEarlier: true } },
        })),
      onStop: () =>
        updateWorkspace(ws.id, (prev) => {
          const conv = prev.bots[botId]
          return {
            ...prev,
            bots: {
              ...prev.bots,
              [botId]: {
                ...conv,
                status: 'stopped',
                messages: conv.messages.map((m, i) =>
                  i === conv.messages.length - 1 && m.role === 'bot' ? { ...m, status: 'stopped' } : m,
                ),
              },
            },
          }
        }),
      onRetry: (messageId) => startStreaming(ws.id, botId, { reuseMessageId: messageId }),
      onSend: (text) => {
        const userMsg = { id: `u-${Date.now()}`, role: 'user' as const, text, time: '11:10' }
        const wantsFail = text.includes('失败')
        const wantsDeliverable = text.includes('成果')
        updateWorkspace(ws.id, (prev) => {
          const conv = prev.bots[botId]
          const nextMessages = wantsDeliverable
            ? [
                ...conv.messages,
                userMsg,
                {
                  id: `b-${Date.now()}`,
                  role: 'bot' as const,
                  text: '已按对话内容更新《核查要点表》，请点击下方卡片打开右侧成果区核对。',
                  deliverableId: 'del-table-1',
                  time: '11:11',
                },
              ]
            : [...conv.messages, userMsg]
          return {
            ...prev,
            bots: { ...prev.bots, [botId]: { ...conv, draft: '', messages: nextMessages } },
          }
        })
        if (wantsDeliverable) {
          updateWorkspace(ws.id, (prev) => ({ ...prev, panelOpen: true, selectedDeliverableId: 'del-table-1' }))
          message.success('线索核查辅助已生成《核查要点表》')
        } else if (wantsFail) {
          const failId = `b-fail-${Date.now()}`
          updateWorkspace(ws.id, (prev) => ({
            ...prev,
            bots: {
              ...prev.bots,
              [botId]: {
                ...prev.bots[botId],
                status: 'failed',
                messages: [
                  ...prev.bots[botId].messages,
                  { id: failId, role: 'bot', text: '已输出部分内容后遇到模拟异常。', status: 'failed', time: '11:11' },
                ],
              },
            },
          }))
        } else {
          startStreaming(ws.id, botId)
        }
      },
      onDraftChange: (text) =>
        updateWorkspace(ws.id, (prev) => ({
          ...prev,
          bots: { ...prev.bots, [botId]: { ...prev.bots[botId], draft: text } },
        })),
      onSelectDeliverable: (id) => updateWorkspace(ws.id, (prev) => ({ ...prev, selectedDeliverableId: id })),
      onNewDeliverable: (title, kind) => {
        const id = `del-new-${Date.now()}`
        updateWorkspace(ws.id, (prev) => ({
          ...prev,
          selectedDeliverableId: id,
          deliverables: [
            ...prev.deliverables,
            {
              id,
              title,
              kind,
              createdAt: '2026-12-14 11:12',
              updatedAt: '2026-12-14 11:12',
              versions: [],
              draft: kind === 'table' ? JSON.stringify([['', '', '']]) : '',
              draftBaseVersion: null,
            },
          ],
        }))
      },
      onChangeDraft: (deliverableId, text) =>
        updateWorkspace(ws.id, (prev) => ({
          ...prev,
          deliverables: prev.deliverables.map((d) =>
            d.id === deliverableId
              ? { ...d, draft: text, draftBaseVersion: d.draftBaseVersion ?? d.versions.at(-1)?.version ?? null }
              : d,
          ),
        })),
      onSaveVersion: (deliverableId, note) =>
        updateWorkspace(ws.id, (prev) => ({
          ...prev,
          deliverables: prev.deliverables.map((d) => {
            if (d.id !== deliverableId || d.draft === null) return d
            const nextVersion = (d.versions.at(-1)?.version ?? 0) + 1
            return {
              ...d,
              draft: null,
              draftBaseVersion: null,
              botUpdatedNotice: undefined,
              updatedAt: '2026-12-14 11:15',
              versions: [
                ...d.versions,
                {
                  version: nextVersion,
                  savedAt: '2026-12-14 11:15',
                  savedBy: state.actor.name,
                  note,
                  content: d.draft,
                },
              ],
            }
          }),
        })),
      onRestoreVersion: (deliverableId, version) =>
        updateWorkspace(ws.id, (prev) => ({
          ...prev,
          deliverables: prev.deliverables.map((d) => {
            if (d.id !== deliverableId) return d
            const target = d.versions.find((v) => v.version === version)
            if (!target || d.versions.length >= 50) return d
            const nextVersion = (d.versions.at(-1)?.version ?? 0) + 1
            return {
              ...d,
              draft: null,
              versions: [
                ...d.versions,
                {
                  version: nextVersion,
                  savedAt: '2026-12-14 11:16',
                  savedBy: state.actor.name,
                  note: `恢复自 v${version}`,
                  content: target.content,
                },
              ],
            }
          }),
        })),
      onDeleteVersion: (deliverableId, version) =>
        updateWorkspace(ws.id, (prev) => ({
          ...prev,
          deliverables: prev.deliverables.map((d) =>
            d.id === deliverableId ? { ...d, versions: d.versions.filter((v) => v.version !== version) } : d,
          ),
        })),
      onRenameDeliverable: (deliverableId, title) =>
        updateWorkspace(ws.id, (prev) => ({
          ...prev,
          deliverables: prev.deliverables.map((d) => (d.id === deliverableId ? { ...d, title } : d)),
        })),
      onConfirmConvert: () => {
        if (hasUnsavedInWorkspace(ws.id)) {
          setLeaveGuard({ action: () => setConvertOpen(true) })
        } else {
          setConvertOpen(true)
        }
      },
      onSupervise: () => message.info('督办弹窗同工作台列表（1~500 字，必填）'),
      onCloseClue: () => {
        const doClose = () => {
          setState((prev) => ({
            ...prev,
            records: prev.records.map((r) => (r.id === record.id ? { ...r, status: 'closed' } : r)),
          }))
          message.success('已线索结案，工作区转为只读')
        }
        requestGuarded(ws.id, () => {
          Modal.confirm({
            title: '确认线索结案？',
            content: '结案后工作区、对话与成果转为只读，不可再督办、转派或转案；不等于规程第 12 章案件结案。',
            okText: '确认结案',
            okButtonProps: { danger: true },
            cancelText: '取消',
            onOk: doClose,
          })
        })
      },
      onOpenSourceClue: () => pushUrl(`/prototype/workbench/clues/${record.sourceClueId}${loc.search}`),
    }
    return variant === 'A' ? <VariantA {...variantProps} /> : variant === 'B' ? <VariantB {...variantProps} /> : <VariantC {...variantProps} />
  }

  const openRecord = (record: WorkbenchRecord): void => {
    setState((prev) => ({ ...prev, lastViewedRecordId: record.id }))
    setListSearch(loc.search)
    if (record.workspaceId) {
      const botId = state.selectedBotByWorkspace[record.workspaceId] ?? 'bot-check'
      pushUrl(`/prototype/workbench/workspaces/${record.workspaceId}/bots/${botId}${loc.search}`)
    } else {
      pushUrl(`/prototype/workbench/clues/${record.id}${loc.search}`)
    }
  }

  const acceptClue = (clueId: string): void => {
    const newWsId = `ws-${clueId}`
    setState((prev) => {
      const clue = prev.records.find((r) => r.id === clueId)!
      const seed = createInitialState(prev.actor, 'empty')
      return {
        ...prev,
        records: prev.records.map((r) => (r.id === clueId ? { ...r, status: 'verifying', workspaceId: newWsId } : r)),
        workspaces: {
          ...prev.workspaces,
          [newWsId]: { ...seed.workspaces['ws-001']!, id: newWsId, recordId: clueId },
        },
        selectedBotByWorkspace: { ...prev.selectedBotByWorkspace, [newWsId]: 'bot-check' },
        lastViewedRecordId: clue.id,
      }
    })
    pushUrl(`/prototype/workbench/workspaces/${newWsId}/bots/bot-check${loc.search}`)
  }

  const confirmConvert = (): void => {
    setConvertOpen(false)
    setState((prev) => {
      const wsId = activeWorkspace?.id ?? 'ws-001'
      const clueRec = prev.records.find((r) => r.workspaceId === wsId && r.kind === 'clue')
      return {
        ...prev,
        records: prev.records.map((r) => {
          if (r.id === clueRec?.id) return { ...r, status: 'converted' }
          if (r.workspaceId === wsId && r.kind === 'case') return { ...r, status: 'in_progress' }
          return r
        }),
      }
    })
    message.success('已在当前工作区创建案件（演示中线索 XS-2026-014 对应案件请从列表 AJ-2026-006 体验）')
  }

  const isWorkspaceRoute = Boolean(wsMatch)
  const activeVariantMeta = VARIANTS.find((v) => v.key === variant) ?? VARIANTS[0]!

  return (
    <div className={`wb-proto${isWorkspaceRoute ? ' wb-proto--workspace' : ''}`} data-variant={variant}>
      <div className="wb-proto__banner">
        <Tag color="warning">原型 188</Tag>
        <span>{activeVariantMeta.name}：{activeVariantMeta.summary}</span>
      </div>
      <AppShell
        portal="business"
        status={
          <span className="ne-shell__status">
            <span className="ne-shell__dot" />
            原型内存态
          </span>
        }
        headerExtra={
          <Space size={6} wrap>
            <Select
              size="small"
              value={actorId}
              style={{ minWidth: 190 }}
              suffix={<SwapOutlined />}
              onChange={(v) => resetDemo(v as ActorId, scenario)}
              options={DEMO_ACTORS.map((a) => ({ value: a.id, label: a.roleLabel }))}
            />
            <Tooltip title="原型分支专用，不执行真实登出">
              <Button size="small" icon={<LogoutOutlined />} onClick={() => message.info('原型不执行真实登出')}>
                登出
              </Button>
            </Tooltip>
          </Space>
        }
        user={{ name: actor.name, loginName: actor.userId, meta: actor.isSupervisor ? '主管' : '办案人员' }}
      >
        {isWorkspaceRoute ? (
          renderWorkspace()
        ) : loc.pathname === '/prototype/workbench' ? (
          <WorkbenchListView
            state={state}
            search={loc.search}
            onFiltersChange={(nextSearch) => {
              setListSearch(nextSearch)
              replaceUrl(`/prototype/workbench${nextSearch}`)
            }}
            onOpenRecord={openRecord}
            onActorChange={(next) => resetDemo(next, scenario)}
            onMutate={setState}
          />
        ) : clueMatch ? (
          <ClueDetailView
            state={state}
            clue={state.records.find((r) => r.id === clueMatch[1])}
            onBack={() => pushUrl(`/prototype/workbench${listSearch}`)}
            onAccept={acceptClue}
            onOpenWorkspace={(wsId) =>
              pushUrl(`/prototype/workbench/workspaces/${wsId}/bots/${state.selectedBotByWorkspace[wsId] ?? 'bot-check'}${loc.search}`)
            }
            onOpenCase={(recordId) => {
              const rec = state.records.find((r) => r.id === recordId)
              if (rec) openRecord(rec)
            }}
          />
        ) : (
          <div className="wb-clue-detail">
            <Button onClick={() => pushUrl('/prototype/workbench')}>返回工作台</Button>
            <div className="ne-card" style={{ marginTop: 16 }}>
              <EmptyState>页面不存在</EmptyState>
            </div>
          </div>
        )}
      </AppShell>

      {activeWorkspace ? (
        <Modal
          open={convertOpen}
          title="确认转案"
          okText="确认转案"
          cancelText="取消"
          onCancel={() => setConvertOpen(false)}
          onOk={confirmConvert}
        >
          <p>
            核对核查材料与《立案（不予立案）呈批表》草稿后确认转案。转案不等于正式立案，不表示立案审批已通过；将在当前工作区创建案件，默认沿用原承办人。
          </p>
          <p className="wb-muted">提示：当前种子中已转案案件请从工作台列表打开 AJ-2026-006 体验。</p>
        </Modal>
      ) : null}

      <UnsavedLeaveModal
        open={leaveGuard !== null}
        onCancel={() => setLeaveGuard(null)}
        onKeep={() => {
          const fn = leaveGuard?.action
          setLeaveGuard(null)
          fn?.()
        }}
        onDiscard={() => {
          const wsId = activeWorkspace?.id
          const fn = leaveGuard?.action
          setLeaveGuard(null)
          if (wsId) {
            updateWorkspace(wsId, (prev) => ({
              ...prev,
              deliverables: prev.deliverables.map((d) => ({ ...d, draft: null, draftBaseVersion: null })),
            }))
          }
          fn?.()
        }}
      />

      <PrototypeSwitcher
        variants={VARIANTS}
        current={variant}
        viewportWidth={viewportWidth}
        state={state}
        leftCollapsed={leftCollapsed}
        onVariantChange={switchVariant}
        onActorChange={(next) => resetDemo(next, scenario)}
        onScenarioChange={(next) => resetDemo(actorId, next)}
        onNavigate={(path) => pushUrl(path)}
      />
      <span hidden data-system={SYSTEM_NAME} />
    </div>
  )
}

export { botById }
