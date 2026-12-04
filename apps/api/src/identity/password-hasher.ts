// 规格 §3：Node 内置 argon2id，内存 19 MiB、迭代 2、并行度 1，PHC 字符串落库。
// 窄接口：换算法只替换本工厂，调用方只见 hash()。

import { argon2, randomBytes } from 'node:crypto'

const MEMORY_KIB = 19 * 1024
const PASSES = 2
const PARALLELISM = 1
const TAG_LENGTH = 32
const SALT_LENGTH = 16

export interface PasswordHasher {
  hash(password: string): Promise<string>
}

export function createPasswordHasher(): PasswordHasher {
  return {
    async hash(password: string): Promise<string> {
      const salt = randomBytes(SALT_LENGTH)
      const derived = await argon2id(Buffer.from(password, 'utf8'), salt)
      return `$argon2id$v=19$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${phcBase64(salt)}$${phcBase64(derived)}`
    },
  }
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
