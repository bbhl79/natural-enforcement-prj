// 规格 §3：Node 内置 argon2id，内存 19 MiB、迭代 2、并行度 1，PHC 字符串落库。
// 窄接口：换算法只替换本工厂，调用方只见 hash()。

import { argon2, randomBytes, timingSafeEqual } from 'node:crypto'

const MEMORY_KIB = 19 * 1024
const PASSES = 2
const PARALLELISM = 1
const TAG_LENGTH = 32
const SALT_LENGTH = 16

export interface PasswordCheck {
  ok: boolean
  /** 口令相符，但存储参数低于当前 argon2id。登录成功后按当前参数重哈希。 */
  needsRehash: boolean
}

export interface PasswordHasher {
  hash(password: string): Promise<string>
  /** 用户不存在时仍做一次同样代价的计算。口令不符或哈希无法识别都返回 ok: false。 */
  verify(password: string, phc: string | null): Promise<PasswordCheck>
}

export function createPasswordHasher(): PasswordHasher {
  return {
    async hash(password: string): Promise<string> {
      const salt = randomBytes(SALT_LENGTH)
      const derived = await argon2id(Buffer.from(password, 'utf8'), salt, currentParams())
      return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${phcBase64(salt)}$${phcBase64(derived)}`
    },
    async verify(password: string, phc: string | null): Promise<PasswordCheck> {
      const parsed = parsePhc(phc)
      const salt = parsed?.salt ?? randomBytes(SALT_LENGTH)
      const expected = parsed?.tag ?? Buffer.alloc(TAG_LENGTH)
      const derived = await argon2id(Buffer.from(password, 'utf8'), salt, parsed?.params ?? currentParams())
      if (!parsed || derived.length !== expected.length || !timingSafeEqual(derived, expected)) {
        return { ok: false, needsRehash: false }
      }
      return { ok: true, needsRehash: !sameParams(parsed.params, currentParams()) }
    },
  }
}

interface ArgonParams {
  memory: number
  passes: number
  parallelism: number
}

function currentParams(): ArgonParams {
  return { memory: MEMORY_KIB, passes: PASSES, parallelism: PARALLELISM }
}

function sameParams(left: ArgonParams, right: ArgonParams): boolean {
  return left.memory === right.memory && left.passes === right.passes && left.parallelism === right.parallelism
}

function parsePhc(phc: string | null): { salt: Buffer; tag: Buffer; params: ArgonParams } | null {
  if (!phc) return null
  const parts = phc.split('$')
  if (parts.length !== 6) return null
  if (parts[1] !== 'argon2id' || parts[2] !== 'v=19') return null
  const params = parseParams(parts[3] ?? '')
  const salt = decodePhc(parts[4] ?? '')
  const tag = decodePhc(parts[5] ?? '')
  if (!params || !salt || !tag || salt.length !== SALT_LENGTH || tag.length !== TAG_LENGTH) return null
  return { salt, tag, params }
}

function parseParams(value: string): ArgonParams | null {
  const matched = /^m=(\d+),t=(\d+),p=(\d+)$/u.exec(value)
  if (!matched) return null
  const memory = Number(matched[1])
  const passes = Number(matched[2])
  const parallelism = Number(matched[3])
  if (memory < 1 || passes < 1 || parallelism < 1) return null
  return { memory, passes, parallelism }
}

function decodePhc(value: string): Buffer | null {
  if (value.length === 0 || !/^[A-Za-z0-9+/]+$/u.test(value)) return null
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4))
  const decoded = Buffer.from(value + pad, 'base64')
  return decoded.length === 0 ? null : decoded
}

function argon2id(password: Buffer, salt: Buffer, params: ArgonParams): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      'argon2id',
      {
        message: password,
        nonce: salt,
        parallelism: params.parallelism,
        tagLength: TAG_LENGTH,
        memory: params.memory,
        passes: params.passes,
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
