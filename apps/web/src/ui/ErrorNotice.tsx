import { Alert } from 'antd'
import type { ReactNode } from 'react'

/** 失败提示：全站统一用 antd Alert 的错误样式，屏幕不再各造一套。 */
export function ErrorNotice({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <Alert className="ne-error" data-testid={testId} type="error" showIcon title={children} />
  )
}
