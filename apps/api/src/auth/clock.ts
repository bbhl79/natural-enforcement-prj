// 当前时钟。测试经 createApp() 注入；生产用真实时钟。到期判定只和这只时钟比。

export interface Clock {
  now(): number
}

export class SystemClock implements Clock {
  now(): number {
    return Date.now()
  }
}

/** 可拨动的时钟。epochMs 为某一毫秒时刻时改到该时刻；null 恢复真实时钟。 */
export class MutableClock implements Clock {
  private epochMs: number | null = null

  now(): number {
    return this.epochMs ?? Date.now()
  }

  set(input: { epochMs: number | null }): void {
    this.epochMs = input.epochMs
  }
}

export const CLOCK = Symbol('CLOCK')
