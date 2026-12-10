// 入口由部署配置认定。客户端自己的声明无效。未设置按互联网处理。

export type NetworkZone = 'internet' | 'mobile' | 'intranet'

export const ENTRY_MODE = Symbol('ENTRY_MODE')

/** `null` 与空值都是未设置，按互联网。客户端声明不进这里。 */
export function zoneFor(mode: string | null | undefined): NetworkZone {
  if (mode === 'static-intranet') return 'intranet'
  if (mode === 'static-internet') return 'internet'
  return 'internet'
}

export interface ZoneInput {
  mode: string | null | undefined
  /** `TRUSTED_PROXIES`。空字符串与未设置都是没有来源被信任。 */
  trustedProxies: string | undefined
  /** 这条 TCP 连接的直接对端。不读转发头。 */
  peer: string | undefined
  /** 请求头 `x-network-zone`。只在直接对端已登记时才读。 */
  header: string | undefined
}

/** 静态入口不看客户端标记。代理模式下，名单为空或对端不在名单上时按互联网。 */
export function classifyZone(input: ZoneInput): NetworkZone {
  if (input.mode === 'static-intranet') return 'intranet'
  if (input.mode !== 'proxy') return 'internet'
  const trusted = parseProxies(input.trustedProxies)
  const peer = normalizeAddress(input.peer)
  if (!peer || !trusted.has(peer)) return 'internet'
  if (input.header === 'intranet' || input.header === 'internet' || input.header === 'mobile') {
    return input.header
  }
  return 'internet'
}

function parseProxies(raw: string | undefined): Set<string> {
  if (!raw) return new Set()
  const found = new Set<string>()
  for (const part of raw.split(',')) {
    const address = normalizeAddress(part)
    if (address) found.add(address)
  }
  return found
}

function normalizeAddress(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  return trimmed.startsWith('::ffff:') ? trimmed.slice('::ffff:'.length) : trimmed
}

export function configuredZone(env: NodeJS.ProcessEnv = process.env): NetworkZone {
  return zoneFor(env.AUTH_ENTRY_MODE)
}
