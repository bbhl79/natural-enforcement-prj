// 演示身份切换 / 登出的工作台侧效应（#199）：
// 只失效工作台相关 RTK Query 标签（绝不复用 resetApiState，不影响管理端等其它缓存），
// 清除当前标签页按 userId 隔离的工作台列表上下文；不触碰认证键。
import { neApi } from '../api.js'
import type { AppDispatch } from '../store.js'
import { clearDemoActor, resolveDemoActor, writeDemoActorId } from './actor.js'
import { clearAllWorkbenchListContexts, clearWorkbenchListContext } from './list-context.js'
import { resolveSessionStorage } from './storage.js'

export const WORKBENCH_CACHE_TAGS = ['WorkbenchActor', 'WorkbenchRecords'] as const

/** 仅失效工作台身份与列表缓存；不重置其它 API 缓存。 */
export function invalidateWorkbenchCaches(dispatch: AppDispatch): void {
  dispatch(neApi.util.invalidateTags([...WORKBENCH_CACHE_TAGS]))
}

export interface DemoActorSwitchOptions {
  sessionStorage?: Storage
}

export interface DemoActorSwitchResult {
  readonly previousActorId: string
  readonly nextActorId: string
}

/**
 * 切换演示身份：写入新演示 userId（先校验），清除旧/新用户在当前标签页的列表上下文，
 * 并仅失效工作台缓存标签。返回旧/新身份供调用方做路由/界面复位。
 */
export function onDemoActorSwitched(
  dispatch: AppDispatch | undefined,
  nextActorId: string,
  options: DemoActorSwitchOptions = {},
): DemoActorSwitchResult {
  const session = options.sessionStorage ?? resolveSessionStorage()
  const previousActorId = resolveDemoActor(session).id
  writeDemoActorId(nextActorId, session)
  clearWorkbenchListContext(previousActorId, session)
  if (previousActorId !== nextActorId) clearWorkbenchListContext(nextActorId, session)
  if (dispatch) invalidateWorkbenchCaches(dispatch)
  return { previousActorId, nextActorId }
}

/** 登出 / 退出全部时清理演示身份键与当前标签页的全部工作台列表上下文（不动认证键）。 */
export function clearWorkbenchSessionForLogout(options: DemoActorSwitchOptions = {}): void {
  const session = options.sessionStorage ?? resolveSessionStorage()
  clearDemoActor(session)
  clearAllWorkbenchListContexts(session)
}
