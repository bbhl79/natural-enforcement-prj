// 危险操作的确认（#152）：触发按钮点下去只开气泡，确认按钮是 <动作>-confirm。
// 触发按钮可以按行定位（会话屏、授权屏），不传时按 data-testid 找。
import { fireEvent, screen } from '@testing-library/react'

export async function confirmAction(testId: string, trigger?: HTMLElement): Promise<void> {
  fireEvent.click(trigger ?? screen.getByTestId(testId))
  fireEvent.click(await screen.findByTestId(`${testId}-confirm`))
}
