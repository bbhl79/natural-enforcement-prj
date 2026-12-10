// 地理特性可视化：/nearby（PostGIS ST_DWithin + ST_Distance）结果 → Leaflet 圆点标记 + 半径圈。
// 瓦片由浏览器自行拉取 OSM（瓦片不可达时标记仍可渲染，仅无底图）。
import { useEffect } from 'react'
// Leaflet 的样式表必须随组件引入：缺了它，瓦片与控件会落进普通文档流，地图既错位又把页面撑宽。
import 'leaflet/dist/leaflet.css'
import { Circle, CircleMarker, MapContainer, TileLayer, Tooltip, useMap } from 'react-leaflet'
import type { NearbyResult } from '@ne/contracts'
import { formatDistance } from '../lib/format.js'
import { color as palette } from '../theme/tokens.js'

function Recenter({ lat, lng }: { lat: number; lng: number }) {
  const map = useMap()
  useEffect(() => {
    map.setView([lat, lng])
  }, [lat, lng, map])
  return null
}

// 容器尺寸变了就重算地图尺寸：窄屏首屏、旋屏、地址栏收起都会改宽度，
// Leaflet 自己不跟随容器，瓦片会错位或溢出。
function FollowSize() {
  const map = useMap()
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => map.invalidateSize())
    observer.observe(map.getContainer())
    return () => observer.disconnect()
  }, [map])
  return null
}

export default function NearbyMap({ result }: { result?: NearbyResult }) {
  // 默认中心：广州市中心（市政府一带）
  const center: [number, number] = result
    ? [result.center.lat, result.center.lng]
    : [23.1291, 113.2644]
  return (
    <MapContainer
      center={center}
      zoom={12}
      scrollWheelZoom
      className="h-[260px] w-full rounded sm:h-[360px] lg:h-[440px]"
    >
      <FollowSize />
      <TileLayer
        attribution="&copy; OpenStreetMap contributors"
        url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {result && (
        <>
          <Recenter lat={result.center.lat} lng={result.center.lng} />
          <Circle center={[result.center.lat, result.center.lng]} radius={result.radiusM} />
          <CircleMarker center={[result.center.lat, result.center.lng]} radius={6} pathOptions={{ color: palette.brand }} />
          {result.points.map((p) => (
            <CircleMarker
              key={p.id}
              center={[p.lat, p.lng]}
              radius={8}
              pathOptions={{ color: palette.danger, fillOpacity: 0.7 }}
            >
              <Tooltip>
                {p.name} · {formatDistance(p.distanceM)}
              </Tooltip>
            </CircleMarker>
          ))}
        </>
      )}
    </MapContainer>
  )
}
