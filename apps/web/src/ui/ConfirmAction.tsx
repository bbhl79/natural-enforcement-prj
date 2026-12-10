import { Popconfirm } from 'antd'
import type { ButtonProps } from 'antd'
import type { ReactElement } from 'react'

export interface ConfirmActionProps {
  /** 触发按钮的 data-testid。确认按钮是 <testId>-confirm。 */
  testId: string
  /** 确认按钮上的字：与触发动作同一个动词。 */
  okText: string
  /** 气泡标题：写明操作对象。 */
  title: string
  /** 气泡正文：写明后果。 */
  description: string
  onConfirm: () => void
  children: ReactElement
}

type ConfirmButtonProps = ButtonProps & { 'data-testid': string }

/**
 * 危险操作的确认（#152）：点触发按钮只开气泡，确认按钮点了才执行，取消不发请求。
 * 气泡里必须写明操作对象和后果；建立、改名、改数据范围、查询这类操作不用它。
 */
export function ConfirmAction({ testId, okText, title, description, onConfirm, children }: ConfirmActionProps) {
  const okButtonProps: ConfirmButtonProps = {
    danger: true,
    autoInsertSpace: false,
    'data-testid': `${testId}-confirm`,
  }
  // 两个字的按钮文字 antd 默认会在中间插空格（「取 消」），关掉后读屏和测试看到的都是「取消」。
  const cancelButtonProps: ButtonProps = { autoInsertSpace: false }
  return (
    <Popconfirm
      title={title}
      description={description}
      okText={okText}
      cancelText="取消"
      okButtonProps={okButtonProps}
      cancelButtonProps={cancelButtonProps}
      onConfirm={onConfirm}
    >
      {children}
    </Popconfirm>
  )
}
