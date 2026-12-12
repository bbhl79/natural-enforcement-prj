import type { ReactNode } from 'react'
import { Table } from 'antd'
import type { CallerScope, EnforcementPointDto, SecurityMark } from '@ne/contracts'
import { formatDistance } from '../lib/format.js'
import { canAssignMark } from '../lib/mark-visibility.js'
import MarkAssignControl from './MarkAssignControl.js'

// 纯展示组件（props 驱动，可脱离网络单测）。
// 附近点位请求不带作用域；改标记控件用页面已经选中的那一份。
// 每个单元格都带 data-label：窄屏表头收起后，标签由样式从它生成，列不会失去说明。
// 纬度和经度合成一列「坐标」：右侧卡片只有四百多像素宽，五列放不下会被裁掉。
// 距离、坐标、标记三列定宽，名称列吃掉剩余宽度并省略（悬停有 title 提示）：
// 1440 下四列都完整可见；容器再窄时整张表横向滚动，不裁列。
function cell(label: string, node: ReactNode): ReactNode {
  return <span data-label={label}>{node}</span>
}

function coordinates(point: EnforcementPointDto): string {
  return `${point.lat.toFixed(4)}, ${point.lng.toFixed(4)}`
}

/** 三列定宽（72 + 140 + 48）加名称列的最小可读宽度；更窄的容器靠横向滚动。 */
const TABLE_MIN_WIDTH = 440

export default function NearbyTable({
  points,
  loading,
  scope,
  onAssignMark,
}: {
  points: EnforcementPointDto[]
  loading: boolean
  scope?: CallerScope
  /** 改标记提交（含所用作用域）；返回 null 表示成功，否则是一句失败原因。 */
  onAssignMark?: (point: EnforcementPointDto, mark: SecurityMark) => Promise<string | null>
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
        scroll={{ x: TABLE_MIN_WIDTH }}
        columns={[
          {
            title: '名称',
            dataIndex: 'name',
            ellipsis: true,
            // 名称单元格带 data-point-name：浏览器测试按「testid + 名称」定位新建的点位，
            // 不用整句文案断言，也不靠列位置猜。
            render: (name: string) =>
              cell(
                '名称',
                <span data-testid="point-name-cell" data-point-name={name} title={name}>
                  {name}
                </span>,
              ),
          },
          {
            title: '距离',
            dataIndex: 'distanceM',
            width: 72,
            render: (v) => cell('距离', formatDistance(v)),
            defaultSortOrder: 'ascend',
            sorter: (a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0),
          },
          {
            title: '坐标',
            key: 'coordinates',
            width: 140,
            render: (_value, point) => cell('坐标', coordinates(point)),
          },
          {
            title: '标记',
            dataIndex: 'mark',
            width: 48,
            render: (_value, point) =>
              cell(
                '标记',
                canAssignMark(scope, point.mark) && onAssignMark ? (
                  <MarkAssignControl
                    testId="point-mark"
                    mark={point.mark}
                    onAssign={(mark) => onAssignMark(point, mark)}
                  />
                ) : null,
              ),
          },
        ]}
      />
    </>
  )
}
