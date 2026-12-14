// PROTOTYPE(#188) — 变体 B：工作区树形左栏（工作区下挂 Bot）+ 居中对话 + 无遮罩覆盖成果抽屉。
import { useState } from 'react'
import { Button, Drawer, Dropdown, Input, Space, Tag, Tooltip } from 'antd'
import {
  ArrowLeftOutlined,
  DownOutlined,
  FileDoneOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MoreOutlined,
  RightOutlined,
  SearchOutlined,
} from '@ant-design/icons'
import { StatusTag } from '../../ui/StatusTag.js'
import { BOTS, botById, statusMetaOf } from './prototype-data.js'
import { BotIcon, BotPrimaryBadge, DeliverableBody, MessageFlow, WorkspaceUnreadBadge } from './shared-ui.js'
import type { WorkspaceVariantProps } from './variant-types.js'

export const VARIANT_B_META = {
  key: 'B',
  name: '工作区树 + 覆盖式成果抽屉',
  summary: '左栏按「工作区 → Bot」树形组织；对话限宽居中；成果以 480px 无遮罩抽屉覆盖，不挤压对话。',
}

export function VariantB(props: WorkspaceVariantProps) {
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
  const [keyword, setKeyword] = useState('')
  const meta = statusMetaOf(record)
  const bot = botById(botId)

  const visibleWorkspaces = Object.values(state.workspaces).filter((ws) => {
    const r = state.records.find((x) => x.id === ws.recordId)
    if (!r || r.status === 'converted') return false
    return !keyword.trim() || `${r.code} ${r.title}`.toLowerCase().includes(keyword.trim().toLowerCase())
  })

  const tree = (
    <div className="wb-b__tree">
      {visibleWorkspaces.map((ws) => {
        const r = state.records.find((x) => x.id === ws.recordId)
        if (!r) return null
        const m = statusMetaOf(r)
        const active = ws.id === workspace.id
        return (
          <div className={`wb-b__node${active ? ' wb-b__node--active' : ''}`} key={ws.id}>
            <button
              type="button"
              className="wb-b__ws-row"
              aria-expanded={active}
              onClick={() => {
                if (!active) onSelectWorkspace(ws.id)
              }}
            >
              {active ? <DownOutlined /> : <RightOutlined />}
              <span className="wb-b__ws-text">
                <span className="wb-b__ws-title">{r.title}</span>
                <span className="wb-b__ws-sub">
                  <Tag>{r.kind === 'case' ? '案件' : '线索'}</Tag>
                  <StatusTag tone={m.tone}>{m.label}</StatusTag>
                </span>
              </span>
              <WorkspaceUnreadBadge ws={ws} />
            </button>
            {active ? (
              <div className="wb-b__children">
                {BOTS.map((b) => {
                  const conv = ws.bots[b.id]
                  const botActive = b.id === botId
                  return (
                    <button
                      key={b.id}
                      type="button"
                      className={`wb-b__bot-row${botActive ? ' wb-b__bot-row--active' : ''}`}
                      aria-current={botActive ? 'true' : undefined}
                      onClick={() => {
                        onSelectBot(b.id)
                        setMobileNavOpen(false)
                      }}
                    >
                      <BotIcon botId={b.id} />
                      <span>{b.name}</span>
                      <BotPrimaryBadge conv={conv} />
                    </button>
                  )
                })}
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )

  return (
    <div className="wb-proto-workspace wb-b">
      {!leftCollapsed ? (
        <aside className="wb-b__sider">
          <div className="wb-b__sider-top">
            <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={onBack}>
              返回工作台
            </Button>
            <Tooltip title="收起导航">
              <Button type="text" size="small" icon={<MenuFoldOutlined />} onClick={onToggleLeft} aria-label="收起导航" />
            </Tooltip>
          </div>
          <div className="wb-b__search">
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined />}
              placeholder="搜索工作区"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </div>
          <div className="wb-b__tree-scroll">{tree}</div>
          <div className="wb-b__legend">
            Bot 标识优先级：生成中 &gt; 失败 &gt; 未读 &gt; 草稿
          </div>
        </aside>
      ) : null}

      <section className="wb-b__center">
        <header className="wb-b__topbar">
          <Space size={6}>
            {leftCollapsed ? (
              <Tooltip title="展开工作区导航">
                <Button icon={<MenuUnfoldOutlined />} onClick={onToggleLeft} aria-label="展开工作区导航" />
              </Tooltip>
            ) : null}
            <Button className="wb-b__mobile-nav-btn" icon={<MenuUnfoldOutlined />} onClick={() => setMobileNavOpen(true)}>
              导航
            </Button>
            <div className="wb-b__bot-heading">
              <strong>{bot.name}</strong>
              <span className="wb-b__bot-duty">{bot.duty}</span>
            </div>
          </Space>
          <Space size={6}>
            {record.status === 'verifying' && state.actor.isSupervisor ? (
              <Button size="small" type="primary" onClick={props.onConfirmConvert}>
                确认转案
              </Button>
            ) : null}
            <Button
              size="small"
              type={workspace.panelOpen || mobilePanelOpen ? 'primary' : 'default'}
              icon={<FileDoneOutlined />}
              onClick={() => {
                if (window.matchMedia('(max-width: 1023px)').matches) setMobilePanelOpen(true)
                else onTogglePanel()
              }}
            >
              成果（{workspace.deliverables.length}）
            </Button>
            <Dropdown
              menu={{
                items: [
                  ...(record.kind === 'case' && record.sourceClueId
                    ? [{ key: 'trace', label: `查看来源线索 ${record.sourceClueCode}` }]
                    : []),
                  ...(state.actor.isSupervisor && record.assigneeId !== state.actor.userId
                    ? [{ key: 'supervise', label: '督办' }]
                    : []),
                  ...(record.kind === 'clue' && state.actor.isSupervisor
                    ? [{ key: 'close', label: '线索结案', danger: true }]
                    : []),
                ],
                onClick: ({ key }) => {
                  if (key === 'trace') props.onOpenSourceClue()
                  if (key === 'supervise') props.onSupervise()
                  if (key === 'close') props.onCloseClue()
                },
              }}
            >
              <Button size="small" icon={<MoreOutlined />} aria-label="更多操作" />
            </Dropdown>
          </Space>
        </header>
        <div className="wb-b__context-strip">
          <span className="wb-b__context-title">{record.title}</span>
          <StatusTag tone={meta.tone}>{meta.label}</StatusTag>
          {readOnly ? <Tag>只读模式</Tag> : null}
          {record.kind === 'case' ? <span className="wb-muted">转案 ≠ 正式立案</span> : null}
        </div>
        <div className="wb-b__chat-wrap">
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
            onOpenDeliverable={(id) => {
              onOpenDeliverable(id)
              if (window.matchMedia('(max-width: 1023px)').matches) setMobilePanelOpen(true)
            }}
          />
        </div>
      </section>

      {/* 桌面端：无遮罩覆盖抽屉，不挤压中栏对话宽度 */}
      <Drawer
        className="wb-b__overlay-panel"
        placement="right"
        size={480}
        mask={false}
        open={workspace.panelOpen}
        onClose={onTogglePanel}
        title="成果预览 / 编辑（覆盖层，不挤压对话）"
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
        <Input
          size="small"
          allowClear
          prefix={<SearchOutlined />}
          placeholder="搜索工作区"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ marginBottom: 12 }}
        />
        {tree}
      </Drawer>
      <Drawer
        className="wb-mobile-drawer"
        placement="right"
        size="min(94vw, 480px)"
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
    </div>
  )
}
