// 动态口令（规格 §18）：SHA1、6 位、30 秒，允许前后各 1 步。
// 当前步按调用方给出的时钟计算。是否仍在窗口内只比时间步，不看 Redis 键的剩余时间。
import { createHmac, timingSafeEqual } from 'node:crypto'

const STEP_MS = 30_000
const DIGITS = 6
const WINDOW = 1

export function totpStep(epochMs: number): number {
  return Math.floor(epochMs / STEP_MS)
}

/** RFC 6238。secret 是解密后的原始字节，epoch 以时间步计。 */
export function totpCode(secret: Uint8Array, step: number): string {
  const message = Buffer.alloc(8)
  message.writeBigInt64BE(BigInt(step))
  const digest = createHmac('sha1', secret).update(message).digest()
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff)
  return (binary % 10 ** DIGITS).toString().padStart(DIGITS, '0')
}

export type TotpMatch = { ok: true; step: number } | { ok: false }

/** 命中当前、前一或后一步时返回命中的时间步。调用方负责记下已用步，防重放不在这里。 */
export function verifyTotp(secret: Uint8Array, code: string, nowMs: number): TotpMatch {
  if (!/^\d{6}$/.test(code)) return { ok: false }
  const current = totpStep(nowMs)
  const presented = Buffer.from(code)
  for (let delta = -WINDOW; delta <= WINDOW; delta += 1) {
    const step = current + delta
    const expected = Buffer.from(totpCode(secret, step))
    if (expected.length === presented.length && timingSafeEqual(expected, presented)) {
      return { ok: true, step }
    }
  }
  return { ok: false }
}
