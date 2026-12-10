// 规格 §17：登录名在写入前校验。保留名即使形如全拼也拒绝。不提供默认登录名。

const RESERVED = new Set(['admin', 'root', 'field', 'sysadmin', 'secadmin', 'auditadmin'])
const PHONE = /^1[3-9]\d{9}$/
const PINYIN = /^[a-z]{2,}$/

/** 通过返回 null，否则返回拒绝原因。 */
export function rejectLoginName(login: string): string | null {
  if (RESERVED.has(login)) return '保留登录名'
  if (PHONE.test(login) || PINYIN.test(login)) return null
  return '登录名必须是大陆手机号或至少两个小写字母的全拼'
}
