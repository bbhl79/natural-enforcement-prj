// 工作台 API 路径判定（#196）：统一以契约的 WORKBENCH_API_PREFIX 为准，
// 供 demo fetch、会话守卫与深层路由共用，避免复制前缀常量。
import { WORKBENCH_API_PREFIX } from '@ne/contracts'

export function isWorkbenchApiPath(pathname: string): boolean {
  return pathname === WORKBENCH_API_PREFIX || pathname.startsWith(`${WORKBENCH_API_PREFIX}/`)
}
