// 种子三员的会话缓存（#182 遗留）。
//
// 缓存文件由 @ne/auth-testkit 的 useSession 写（文件名是 sha256(库 + 登录名 + 端)），
// 帮手读它，也往里补两个字段：
//   - stepUpExpiresAt：页面上打开的免问窗口到期；
//   - refreshHandedOver：这枚刷新 Cookie 是不是已经交给过页面。
//
// 为什么要有第二个标记：服务端每次成功刷新都轮换刷新 Cookie，并把刚用过的那枚
// 记成 previousRefreshHash；再拿它来刷新会被当成重放，结束那条会话并回 401
// （apps/api/src/auth/session.service.ts 的 refresh）。页面接手会话时会自己发一次
// 刷新把会话恢复出来，所以交给页面的那枚刷新 Cookie 用过一次就作废，
// 不能交第二次 —— 要交就得换一条新会话。
//
// 缓存文件由 testkit 拥有形状，这里只按登录名在目录里认出它那一个文件再补字段；
// 补字段写回时保留原有字段，testkit 下次改写这个文件时也会把标记带过去
// （它展开原记录再改），只有重新登录换新会话时标记才自然消失。
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** 会话缓存里的一条记录。 */
export interface StoredSession {
  loginName?: string
  portal?: string
  accessToken?: string
  refreshToken?: string
  stepUpExpiresAt?: number | null
  usedSteps?: number[]
  /** 这枚刷新 Cookie 已经交给页面：服务端多半已轮换，不能再交。 */
  refreshHandedOver?: boolean
}

export interface AdminSessionCache {
  /** 这一名三员当前的会话记录；没有就是 null。 */
  read(loginName: string): Promise<StoredSession | null>
  /** 丢掉这一名三员的会话记录：它可能已被页面登出，或者那枚刷新 Cookie 已交给页面。 */
  forget(loginName: string): Promise<void>
  /** 这枚刷新 Cookie 是不是已经交给过页面。 */
  handedOver(loginName: string): Promise<boolean>
  /** 记下：这枚刷新 Cookie 已经交给页面。 */
  markRefreshHandedOver(loginName: string): Promise<void>
  /** 把页面上打开的免问窗口到期写回会话记录。 */
  rememberStepUpWindow(loginName: string, expiresAt: number): Promise<void>
  /** 目录里所有会话文件。 */
  files(): Promise<readonly string[]>
  /** 读一个会话文件；读不出来就是 null。 */
  parse(file: string): Promise<StoredSession | null>
}

/** 会话缓存读写。目录由调用方给：按 run 落盘，Playwright 每个文件换工作进程也共享。 */
export function adminSessionCache(dir: string): AdminSessionCache {
  const files = async (): Promise<string[]> => {
    try {
      const names = await readdir(dir)
      return names.filter((name) => name.endsWith('.json')).map((name) => join(dir, name))
    } catch {
      return []
    }
  }

  const parse = async (file: string): Promise<StoredSession | null> => {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (parsed === null || typeof parsed !== 'object') return null
      return parsed as StoredSession
    } catch {
      return null
    }
  }

  /** 这一名三员的会话记录落在哪个文件：一个登录名一个文件。 */
  const locate = async (loginName: string): Promise<string | null> => {
    for (const file of await files()) {
      const stored = await parse(file)
      if (stored?.loginName === loginName && stored.portal === 'admin') return file
    }
    return null
  }

  /** 补字段写回：保留记录里的其它字段，testkit 下次读到时也认得。 */
  const patch = async (
    loginName: string,
    fields: Partial<StoredSession>,
    required: boolean,
  ): Promise<void> => {
    const file = await locate(loginName)
    if (!file) {
      // 免问窗口那个字段：会话文件不存在时后续 seedAdminSession 会自己开路，不用补写。
      // 「刷新 Cookie 已交给页面」这个标记不同：记不下就等于保护没了，要报出来。
      if (required) throw new Error(`会话文件不在了，记不下「刷新 Cookie 已交给页面」（${loginName}）`)
      return
    }
    const stored = await parse(file)
    if (!stored) return
    const temporary = `${file}.${process.pid}.tmp`
    await writeFile(temporary, JSON.stringify({ ...stored, ...fields }), { mode: 0o600 })
    await rename(temporary, file)
  }

  const read = async (loginName: string): Promise<StoredSession | null> => {
    const file = await locate(loginName)
    return file ? parse(file) : null
  }

  const forget = async (loginName: string): Promise<void> => {
    const file = await locate(loginName)
    if (file) await rm(file, { force: true })
  }

  return {
    read,
    forget,
    files,
    parse,
    handedOver: async (loginName) => (await read(loginName))?.refreshHandedOver === true,
    markRefreshHandedOver: (loginName) => patch(loginName, { refreshHandedOver: true }, true),
    rememberStepUpWindow: (loginName, expiresAt) =>
      patch(loginName, { stepUpExpiresAt: expiresAt }, false),
  }
}
