// PROTOTYPE(#188) — 变体 C：通栏办案命令栏 + 紧凑双列表 + 宽文档工作台。
import { useState } from 'react'
import { Button, Drawer, Dropdown, Tag, Tooltip } from 'antd'
import {
  ArrowLeftOutlined,
  DownOutlined,
  FileDoneOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  MoreOutlined,
} from '@ant-design/icons'
import { StatusTag } from '../../ui/StatusTag.js'
import { BOTS, botById, statusMetaOf } from './prototype-data.js'
import { BotIcon, BotPrimaryBadge, DeliverableBody, MessageFlow, WorkspaceUnreadBadge } from './shared-ui.js'
import type { WorkspaceVariantProps } from './variant-types.js'

export const VARIANT_C_META = {
  key: 'C',
  name: '通栏命令栏 + 宽文档工作台',
  summary: '顶栏下通栏承载返回、工作区切换与状态动作；左栏紧凑双列表；右栏占 44% 宽便于对照对话改文书。',
}

export function VariantC(props: WorkspaceVariantProps) {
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
  const meta = statusMetaOf(record)
  const bot = botById(botId)
  const allWorkspaces = Object.values(state.workspaces).filter((ws) => {
    const r = state.records.find((x) => x.id === ws.recordId)
    return r && r.status !== 'converted'
  })

  const compactLists = (
    <>
      <div className="wb-c__group">
        <div className="wb-c__group-label">工作区</div>
        {allWorkspaces.map((ws) => {
          const r = state.records.find((x) => x.id === ws.recordId)!
          const active = ws.id === workspace.id
          return (
            <button
              key={ws.id}
              type="button"
              className={`wb-c__ws${active ? ' wb-c__ws--active' : ''}`}
              onClick={() => {
                onSelectWorkspace(ws.id)
                setMobileNavOpen(false)
              }}
            >
              <span className="wb-c__ws-name">{r.title}</span>
              <StatusTag tone={statusMetaOf(r).tone}>{statusMetaOf(r).label}</StatusTag>
              <WorkspaceUnreadBadge ws={ws} />
            </button>
          )
        })}
      </div>
      <div className="wb-c__group wb-c__group--bots">
        <div className="wb-c__group-label">当前 Bot</div>
        {BOTS.map((b) => {
          const conv = workspace.bots[b.id]
          const active = b.id === botId
          return (
            <button
              key={b.id}
              type="button"
              className={`wb-c__bot${active ? ' wb-c__bot--active' : ''}`}
              onClick={() => {
                onSelectBot(b.id)
                setMobileNavOpen(false)
              }}
            >
              <BotIcon botId={b.id} />
              <span className="wb-c__bot-text">
                <strong>{b.name}</strong>
                <small>{b.duty}</small>
              </span>
              <BotPrimaryBadge conv={conv} />
            </button>
          )
        })}
      </div>
    </>
  )

  return (
    <div className="wb-proto-workspace wb-c">
      {/* 通栏办案命令栏：跨三栏顶部 */}
      <header className="wb-c__command">
        <div className="wb-c__command-left">
          <Button type="text" size="small" icon={<ArrowLeftOutlined />} onClick={onBack}>
            返回工作台
          </Button>
          <span className="wb-c__divider" />
          <Button className="wb-c__mobile-only" size="small" icon={<MenuUnfoldOutlined />} onClick={() => setMobileNavOpen(true)}>
            导航
          </Button>
          <Dropdown
            trigger={['click']}
            menu={{
              selectedKeys: [workspace.id],
              items: allWorkspaces.map((ws) => {
                const r = state.records.find((x) => x.id === ws.recordId)!
                return { key: ws.id, label: `${r.code} · ${r.title}` }
              }),
              onClick: ({ key }) => onSelectWorkspace(key),
            }}
          >
            <Button type="text" size="small" className="wb-c__ws-switch">
              <strong>{record.code}</strong>
              <span className="wb-c__ws-switch-title">{record.title}</span>
              <DownOutlined />
            </Button>
          </Dropdown>
          <StatusTag tone={meta.tone}>{meta.label}</StatusTag>
          {readOnly ? <Tag>只读</Tag> : null}
          {record.kind === 'case' && record.sourceClueId ? (
            <Button size="small" type="link" onClick={props.onOpenSourceClue}>
              来源线索 {record.sourceClueCode}
            </Button>
          ) : null}
        </div>
        <div className="wb-c__command-right">
          <span className="wb-c__assignee">承办人：{record.assigneeName ?? '—'}</span>
          {record.status === 'verifying' && state.actor.isSupervisor ? (
            <Button size="small" type="primary" onClick={props.onConfirmConvert}>
              确认转案
            </Button>
          ) : null}
          {state.actor.isSupervisor && record.assigneeId !== state.actor.userId ? (
            <Button size="small" onClick={props.onSupervise}>
              督办
            </Button>
          ) : null}
          <Dropdown
            menu={{
              items: [
                ...(record.kind === 'clue' && state.actor.isSupervisor
                  ? [{ key: 'close', label: '线索结案', danger: true }]
                  : []),
                { key: 'note', label: '转案不等于正式立案审批通过', disabled: true },
              ],
              onClick: ({ key }) => {
                if (key === 'close') props.onCloseClue()
              },
            }}
          >
            <Button size="small" icon={<MoreOutlined />} aria-label="更多操作" />
          </Dropdown>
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
        </div>
      </header>

      <div className="wb-c__body">
        <aside className={`wb-c__sider${leftCollapsed ? ' wb-c__sider--collapsed' : ''}`}>
          {leftCollapsed ? (
            <div className="wb-c__rail">
              <Tooltip title="展开左栏" placement="right">
                <Button type="text" icon={<MenuUnfoldOutlined />} onClick={onToggleLeft} aria-label="展开左栏" />
              </Tooltip>
              {BOTS.map((b) => (
                <Tooltip key={b.id} title={b.name} placement="right">
                  <button
                    type="button"
                    className={`wb-c__rail-bot${b.id === botId ? ' wb-c__rail-bot--active' : ''}`}
                    onClick={() => onSelectBot(b.id)}
                    aria-label={b.name}
                  >
                    <BotIcon botId={b.id} />
                  </button>
                </Tooltip>
              ))}
            </div>
          ) : (
            <>
              {compactLists}
              <div className="wb-c__sider-foot">
                <Button type="text" size="small" block icon={<MenuFoldOutlined />} onClick={onToggleLeft}>
                  折叠左栏
                </Button>
              </div>
            </>
          )}
        </aside>

        <section className="wb-c__center">
          <div className="wb-c__bot-bar">
            <strong>{bot.name}</strong>
            <span className="wb-muted">{bot.duty}</span>
          </div>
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
        </section>

        {workspace.panelOpen ? (
          <aside className="wb-c__deliverable">
            <div className="wb-panel-head">
              <span>文档工作台（对照对话编辑）</span>
              <Button type="text" size="small" onClick={onTogglePanel}>
                收起
              </Button>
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
      </div>

      <Drawer
        className="wb-mobile-drawer"
        placement="left"
        size={310}
        open={mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        title="工作区与 Bot"
      >
        {compactLists}
      </Drawer>
      <Drawer
        className="wb-mobile-drawer"
        placement="right"
        size="min(96vw, 520px)"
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
