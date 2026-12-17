// 访问令牌只活在这一页的内存里。不写 localStorage、sessionStorage、Cookie 或地址栏。
import { stopWorkbenchBackground } from '../workbench/headless-runtime.js'

let current: string | null = null
type ForgetListener = () => void
const forgetListeners = new Set<ForgetListener>()

/** 令牌被清除（登出、退出全部、backToLogin 等）时通知页内存缓存清理方。 */
export function onAccessTokenForgotten(listener: ForgetListener): () => void {
  forgetListeners.add(listener)
  return () => {
    forgetListeners.delete(listener)
  }
}

export function accessToken(): string | null {
  return current
}

export function rememberAccessToken(token: string): void {
  current = token
}

export function forgetAccessToken(): void {
  current = null
  for (const listener of [...forgetListeners]) listener()
  // 认证会话结束后停止演示后台推进（无头运行时切片定时器等）。
  stopWorkbenchBackground()
}
