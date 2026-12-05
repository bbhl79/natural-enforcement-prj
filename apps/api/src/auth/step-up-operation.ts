// 真实管理路由把清单项写在处理器上。测试探针仍走路径参数。
import { SetMetadata } from '@nestjs/common'

export const STEP_UP_OPERATION = 'step-up-operation'
export type StepUpOperationMeta = string

export const StepUpOperation = (operation: string): MethodDecorator =>
  SetMetadata(STEP_UP_OPERATION, operation)
