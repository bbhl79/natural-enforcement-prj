// PROTOTYPE(#188) — 共享叶子组件（非布局）。各变体自行决定栏位、页头与抽屉结构。
import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  Button,
  Dropdown,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
} from 'antd'
import {
  ArrowDownOutlined,
  CheckOutlined,
  CloseOutlined,
  DeleteOutlined,
  DownloadOutlined,
  EditOutlined,
  EyeOutlined,
  FileDoneOutlined,
  FileTextOutlined,
  HistoryOutlined,
  LoadingOutlined,
  PlusOutlined,
  ReloadOutlined,
  RobotOutlined,
  SaveOutlined,
  SendOutlined,
  StopOutlined,
  TableOutlined,
  UserOutlined,
  WarningOutlined,
} from '@ant-design/icons'
import { App as AntApp } from 'antd'
import {
  BOTS,
  botById,
  type BotId,
  type ConversationMessage,
  type ConversationState,
  type WorkspaceState,
} from './prototype-data.js'

/** 同一 Bot 项只显示一个主标识：生成中 > 失败警示 > 未读条数(>99 显示 99+) > 草稿 */
export function BotPrimaryBadge({ conv }: { conv: ConversationState }) {
  if (conv.status === 'streaming') {
    return (
      <span className="wb-badge wb-badge--streaming">
        <LoadingOutlined spin /> 生成中
      </span>
    )
  }
  if (conv.status === 'failed') {
    return (
      <span className="wb-badge wb-badge--failed">
        <WarningOutlined /> 失败
      </span>
    )
  }
  if (conv.unread > 0) {
    return <span className="wb-badge wb-badge--unread">{conv.unread > 99 ? '99+' : conv.unread}</span>
  }
  if (conv.draft.trim().length > 0) {
    return <span className="wb-badge wb-badge--draft">草稿</span>
  }
  return null
}

export function WorkspaceUnreadBadge({ ws }: { ws: WorkspaceState }) {
  const total = BOTS.reduce((sum, b) => sum + ws.bots[b.id].unread, 0)
  if (total <= 0) return null
  return <span className="wb-badge wb-badge--unread">{total > 99 ? '99+' : total}</span>
}

export function BotIcon({ botId }: { botId: BotId }) {
  return (
    <span className={`wb-bot-icon wb-bot-icon--${botId}`} aria-hidden="true">
      {botId === 'bot-check' ? <FileDoneOutlined /> : botId === 'bot-doc' ? <EditOutlined /> : <RobotOutlined />}
    </span>
  )
}

interface MessageFlowProps {
  ws: WorkspaceState
  conv: ConversationState
  botId: BotId
  writable: boolean
  showDeliverableCard: boolean
  onLoadEarlier: () => void
  onStop: () => void
  onRetry: (messageId: string) => void
  onSend: (text: string) => void
  onDraftChange: (text: string) => void
  onOpenDeliverable: (deliverableId: string) => void
}

