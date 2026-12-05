import { Table } from 'antd'
import type { CallerScope, EnforcementPointDto } from '@ne/contracts'
import { formatDistance } from '../lib/format.js'
import { canAssignMark } from '../lib/mark-visibility.js'

// 纯展示组件（props 驱动，可脱离网络单测）。
// 附近点位请求不带作用域；改标记控件用页面已经选中的那一份。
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
    <Table<EnforcementPointDto>
      rowKey="id"
      size="small"
      loading={loading}
      dataSource={points}
      pagination={false}
      columns={[
        { title: '名称', dataIndex: 'name' },
        { title: '距离', dataIndex: 'distanceM', render: (v) => formatDistance(v), defaultSortOrder: 'ascend', sorter: (a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0) },
        { title: '纬度', dataIndex: 'lat', render: (v: number) => v.toFixed(4) },
        { title: '经度', dataIndex: 'lng', render: (v: number) => v.toFixed(4) },
        {
          title: '标记',
          dataIndex: 'mark',
          render: (_value, point) =>
            canAssignMark(scope, point.mark) ? <span data-testid="point-mark" /> : null,
        },
      ]}
    />
  )
}
