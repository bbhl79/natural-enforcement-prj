import { createHmac } from 'node:crypto'

const STEP_MS = 30_000
const DIGITS = 6

/** RFC 6238，参数固定为 SHA1、6 位、30 秒。epochMs 是 Unix 毫秒。 */
export function totp(secret: Uint8Array, epochMs: number): string {
  const counter = Math.floor(epochMs / STEP_MS)
  const message = Buffer.alloc(8)
  message.writeBigInt64BE(BigInt(counter))
  const digest = createHmac('sha1', secret).update(message).digest()
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f
  const binary =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff)
  return (binary % 10 ** DIGITS).toString().padStart(DIGITS, '0')
}
