import type { ReactNode } from 'react'
import { Table } from 'antd'
import type { CallerScope, EnforcementPointDto } from '@ne/contracts'
import { formatDistance } from '../lib/format.js'
import { canAssignMark } from '../lib/mark-visibility.js'

// 纯展示组件（props 驱动，可脱离网络单测）。
// 附近点位请求不带作用域；改标记控件用页面已经选中的那一份。
// 每个单元格都带 data-label：窄屏表头收起后，标签由样式从它生成，列不会失去说明。
function cell(label: string, node: ReactNode): ReactNode {
  return <span data-label={label}>{node}</span>
}

export default function NearbyTable({
  points,
  loading,
  scope,
}: {
  points: EnforcementPointDto[]
  loading: boolean
  scope?: CallerScope
}) {
  return (
    <>
      <p className="ne-business__sort-hint">点表头的「距离」切换排序</p>
      <Table<EnforcementPointDto>
        rowKey="id"
        size="small"
        loading={loading}
        dataSource={points}
        pagination={false}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: '名称', dataIndex: 'name', render: (v: string) => cell('名称', v) },
          {
            title: '距离',
            dataIndex: 'distanceM',
            render: (v) => cell('距离', formatDistance(v)),
            defaultSortOrder: 'ascend',
            sorter: (a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0),
          },
          { title: '纬度', dataIndex: 'lat', render: (v: number) => cell('纬度', v.toFixed(4)) },
          { title: '经度', dataIndex: 'lng', render: (v: number) => cell('经度', v.toFixed(4)) },
          {
            title: '标记',
            dataIndex: 'mark',
            render: (_value, point) =>
              cell('标记', canAssignMark(scope, point.mark) ? <span data-testid="point-mark" /> : null),
          },
        ]}
      />
    </>
  )
}
