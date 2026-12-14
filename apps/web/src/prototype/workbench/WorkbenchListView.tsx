// PROTOTYPE(#188) — 工作台列表（/prototype/workbench），验证工作台 ↔ 办案页导航与返回恢复。
import { useMemo, useState, type MouseEvent } from 'react'
import { Button, Input, Modal, Pagination, Select, Space, Table, Tabs, Tag } from 'antd'
import { PlusOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons'
import { App as AntApp } from 'antd'
import { PageHeader } from '../../ui/PageHeader.js'
import { StatusTag } from '../../ui/StatusTag.js'
import {
  DEMO_ACTORS,
  RECORD_STATUS_META,
  statusMetaOf,
  type ActorId,
  type PrototypeState,
  type WorkbenchRecord,
} from './prototype-data.js'

interface ListFilters {
  view: 'active' | 'closed' | 'all'
  quick: string
  status: string
  assignee: string
  q: string
  page: number
  pageSize: number
}

export function parseListQuery(search: string, isSupervisor: boolean): ListFilters {
  const p = new URLSearchParams(search)
  const view = p.get('view')
  const status = p.get('status') ?? ''
  const allowedStatus = ['unassigned', 'assigned', 'verifying', 'in_progress', 'closed']
  return {
    view: view === 'closed' || view === 'all' ? view : 'active',
    quick: p.get('quick') ?? '',
    status: allowedStatus.includes(status) ? status : '',
    assignee: isSupervisor ? (p.get('assignee') ?? '') : '',
    q: p.get('q') ?? '',
    page: Math.max(1, Number(p.get('page') ?? '1') || 1),
    pageSize: [10, 20, 50].includes(Number(p.get('pageSize'))) ? Number(p.get('pageSize')) : 20,
  }
}

export function serializeListQuery(f: ListFilters): string {
  const p = new URLSearchParams()
  if (f.view !== 'active') p.set('view', f.view)
  if (f.quick) p.set('quick', f.quick)
  if (f.status) p.set('status', f.status)
  if (f.assignee) p.set('assignee', f.assignee)
  if (f.q) p.set('q', f.q)
  if (f.page > 1) p.set('page', String(f.page))
  if (f.pageSize !== 20) p.set('pageSize', String(f.pageSize))
  const s = p.toString()
  return s ? `?${s}` : ''
}

interface WorkbenchListViewProps {
  state: PrototypeState
  search: string
  onFiltersChange: (search: string) => void
  onOpenRecord: (record: WorkbenchRecord) => void
  onActorChange: (actorId: ActorId) => void
  onMutate: (updater: (prev: PrototypeState) => PrototypeState) => void
}

export function WorkbenchListView({
  state,
  search,
  onFiltersChange,
  onOpenRecord,
  onActorChange,
  onMutate,
}: WorkbenchListViewProps) {
  const { message } = AntApp.useApp()
  const isSupervisor = state.actor.isSupervisor
  const filters = parseListQuery(search, isSupervisor)
  const [keyword, setKeyword] = useState(filters.q)
  const [receiveOpen, setReceiveOpen] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [assignTarget, setAssignTarget] = useState<WorkbenchRecord | null>(null)
  const [assigneeId, setAssigneeId] = useState<string>('u-han')
  const [superviseTarget, setSuperviseTarget] = useState<WorkbenchRecord | null>(null)
  const [superviseText, setSuperviseText] = useState('')
  const [closeTarget, setCloseTarget] = useState<WorkbenchRecord | null>(null)

  const visibleRecords = useMemo(() => {
    return state.records.filter((r) => {
      if (r.status === 'converted') return false
      if (filters.view === 'active' && r.status === 'closed') return false
      if (filters.view === 'closed' && r.status !== 'closed') return false
      if (filters.status && r.status !== filters.status) return false
      if (filters.assignee && r.assigneeId !== filters.assignee) return false
      if (filters.quick === 'unassigned' && r.status !== 'unassigned') return false
      if (filters.quick === 'assigned' && r.status !== 'assigned') return false
      if (filters.quick === 'verifying' && r.status !== 'verifying') return false
      if (filters.quick === 'mine' && r.assigneeId !== state.actor.userId) return false
      if (filters.q) {
        const q = filters.q.toLowerCase()
        const hay = `${r.code} ${r.title} ${r.source}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [state.records, state.actor.userId, filters])

  const paged = visibleRecords.slice((filters.page - 1) * filters.pageSize, filters.page * filters.pageSize)
  const quickOptions = isSupervisor
    ? [
        { value: '', label: '全部' },
        { value: 'unassigned', label: '待分派' },
        { value: 'assigned', label: '待受理' },
        { value: 'verifying', label: '核查中' },
        { value: 'mine', label: '我承办的' },
      ]
    : [
        { value: '', label: '全部' },
        { value: 'assigned', label: '待受理' },
        { value: 'mine', label: '我在办的' },
      ]

  const patchFilters = (patch: Partial<ListFilters>): void => {
    onFiltersChange(serializeListQuery({ ...filters, ...patch, page: patch.page ?? 1 }))
  }

  const rowActions = (r: WorkbenchRecord) => {
    if (!isSupervisor) return <span className="wb-muted">只读</span>
    const stop = (fn: () => void) => (e: MouseEvent) => {
      e.stopPropagation()
      fn()
    }
    return (
      <Space size={4} wrap onClick={(e) => e.stopPropagation()}>
        {r.status === 'unassigned' ? (
          <Button
            size="small"
            type="link"
            onClick={stop(() => {
              setAssignTarget(r)
              setAssigneeId('u-han')
            })}
          >
            分派
          </Button>
        ) : null}
        {r.status === 'assigned' || r.status === 'verifying' || r.status === 'in_progress' ? (
          <Button
            size="small"
            type="link"
            onClick={stop(() => {
              setAssignTarget(r)
              setAssigneeId(r.assigneeId ?? 'u-han')
            })}
          >
            转派
          </Button>
        ) : null}
        {(r.status === 'assigned' || r.status === 'verifying' || r.status === 'in_progress') &&
        r.assigneeId !== state.actor.userId ? (
          <Button size="small" type="link" onClick={stop(() => setSuperviseTarget(r))}>
            督办
          </Button>
        ) : null}
        {r.kind === 'clue' && (r.status === 'unassigned' || r.status === 'assigned' || r.status === 'verifying') ? (
          <Button size="small" type="link" danger onClick={stop(() => setCloseTarget(r))}>
            结案
          </Button>
        ) : null}
      </Space>
    )
  }

  return (
    <div className="wb-list-page">
      <PageHeader
        title="线索与案件工作台"
        description="一行对应当前在办的线索或案件；受理后建立工作区，确认转案后沿用同一工作区办理。"
        extra={
          <Space wrap>
            <Select
              data-testid="prototype-actor-select"
              value={state.actor.id}
              style={{ minWidth: 220 }}
              onChange={(v) => onActorChange(v as ActorId)}
              options={DEMO_ACTORS.map((a) => ({ value: a.id, label: a.roleLabel }))}
            />
            {isSupervisor ? (
              <Button type="primary" icon={<PlusOutlined />} onClick={() => setReceiveOpen(true)}>
                模拟接收线索
              </Button>
            ) : null}
          </Space>
        }
      />

      <div className="ne-card wb-list-card">
        <Tabs
          activeKey={filters.view}
          onChange={(k) => patchFilters({ view: k as ListFilters['view'] })}
          items={[
            { key: 'active', label: '在办' },
            { key: 'closed', label: '已结案' },
            { key: 'all', label: '全部' },
          ]}
        />
        <div className="wb-list-filters">
          <Space wrap size={8}>
            {quickOptions.map((q) => (
              <Button
                key={q.value}
                size="small"
                type={filters.quick === q.value ? 'primary' : 'default'}
                ghost={filters.quick === q.value}
                onClick={() => patchFilters({ quick: q.value })}
              >
                {q.label}
              </Button>
            ))}
            <Select
              size="small"
              allowClear
              placeholder="状态"
              value={filters.status || undefined}
              style={{ width: 120 }}
              onChange={(v) => patchFilters({ status: v ?? '' })}
              options={(['unassigned', 'assigned', 'verifying', 'in_progress', 'closed'] as const).map((s) => ({
                value: s,
                label: RECORD_STATUS_META[s].label,
              }))}
            />
            {isSupervisor ? (
              <Select
                size="small"
                allowClear
                placeholder="承办人"
                value={filters.assignee || undefined}
                style={{ width: 130 }}
                onChange={(v) => patchFilters({ assignee: v ?? '' })}
                options={DEMO_ACTORS.filter((a, i) => DEMO_ACTORS.findIndex((x) => x.userId === a.userId) === i).map((a) => ({
                  value: a.userId,
                  label: a.name,
                }))}
              />
            ) : null}
            <Input
              size="small"
              allowClear
              prefix={<SearchOutlined />}
              placeholder="编号 / 标题 / 来源"
              style={{ width: 220 }}
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              onPressEnter={() => patchFilters({ q: keyword.trim() })}
            />
            <Button size="small" onClick={() => patchFilters({ q: keyword.trim() })}>
              搜索
            </Button>
            {filters.q || filters.quick || filters.status || filters.assignee ? (
              <Button
                size="small"
                type="link"
                icon={<ReloadOutlined />}
                onClick={() => {
                  setKeyword('')
                  onFiltersChange('')
                }}
              >
                清除筛选
              </Button>
            ) : null}
          </Space>
        </div>

        {visibleRecords.length === 0 ? (
          <div className="ne-empty">
            {filters.q || filters.quick || filters.status || filters.assignee
              ? '未找到符合条件的记录'
              : isSupervisor
                ? '暂无线索，可点击右上角「模拟接收线索」开始演示'
                : '暂无分配给您的线索或案件'}
          </div>
        ) : (
          <Table<WorkbenchRecord>
            className="wb-list-table"
            size="middle"
            rowKey="id"
            pagination={false}
            dataSource={paged}
            rowClassName={(r) => (r.id === state.lastViewedRecordId ? 'wb-row--recent' : '')}
            onRow={(r) => ({
              onClick: () => onOpenRecord(r),
              'aria-current': r.id === state.lastViewedRecordId ? 'true' : undefined,
              tabIndex: 0,
              onKeyDown: (e) => {
                if (e.key === 'Enter') onOpenRecord(r)
              },
            })}
            columns={[
              {
                title: '编号',
                dataIndex: 'code',
                width: 132,
                render: (v: string, r) => (
                  <span data-label="编号" className="ne-mono">
                    {v}
                    {r.id === state.lastViewedRecordId ? <Tag color="green">最近查看</Tag> : null}
                  </span>
                ),
              },
              {
                title: '标题',
                dataIndex: 'title',
                ellipsis: true,
                render: (v: string) => (
                  <span data-label="标题" className="wb-list-title">
                    {v}
                  </span>
                ),
              },
              {
                title: '类别 / 状态',
                width: 130,
                render: (_v, r) => {
                  const meta = statusMetaOf(r)
                  return (
                    <span data-label="类别 / 状态">
                      <Tag>{r.kind === 'clue' ? '线索' : '案件'}</Tag>
                      <StatusTag tone={meta.tone}>{meta.label}</StatusTag>
                    </span>
                  )
                },
              },
              {
                title: '线索来源',
                dataIndex: 'source',
                width: 110,
                render: (v: string) => <span data-label="线索来源">{v}</span>,
              },
              {
                title: '承办人',
                dataIndex: 'assigneeName',
                width: 96,
                render: (v: string | null) => <span data-label="承办人">{v ?? '—'}</span>,
              },
              {
                title: '最近督办',
                dataIndex: 'supervision',
                width: 132,
                render: (v?: string) => <span data-label="最近督办">{v ?? '—'}</span>,
              },
              {
                title: '更新时间',
                dataIndex: 'updatedAt',
                width: 132,
                render: (v: string) => <span data-label="更新时间">{v}</span>,
              },
              ...(isSupervisor
                ? [
                    {
                      title: '操作',
                      width: 190,
                      render: (_v: unknown, r: WorkbenchRecord) => (
                        <span data-label="操作">{rowActions(r)}</span>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
        {visibleRecords.length > 0 ? (
          <div className="wb-list-pager">
            <Pagination
              current={filters.page}
              pageSize={filters.pageSize}
              total={visibleRecords.length}
              showSizeChanger
              pageSizeOptions={[10, 20, 50]}
              showTotal={(t) => `共 ${t} 条`}
              onChange={(page, pageSize) => onFiltersChange(serializeListQuery({ ...filters, page, pageSize }))}
            />
          </div>
        ) : null}
      </div>

      <Modal
        open={receiveOpen}
        title="模拟接收线索"
        okText="接收"
        cancelText="取消"
        okButtonProps={{ disabled: !newTitle.trim() }}
        onCancel={() => setReceiveOpen(false)}
        onOk={() => {
          onMutate((prev) => ({
            ...prev,
            records: [
              {
                id: `clue-${Date.now()}`,
                code: `XS-2026-${String(prev.records.length + 11).padStart(3, '0')}`,
                kind: 'clue',
                title: newTitle.trim(),
                status: 'unassigned',
                source: '群众举报',
                region: '演示区域',
                description: '模拟接收的演示线索。',
                assigneeId: null,
                assigneeName: null,
                workspaceId: null,
                updatedAt: '2026-12-14 11:00',
              },
              ...prev.records,
            ],
          }))
          setReceiveOpen(false)
          setNewTitle('')
          message.success('已模拟接收线索，待分派')
        }}
      >
        <Input placeholder="标题（必填）" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
      </Modal>

      <Modal
        open={assignTarget !== null}
        title={assignTarget?.status === 'unassigned' ? '分派线索' : '转派记录'}
        okText="确认"
        cancelText="取消"
        onCancel={() => setAssignTarget(null)}
        onOk={() => {
          if (!assignTarget) return
          const name = DEMO_ACTORS.find((a) => a.userId === assigneeId)?.name ?? '林晓芸'
          onMutate((prev) => ({
            ...prev,
            records: prev.records.map((r) =>
              r.id === assignTarget.id
                ? {
                    ...r,
                    assigneeId,
                    assigneeName: name,
                    status: r.status === 'unassigned' ? 'assigned' : r.status,
                  }
                : r,
            ),
          }))
          setAssignTarget(null)
          message.success(`已${assignTarget.status === 'unassigned' ? '分派' : '转派'}给 ${name}`)
        }}
      >
        <p className="wb-muted">转派后原承办人立即失去访问权；已保存对话与成果随工作区交接，未保存草稿不交接。</p>
        <Select
          style={{ width: '100%' }}
          value={assigneeId}
          onChange={setAssigneeId}
          options={DEMO_ACTORS.map((a) => ({
            value: a.userId,
            label: a.name + (a.userId === assignTarget?.assigneeId ? '（当前承办人）' : ''),
          }))}
        />
      </Modal>

      <Modal
        open={superviseTarget !== null}
        title="督办"
        okText="记录督办要求"
        cancelText="取消"
        okButtonProps={{ disabled: !superviseText.trim() }}
        onCancel={() => setSuperviseTarget(null)}
        onOk={() => {
          if (!superviseTarget) return
          onMutate((prev) => ({
            ...prev,
            records: prev.records.map((r) =>
              r.id === superviseTarget.id ? { ...r, supervision: '2026-12-14 11:05' } : r,
            ),
          }))
          setSuperviseTarget(null)
          setSuperviseText('')
          message.success('已记录督办要求（不改变主状态）')
        }}
      >
        <Input.TextArea
          rows={3}
          maxLength={500}
          placeholder="督办要求（必填，1~500 字）"
          value={superviseText}
          onChange={(e) => setSuperviseText(e.target.value)}
        />
      </Modal>

      <Modal
        open={closeTarget !== null}
        title="线索结案"
        okText="确认结案"
        okButtonProps={{ danger: true }}
        cancelText="取消"
        onCancel={() => setCloseTarget(null)}
        onOk={() => {
          if (!closeTarget) return
          onMutate((prev) => ({
            ...prev,
            records: prev.records.map((r) =>
              r.id === closeTarget.id ? { ...r, status: 'closed' } : r,
            ),
          }))
          setCloseTarget(null)
          message.success('已结案；该线索的「结案」不等于规程第 12 章案件结案')
        }}
      >
        <p>
          {closeTarget?.workspaceId
            ? '结案后工作区、对话与成果转为只读，不可再督办、转派或转案。'
            : '结案后详情只读，不可再分派、转派或督办。'}
        </p>
      </Modal>
    </div>
  )
}
