// PROTOTYPE(#188) — 浮动变体切换条 + 场景控制台 + 状态面板（非被评设计的一部分）。
import { useEffect, useState } from 'react'
import { Button, Drawer, Segmented, Select, Space, Tag } from 'antd'
import {
  AppstoreOutlined,
  ControlOutlined,
  LeftOutlined,
  RightOutlined,
} from '@ant-design/icons'
import { DEMO_ACTORS, type ActorId, type PrototypeState, type ScenarioId } from './prototype-data.js'

export interface VariantMeta {
  key: string
  name: string
  summary: string
}

export const SCENARIOS: ReadonlyArray<{ value: ScenarioId; label: string; hint: string }> = [
  { value: 'default', label: '默认核查中', hint: '含未保存草稿、Bot 更新提示、未读与长历史' },
  { value: 'empty', label: '空对话 / 无成果', hint: '3 条建议提问卡片；右栏「暂无成果」空态' },
  { value: 'long-history', label: '60+ 条长历史', hint: '初始 20 条 + 顶部加载更早消息' },
  { value: 'streaming', label: '流式生成中', hint: '发送键变为「停止」，输入框仍可编辑下一条' },
  { value: 'failed', label: '回复生成失败', hint: '保留部分输出，最新一条失败可原位重试' },
  { value: 'readonly-supervisor', label: '非承办主管只读', hint: '主管看他人工作区：无输入框、无写操作按钮' },
  { value: 'closed', label: '已结案只读', hint: '工作区只读，可查看历史对话与成果' },
  { value: 'storage-error', label: '本地存储失败', hint: '草稿暂存失败警示 + 导出 / 清理演示缓存出口' },
]

interface PrototypeSwitcherProps {
  variants: readonly VariantMeta[]
  current: string
  viewportWidth: number
  state: PrototypeState
  leftCollapsed: boolean
  onVariantChange: (key: string) => void
  onActorChange: (actorId: ActorId) => void
  onScenarioChange: (scenario: ScenarioId) => void
  onNavigate: (path: string) => void
}

export function PrototypeSwitcher({
  variants,
  current,
  viewportWidth,
  state,
  leftCollapsed,
  onVariantChange,
  onActorChange,
  onScenarioChange,
  onNavigate,
}: PrototypeSwitcherProps) {
  const [open, setOpen] = useState(false)
  const index = Math.max(0, variants.findIndex((v) => v.key === current))
  const active = variants[index] ?? variants[0]!

  const cycle = (delta: number): void => {
    const next = variants[(index + delta + variants.length) % variants.length]!
    onVariantChange(next.key)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.altKey || e.ctrlKey || e.metaKey) return
      const target = e.target
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"], .ant-select, .ant-modal')
      ) {
        return
      }
      if (e.key === 'ArrowLeft') cycle(-1)
      if (e.key === 'ArrowRight') cycle(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, variants])

  const isNarrow = viewportWidth <= 1023
  const currentWs = Object.values(state.workspaces)[0]

  return (
    <>
      <div className="wb-switcher" role="region" aria-label="原型变体切换器">
        <span className="wb-switcher__tag">原型 188</span>
        <Button type="text" size="small" icon={<LeftOutlined />} onClick={() => cycle(-1)} aria-label="上一个变体" />
        <button type="button" className="wb-switcher__label" onClick={() => setOpen(true)}>
          <strong>{active.key} · {active.name}</strong>
          <small>{isNarrow ? '窄屏抽屉模式' : '宽屏三栏模式'} · 点击打开控制台</small>
        </button>
        <Button type="text" size="small" icon={<RightOutlined />} onClick={() => cycle(1)} aria-label="下一个变体" />
        <span className="wb-switcher__sep" />
        <Button type="text" size="small" icon={<ControlOutlined />} onClick={() => setOpen(true)}>
          控制台
        </Button>
      </div>

      <Drawer
        placement="bottom"
        size="min(78vh, 560px)"
        open={open}
        onClose={() => setOpen(false)}
        title={`原型 188 控制台 · 当前变体 ${active.key}`}
      >
        <div className="wb-console">
          <section className="wb-console__section">
            <h4>布局变体（← / → 键也可切换，写入 ?variant=）</h4>
            <Segmented
              value={active.key}
              onChange={(v) => onVariantChange(String(v))}
              options={variants.map((v) => ({ value: v.key, label: `${v.key} · ${v.name}` }))}
            />
            <p className="wb-console__summary">{active.summary}</p>
          </section>

          <div className="wb-console__grid">
            <section className="wb-console__section">
              <h4>演示场景（重置内存态，不持久化）</h4>
              <Select
                style={{ width: '100%' }}
                value={state.scenario}
                onChange={(v) => onScenarioChange(v as ScenarioId)}
                options={SCENARIOS.map((s) => ({ value: s.value, label: `${s.label} — ${s.hint}` }))}
              />
              <h4 style={{ marginTop: 16 }}>演示身份</h4>
              <Select
                style={{ width: '100%' }}
                value={state.actor.id}
                onChange={(v) => onActorChange(v as ActorId)}
                options={DEMO_ACTORS.map((a) => ({ value: a.id, label: a.roleLabel }))}
              />
              <h4 style={{ marginTop: 16 }}>直达页面</h4>
              <Space wrap>
                <Button size="small" icon={<AppstoreOutlined />} onClick={() => onNavigate('/prototype/workbench')}>
                  工作台列表
                </Button>
                <Button size="small" onClick={() => onNavigate('/prototype/workbench/workspaces/ws-001/bots/bot-check')}>
                  核查中工作区
                </Button>
                <Button size="small" onClick={() => onNavigate('/prototype/workbench/clues/clue-016')}>
                  待受理线索
                </Button>
                <Button size="small" onClick={() => onNavigate('/prototype/workbench/clues/clue-009')}>
                  已转案溯源
                </Button>
              </Space>
            </section>

            <section className="wb-console__section">
              <h4>当前界面状态（每次操作后实时刷新）</h4>
              <div className="wb-console__state">
                <div><span>视口宽度</span><strong>{viewportWidth}px（{isNarrow ? '≤1023 抽屉' : '≥1024 三栏'}）</strong></div>
                <div><span>当前路由</span><strong>{window.location.pathname}{window.location.search}</strong></div>
                <div><span>左栏状态</span><strong>{isNarrow ? '抽屉（按钮触发）' : leftCollapsed ? '已折叠' : '已展开'}</strong></div>
                <div><span>右栏成果</span><strong>{currentWs?.panelOpen ? '已展开' : '默认关闭'}</strong></div>
                <div><span>当前角色</span><strong>{state.actor.roleLabel}</strong></div>
                <div>
                  <span>可见记录</span>
                  <strong>
                    {state.records.filter((r) => r.status !== 'converted').length} 行（已转案线索不占行）
                  </strong>
                </div>
              </div>
              <div className="wb-console__tags">
                <Tag color="warning">一次性原型 · 勿合入 dev</Tag>
                <Tag>内存态 · 刷新即重置</Tag>
                <Tag>不新增框架 / 依赖</Tag>
              </div>
            </section>
          </div>
        </div>
      </Drawer>
    </>
  )
}