export function MessageFlow({
  ws,
  conv,
  botId,
  writable,
  showDeliverableCard,
  onLoadEarlier,
  onStop,
  onRetry,
  onSend,
  onDraftChange,
  onOpenDeliverable,
}: MessageFlowProps) {
  const bot = botById(botId)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [awayFromBottom, setAwayFromBottom] = useState(false)
  const latestBot = [...conv.messages].reverse().find((m) => m.role === 'bot')

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    if (conv.unread > 0 && conv.messages.length > 0) {
      el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight - 160)
      setAwayFromBottom(true)
    } else {
      el.scrollTop = el.scrollHeight
      setAwayFromBottom(false)
    }
    // 仅在切换 Bot / 工作区时定位，不跟随每次输入跳动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.id, botId])

  const handleScroll = (): void => {
    const el = scrollRef.current
    if (!el) return
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight
    setAwayFromBottom(dist > 80)
  }

  const scrollToBottom = (): void => {
    const el = scrollRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    setAwayFromBottom(false)
  }

  const renderMessage = (m: ConversationMessage, index: number, all: readonly ConversationMessage[]) => {
    const isLatestBot = latestBot?.id === m.id
    const showNewDivider = index > 0 && conv.unread > 0 && index === all.length - conv.unread
    return (
      <div key={m.id}>
        {showNewDivider ? (
          <div className="wb-new-divider">
            <span>以下为 {conv.unread} 条新消息</span>
          </div>
        ) : null}
        <div className={`wb-msg wb-msg--${m.role}`}>
          <div className="wb-msg__avatar" aria-hidden="true">
            {m.role === 'bot' ? <BotIcon botId={botId} /> : <UserOutlined />}
          </div>
          <div className="wb-msg__body">
            <div className="wb-msg__meta">
              <span>{m.role === 'bot' ? bot.name : '我'}</span>
              <span className="wb-msg__time">{m.time}</span>
            </div>
            <div className={`wb-msg__bubble${m.status === 'failed' ? ' wb-msg__bubble--failed' : ''}`}>
              {m.text}
              {m.status === 'streaming' ? (
                <span className="wb-msg__streaming-hint">
                  <LoadingOutlined spin /> 正在生成…
                </span>
              ) : null}
            </div>
            {showDeliverableCard && m.deliverableId ? (
              <button
                type="button"
                className="wb-deliverable-card"
                onClick={() => onOpenDeliverable(m.deliverableId!)}
              >
                <FileDoneOutlined />
                <span>
                  <strong>成果已就绪</strong>
                  <small>核查要点表 · 点击打开右侧成果区核对</small>
                </span>
              </button>
            ) : null}
            {m.status === 'stopped' ? (
              <div className="wb-msg__foot">
                <span>已停止生成</span>
                {writable && isLatestBot ? (
                  <Button size="small" type="link" icon={<ReloadOutlined />} onClick={() => onRetry(m.id)}>
                    重试
                  </Button>
                ) : null}
              </div>
            ) : null}
            {m.status === 'failed' ? (
              <div className="wb-msg__foot wb-msg__foot--failed">
                <span>回复生成失败</span>
                {writable && isLatestBot ? (
                  <Button size="small" type="link" icon={<ReloadOutlined />} onClick={() => onRetry(m.id)}>
                    重试
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="wb-conversation">
      <div className="wb-conversation__scroll" ref={scrollRef} onScroll={handleScroll}>
        {conv.messages.length === 0 ? (
          <div className="wb-empty-chat">
            <BotIcon botId={botId} />
            <h3>{bot.name}</h3>
            <p>{bot.duty}</p>
            <div className="wb-suggestions">
              {bot.suggestions.map((s) => (
                <button
                  key={s}
                  type="button"
                  className="wb-suggestion"
                  disabled={!writable || conv.status === 'streaming'}
                  onClick={() => onSend(s)}
                >
                  {s}
                </button>
              ))}
            </div>
            {!writable ? <span className="wb-muted">只读模式下不可发送建议提问</span> : null}
          </div>
        ) : (
          <>
            <div className="wb-history-top">
              {conv.earlierMessages.length > 0 && !conv.loadedEarlier ? (
                <Button size="small" type="link" onClick={onLoadEarlier}>
                  加载更早消息（{conv.earlierMessages.length} 条）
                </Button>
              ) : (
                <span>没有更早的消息了</span>
              )}
            </div>
            {conv.loadedEarlier ? conv.earlierMessages.map((m, i, arr) => renderMessage(m, i, arr)) : null}
            {conv.messages.map((m, i, arr) => renderMessage(m, i, arr))}
          </>
        )}
      </div>
      {awayFromBottom && conv.messages.length > 0 ? (
        <button type="button" className="wb-back-bottom" onClick={scrollToBottom}>
          <ArrowDownOutlined /> 有新消息，回到底部
        </button>
      ) : null}
      {writable ? (
        <div className="wb-composer">
          <Input.TextArea
            value={conv.draft}
            autoSize={{ minRows: 2, maxRows: 5 }}
            placeholder={`向「${bot.name}」提问；输入「失败」可模拟回复失败，输入「成果」可模拟生成成果`}
            onChange={(e) => onDraftChange(e.target.value)}
            onPressEnter={(e) => {
              if (!e.shiftKey && conv.draft.trim() && conv.status !== 'streaming') {
                e.preventDefault()
                onSend(conv.draft.trim())
              }
            }}
          />
          <div className="wb-composer__bar">
            <span className="wb-muted">
              {conv.draft.trim() ? '草稿已暂存（仅当前用户可见，不随转派交接）' : 'Enter 发送，Shift+Enter 换行'}
            </span>
            {conv.status === 'streaming' ? (
              <Button danger icon={<StopOutlined />} onClick={onStop}>
                停止
              </Button>
            ) : (
              <Button
                type="primary"
                icon={<SendOutlined />}
                disabled={!conv.draft.trim()}
                onClick={() => onSend(conv.draft.trim())}
              >
                发送
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="wb-readonly-bar">
          {ws.readOnlyTrace
            ? '已转案线索只读溯源视图，不可对话；从案件进入可继续办理'
            : '仅当前承办人可对话，当前为只读模式'}
        </div>
      )}
    </div>
  )
}

export function TablePreview({ content }: { content: string }) {
  let rows: string[][]
  try {
    rows = JSON.parse(content) as string[][]
  } catch {
    rows = []
  }
  return (
    <Table
      size="small"
      bordered
      pagination={false}
      dataSource={rows.map((r, i) => ({ key: i, seq: i + 1, item: r[0], detail: r[1], note: r[2] }))}
      columns={[
        { title: '序号', dataIndex: 'seq', width: 52 },
        { title: '核查事项', dataIndex: 'item', width: 120 },
        { title: '核查情况', dataIndex: 'detail' },
        { title: '备注', dataIndex: 'note', width: 110 },
      ]}
    />
  )
}

export function MarkdownPreview({ content }: { content: string }) {
  // 原型用轻量安全渲染表达层级：不渲染原始 HTML、不渲染外链图片。
  const lines = content.split('\n')
  return (
    <div className="wb-md">
      {lines.map((line, i) => {
        if (line.startsWith('### ')) return <h4 key={i}>{line.slice(4)}</h4>
        if (line.startsWith('## ')) return <h3 key={i}>{line.slice(3)}</h3>
        if (line.startsWith('# ')) return <h2 key={i}>{line.slice(2)}</h2>
        if (line.startsWith('> ')) return <blockquote key={i}>{line.slice(2)}</blockquote>
        if (line.startsWith('- ')) return <li key={i}>{line.slice(2)}</li>
        if (!line.trim()) return <div key={i} className="wb-md__gap" />
        return <p key={i}>{line}</p>
      })}
    </div>
  )
}

interface DeliverableBodyProps {
  ws: WorkspaceState
  writable: boolean
  onSelectDeliverable: (id: string) => void
  onNewDeliverable: (title: string, kind: 'markdown' | 'table') => void
  onChangeDraft: (deliverableId: string, text: string) => void
  onSaveVersion: (deliverableId: string, note: string) => void
  onRestoreVersion: (deliverableId: string, version: number) => void
  onDeleteVersion: (deliverableId: string, version: number) => void
  onRename: (deliverableId: string, title: string) => void
}

export function DeliverableBody({
  ws,
  writable,
  onSelectDeliverable,
  onNewDeliverable,
  onChangeDraft,
  onSaveVersion,
  onRestoreVersion,
  onDeleteVersion,
  onRename,
}: DeliverableBodyProps) {
  const { message } = AntApp.useApp()
  const [editing, setEditing] = useState(false)
  const [note, setNote] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [previewVersion, setPreviewVersion] = useState<number | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newKind, setNewKind] = useState<'markdown' | 'table'>('markdown')

  const deliverable = ws.deliverables.find((d) => d.id === ws.selectedDeliverableId) ?? ws.deliverables[0]
  useEffect(() => {
    setEditing(false)
    setPreviewVersion(null)
    setNote('')
  }, [deliverable?.id, ws.id])

  if (ws.deliverables.length === 0 || !deliverable) {
    return (
      <div className="wb-deliverable-empty">
        <Empty description="暂无成果" />
        {writable ? (
          <>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreateOpen(true)}>
              新建成果
            </Button>
            <p className="wb-muted">也可通过 Bot 对话生成</p>
          </>
        ) : null}
        <CreateDeliverableModal
          open={createOpen}
          title={newTitle}
          kind={newKind}
          onTitle={setNewTitle}
          onKind={setNewKind}
          onCancel={() => setCreateOpen(false)}
          onOk={() => {
            onNewDeliverable(newTitle.trim(), newKind)
            setCreateOpen(false)
            setNewTitle('')
            setEditing(true)
          }}
        />
        <LocalDemoNotice />
      </div>
    )
  }

  const latest = deliverable.versions.at(-1)
  const viewingVersion = previewVersion !== null ? deliverable.versions.find((v) => v.version === previewVersion) : undefined
  const isDirty = writable && deliverable.draft !== null
  const currentText = deliverable.draft ?? latest?.content ?? ''
  const unchanged = latest !== undefined && currentText === latest.content
  const blank =
    deliverable.kind === 'markdown'
      ? currentText.trim().length === 0
      : (() => {
          try {
            const rows = JSON.parse(currentText) as string[][]
            return rows.length === 0 || !rows.some((r) => r.some((c) => c.trim().length > 0))
          } catch {
            return true
          }
        })()
  const atCap = deliverable.versions.length >= 50
  const canSave = writable && editing && !unchanged && !blank && !atCap
  const disabledReason = atCap
    ? '已达 50 版上限，请先导出或删除旧版本'
    : blank
      ? '内容不能为空'
      : unchanged
        ? '与最新版本相比无改动'
        : ''

  const save = (): void => {
    if (!canSave) return
    onSaveVersion(deliverable.id, note.trim())
    setNote('')
    setEditing(false)
    setPreviewVersion(null)
    message.success(`已保存 v${deliverable.versions.length + 1}`)
  }

  const download = (content: string, version: number): void => {
    const payload = deliverable.kind === 'table' ? '﻿' + content : content
    const blob = new Blob([payload], {
      type: deliverable.kind === 'table' ? 'text/csv;charset=utf-8' : 'text/markdown;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '').replace(/(\d{8})(\d{4})/, '$1-$2')
    a.href = url
    a.download = `${deliverable.title}_v${version}_${stamp}.${deliverable.kind === 'table' ? 'csv' : 'md'}`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="wb-deliverable">
      <div className="wb-deliverable__switcher">
        <Dropdown
          trigger={['click']}
          menu={{
            selectedKeys: [deliverable.id],
            items: ws.deliverables.map((d) => ({
              key: d.id,
              label: (
                <span className="wb-deliverable__option">
                  {d.kind === 'table' ? <TableOutlined /> : <FileTextOutlined />}
                  <span>{d.title}</span>
                  <Tag>{d.kind === 'table' ? '表格' : '文档'}</Tag>
                  <span className="wb-muted">v{d.versions.length}</span>
                  {d.draft !== null && writable ? <span className="wb-badge wb-badge--draft">未保存</span> : null}
                </span>
              ),
            })),
            onClick: ({ key }) => onSelectDeliverable(key),
          }}
        >
          <Button className="wb-deliverable__selector">
            {deliverable.kind === 'table' ? <TableOutlined /> : <FileTextOutlined />}
            <span className="wb-deliverable__title">{deliverable.title}</span>
            {isDirty ? <span className="wb-badge wb-badge--draft">未保存</span> : null}
          </Button>
        </Dropdown>
        {writable ? (
          <Button size="small" icon={<EditOutlined />} onClick={() => setCreateOpen(true)}>
            新建
          </Button>
        ) : null}
      </div>

      {deliverable.corrupted ? (
        <Alert type="error" showIcon title="本地成果数据已损坏" />
      ) : (
        <>
          <div className="wb-deliverable__toolbar">
            <Select
              size="small"
              value={previewVersion ?? latest?.version}
              style={{ minWidth: 128 }}
              onChange={(v) => setPreviewVersion(v)}
              options={deliverable.versions.map((v) => ({
                value: v.version,
                label: `v${v.version} · ${v.savedBy}`,
              }))}
            />
            <Tooltip title="版本历史">
              <Button size="small" icon={<HistoryOutlined />} onClick={() => setHistoryOpen((v) => !v)}>
                历史
              </Button>
            </Tooltip>
            {viewingVersion ? (
              <Button size="small" icon={<DownloadOutlined />} onClick={() => download(viewingVersion.content, viewingVersion.version)}>
                下载
              </Button>
            ) : null}
            {writable && !viewingVersion ? (
              <>
                <Button
                  size="small"
                  type={editing ? 'default' : 'primary'}
                  ghost={!editing}
                  icon={editing ? <EyeOutlined /> : <EditOutlined />}
                  onClick={() => setEditing((v) => !v)}
                >
                  {editing ? '预览' : '编辑'}
                </Button>
                {editing ? (
                  <>
                    <Input
                      size="small"
                      className="wb-deliverable__note"
                      maxLength={100}
                      placeholder="版本说明（选填，≤100 字）"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                    />
                    <Tooltip title={canSave ? '追加一个新版本' : disabledReason}>
                      <Button size="small" type="primary" icon={<SaveOutlined />} disabled={!canSave} onClick={save}>
                        保存版本
                      </Button>
                    </Tooltip>
                  </>
                ) : null}
              </>
            ) : null}
            {viewingVersion && writable ? (
              <Popconfirm
                title={`恢复 v${viewingVersion.version}？`}
                description="将复制为新版本，不改写历史版本"
                onConfirm={() => {
                  onRestoreVersion(deliverable.id, viewingVersion.version)
                  setPreviewVersion(null)
                  message.success(`已恢复自 v${viewingVersion.version}`)
                }}
              >
                <Button size="small" icon={<ReloadOutlined />}>
                  恢复此版本
                </Button>
              </Popconfirm>
            ) : null}
          </div>

          {deliverable.storageFailed ? (
            <Alert
              type="warning"
              showIcon
              title="草稿暂存失败，刷新页面将丢失当前修改"
              description="可导出当前编辑内容，或清理本地演示成果缓存（不影响登录会话）。"
              action={
                <Space>
                  <Button size="small" onClick={() => download(currentText, latest?.version ?? 0)}>
                    导出
                  </Button>
                  <Button size="small" danger>
                    清理演示缓存
                  </Button>
                </Space>
              }
            />
          ) : null}
          {deliverable.botUpdatedNotice && writable ? (
            <Alert
              type="info"
              showIcon
              closable
              title={deliverable.botUpdatedNotice}
              description="保存时将提示版本冲突，可选择另存为新版本、加载最新版本或取消。"
            />
          ) : null}
          {viewingVersion ? (
            <Alert
              type="warning"
              banner
              title={`正在预览历史版本 v${viewingVersion.version}（只读快照，不做 diff）· ${viewingVersion.savedAt}`}
            />
          ) : null}

          <div className="wb-deliverable__content">
            {viewingVersion ? (
              deliverable.kind === 'table' ? (
                <TablePreview content={viewingVersion.content} />
              ) : (
                <MarkdownPreview content={viewingVersion.content} />
              )
            ) : editing ? (
              deliverable.kind === 'table' ? (
                <TableEditor content={currentText} onChange={(next) => onChangeDraft(deliverable.id, next)} />
              ) : (
                <Input.TextArea
                  className="wb-md-editor"
                  value={currentText}
                  onChange={(e) => onChangeDraft(deliverable.id, e.target.value)}
                />
              )
            ) : deliverable.kind === 'table' ? (
              <TablePreview content={currentText} />
            ) : (
              <MarkdownPreview content={currentText} />
            )}
            {historyOpen ? (
              <div className="wb-version-list">
                <div className="wb-version-list__head">
                  <strong>历史版本（{deliverable.versions.length}/50）</strong>
                  <Button size="small" type="text" icon={<CloseOutlined />} onClick={() => setHistoryOpen(false)} />
                </div>
                {[...deliverable.versions].reverse().map((v) => (
                  <div className="wb-version-item" key={v.version}>
                    <button type="button" onClick={() => setPreviewVersion(v.version)}>
                      <strong>v{v.version}</strong>
                      <span>{v.note || '无说明'}</span>
                      <small>
                        {v.savedBy} · {v.savedAt}
                      </small>
                    </button>
                    {writable && v.version !== latest?.version ? (
                      <Popconfirm
                        title={`删除 v${v.version}？`}
                        description="版本号不复用"
                        onConfirm={() => onDeleteVersion(deliverable.id, v.version)}
                      >
                        <Button size="small" type="text" danger icon={<DeleteOutlined />} />
                      </Popconfirm>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          <div className="wb-deliverable__meta">
            <span>
              创建 {deliverable.createdAt} · 更新 {deliverable.updatedAt}
              {writable ? (
                <Button
                  size="small"
                  type="link"
                  onClick={() => {
                    const next = window.prompt('重命名成果（1~50 字）', deliverable.title)
                    if (next && next.trim()) onRename(deliverable.id, next.trim())
                  }}
                >
                  重命名
                </Button>
              ) : null}
            </span>
            {disabledReason && editing ? <span className="wb-muted">{disabledReason}</span> : null}
          </div>
        </>
      )}
      <LocalDemoNotice />
      <CreateDeliverableModal
        open={createOpen}
        title={newTitle}
        kind={newKind}
        onTitle={setNewTitle}
        onKind={setNewKind}
        onCancel={() => setCreateOpen(false)}
        onOk={() => {
          onNewDeliverable(newTitle.trim(), newKind)
          setCreateOpen(false)
          setNewTitle('')
          setEditing(true)
        }}
      />
    </div>
  )
}

function LocalDemoNotice() {
  return (
    <div className="wb-local-notice">
      演示成果仅保存在当前浏览器，清除缓存或更换设备后丢失，不代表服务端归档。
    </div>
  )
}

function CreateDeliverableModal({
  open,
  title,
  kind,
  onTitle,
  onKind,
  onCancel,
  onOk,
}: {
  open: boolean
  title: string
  kind: 'markdown' | 'table'
  onTitle: (v: string) => void
  onKind: (v: 'markdown' | 'table') => void
  onCancel: () => void
  onOk: () => void
}) {
  return (
    <Modal
      open={open}
      title="新建成果"
      okText="创建并编辑"
      cancelText="取消"
      okButtonProps={{ disabled: !title.trim() || title.trim().length > 50 }}
      onCancel={onCancel}
      onOk={onOk}
    >
      <Space orientation="vertical" style={{ width: '100%' }} size={12}>
        <Select
          value={kind}
          onChange={onKind}
          options={[
            { value: 'markdown', label: '文档（Markdown）' },
            { value: 'table', label: '表格（核查要点表固定列）' },
          ]}
        />
        <Input
          maxLength={50}
          placeholder="成果标题（必填，1~50 字）"
          value={title}
          onChange={(e) => onTitle(e.target.value)}
        />
        <span className="wb-muted">创建时版本数为 0，首次显式「保存版本」生成 v1。</span>
      </Space>
    </Modal>
  )
}

function TableEditor({ content, onChange }: { content: string; onChange: (next: string) => void }) {
  let rows: string[][]
  try {
    rows = JSON.parse(content) as string[][]
  } catch {
    rows = []
  }
  const update = (next: string[][]): void => onChange(JSON.stringify(next))
  return (
    <div className="wb-table-editor">
      <Table
        size="small"
        bordered
        pagination={false}
          dataSource={rows.map((r, i) => ({ key: i, seq: i + 1, item: r[0] ?? '', detail: r[1] ?? '', note: r[2] ?? '' }))}
        columns={[
          { title: '序号', dataIndex: 'seq', width: 48 },
          {
            title: '核查事项',
            dataIndex: 'item',
            render: (val: string, _row, idx) => (
              <Input
                size="small"
                maxLength={500}
                value={val}
                onChange={(e) => update(rows.map((r, i) => (i === idx ? [r[0] ?? '', e.target.value, r[2] ?? ''] : r)))}
              />
            ),
          },
          {
            title: '核查情况',
            dataIndex: 'detail',
            render: (val: string, _row, idx) => (
              <Input
                size="small"
                maxLength={500}
                value={val}
                onChange={(e) => update(rows.map((r, i) => (i === idx ? [r[0] ?? '', r[1] ?? '', e.target.value] : r)))}
              />
            ),
          },
          {
            title: '操作',
            width: 88,
            render: (_v, _row, idx) => (
              <Button size="small" type="link" danger icon={<DeleteOutlined />} onClick={() => update(rows.filter((_, i) => i !== idx))}>
                删除
              </Button>
            ),
          },
        ]}
      />
      <Button
        block
        type="dashed"
        icon={<PlusOutlined />}
        disabled={rows.length >= 100}
        onClick={() => update([...rows, ['', '', '']])}
      >
        添加一行
      </Button>
    </div>
  )
}

export function UnsavedLeaveModal({
  open,
  onKeep,
  onDiscard,
  onCancel,
}: {
  open: boolean
  onKeep: () => void
  onDiscard: () => void
  onCancel: () => void
}) {
  return (
    <Modal open={open} title="有未保存的成果草稿" footer={null} onCancel={onCancel} closable={false}>
      <p>当前工作区存在未保存的成果修改。离开后草稿仍按「当前用户 + 工作区」保留，不会交接给其他承办人。</p>
      <Space style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
        <Button onClick={onCancel}>取消</Button>
        <Button danger onClick={onDiscard}>
          放弃草稿并离开
        </Button>
        <Button type="primary" icon={<CheckOutlined />} onClick={onKeep}>
          保留草稿并离开
        </Button>
      </Space>
    </Modal>
  )
}
