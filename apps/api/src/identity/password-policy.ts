// 规格 §3：口令档位与更换周期是规格常量，运行期没有人能改。
// 特殊字符指不是字母也不是数字的字符。近 5 次只和调用方给出的哈希对照，明文不落库。

export type PasswordTier = 'field' | 'admin'

export const FIELD_MIN_LENGTH = 8
export const ADMIN_MIN_LENGTH = 12
export const PASSWORD_MAX_LENGTH = 128
export const PASSWORD_HISTORY = 5
export const FIELD_ROTATION_DAYS = 180
export const ADMIN_ROTATION_DAYS = 90
const MIN_CLASSES = 3

export interface PasswordEvaluation {
  ok: boolean
  /** 这串口令是否达到管理档。记下的是判定，不是明文。 */
  meetsAdminTier: boolean
  rotationDays: number
}

export function evaluatePassword(
  password: string,
  input: { tier: PasswordTier; history: readonly string[]; matchesHistory?: string },
): PasswordEvaluation {
  const meetsAdminTier = accepts(password, ADMIN_MIN_LENGTH) && !reused(input)
  const minimum = input.tier === 'admin' ? ADMIN_MIN_LENGTH : FIELD_MIN_LENGTH
  return {
    ok: accepts(password, minimum) && !reused(input),
    meetsAdminTier,
    rotationDays: input.tier === 'admin' ? ADMIN_ROTATION_DAYS : FIELD_ROTATION_DAYS,
  }
}

export interface AdminReevaluation {
  mustChangePassword: boolean
  endSessions: boolean
}

/** 获得管理后台资格时重评。不满足管理档，或按 90 天已到期，就强制改密并结束会话。 */
export function reevaluateAdminQualification(input: {
  meetsAdminTier: boolean
  changedAt: number
  now: number
}): AdminReevaluation {
  const expired = input.changedAt + ADMIN_ROTATION_DAYS * 24 * 60 * 60 * 1000 <= input.now
  const force = !input.meetsAdminTier || expired
  return { mustChangePassword: force, endSessions: force }
}

function accepts(password: string, minimum: number): boolean {
  if ([...password].length < minimum || [...password].length > PASSWORD_MAX_LENGTH) return false
  return classes(password) >= MIN_CLASSES
}

function reused(input: { history: readonly string[]; matchesHistory?: string }): boolean {
  if (!input.matchesHistory) return false
  return input.history.slice(-PASSWORD_HISTORY).includes(input.matchesHistory)
}

function classes(password: string): number {
  let upper = false
  let lower = false
  let digit = false
  let special = false
  for (const char of password) {
    if (/\p{Lu}/u.test(char)) upper = true
    else if (/\p{Ll}/u.test(char)) lower = true
    else if (/\p{Nd}/u.test(char)) digit = true
    else special = true
  }
  return Number(upper) + Number(lower) + Number(digit) + Number(special)
}
