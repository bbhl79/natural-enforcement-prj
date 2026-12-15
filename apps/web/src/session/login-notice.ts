// 回到登录页时留下的一句话（#152 界面反馈）。步骤凭证失效、访问令牌刷新失败时，
// 登录页要告诉操作者为什么被请回来，而不是让人对着空白登录屏猜。
import type { Portal } from '@ne/contracts'
import { forgetAccessToken } from './memory.js'
import { loginPath } from './paths.js'
import { rememberBusinessReturnTo } from './return-to.js'

export const SESSION_EXPIRED_NOTICE = '登录状态已失效，请重新登录。'

let pending: { portal: Portal; text: string } | null = null

export function setLoginNotice(portal: Portal, text: string): void {
  pending = { portal, text }
}

/** 读当前这一端待显示的提示；提交登录或离开登录屏时清掉。 */
export function loginNotice(portal: Portal): string | null {
  return pending?.portal === portal ? pending.text : null
}

export function clearLoginNotice(): void {
  pending = null
}

/** 本地会话已经不可用：清掉内存里的令牌，回该端登录页，并留下一句提示。 */
export function backToLogin(portal: Portal, text: string): void {
  forgetAccessToken()
  if (portal === 'business') rememberBusinessReturnTo()
  setLoginNotice(portal, text)
  window.history.pushState(null, '', loginPath(portal))
  window.dispatchEvent(new PopStateEvent('popstate'))
}
