// 左栏 Bot 主标识优先级与未读语义（#205 / WB-WS-10、WB-A11Y-10、WB-BOT-09）：
// 多个标识并存只显示一个：生成中 > 失败警示 > 未读条数（99+）> 草稿；
// 未读 aria-label 明确；当前 Bot / 当前工作区 aria-current="true"；工作区项聚合未读。
import { describe, expect, it } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach } from 'vitest'
import { WORKBENCH_SEED_BOTS } from '../src/workbench/seeds.js'
import { WorkspaceLeftRail } from '../src/workbench/workspace/WorkspaceLeftRail.js'

afterEach(() => {
  cleanup()
})

const WS1 = 'd0000000-0000-4000-8000-000000000001'
const WS2 = 'd0000000-0000-4000-8000-000000000002'

function renderRail(overrides: Partial<Parameters<typeof WorkspaceLeftRail>[0]> = {}) {
  return render(
    <WorkspaceLeftRail
      bots={WORKBENCH_SEED_BOTS}
      activeBotId="clue-verification"
      hasSelectedWorkspace
      currentWorkspaceId={WS1}
      workspaces={[
        { workspaceId: WS1, recordNo: 'XS-2026-0003', title: '当前工作区' },
        { workspaceId: WS2, recordNo: 'XS-2026-0004', title: '另一工作区' },
      ]}
      unreadTotal={0}
      onSelectBot={() => {}}
      onSelectWorkspace={() => {}}
      {...overrides}
    />,
  )
}

function botBadge(botId: string): HTMLElement | null {
  return screen.queryByTestId(`workbench-rail-bot-status-${botId}`)
}

describe('左栏 Bot 主标识优先级', () => {
  it('按「生成中 > 失败警示 > 未读条数 > 草稿」只显示一个主标识', () => {
    renderRail({
      botStatuses: {
        'clue-verification': 'streaming',
        'document-drafting': 'failed',
        'regulation-search': 'idle',
      },
      unreadByBot: {
        'clue-verification': 5,
        'document-drafting': 3,
        'regulation-search': 7,
      },
      draftBots: {
        'clue-verification': true,
        'document-drafting': true,
        'regulation-search': true,
      },
    })

    const verify = screen.getByTestId('workbench-rail-bot-clue-verification')
    const verifyBadge = within(verify).getByTestId('workbench-rail-bot-status-clue-verification')
    expect(verifyBadge).toHaveTextContent('生成中')
    expect(verifyBadge).toHaveAttribute('data-badge', 'streaming')
    expect(within(verify).queryByText('5')).toBeNull()
    expect(within(verify).queryByText('草稿')).toBeNull()

    const drafting = screen.getByTestId('workbench-rail-bot-document-drafting')
    const draftingBadge = within(drafting).getByTestId('workbench-rail-bot-status-document-drafting')
    expect(draftingBadge).toHaveTextContent('失败')
    expect(draftingBadge).toHaveAttribute('data-badge', 'failed')
    expect(draftingBadge).toHaveAttribute('aria-label', '文书起草辅助：回复生成失败')
    expect(draftingBadge).not.toHaveAttribute('data-status', 'streaming')

    const regulation = screen.getByTestId('workbench-rail-bot-regulation-search')
    const regulationBadge = within(regulation).getByTestId(
      'workbench-rail-bot-status-regulation-search',
    )
    expect(regulationBadge).toHaveTextContent('7')
    expect(regulationBadge).toHaveAttribute('data-badge', 'unread')
    expect(regulationBadge).toHaveAttribute('aria-label', '未读 7 条')
    expect(within(regulation).queryByText('草稿')).toBeNull()
    // 每个 Bot 项只有一个主标识元素
    for (const bot of WORKBENCH_SEED_BOTS) {
      expect(
        within(screen.getByTestId(`workbench-rail-bot-${bot.id}`)).queryAllByRole('status'),
      ).toEqual([])
      expect(
        screen.getByTestId(`workbench-rail-bot-${bot.id}`).querySelectorAll('[data-badge]'),
      ).toHaveLength(1)
    }
  })

  it('未读条数显示与可访问名称：≤99 显示数字与「未读 N 条」，>99 显示 99+ 与「超过 99 条未读」', () => {
    renderRail({
      unreadByBot: { 'clue-verification': 99, 'document-drafting': 100, 'regulation-search': 1 },
    })
    expect(botBadge('clue-verification')).toHaveTextContent('99')
    expect(botBadge('clue-verification')).toHaveAttribute('aria-label', '未读 99 条')
    expect(botBadge('document-drafting')).toHaveTextContent('99+')
    expect(botBadge('document-drafting')).toHaveAttribute('aria-label', '超过 99 条未读')
    expect(botBadge('regulation-search')).toHaveTextContent('1')
    expect(botBadge('regulation-search')).toHaveAttribute('aria-label', '未读 1 条')
  })

  it('只有草稿时显示「草稿」标识；未选中工作区时不显示任何 Bot 状态与选中态', () => {
    renderRail({
      draftBots: { 'document-drafting': true },
      unreadByBot: { 'clue-verification': 2 },
    })
    expect(botBadge('document-drafting')).toHaveTextContent('草稿')
    expect(botBadge('document-drafting')).toHaveAttribute('data-badge', 'draft')
    expect(botBadge('clue-verification')).toHaveTextContent('2')
    expect(botBadge('regulation-search')).toBeNull()

    cleanup()
    renderRail({
      hasSelectedWorkspace: false,
      activeBotId: null,
      currentWorkspaceId: null,
      botStatuses: { 'clue-verification': 'streaming' },
      unreadByBot: { 'clue-verification': 2 },
      draftBots: { 'clue-verification': true },
    })
    for (const bot of WORKBENCH_SEED_BOTS) {
      const button = screen.getByTestId(`workbench-rail-bot-${bot.id}`)
      expect(button).not.toHaveAttribute('aria-current')
      expect(button.querySelector('[data-badge]')).toBeNull()
    }
  })
})

