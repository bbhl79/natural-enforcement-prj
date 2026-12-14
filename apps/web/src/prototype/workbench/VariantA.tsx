// PROTOTYPE(#188) — 变体 A：双段式左栏（上 Bot / 下工作区）+ 内嵌并排成果栏。
import { useState } from 'react'
import { Badge, Button, Drawer, Dropdown, Input, Space, Tag, Tooltip } from 'antd'
import {
  ArrowLeftOutlined,
  CloseOutlined,
  FileDoneOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MoreOutlined,
  UnorderedListOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { StatusTag } from '../../ui/StatusTag.js'
import { BOTS, botById, statusMetaOf } from './prototype-data.js'
import { BotIcon, BotPrimaryBadge, DeliverableBody, MessageFlow, WorkspaceUnreadBadge } from './shared-ui.js'
import type { WorkspaceVariantProps } from './variant-types.js'

export const VARIANT_A_META = {
  key: 'A',
  name: '双段式左栏 + 内嵌成果栏',
  summary: '左栏上段固定 3 个 Bot、下段滚动工作区列表；右栏默认关闭，展开时内嵌挤压中栏宽度。',
}

export function VariantA(props: WorkspaceVariantProps) {
  const {
    state,
    workspace,
    record,
    botId,
    botConv,
    writable,
    readOnly,
    leftCollapsed,
    onToggleLeft,
    onBack,
    onSelectBot,
    onSelectWorkspace,
    onTogglePanel,
    onOpenDeliverable,
  } = props
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [mobilePanelOpen, setMobilePanelOpen] = useState(false)
  const [wsKeyword, setWsKeyword] = useState('')
  const meta = statusMetaOf(record)
  const bot = botById(botId)
  const isCase = record.kind === 'case'

  const visibleWorkspaces = Object.values(state.workspaces).filter((ws) => {
    const r = state.records.find((x) => x.id === ws.recordId)
    if (!r || r.status === 'converted') return false
    if (wsKeyword.trim() && !`${r.code} ${r.title}`.toLowerCase().includes(wsKeyword.trim().toLowerCase())) {
      return false
    }
    return true
  })

  const botList = (
    <div className="wb-a__bots">
      {BOTS.map((b) => {
        const conv = workspace.bots[b.id]
        const active = b.id === botId
        return (
          <button
            key={b.id}
            type="button"
            className={`wb-a__bot${active ? ' wb-a__bot--active' : ''}`}
            aria-current={active ? 'true' : undefined}
            onClick={() => {
              onSelectBot(b.id)
              setMobileNavOpen(false)
            }}
          >
            <BotIcon botId={b.id} />
            <span className="wb-a__bot-name">{b.name}</span>
            <BotPrimaryBadge conv={conv} />
          </button>
        )
      })}
    </div>
  )

  const workspaceList = (
    <div className="wb-a__workspaces">
      <div className="wb-a__ws-search">
        <Input
          size="small"
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索编号 / 标题"
          value={wsKeyword}
          onChange={(e) => setWsKeyword(e.target.value)}
        />
      </div>
      <div className="wb-a__ws-scroll">
        {visibleWorkspaces.map((ws) => {
          const r = state.records.find((x) => x.id === ws.recordId)
          if (!r) return null
          const m = statusMetaOf(r)
          const active = ws.id === workspace.id
          return (
            <button
              key={ws.id}
              type="button"
              className={`wb-a__ws${active ? ' wb-a__ws--active' : ''}`}
              onClick={() => {
                onSelectWorkspace(ws.id)
                setMobileNavOpen(false)
              }}
            >
              <div className="wb-a__ws-top">
                <Tag>{r.kind === 'case' ? '案件' : '线索'}</Tag>
                <StatusTag tone={m.tone}>{m.label}</StatusTag>
                <WorkspaceUnreadBadge ws={ws} />
              </div>
              <div className="wb-a__ws-title">{r.title}</div>
              <div className="wb-a__ws-code">{r.code}</div>
            </button>
          )
        })}
      </div>
    </div>
  )

  const adminActions = (
    <>
      {isCase && record.sourceClueId ? (
        <Button size="small" type="link" onClick={props.onOpenSourceClue}>
          来源线索 {record.sourceClueCode}
        </Button>
      ) : null}
      {record.status === 'verifying' && state.actor.isSupervisor ? (
        <Button size="small" type="primary" onClick={props.onConfirmConvert}>
          确认转案
        </Button>
      ) : null}
      <Dropdown
        menu={{
          items: [
            ...(state.actor.isSupervisor && record.assigneeId !== state.actor.userId
              ? [{ key: 'supervise', label: '督办' }]
              : []),
            ...(record.kind === 'clue' && state.actor.isSupervisor
              ? [{ key: 'close', label: '线索结案', danger: true }]
              : []),
          ],
          onClick: ({ key }) => {
            if (key === 'supervise') props.onSupervise()
            if (key === 'close') props.onCloseClue()
          },
        }}
      >
        <Button size="small" icon={<MoreOutlined />} aria-label="更多操作" />
      </Dropdown>
    </>
  )

  return (
    <div className="wb-proto-workspace wb-a">
      {/* 桌面左栏：宽栏双段 / 折叠图标轨 */}
      <aside className={`wb-a__sider${leftCollapsed ? ' wb-a__sider--collapsed' : ''}`}>
        {leftCollapsed ? (
          <>
            <Tooltip title="返回工作台" placement="right">
              <Button type="text" icon={<ArrowLeftOutlined />} onClick={onBack} aria-label="返回工作台" />
            </Tooltip>
            <Tooltip title="展开左栏" placement="right">
              <Button type="text" icon={<MenuUnfoldOutlined />} onClick={onToggleLeft} aria-label="展开左栏" />
            </Tooltip>
            <div className="wb-a__rail-bots">
              {BOTS.map((b) => {
                const conv = workspace.bots[b.id]
                const hasAlert = conv.status === 'streaming' || conv.status === 'failed' || conv.unread > 0 || conv.draft.trim()
                return (
                  <Tooltip key={b.id} title={`${b.name}${hasAlert ? '（有待处理标识）' : ''}`} placement="right">
                    <Badge dot={Boolean(hasAlert)} color={conv.status === 'failed' ? 'red' : 'green'}>
                      <button
                        type="button"
                        className={`wb-a__rail-btn${b.id === botId ? ' wb-a__rail-btn--active' : ''}`}
                        onClick={() => onSelectBot(b.id)}
                        aria-label={b.name}
                      >
                        <BotIcon botId={b.id} />
                      </button>
                    </Badge>
                  </Tooltip>
                )
              })}
            </div>
            <div className="wb-a__rail-foot">
              <Dropdown
                placement="rightTop"
                menu={{
                  items: visibleWorkspaces.map((ws) => {
                    const r = state.records.find((x) => x.id === ws.recordId)!
                    return { key: ws.id, label: `${r.code} ${r.title}` }
                  }),
                  onClick: ({ key }) => onSelectWorkspace(key),
                }}
              >
                <Button type="text" icon={<UnorderedListOutlined />} aria-label="切换工作区" />
              </Dropdown>
            </div>
          </>
        ) : (
          <>
            <div className="wb-a__sider-head">
              <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={onBack}>
                返回工作台
              </Button>
              <Tooltip title="折叠左栏">
                <Button type="text" size="small" icon={<MenuFoldOutlined />} onClick={onToggleLeft} aria-label="折叠左栏" />
              </Tooltip>
            </div>
            <div className="wb-a__section-label">当前工作区 Bot</div>
            {botList}
            <div className="wb-a__section-label wb-a__section-label--ws">工作区（{visibleWorkspaces.length}）</div>
            {workspaceList}
          </>
        )}
      </aside>

      {/* 中栏：当前 Bot 对话 */}
      <section className="wb-a__center">
        <header className="wb-a__mobile-bar">
          <Button icon={<MenuUnfoldOutlined />} onClick={() => setMobileNavOpen(true)}>
            工作区 / Bot
          </Button>
          <Button
            type={workspace.panelOpen ? 'primary' : 'default'}
            icon={<FileDoneOutlined />}
            onClick={() => setMobilePanelOpen(true)}
          >
            成果（{workspace.deliverables.length}）
          </Button>
        </header>
        <header className="wb-a__conv-head">
          <div className="wb-a__conv-title">
            <div className="wb-a__conv-title-row">
              <strong>{record.title}</strong>
              <StatusTag tone={meta.tone}>{meta.label}</StatusTag>
              {readOnly ? <Tag>只读</Tag> : null}
            </div>
            <div className="wb-a__conv-sub">
              {bot.name} · {record.code} · 承办人 {record.assigneeName ?? '—'}
            </div>
          </div>
          <Space wrap className="wb-a__conv-actions">
            {adminActions}
            <Button
              size="small"
              type={workspace.panelOpen ? 'primary' : 'default'}
              icon={<FileDoneOutlined />}
              onClick={onTogglePanel}
            >
              成果（{workspace.deliverables.length}）
            </Button>
          </Space>
        </header>
        <MessageFlow
          ws={workspace}
          conv={botConv}
          botId={botId}
          writable={writable}
          showDeliverableCard={!readOnly}
          onLoadEarlier={props.onLoadEarlier}
          onStop={props.onStop}
          onRetry={props.onRetry}
          onSend={props.onSend}
          onDraftChange={props.onDraftChange}
          onOpenDeliverable={onOpenDeliverable}
        />
      </section>

      {/* 桌面右栏：默认关闭，展开时内嵌并排 */}
      {workspace.panelOpen ? (
        <aside className="wb-a__deliverable">
          <div className="wb-panel-head">
            <span>成果预览 / 编辑</span>
            <Button type="text" size="small" icon={<CloseOutlined />} onClick={onTogglePanel} aria-label="关闭成果栏" />
          </div>
          <DeliverableBody
            ws={workspace}
            writable={writable}
            onSelectDeliverable={props.onSelectDeliverable}
            onNewDeliverable={props.onNewDeliverable}
            onChangeDraft={props.onChangeDraft}
            onSaveVersion={props.onSaveVersion}
            onRestoreVersion={props.onRestoreVersion}
            onDeleteVersion={props.onDeleteVersion}
            onRename={props.onRenameDeliverable}
          />
        </aside>
      ) : null}

      {/* 窄屏抽屉：左栏导航 / 右栏成果 */}
      <Drawer
        className="wb-mobile-drawer"
        placement="left"
        size={300}
        open={mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        title={
          <Button type="link" icon={<ArrowLeftOutlined />} onClick={onBack} style={{ padding: 0 }}>
            返回工作台
          </Button>
        }
      >
        <div className="wb-a__drawer-section">当前工作区 Bot</div>
        {botList}
        <div className="wb-a__drawer-section">工作区</div>
        {workspaceList}
      </Drawer>
      <Drawer
        className="wb-mobile-drawer"
        placement="right"
        size="min(94vw, 420px)"
        open={mobilePanelOpen}
        onClose={() => setMobilePanelOpen(false)}
        title="成果预览 / 编辑"
      >
        <DeliverableBody
          ws={workspace}
          writable={writable}
          onSelectDeliverable={props.onSelectDeliverable}
          onNewDeliverable={props.onNewDeliverable}
          onChangeDraft={props.onChangeDraft}
          onSaveVersion={props.onSaveVersion}
          onRestoreVersion={props.onRestoreVersion}
          onDeleteVersion={props.onDeleteVersion}
          onRename={props.onRenameDeliverable}
        />
      </Drawer>
      <span hidden data-bot-duty={bot.duty} />
    </div>
  )
}
