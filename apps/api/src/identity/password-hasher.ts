// 规格 §3：Node 内置 argon2id，内存 19 MiB、迭代 2、并行度 1，PHC 字符串落库。
// 窄接口：换算法只替换本工厂，调用方只见 hash()。

import { argon2, randomBytes, timingSafeEqual } from 'node:crypto'

const MEMORY_KIB = 19 * 1024
const PASSES = 2
const PARALLELISM = 1
const TAG_LENGTH = 32
const SALT_LENGTH = 16

export interface PasswordHasher {
  hash(password: string): Promise<string>
  /** 用户不存在时仍做一次同样代价的计算。口令不符或哈希无法识别都返回 false。 */
  verify(password: string, phc: string | null): Promise<boolean>
}

export function createPasswordHasher(): PasswordHasher {
  return {
    async hash(password: string): Promise<string> {
      const salt = randomBytes(SALT_LENGTH)
      const derived = await argon2id(Buffer.from(password, 'utf8'), salt)
      return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${phcBase64(salt)}$${phcBase64(derived)}`
    },
    async verify(password: string, phc: string | null): Promise<boolean> {
      const parsed = parsePhc(phc)
      const salt = parsed?.salt ?? randomBytes(SALT_LENGTH)
      const expected = parsed?.tag ?? Buffer.alloc(TAG_LENGTH)
      const derived = await argon2id(Buffer.from(password, 'utf8'), salt)
      if (!parsed || derived.length !== expected.length) return false
      return timingSafeEqual(derived, expected)
    },
  }
}

function parsePhc(phc: string | null): { salt: Buffer; tag: Buffer } | null {
  if (!phc) return null
  const parts = phc.split('$')
  if (parts.length !== 6) return null
  if (parts[1] !== 'argon2id' || parts[2] !== 'v=19') return null
  if (parts[3] !== `m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}`) return null
  const salt = decodePhc(parts[4] ?? '')
  const tag = decodePhc(parts[5] ?? '')
  if (!salt || !tag || salt.length !== SALT_LENGTH || tag.length !== TAG_LENGTH) return null
  return { salt, tag }
}

function decodePhc(value: string): Buffer | null {
  if (value.length === 0 || !/^[A-Za-z0-9+/]+$/u.test(value)) return null
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4))
  const decoded = Buffer.from(value + pad, 'base64')
  return decoded.length === 0 ? null : decoded
}

function argon2id(password: Buffer, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      'argon2id',
      {
        message: password,
        nonce: salt,
        parallelism: PARALLELISM,
        tagLength: TAG_LENGTH,
        memory: MEMORY_KIB,
        passes: PASSES,
      },
      (err, derived) => {
        if (err) reject(err)
        else resolve(derived)
      },
    )
  })
}

function phcBase64(buf: Buffer): string {
  return buf.toString('base64').replace(/=+$/u, '')
}
