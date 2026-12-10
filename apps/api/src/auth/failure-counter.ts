// 登录失败计数与地址退避。键带 AUTH_REDIS_PREFIX。
// 计数、窗口和退避都在 Redis 里用一段 Lua 原子完成：并发失败不会丢事件，60 次上限也绕不过去。
// 键上的 EXPIRE 只作垃圾回收：锁定与退避的到期判定仍只比记下的时间戳（规格 §9、§21）。
import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common'
import { Redis } from 'ioredis'
import { redisUrl } from '../queue/evidence-queue.constants.js'

const ADDRESS_WINDOW_MS = 15 * 60 * 1000
const ADDRESS_BACKOFF_MS = 15 * 60 * 1000
const ADDRESS_LIMIT = 60

/** 登录失败计数的回收期。锁定时刻记在库里，这个键只管数数；24 小时远长于 15 分钟的锁定窗口。 */
const LOGIN_FAILURE_TTL_SECONDS = 24 * 60 * 60
/** 地址窗口与退避时刻的回收期。1 小时远长于 15 分钟的滚动窗口和 15 分钟的退避。 */
const ADDRESS_TTL_SECONDS = 60 * 60

/** 自增并刷新回收期。返回自增后的值。 */
const INCREMENT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
redis.call('EXPIRE', KEYS[1], tonumber(ARGV[1]))
return count
`

/**
 * 记一次地址上的鉴别失败。KEYS[1] 是窗口，KEYS[2] 是退避到何时。
 * ARGV：当前时刻、窗口长度、上限、退避到何时（调用方算好的字符串）、窗口回收期、退避回收期。
 * 仍在窗口里的事件才留下；这一次数满上限就记下退避时刻并清空窗口。
 */
const NOTE_ADDRESS_SCRIPT = `
local now = tonumber(ARGV[1])
local backoffUntil = redis.call('GET', KEYS[2])
if backoffUntil and tonumber(backoffUntil) > now then return 'backoff' end
local kept = {}
local raw = redis.call('GET', KEYS[1])
if raw then
  local ok, events = pcall(cjson.decode, raw)
  if ok and type(events) == 'table' then
    for _, at in ipairs(events) do
      if type(at) == 'number' and now - at < tonumber(ARGV[2]) then
        kept[#kept + 1] = at
      end
    end
  end
end
if #kept + 1 >= tonumber(ARGV[3]) then
  redis.call('SET', KEYS[2], ARGV[4], 'EX', tonumber(ARGV[6]))
  redis.call('DEL', KEYS[1])
  return 'backoff'
end
kept[#kept + 1] = now
redis.call('SET', KEYS[1], cjson.encode(kept), 'EX', tonumber(ARGV[5]))
return 'count-user'
`

@Injectable()
export class FailureCounter implements OnModuleDestroy {
  private readonly logger = new Logger(FailureCounter.name)
  private connection?: Redis

  async increment(loginName: string): Promise<number> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    const count = await this.redis().eval(
      INCREMENT_SCRIPT,
      1,
      `${prefix}:auth:login-failures:${loginName}`,
      String(LOGIN_FAILURE_TTL_SECONDS),
    )
    return Number(count)
  }

  async clear(loginName: string): Promise<void> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    await this.redis().del(`${prefix}:auth:login-failures:${loginName}`)
  }

  /** 这个地址是否仍在退避。到期与否拿记下的时刻和时钟比，不看键的剩余时间。 */
  async backingOff(address: string, nowMs: number): Promise<boolean> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    const until = await this.redis().get(`${prefix}:auth:address-backoff:${address}`)
    return until !== null && Number(until) > nowMs
  }

  /**
   * 记一次这个地址上的鉴别失败。满 60 次时记下退避到何时，并告诉调用方这次不要再计用户。
   * 整个读-改-写在一条脚本里完成，同一地址的并发失败逐个计数。
   */
  async noteAddress(address: string, nowMs: number): Promise<'count-user' | 'backoff'> {
    const prefix = process.env.AUTH_REDIS_PREFIX
    if (!prefix) throw new Error('缺少 AUTH_REDIS_PREFIX')
    const outcome = await this.redis().eval(
      NOTE_ADDRESS_SCRIPT,
      2,
      `${prefix}:auth:address-failures:${address}`,
      `${prefix}:auth:address-backoff:${address}`,
      String(nowMs),
      String(ADDRESS_WINDOW_MS),
      String(ADDRESS_LIMIT),
      String(nowMs + ADDRESS_BACKOFF_MS),
      String(ADDRESS_TTL_SECONDS),
      String(ADDRESS_TTL_SECONDS),
    )
    return outcome === 'backoff' ? 'backoff' : 'count-user'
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
