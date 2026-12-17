// 旧业务主页（执法点位 / 证据文件页签）自 #198 起不再挂载于业务端外壳；
// 工作台路由接管业务落点。组件本体保留供直接组件测试与后续清理。
import { useState } from 'react'
import { Tabs } from 'antd'
import type { TabsProps } from 'antd'
import type { CallerScope, NearbyQueryDto } from '@ne/contracts'
import NearbyPanel from './components/NearbyPanel.js'
import EvidencePanel from './components/EvidencePanel.js'
// @gen:page-import

// 默认查询：广州市中心（市政府一带），半径 8km 覆盖全部种子点位
const DEFAULT_QUERY: NearbyQueryDto = { lat: 23.1291, lng: 113.2644, radiusM: 8000 }

function resolveInitialTab(items: NonNullable<TabsProps['items']>): string {
  if (typeof window === 'undefined') return 'points'
  const requested = new URLSearchParams(window.location.search).get('tab')
  if (requested && items.some((item) => item.key === requested)) return requested
  return 'points'
}

export default function App({ scopes = [] }: { scopes?: readonly CallerScope[] }) {
  const [query, setQuery] = useState<NearbyQueryDto>(DEFAULT_QUERY)
  const [tab, setTab] = useState(() =>
    resolveInitialTab([
      { key: 'points', label: '执法点位' },
      { key: 'evidence', label: '证据文件' },
    ]),
  )

  const items: NonNullable<TabsProps['items']> = [
    {
      key: 'points',
      label: '执法点位',
      children: (
        <div hidden={tab !== 'points'}>
          <NearbyPanel query={query} onQueryChange={setQuery} scopes={scopes} />
        </div>
      ),
    },
    {
      key: 'evidence',
      // 页签文字不变，只是外面套一层带 data-testid 的元素：浏览器测试按 testid 点页签。
      label: <span data-testid="tab-evidence">证据文件</span>,
      children: tab === 'evidence' ? <EvidencePanel scopes={scopes} /> : null,
    },
    // @gen:page-item
  ]

  return (
    <div className="ne-business">
      <div className="ne-card">
        <div className="ne-card__body">
          <Tabs activeKey={tab} onChange={setTab} items={items} />
        </div>
      </div>
    </div>
  )
}
