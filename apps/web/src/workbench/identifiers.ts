// 工作台实体 ID 判定（#196）：契约规定 clue/case/workspace/deliverable/version/message/user
// 等实体 ID 均为 UUID 字符串；路由/存储/演示 API 共用同一判定，避免多处复制正则。
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: string): boolean {
  return UUID_PATTERN.test(value)
}
