// 显式演示装配标记（#199 / 规格 §3）：
// 只有显式注入 demo fetch 的装配（main.tsx）才向业务端传这个标记并渲染演示身份切换器；
// 不是环境探测或开关，也不代表真实 CurrentUser / 认证权限点。
export const WORKBENCH_DEMO_MARKER = true
export const WORKBENCH_DEMO_MODE = WORKBENCH_DEMO_MARKER

export function isWorkbenchDemoMode(): boolean {
  return WORKBENCH_DEMO_MARKER
}
