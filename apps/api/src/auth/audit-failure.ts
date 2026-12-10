// 审计失败桩。生产不注入；测试传入 times，接下来这么多次写入失败，用尽后恢复。

export interface AuditFailure {
  /** 这次写入是否应当失败。调用即消耗一次剩余次数。 */
  failNext(): boolean
}

export class NoAuditFailure implements AuditFailure {
  failNext(): boolean {
    return false
  }
}

export class CountingAuditFailure implements AuditFailure {
  private remaining = 0

  constructor(times = 0) {
    this.remaining = times
  }

  failNext(): boolean {
    if (this.remaining <= 0) return false
    this.remaining -= 1
    return true
  }

  arm(times: number): void {
    this.remaining = times
  }
}

/** `{ times }`：接下来这么多次审计写入失败，用尽后恢复。 */
export function auditFailureFromTimes(times: number): AuditFailure {
  return new CountingAuditFailure(times)
}

export const AUDIT_FAILURE = Symbol('AUDIT_FAILURE')
