// 阶段 3 浏览器旅程的临时登录名（#180）。
// 跳过 run id 里的连字符。数字保留。a–z 变成两位十进制（a 是 10，z 是 35）。
// 再接上从 1 开始的用户序号。取最后 8 位，左边补零，前面加 139。
// 撞号时在 13900000000–13999999999 里取下一个。

const FLOOR = 13_900_000_000
const CEILING = 13_999_999_999
const SPAN = CEILING - FLOOR + 1

export function journeyLogin(runId: string, userSequence: number): string {
  if (!Number.isInteger(userSequence) || userSequence < 1) {
    throw new Error('用户序号从 1 开始')
  }
  let digits = ''
  for (const char of runId) {
    if (char === '-') continue
    if (char >= '0' && char <= '9') {
      digits += char
      continue
    }
    if (char >= 'a' && char <= 'z') {
      digits += String(char.charCodeAt(0) - 87)
      continue
    }
    throw new Error('run id 只能含小写字母、数字和连字符')
  }
  const body = `${digits}${userSequence}`.slice(-8).padStart(8, '0')
  return `139${body}`
}

/** 撞上已有登录名时取下一个 139 号码。走完一圈仍都在，返回 null。 */
export function nextJourneyLogin(loginName: string, taken: (candidate: string) => boolean): string | null {
  if (!/^139\d{8}$/.test(loginName)) throw new Error('不是由本次派生的登录名')
  const start = BigInt(loginName)
  let current = start
  const floor = BigInt(FLOOR)
  const span = BigInt(SPAN)
  for (;;) {
    const candidate = String(current)
    if (!taken(candidate)) return candidate
    current = floor + ((current - floor + 1n) % span)
    if (current === start) return null
  }
}
