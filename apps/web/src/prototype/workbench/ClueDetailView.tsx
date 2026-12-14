// PROTOTYPE(#188) — 未受理 / 无工作区线索详情（/prototype/workbench/clues/:clueId）
import { Button, Descriptions, Space, Tooltip } from 'antd'
import { ArrowLeftOutlined, LoginOutlined } from '@ant-design/icons'
import { App as AntApp } from 'antd'
import { EmptyState } from '../../ui/EmptyState.js'
import { StatusTag } from '../../ui/StatusTag.js'
import { statusMetaOf, type PrototypeState, type WorkbenchRecord } from './prototype-data.js'

interface ClueDetailViewProps {
  state: PrototypeState
  clue: WorkbenchRecord | undefined
  onBack: () => void
  onAccept: (clueId: string) => void
  onOpenWorkspace: (workspaceId: string) => void
  onOpenCase: (recordId: string) => void
}

export function ClueDetailView({
  state,
  clue,
  onBack,
  onAccept,
  onOpenWorkspace,
  onOpenCase,
}: ClueDetailViewProps) {
  const { message } = AntApp.useApp()
  if (!clue) {
    return (
      <div className="wb-clue-detail">
        <Button icon={<ArrowLeftOutlined />} onClick={onBack}>
          返回工作台
        </Button>
        <div className="ne-card" style={{ marginTop: 16 }}>
          <EmptyState>页面不存在</EmptyState>
        </div>
      </div>
    )
  }

  const canSee =
    state.actor.isSupervisor ||
    (clue.assigneeId === state.actor.userId && clue.status !== 'unassigned')
  if (!canSee) {
    return (
      <div className="wb-clue-detail">
        <Button icon={<ArrowLeftOutlined />} onClick={onBack}>
          返回工作台
        </Button>
        <div className="ne-card" style={{ marginTop: 16 }}>
          <EmptyState>无权访问或记录不存在</EmptyState>
        </div>
      </div>
    )
  }

  const meta = statusMetaOf(clue)
  const isAssignee = clue.assigneeId === state.actor.userId
  const canAccept = clue.status === 'assigned' && isAssignee

  return (
    <div className="wb-clue-detail">
      <div className="wb-clue-detail__bar">
        <Button icon={<ArrowLeftOutlined />} onClick={onBack}>
          返回工作台
        </Button>
        <Space wrap>
          {clue.status === 'unassigned' && state.actor.isSupervisor ? (
            <Button type="primary" onClick={() => message.info('请在列表行内使用「分派」选择承办人')}>
              分派
            </Button>
          ) : null}
          {clue.status === 'assigned' ? (
            <>
              {state.actor.isSupervisor && !isAssignee ? (
                <>
                  <Button onClick={() => message.info('转派弹窗同列表行内操作')}>转派</Button>
                  <Button onClick={() => message.info('督办弹窗同列表行内操作')}>督办</Button>
                  <Tooltip title="仅当前承办人可受理">
                    <Button type="primary" icon={<LoginOutlined />} disabled>
                      受理
                    </Button>
                  </Tooltip>
                </>
              ) : null}
              {canAccept ? (
                <Button
                  type="primary"
                  icon={<LoginOutlined />}
                  onClick={() => {
                    onAccept(clue.id)
                    message.success('已受理并建立工作区，展开三栏办案页')
                  }}
                >
                  受理并建立工作区
                </Button>
              ) : null}
            </>
          ) : null}
          {clue.workspaceId && clue.status !== 'converted' ? (
            <Button type="primary" onClick={() => onOpenWorkspace(clue.workspaceId!)}>
              {clue.status === 'closed' ? '查看工作区' : '进入工作区'}
            </Button>
          ) : null}
          {clue.status === 'converted' ? (
            <Button type="primary" onClick={() => onOpenCase('case-006')}>
              查看案件 AJ-2026-006
            </Button>
          ) : null}
        </Space>
      </div>

      {clue.status === 'converted' ? (
        <div className="wb-trace-banner">已确认转案：本线索仅作只读溯源，办理请从案件进入同一工作区。</div>
      ) : null}

      <div className="ne-card">
        <div className="ne-card__head">
          <div>
            <h2 className="ne-card__title">
              {clue.title} <StatusTag tone={meta.tone}>{meta.label}</StatusTag>
            </h2>
            <p className="ne-card__desc">
              {clue.code} · 线索详情（未受理或无工作区时不渲染三栏）
            </p>
          </div>
        </div>
        <div className="ne-card__body">
          <Descriptions column={{ xs: 1, sm: 2 }} bordered size="small">
            <Descriptions.Item label="线索来源">{clue.source}</Descriptions.Item>
            <Descriptions.Item label="涉及区域">{clue.region}</Descriptions.Item>
            <Descriptions.Item label="承办人">{clue.assigneeName ?? '—'}</Descriptions.Item>
            <Descriptions.Item label="更新时间">{clue.updatedAt}</Descriptions.Item>
            <Descriptions.Item label="简要描述" span={2}>
              {clue.description}
            </Descriptions.Item>
          </Descriptions>
          {clue.status === 'assigned' && !isAssignee ? (
            <p className="wb-muted" style={{ marginTop: 12 }}>
              仅当前承办人可受理；受理前不创建工作区。
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
