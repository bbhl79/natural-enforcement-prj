// 纯展示格式化（可单测；不触 DOM / 网络）

export function formatDistance(m: number | null | undefined): string {
  if (m == null) return '—'
  return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(2)} km`
}

export function formatBytes(n: number | null | undefined): string {
  if (n == null) return '—'
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`
}

export function shortSha(sha: string | null | undefined): string {
  if (!sha) return '—'
  return sha.length > 12 ? `${sha.slice(0, 12)}…` : sha
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** 免问窗口的剩余时间：分:秒。不足一秒按一秒算，已经到期的显示 00:00。 */
export function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000))
  return `${pad2(Math.floor(totalSeconds / 60))}:${pad2(totalSeconds % 60)}`
}

/** 审计时间：按浏览器所在时区显示成 `2026-01-01 08:00:00`，不把原始 ISO 串给人看。 */
export function formatLocalTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return '—'
  return (
    `${at.getFullYear()}-${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ` +
    `${pad2(at.getHours())}:${pad2(at.getMinutes())}:${pad2(at.getSeconds())}`
  )
}
