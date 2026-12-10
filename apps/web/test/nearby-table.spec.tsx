import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { CallerScope, EnforcementPointDto } from '@ne/contracts'
import NearbyTable from '../src/components/NearbyTable.js'
import { SLOW_QEMU_TIMEOUT_MS } from './timeouts.js'

afterEach(cleanup)

// 广州市域夹具（项目为广州市自然资源部门开发）
const MARK = { clearance: 'routine' as const, categories: [] }

const POINTS: EnforcementPointDto[] = [
  { id: 1, name: '越秀公园执法点', lat: 23.136, lng: 113.265, distanceM: 770.5, createdAt: '2026-11-25T00:00:00Z', orgId: 'org-root', mark: MARK, createdBy: null },
  { id: 2, name: '沙面执法点', lat: 23.109, lng: 113.243, distanceM: 2930.1, createdAt: '2026-11-25T00:00:00Z', orgId: 'org-root', mark: MARK, createdBy: null },
  { id: 3, name: '广州塔执法点', lat: 23.1065, lng: 113.3245, distanceM: null, createdAt: '2026-11-25T00:00:00Z', orgId: 'org-root', mark: MARK, createdBy: null },
]

describe('NearbyTable（纯展示组件）', () => {
  it('渲染点位名称与格式化距离', () => {
    render(<NearbyTable points={POINTS} loading={false} />)
    expect(screen.getByText('越秀公园执法点')).toBeInTheDocument()
    expect(screen.getByText('沙面执法点')).toBeInTheDocument()
    expect(screen.getByText('2.93 km')).toBeInTheDocument()
  }, SLOW_QEMU_TIMEOUT_MS)

  it('纬度和经度合成一列坐标，窄屏靠 data-label 仍能说明是哪一列', () => {
    render(<NearbyTable points={POINTS} loading={false} />)
    const coordinates = screen.getAllByText('23.1360, 113.2650')
    expect(coordinates).toHaveLength(1)
    expect(coordinates[0]).toHaveAttribute('data-label', '坐标')
    expect(screen.getByText('越秀公园执法点').closest('[data-label="名称"]')).not.toBeNull()
    expect(screen.queryByText('纬度')).not.toBeInTheDocument()
    expect(screen.queryByText('经度')).not.toBeInTheDocument()
  })

  it('名称列放不下时省略并带提示，其余三列定宽：整张表不会把末列挤出卡片', () => {
    render(<NearbyTable points={POINTS} loading={false} />)
    const name = screen.getByText('越秀公园执法点')
    expect(name).toHaveAttribute('title', '越秀公园执法点')
    expect(name.closest('td')).toHaveClass('ant-table-cell-ellipsis')
    // 列宽落在 colgroup 的 col 上：名称列不设宽（吃掉剩余宽度），其余三列定宽。
    const head = within(document.querySelector('thead') as HTMLElement)
    for (const title of ['名称', '距离', '坐标', '标记']) {
      expect(head.getByText(title).closest('th')).not.toBeNull()
    }
    const widths = Array.from(document.querySelectorAll('colgroup col')).map((col) => (col as HTMLElement).style.width)
    expect(widths).toEqual(['', '72px', '140px', '48px'])
  })

  it('无距离数据（异常态）渲染占位符', () => {
    render(<NearbyTable points={POINTS} loading={false} />)
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1)
  })

  it('所选作用域的同一角色持有 mark:assign 且许可盖住当前标记时才出现 point-mark', () => {
    const scope = (permissions: CallerScope['roles'][number]['permissions'], clearance: CallerScope['roles'][number]['clearance']): CallerScope => ({
      scopeKind: 'orgAffiliation',
      scopeId: 'scope-1',
      dataScope: 'all',
      roles: [{ id: 'role-1', code: 'role-1', permissions, clearance, categories: clearance === 'routine' ? [] : ['clue'] }],
      orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
    })
    const noopAssign = (): Promise<string | null> => Promise.resolve(null)
    const { rerender } = render(
      <NearbyTable points={POINTS} loading={false} scope={scope(['point:read', 'mark:assign'], 'routine')} onAssignMark={noopAssign} />,
    )
    expect(screen.getAllByTestId('point-mark')).toHaveLength(POINTS.length)

    rerender(<NearbyTable points={POINTS} loading={false} scope={scope(['point:read'], 'controlled')} onAssignMark={noopAssign} />)
    expect(screen.queryByTestId('point-mark')).not.toBeInTheDocument()

    rerender(
      <NearbyTable
        points={[{ ...POINTS[0]!, mark: { clearance: 'restricted', categories: ['clue'] } }]}
        loading={false}
        scope={scope(['mark:assign'], 'routine')}
        onAssignMark={noopAssign}
      />,
    )
    expect(screen.queryByTestId('point-mark')).not.toBeInTheDocument()
  })

  it('point-mark 提交所选密级与范畴（#177，规格 §22）', async () => {
    const scope: CallerScope = {
      scopeKind: 'orgAffiliation',
      scopeId: 'scope-1',
      dataScope: 'all',
      roles: [
        {
          id: 'role-1',
          code: 'role-1',
          permissions: ['point:read', 'mark:assign'],
          clearance: 'controlled',
          categories: ['informant', 'clue', 'parcel'],
        },
      ],
      orgs: [{ orgId: 'org-root', displayName: '广州市规划和自然资源局' }],
    }
    const assigned: { id: number; mark: unknown }[] = []
    render(
      <NearbyTable
        points={POINTS}
        loading={false}
        scope={scope}
        onAssignMark={(point, mark) => {
          assigned.push({ id: point.id, mark })
          return Promise.resolve(null)
        }}
      />,
    )
    const row = screen.getByText('越秀公园执法点').closest('tr') as HTMLElement
    const control = within(row)
    await control.findByTestId('point-mark-clearance')
    // 受控 + 两个范畴 → 契约形状 { clearance, categories }，常规时范畴恒为空。
    fireEvent.change(control.getByTestId('point-mark-clearance'), { target: { value: 'controlled' } })
    fireEvent.click(control.getByTestId('point-mark-category-clue'))
    fireEvent.click(control.getByTestId('point-mark-category-parcel'))
    fireEvent.click(control.getByTestId('point-mark-submit'))
    await vi.waitFor(() => expect(assigned).toHaveLength(1))
    expect(assigned[0]).toEqual({ id: 1, mark: { clearance: 'controlled', categories: ['clue', 'parcel'] } })
  })
})
