// 规格 §18：AES-256-GCM，随机 12 字节 IV，附加认证数据是用户 id。
// 存储格式见 docs/research/auth-crypto-stack.md：v1:<iv>:<tag>:<ciphertext>（base64url）。

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const IV_LENGTH = 12
const VERSION = 'v1'

export interface TotpSecretCipher {
  encrypt(plaintext: Buffer, userId: string): string
  decrypt(payload: string, userId: string): Buffer
}

export function createTotpSecretCipher(key: Buffer): TotpSecretCipher {
  if (key.length !== 32) {
    throw new Error('TOTP 加密密钥必须是 32 字节')
  }
  return {
    encrypt(plaintext, userId) {
      const iv = randomBytes(IV_LENGTH)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      cipher.setAAD(Buffer.from(userId, 'utf8'))
      const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
      const tag = cipher.getAuthTag()
      return [VERSION, b64url(iv), b64url(tag), b64url(ciphertext)].join(':')
    },
    decrypt(payload, userId) {
      const parts = payload.split(':')
      if (parts.length !== 4 || parts[0] !== VERSION) {
        throw new Error('动态口令种子密文无法识别')
      }
      const iv = Buffer.from(parts[1] ?? '', 'base64url')
      const tag = Buffer.from(parts[2] ?? '', 'base64url')
      const ciphertext = Buffer.from(parts[3] ?? '', 'base64url')
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAAD(Buffer.from(userId, 'utf8'))
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(ciphertext), decipher.final()])
    },
  }
}

function b64url(buf: Buffer): string {
  return buf.toString('base64url')
}
