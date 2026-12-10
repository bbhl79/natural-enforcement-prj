import { argon2, randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createPasswordHasher } from './password-hasher.js'
import {
  ADMIN_ROTATION_DAYS,
  evaluatePassword,
  reevaluateAdminQualification,
  type PasswordTier,
} from './password-policy.js'

const FIELD: PasswordTier = 'field'
const ADMIN: PasswordTier = 'admin'

const FIELD_OK = 'Abcd123!'
const ADMIN_OK = 'Abcdef12345!'

describe('口令档位', () => {
  it('一线档至少 8 位：8 位通过，7 位拒绝', () => {
    expect(evaluatePassword(FIELD_OK, { tier: FIELD, history: [] }).ok).toBe(true)
    expect(evaluatePassword('Abc123!', { tier: FIELD, history: [] }).ok).toBe(false)
  })

  it('管理档至少 12 位：12 位通过，11 位拒绝', () => {
    expect(evaluatePassword(ADMIN_OK, { tier: ADMIN, history: [] }).ok).toBe(true)
    expect(evaluatePassword('Abcde12345!', { tier: ADMIN, history: [] }).ok).toBe(false)
  })

  it('两档都要覆盖大写、小写、数字、特殊字符里的至少三类', () => {
    expect(evaluatePassword('Abcdefgh1', { tier: FIELD, history: [] }).ok).toBe(true)
    expect(evaluatePassword('abcdefg1', { tier: FIELD, history: [] }).ok).toBe(false)
    expect(evaluatePassword('Abcdefghijk1', { tier: ADMIN, history: [] }).ok).toBe(true)
    expect(evaluatePassword('abcdefghijk1', { tier: ADMIN, history: [] }).ok).toBe(false)
  })

  it('非字母也非数字的字符算特殊字符', () => {
    expect(evaluatePassword('Abcdef1 ', { tier: FIELD, history: [] }).ok).toBe(true)
    expect(evaluatePassword('Abcdef12', { tier: FIELD, history: [] }).ok).toBe(true)
  })

  it('近 5 次不可复用：第 5 次拒绝，更早的一次通过', () => {
    const recent = ['hash-1', 'hash-2', 'hash-3', 'hash-4', 'hash-5']
    expect(evaluatePassword(FIELD_OK, { tier: FIELD, history: recent, matchesHistory: 'hash-5' }).ok).toBe(false)
    expect(evaluatePassword(FIELD_OK, { tier: FIELD, history: recent, matchesHistory: 'hash-0' }).ok).toBe(true)
  })

  it('最长 128 位：128 位通过，129 位拒绝', () => {
    const head = 'Aa1!'
    expect(evaluatePassword(head + 'x'.repeat(124), { tier: FIELD, history: [] }).ok).toBe(true)
    expect(evaluatePassword(head + 'x'.repeat(125), { tier: FIELD, history: [] }).ok).toBe(false)
    expect(evaluatePassword(head + 'x'.repeat(124), { tier: ADMIN, history: [] }).ok).toBe(true)
    expect(evaluatePassword(head + 'x'.repeat(125), { tier: ADMIN, history: [] }).ok).toBe(false)
  })

  it('档位和更换周期是规格常量，不是配置', () => {
    expect(evaluatePassword(FIELD_OK, { tier: FIELD, history: [] })).toMatchObject({
      ok: true,
      meetsAdminTier: false,
      rotationDays: 180,
    })
    expect(evaluatePassword(ADMIN_OK, { tier: ADMIN, history: [] })).toMatchObject({
      ok: true,
      meetsAdminTier: true,
      rotationDays: 90,
    })
    expect(evaluatePassword(ADMIN_OK, { tier: FIELD, history: [] })).toMatchObject({
      ok: true,
      meetsAdminTier: true,
      rotationDays: 180,
    })
  })
})

const DAY_MS = 24 * 60 * 60 * 1000

describe('获得管理后台资格后重评', () => {
  const changedAt = 1_700_000_000_000

  it('口令没有达到管理档时，下次登录必须先改密，并结束已有会话', () => {
    expect(
      reevaluateAdminQualification({
        meetsAdminTier: false,
        changedAt,
        now: changedAt + 1 * DAY_MS,
      }),
    ).toEqual({ mustChangePassword: true, endSessions: true })
  })

  it('口令达到管理档但按 90 天已经到期时，下次登录必须先改密，并结束已有会话', () => {
    expect(
      reevaluateAdminQualification({
        meetsAdminTier: true,
        changedAt,
        now: changedAt + ADMIN_ROTATION_DAYS * DAY_MS,
      }),
    ).toEqual({ mustChangePassword: true, endSessions: true })
  })

  it('口令达到管理档且还在 90 天内时，已有会话继续有效', () => {
    expect(
      reevaluateAdminQualification({
        meetsAdminTier: true,
        changedAt,
        now: changedAt + (ADMIN_ROTATION_DAYS - 1) * DAY_MS,
      }),
    ).toEqual({ mustChangePassword: false, endSessions: false })
  })
})

describe('登录成功时重哈希', () => {
  it('存储的 PHC 参数低于当前 argon2id 时需要重哈希，当前参数则不需要', async () => {
    const hasher = createPasswordHasher()
    const current = await hasher.hash(FIELD_OK)
    const stale = await hashArgon2id(FIELD_OK, { memory: 8192, passes: 1, parallelism: 1 })

    expect(await hasher.verify(FIELD_OK, current)).toEqual({ ok: true, needsRehash: false })
    expect(await hasher.verify(FIELD_OK, stale)).toEqual({ ok: true, needsRehash: true })
    expect(await hasher.verify('not-the-password', stale)).toEqual({ ok: false, needsRehash: false })
  })
})

function hashArgon2id(
  password: string,
  params: { memory: number; passes: number; parallelism: number },
): Promise<string> {
  const salt = randomBytes(16)
  return new Promise((resolve, reject) => {
    argon2(
      'argon2id',
      {
        message: Buffer.from(password, 'utf8'),
        nonce: salt,
        parallelism: params.parallelism,
        tagLength: 32,
        memory: params.memory,
        passes: params.passes,
      },
      (err, derived) => {
        if (err) reject(err)
        else {
          const encode = (buf: Buffer): string => buf.toString('base64').replace(/=+$/u, '')
          resolve(
            `$argon2id$v=19$m=${params.memory},t=${params.passes},p=${params.parallelism}$${encode(salt)}$${encode(derived)}`,
          )
        }
      },
    )
  })
}
