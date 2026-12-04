// 登录失败计数（规格 §9）。键带 AUTH_REDIS_PREFIX。这里只计数，不锁定，也不对 IP 退避。
// 不给键设 EXPIRE：锁定的 15 分钟拿记下的解锁时刻和时钟比，那是后续票的事。
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { Redis } from 'ioredis'
import { redisUrl } from '../queue/evidence-queue.constants.js'

@Injectable()
export class FailureCounter implements OnModuleDestroy {
  private readonly logger = new Logger(FailureCounter.name)
  private connection?: Redis

  async increment(loginName: string): Promise<void> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    await this.redis().incr(`${prefix}:auth:login-failures:${loginName}`)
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
