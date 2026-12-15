// 演示身份会话（#199 / 规格 §3）：
// - 当前演示 userId 只存在 sessionStorage `ne:workbench-demo-actor`，只写 UUID 字符串；
// - 缺省/非法值一律回退默认主管；新标签页（新 sessionStorage）默认主管；
// - 不读写真实 CurrentUser / 认证权限点 / localStorage 令牌。
import type { DemoActor } from '@ne/contracts'
import {
  DEMO_ACTOR_KEY,
  DemoStorageError,
  readRawValue,
  removeRawValue,
  resolveSessionStorage,
  writeRawValue,
} from './storage.js'
import { WORKBENCH_SEED_ACTORS, WORKBENCH_SEED_ACTOR_LIST } from './seeds.js'

export function findDemoActor(actorId: string | null | undefined): DemoActor | undefined {
  if (!actorId) return undefined
  return WORKBENCH_SEED_ACTOR_LIST.find((actor) => actor.id === actorId)
}

/** 解析当前演示身份：缺省、非法值或 sessionStorage 不可用都回退默认主管。 */
export function resolveDemoActor(storage?: Storage): DemoActor {
  try {
    const session = storage ?? resolveSessionStorage()
    const raw = readRawValue(DEMO_ACTOR_KEY, session)
    return findDemoActor(raw) ?? WORKBENCH_SEED_ACTORS.supervisor
  } catch {
    return WORKBENCH_SEED_ACTORS.supervisor
  }
}

/** 读取有效演示 userId；缺省或非法返回 null（调用方按默认主管处理）。 */
export function readDemoActorId(storage?: Storage): string | null {
  try {
    const session = storage ?? resolveSessionStorage()
    const raw = readRawValue(DEMO_ACTOR_KEY, session)
    return findDemoActor(raw)?.id ?? null
  } catch {
    return null
  }
}

/** 写入演示 userId（只接受种子演示用户的 UUID 字符串；未知值抛错且不写）。 */
export function writeDemoActorId(actorId: string, storage?: Storage): void {
  const actor = findDemoActor(actorId)
  if (!actor) throw new Error(`未知的演示用户：${actorId}`)
  const session = storage ?? resolveSessionStorage()
  try {
    writeRawValue(DEMO_ACTOR_KEY, actor.id, session)
  } catch (error) {
    if (error instanceof DemoStorageError) throw error
    throw new DemoStorageError('unavailable', '浏览器会话存储不可用', { cause: error })
  }
}

export function clearDemoActor(storage?: Storage): void {
  try {
    const session = storage ?? resolveSessionStorage()
    removeRawValue(DEMO_ACTOR_KEY, session)
  } catch {
    // 清理是 best-effort；会话存储不可用时无需抛错。
  }
}

