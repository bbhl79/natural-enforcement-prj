// 已用动态口令时间步。登录和这次校验共用这一份。
// 原子记下即可；是否仍在允许窗口内拿时间步和当前时钟比，不由这个键的 EXPIRE 决定。
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { Redis } from 'ioredis'
import { redisUrl } from '../queue/evidence-queue.constants.js'

/**
 * 已用时间步的回收期，只作垃圾回收。一枚时间步在当前时间步的前后各 1 步内还能被重放，
 * 也就是记下之后至多 90 秒仍然算数；10 分钟远长于它。
 */
const USED_STEP_TTL_SECONDS = 10 * 60

@Injectable()
export class TotpReplay implements OnModuleDestroy {
  private readonly logger = new Logger(TotpReplay.name)
  private connection?: Redis

  /** 这一步还没被用过时记下并返回 true。已经被记下则返回 false。 */
  async claim(userId: string, step: number): Promise<boolean> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    const claimed = await this.redis().set(
      `${prefix}:auth:totp-used:${userId}:${step}`,
      '1',
      'EX',
      USED_STEP_TTL_SECONDS,
      'NX',
    )
    return claimed === 'OK'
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
      this.logger.error(`动态口令防重放连接错误：${err.message}`)
    })
    this.connection = connection
    return connection
  }
}
