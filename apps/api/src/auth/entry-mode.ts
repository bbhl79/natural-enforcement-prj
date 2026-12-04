// 入口由部署配置认定。客户端自己的声明无效。未设置按互联网处理。

export type NetworkZone = 'internet' | 'mobile' | 'intranet'

export const ENTRY_MODE = Symbol('ENTRY_MODE')

/** `null` 与空值都是未设置，按互联网。客户端声明不进这里。 */
export function zoneFor(mode: string | null | undefined): NetworkZone {
  if (mode === 'static-intranet') return 'intranet'
  if (mode === 'static-internet') return 'internet'
  // proxy 在后续票读取可信代理与 x-network-zone。未设置与其余值按互联网。
  return 'internet'
}

export function configuredZone(env: NodeJS.ProcessEnv = process.env): NetworkZone {
  return zoneFor(env.AUTH_ENTRY_MODE)
}
