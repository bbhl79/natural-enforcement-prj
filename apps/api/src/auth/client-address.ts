// 客户端地址。直接对端已登记为可信代理时，才从转发头自右向左取最后一跳非可信地址。
// 否则忽略转发头。名单为空或未设置时没有来源被信任。

export interface ClientAddressInput {
  /** `TRUSTED_PROXIES`。空字符串与未设置都是没有来源被信任。 */
  trustedProxies: string | undefined
  /** 这条 TCP 连接的直接对端。 */
  peer: string | undefined
  /** `X-Forwarded-For`。只在直接对端已登记时才读。 */
  forwardedFor: string | undefined
}

export function clientAddress(input: ClientAddressInput): string | undefined {
  const trusted = parseProxies(input.trustedProxies)
  const peer = normalizeAddress(input.peer)
  if (!peer || !trusted.has(peer)) return peer
  const hops = forwardedHops(input.forwardedFor)
  for (let index = hops.length - 1; index >= 0; index -= 1) {
    const hop = hops[index]
    if (hop && !trusted.has(hop)) return hop
  }
  return peer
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

function forwardedHops(raw: string | undefined): string[] {
  if (!raw) return []
  const hops: string[] = []
  for (const part of raw.split(',')) {
    const address = normalizeAddress(part)
    if (address) hops.push(address)
  }
  return hops
}

function normalizeAddress(raw: string | undefined): string | undefined {
  let trimmed = raw?.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) trimmed = trimmed.slice(1, -1)
  const mapped = /^::ffff:/i.exec(trimmed)
  return mapped ? trimmed.slice(mapped[0].length) : trimmed
}
