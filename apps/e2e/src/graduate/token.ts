// 确认令牌纯引擎（#111；Spec-e2e §6 / ADR 双轨 §4 / GLOSSARY「确认令牌」）。
//
// 令牌绑定**六元组**：verify-run 编号 + 证据内容哈希 + 源码树哈希 + 应用镜像 digest +
// e2e 执行器镜像 digest + 数据库迁移版本校验和。令牌是**自描述绑定凭证**，不是鉴别
// 操作者身份的密钥（「确认者须为人类」是制度约定，CLI 不鉴别本地操作者）：第二段
// `--confirm` 在生命周期写锁单一临界区内**逐元重验**令牌对现场事实（树哈希/证据哈希/
// 登记册一致/无更新运行），任一不符即拒绝要求重跑——校验与写入之间无间隙。
//
// 编码：`grd1.` + base64url(JSON 六元组)。base64url 无 +/=，可安全作 CLI 参数。
// 措辞口径：记录被测镜像及其构建来源用于**审计与追溯**，不声称可证明测的就是这份代码
// （构建缓存/未锁定依赖/未被哈希覆盖的 Dockerfile 输入都可能使同源码产出不同构建）。
//
// 本模块是**纯函数**：零基础设施、零副作用，可 mkdtemp/字面量单测。
import { ConfirmationTokenSchema, type ConfirmationToken } from '../defect/schema.js'

export const TOKEN_PREFIX = 'grd1.'

/** 构造令牌字符串（六元组 → grd1.base64url） */
export function encodeConfirmationToken(t: ConfirmationToken): string {
  return TOKEN_PREFIX + Buffer.from(JSON.stringify(t), 'utf8').toString('base64url')
}

export type TokenParse = { ok: true; token: ConfirmationToken } | { ok: false; error: string }

/** 解析令牌字符串（前缀/base64url/JSON/六元组 schema 逐层校验；非法 → ok:false） */
export function parseConfirmationToken(s: string): TokenParse {
  if (typeof s !== 'string' || !s.startsWith(TOKEN_PREFIX)) {
    return { ok: false, error: `确认令牌前缀应为 ${TOKEN_PREFIX}（形态：grd1.<base64url 六元组>）` }
  }
  const b64 = s.slice(TOKEN_PREFIX.length)
  if (b64 === '') return { ok: false, error: '确认令牌为空（缺六元组载荷）' }
  let json: string
  try {
    json = Buffer.from(b64, 'base64url').toString('utf8')
  } catch {
    return { ok: false, error: '确认令牌 base64url 解码失败' }
  }
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch {
    return { ok: false, error: '确认令牌 JSON 解析失败（载荷被截断或篡改？）' }
  }
  const p = ConfirmationTokenSchema.safeParse(raw)
  if (!p.success) {
    const first = p.error.issues[0]
    return { ok: false, error: `确认令牌六元组形态不符：${first?.path.join('.') ?? ''} ${first?.message ?? ''}`.trim() }
  }
  return { ok: true, token: p.data }
}

/** 运行登记册条目中与令牌重验相关的字段（#111 扩展；其余字段忽略） */
export interface TokenRegistryEntry {
  status?: string
  evidenceHash?: string
  runtime?: {
    appImageDigest?: string
    executorImageDigest?: string
    migrationChecksum?: string
    sourceTreeHash?: string
  }
}

/** 第二段重验所需的现场事实（宿主在写锁临界区内采集，引擎据此逐元比对） */
export interface TokenLiveFacts {
  sourceTreeHash: string // 当前源码树哈希（snapshot_capture，写锁内采集）
  evidenceHash: string // 当前证据内容哈希（verify-results.json sha256）
  registry: TokenRegistryEntry | null // 令牌 verify-run 的登记册条目（缺失 → null）
  newerVerifyRuns: string[] // 本缺陷比令牌更新的 verify-run 编号（非空 → 旧令牌失效）
}

export type TokenVerify = { ok: true } | { ok: false; element: string; reason: string }

/**
 * 重验令牌（六元组逐元 + 登记册一致 + 无更新运行）。任一不符 → ok:false + 定位元素 +
 * 要求重跑的原因。纯函数：不采集事实（宿主负责），只比对。顺序：先树哈希/证据（最常
 * 因代码变更失效），再无更新运行，再登记册一致性。
 */
export function verifyConfirmationToken(token: ConfirmationToken, live: TokenLiveFacts): TokenVerify {
  const refuse = (element: string, reason: string): TokenVerify => ({ ok: false, element, reason })
  if (live.sourceTreeHash !== token.sourceTreeHash) {
    return refuse('sourceTreeHash', '源码树哈希不符（代码已变更）——旧令牌失效，重跑 graduate 第一段')
  }
  if (live.evidenceHash !== token.evidenceHash) {
    return refuse('evidenceHash', '证据内容哈希不符（证据已变更或缺失）——重跑 graduate 第一段')
  }
  if (live.newerVerifyRuns.length > 0) {
    return refuse('verifyRunId', `存在更新的 verify-run（${live.newerVerifyRuns.join(', ')}）——旧令牌失效，重跑 graduate 第一段`)
  }
  const reg = live.registry
  if (reg === null) {
    return refuse('registry', '运行登记册无此 verify-run 记录（登记册缺失或不一致）——重跑 graduate 第一段')
  }
  if (reg.status !== 'ok') {
    return refuse('registry', `verify-run 登记册状态=${reg.status ?? '缺'}（非 ok）——重跑 graduate 第一段`)
  }
  const rt = reg.runtime ?? {}
  if (rt.appImageDigest !== token.appImageDigest) {
    return refuse('appImageDigest', '应用镜像 digest 与登记册实查不符——重跑 graduate 第一段')
  }
  if (rt.executorImageDigest !== token.executorImageDigest) {
    return refuse('executorImageDigest', 'e2e 执行器镜像 digest 与登记册实查不符——重跑 graduate 第一段')
  }
  if (rt.migrationChecksum !== token.migrationVersion) {
    return refuse('migrationVersion', '数据库迁移版本校验和与登记册实查不符——重跑 graduate 第一段')
  }
  if (rt.sourceTreeHash !== token.sourceTreeHash) {
    return refuse('registry.sourceTreeHash', '登记册树哈希与令牌不符（登记册不一致）——重跑 graduate 第一段')
  }
  if (reg.evidenceHash !== token.evidenceHash) {
    return refuse('registry.evidenceHash', '登记册证据哈希与令牌不符（登记册不一致）——重跑 graduate 第一段')
  }
  return { ok: true }
}
