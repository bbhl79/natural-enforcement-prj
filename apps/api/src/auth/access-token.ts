// 访问令牌只签 HS256，只带规格 §5 列出的声明。校验端算法白名单只有 HS256。
import { SignJWT, jwtVerify } from 'jose'
import type { Portal } from '@ne/contracts'

export const ACCESS_AUDIENCE = 'ne-access'
export const ACCESS_TTL_MS = 5 * 60 * 1000
/** 管理会话的访问令牌可以活过 5 分钟的免问窗口，但仍不超过该端的空闲时长。 */
export const ADMIN_ACCESS_TTL_MS = 15 * 60 * 1000

export interface AccessClaims {
  sub: string
  sid: string
  ver: number
  run: string
  portal: Portal
  /** 当前时钟加访问令牌寿命、最后活动加空闲、绝对寿命，三者中最早的那个，毫秒。 */
  expMs: number
}

export interface AccessTokenIssuer {
  issue(claims: AccessClaims, nowMs: number): Promise<string>
}

export function accessIssuer(secret: Uint8Array, issuer: string, run: string): AccessTokenIssuer {
  return {
    async issue(claims, nowMs): Promise<string> {
      if (claims.run !== run) throw new Error('访问令牌 run 必须是当前进程')
      const ttl = claims.portal === 'admin' ? ADMIN_ACCESS_TTL_MS : ACCESS_TTL_MS
      const capped = Math.min(nowMs + ttl, claims.expMs)
      return new SignJWT({
        sid: claims.sid,
        ver: claims.ver,
        run: claims.run,
      })
        .setProtectedHeader({ alg: 'HS256' })
        .setSubject(claims.sub)
        .setIssuedAt(Math.floor(nowMs / 1000))
        .setExpirationTime(Math.floor(capped / 1000))
        .setIssuer(issuer)
        .setAudience(ACCESS_AUDIENCE)
        .sign(secret)
    },
  }
}

export function jwtSecret(): Uint8Array {
  const raw = process.env.JWT_SECRET
  if (!raw || raw.length < 32) throw new Error('JWT_SECRET 至少 32 字节')
  return new TextEncoder().encode(raw)
}

export function jwtIssuerName(): string {
  const configured = process.env.JWT_ISSUER
  return configured && configured.length > 0 ? configured : 'ne-api'
}

export function authRunId(): string {
  const run = process.env.AUTH_RUN_ID
  if (!run || run.length === 0) throw new Error('缺少 AUTH_RUN_ID')
  return run
}

/** 校验端只接受 HS256，且 run 必须是当前进程。portal 不在令牌里。 */
export async function verifyAccessToken(
  token: string,
  secret: Uint8Array,
  issuer: string,
  run: string,
  nowMs: number = Date.now(),
): Promise<{ sub: string; sid: string; ver: number; run: string }> {
  const { payload, protectedHeader } = await jwtVerify(token, secret, {
    algorithms: ['HS256'],
    issuer,
    audience: ACCESS_AUDIENCE,
    currentDate: new Date(nowMs),
  })
  if (protectedHeader.alg !== 'HS256') throw new Error('算法不在白名单')
  if (payload.run !== run) throw new Error('run 对不上当前进程')
  if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string' || typeof payload.ver !== 'number') {
    throw new Error('访问令牌声明不完整')
  }
  return { sub: payload.sub, sid: payload.sid, ver: payload.ver, run }
}
