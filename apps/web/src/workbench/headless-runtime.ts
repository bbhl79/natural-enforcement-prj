// 工作台演示无头运行时的后台推进停止钩子（#201 / 规格 §3.5、§8.3）：
// 首版无头运行时（流式切片定时器、跨 Bot 后台推进）尚未接入；进入 backToLogin /
// 会话终止时统一经此注册表停止已注册的后台推进。后续运行时在启动定时器/推进器时
// 注册停止钩子，返回的函数可用于在停掉单个运行时后注销。
const stopHooks = new Set<() => void>()

export function registerWorkbenchBackgroundStopHook(hook: () => void): () => void {
  stopHooks.add(hook)
  return () => {
    stopHooks.delete(hook)
  }
}

/** 停止所有已注册的演示后台推进；钩子异常不阻断会话回登录。 */
export function stopWorkbenchBackground(): void {
  for (const hook of [...stopHooks]) {
    try {
      hook()
    } catch {
      // 停止钩子是 best-effort；某个推进器停止失败不应影响回登录流程。
    }
  }
}
