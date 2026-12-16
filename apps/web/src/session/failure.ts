// 失败提示（#152 界面反馈）：接口的拒绝一律翻译成操作者看得懂的一句话，
// 屏幕不再各写一套，也不再静默返回。
import { z } from 'zod'
import { RoleGrantBlockerSchema, type RoleGrantBlocker } from '@ne/contracts'
import { SESSION_EXPIRED_NOTICE } from './login-notice.js'

export const STEP_UP_REQUIRED_TEXT = '此操作需要先打开免问窗口，请在上方会话条完成二次验证。'
export const TOO_MANY_REQUESTS_TEXT = '操作过于频繁，请稍后再试。'
export const UNAVAILABLE_TEXT = '服务暂时不可用，请稍后重试。'
export const NETWORK_TEXT = '网络异常，请稍后重试。'
export const INVALID_TEXT = '提交的内容不符合要求，请检查后重试。'

/** 规格 §6：两张步骤凭证都是 5 分钟。 */
export const STEP_TTL_MS = 5 * 60 * 1000
/** 规格 §6：改密凭证最多失败 5 次；双因素失败计入同一用户 5 次的登录锁定。 */
export const STEP_ATTEMPTS = 5

export const STEP_EXPIRED_NOTICE = '登录步骤已过期，请重新登录。'
export const STEP_EXHAUSTED_NOTICE = '登录失败次数过多，请重新登录。'

const DEFAULT_BY_STATUS: Record<number, string> = {
  400: INVALID_TEXT,
  403: '当前账号没有执行这个操作的权限。',
  404: '操作对象不存在或已被他人改动，请刷新后重试。',
  409: '操作与现有数据冲突，请检查后重试。',
  422: '提交的内容未通过校验，请检查后重试。',
}

export interface Failure {
  status: number
  code: string | null
  message: string | null
  /** 请求体契约校验失败（载荷带 issues），不是业务拒绝。 */
  issues: boolean
  /** 停用角色被挡住时接口列出的挡路授予。 */
  grants: readonly RoleGrantBlocker[]
  /** 409 VERSION_CONFLICT 附带的最新版本信息（#215）。 */
  latestVersionId?: string | null
  latestVersionNumber?: number
  /** 409 STATE_CONFLICT 附带的当前 revision。 */
  revision?: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

function failureOf(status: number, body: unknown): Failure {
  const record = isRecord(body) ? body : {}
  const rawLatestId = record.latestVersionId
  const latestVersionId =
    rawLatestId === null || typeof rawLatestId === 'string' ? rawLatestId : undefined
  const rawLatestNumber = record.latestVersionNumber
  const latestVersionNumber =
    typeof rawLatestNumber === 'number' &&
    Number.isInteger(rawLatestNumber) &&
    rawLatestNumber >= 0
      ? rawLatestNumber
      : undefined
  const rawRevision = record.revision
  const revision =
    typeof rawRevision === 'number' && Number.isInteger(rawRevision) && rawRevision > 0
      ? rawRevision
      : undefined
  return {
    status,
    code: text(record.code),
    message: text(record.message),
    issues: Array.isArray(record.issues),
    // 挡路项按契约逐条校验：缺标识的条目不能拿去发解除请求，宁可不列。
    grants: z.array(RoleGrantBlockerSchema).safeParse(record.grants).data ?? [],
    ...(latestVersionId !== undefined ? { latestVersionId } : {}),
    ...(latestVersionNumber !== undefined ? { latestVersionNumber } : {}),
    ...(revision !== undefined ? { revision } : {}),
  }
}

export async function readFailure(response: Response): Promise<Failure> {
  return failureOf(response.status, await response.json().catch(() => null))
}

/**
 * RTK Query 的 unwrap() 拒绝：{ status, data }。数字状态码按接口拒绝处理；
 * 传输层的字符串状态里只有 FETCH_ERROR 是网络问题，其余是响应读不懂，按服务不可用处理。
 */
export function failureOfError(error: unknown): Failure {
  if (!isRecord(error)) return failureOf(0, null)
  const status = error.status
  if (typeof status === 'number') return failureOf(status, error.data)
  return failureOf(status === 'FETCH_ERROR' || status === undefined ? 0 : 500, error.data)
}

export function isStepUpRequired(failure: Failure): boolean {
  return failure.status === 403 && failure.code === 'STEP_UP_REQUIRED'
}

export function failureText(failure: Failure): string {
  if (isStepUpRequired(failure)) return STEP_UP_REQUIRED_TEXT
  if (failure.status === 401) return SESSION_EXPIRED_NOTICE
  if (failure.status === 429) return TOO_MANY_REQUESTS_TEXT
  if (failure.status === 0) return NETWORK_TEXT
  if (failure.status >= 500) return UNAVAILABLE_TEXT
  if (failure.status === 400 && failure.issues) return INVALID_TEXT
  // 400/403/404/409/422 的 message 本身就是接口写给操作者的中文（撞名、口令档位、对象不存在）。
  return failure.message ?? DEFAULT_BY_STATUS[failure.status] ?? UNAVAILABLE_TEXT
}

const SESSION_KEPT_TEXT = '当前会话仍然有效。'

/**
 * 登出、退出全部被拒时的一句话（#152）：请求没成功，本地会话就留着，提示要说清这一点。
 * 令牌失效由 authedFetch 刷新或送回登录页，不走这里。
 */
export function leaveFailureText(failure: Failure): string {
  if (failure.status === 0) return `${NETWORK_TEXT}${SESSION_KEPT_TEXT}`
  return `退出失败，${SESSION_KEPT_TEXT}请稍后重试。${failure.message ? `（${failure.message}）` : ''}`
}

export type StepFailure = 'expired' | 'exhausted' | 'rejected' | 'throttled' | 'invalid' | 'unavailable'

/**
 * 步骤接口的 401 不区分「这次提交的口令、动态口令不对」和「步骤凭证已经失效」：
 * 接口对外都是同一句 401。客户端按规格 §6 的两条硬规则判定——签发满 5 分钟即过期，
 * 失败满 5 次即用尽——其余 401 判为这一次提交被拒，凭证继续有效。
 * failures 是含本次在内的失败次数；issuedAt 是客户端收到这张凭证的时刻，缺省时只按次数判。
 */
export function classifyStepFailure(
  status: number,
  issuedAt: number | undefined,
  failures: number,
  now: number = Date.now(),
): StepFailure {
  if (status === 429) return 'throttled'
  if (status === 400) return 'invalid'
  if (status !== 401) return 'unavailable'
  if (issuedAt !== undefined && now - issuedAt >= STEP_TTL_MS) return 'expired'
  if (failures >= STEP_ATTEMPTS) return 'exhausted'
  return 'rejected'
}

/** 步骤屏上的一句话。expired 与 exhausted 这两种要回登录页显示。 */
export function stepFailureText(kind: StepFailure, rejected: string): string {
  switch (kind) {
    case 'rejected':
      return rejected
    case 'throttled':
      return TOO_MANY_REQUESTS_TEXT
    case 'invalid':
      return INVALID_TEXT
    case 'expired':
      return STEP_EXPIRED_NOTICE
    case 'exhausted':
      return STEP_EXHAUSTED_NOTICE
    default:
      return UNAVAILABLE_TEXT
  }
}