describe('左栏当前态与工作区未读聚合', () => {
  it('当前 Bot 与当前工作区 aria-current="true"；工作区项聚合显示各工作区未读合计', () => {
    renderRail({
      activeBotId: 'document-drafting',
      unreadTotal: 3,
      unreadByBot: { 'clue-verification': 2, 'document-drafting': 1 },
      unreadTotalsByWorkspace: { [WS1]: 3, [WS2]: 120 },
    })
    expect(screen.getByTestId('workbench-rail-bot-document-drafting')).toHaveAttribute(
      'aria-current',
      'true',
    )
    expect(screen.getByTestId('workbench-rail-bot-clue-verification')).not.toHaveAttribute(
      'aria-current',
    )
    const current = screen.getByTestId(`workbench-rail-workspace-${WS1}`)
    expect(current).toHaveAttribute('aria-current', 'true')
    expect(within(current).getByTestId('workbench-rail-unread')).toHaveTextContent('未读 3')
    expect(within(current).getByTestId('workbench-rail-unread')).toHaveAttribute(
      'aria-label',
      '未读合计：3 条',
    )
    const other = screen.getByTestId(`workbench-rail-workspace-${WS2}`)
    expect(other).not.toHaveAttribute('aria-current')
    const otherUnread = within(other).getByTestId(`workbench-rail-unread-${WS2}`)
    expect(otherUnread).toHaveTextContent('未读 99+')
    expect(otherUnread).toHaveAttribute('aria-label', '未读合计：超过 99 条未读')
  })

  it('工作区当前态使用 aria-current="true" 与可访问名称，不依赖颜色单独表达', () => {
    renderRail()
    const rail = screen.getByRole('complementary', { name: 'Bot 与工作区' })
    const currentWorkspace = within(rail).getByTestId(`workbench-rail-workspace-${WS1}`)
    expect(currentWorkspace).toHaveAttribute('aria-current', 'true')
    expect(currentWorkspace).toHaveAttribute('aria-label', expect.stringContaining('XS-2026-0003'))
    expect(screen.getByTestId('workbench-rail-bot-clue-verification')).toHaveAttribute(
      'aria-current',
      'true',
    )
  })
})
