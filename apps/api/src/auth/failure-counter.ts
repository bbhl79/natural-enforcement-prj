// 登录失败计数。键带 AUTH_REDIS_PREFIX。连续 5 次由调用方记下解锁时刻，不给这个键设 EXPIRE。
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { Redis } from 'ioredis'
import { redisUrl } from '../queue/evidence-queue.constants.js'

const ADDRESS_WINDOW_MS = 15 * 60 * 1000
const ADDRESS_BACKOFF_MS = 15 * 60 * 1000
const ADDRESS_LIMIT = 60

function parseEvents(raw: string | null): number[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is number => typeof item === 'number')
  } catch {
    return []
  }
}

@Injectable()
export class FailureCounter implements OnModuleDestroy {
  private readonly logger = new Logger(FailureCounter.name)
  private connection?: Redis

  async increment(loginName: string): Promise<number> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    return this.redis().incr(`${prefix}:auth:login-failures:${loginName}`)
  }

  async clear(loginName: string): Promise<void> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    await this.redis().del(`${prefix}:auth:login-failures:${loginName}`)
  }

  /**
   * 记一次这个地址上的鉴别失败。满 60 次时记下退避到何时，并告诉调用方这次不要再计用户。
   * 不设 EXPIRE：15 分钟拿记下的时刻和时钟比。
   */
  async backingOff(address: string, nowMs: number): Promise<boolean> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    const until = await this.redis().get(`${prefix}:auth:address-backoff:${address}`)
    return until !== null && Number(until) > nowMs
  }

  async noteAddress(address: string, nowMs: number): Promise<'count-user' | 'backoff'> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    const redis = this.redis()
    const untilKey = `${prefix}:auth:address-backoff:${address}`
    if (await this.backingOff(address, nowMs)) return 'backoff'
    const windowKey = `${prefix}:auth:address-failures:${address}`
    const raw = await redis.get(windowKey)
    const events = parseEvents(raw).filter((at) => nowMs - at < ADDRESS_WINDOW_MS)
    if (events.length + 1 >= ADDRESS_LIMIT) {
      await redis.set(untilKey, String(nowMs + ADDRESS_BACKOFF_MS))
      await redis.del(windowKey)
      return 'backoff'
    }
    events.push(nowMs)
    await redis.set(windowKey, JSON.stringify(events))
    return 'count-user'
  }

  async onModuleDestroy(): Promise<void> {
    await this.connection?.quit()
  }

  private redis(): Redis {
    if (this.connection) return this.connection
    const connection = new Redis(redisUrl(), {
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      lazyConnect: true,
    })
    connection.on('error', (err: Error) => {
      this.logger.error(`登录失败计数连接错误：${err.message}`)
    })
    this.connection = connection
    return connection
  }
}
