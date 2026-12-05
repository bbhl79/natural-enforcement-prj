// 毕业转写模板（#110；Spec-e2e §6 / ADR 双轨 §4）。缺陷报告 → 复现轨道用例。
//
// 两条机械路径（MECHANICAL_ENGINES = fast-check / schemathesis）：
//   - 属性 seed → 反例重放：counterexample.request（收缩后最小反例）→ API 黑盒用例；
//     seed/path 作溯源进文件头（反例是 seed 的确定性重放，不重跑属性引擎）。
//   - 契约 curl → API 用例：reproducibility.curl（schemathesis 重现器）解析为请求。
// 断言由**门禁基线签名**机械派生：gate.baselineSignature 的 http.status.expected
// 标记 → expect(status).toBe(N)（规则要求的取值，#109 实测回填）；无该标记时回落
// 契约安全断言 <500（契约内输入不得引发服务器错误）。断言消息 = property（措辞不进签名）。
//
// 不可机械转写（agent 会话 / monkey / 只有纯函数 input 的机械记录）→ _drafts 草稿区
// 骨架（CI 不收集；文件头链 reported 缺陷；占位断言自毁式，补完前不可转正）。
//
// 两形态：final（带 test.fail() 预期失败行）与 verify（去掉该行，毕业真跑用）。
// **执行回执**：用例把真实请求事实（method/path/观测 status）经 testInfo.attach 写入
// results JSON——毕业真跑据此核对断言**真实行使了被测路径**（兜底 #109 ADR 盲区：
// 签名比对 alone 不能证明断言真跑过路径；空转 + 标记会伪过）。
//
// 本模块是**纯函数**：零基础设施、零副作用，落盘经 op 协议由 devenv 原子应用。
import { CounterexampleSchema, MECHANICAL_ENGINES, type CounterexampleRequest, type DefectRecord } from '../defect/schema.js'
import { normalizeSpecPath } from '../signature/rebase.js'

export const FAIL_LINE_PREFIX = 'test.fail()'
/** 占位断言（自毁式）：草稿补完前若被误收集必然失败；graduate 转正校验其已替换 */
export const PLACEHOLDER_ASSERT = `expect(true, '占位断言：补完前不可转正').toBe(false)`
/** 草稿内注释态的 expected-fail 锚行，转正时启用（final）或删除（verify） */
export const DRAFT_FAIL_MARKER = '// test.fail()'
/** 草稿 track 行前缀（repro-draft 形态；转正时改写为 repro 形态——与机械直通同轨） */
export const DRAFT_TRACK_PREFIX = '// track: repro-draft — '
/** 草稿 track 行尾（模板固定措辞；缺失/被改 → 拒绝转正，与锚行同纪律） */
export const DRAFT_TRACK_SUFFIX = '；补完断言后重跑 graduate 转正）'
/** 转正后 track 行尾（草稿转正——缺陷仍未修复，业务决策锚在 tracker 回链） */
export const PROMOTED_TRACK_SUFFIX = '；草稿转正）'
/** 执行回执附件名（毕业真跑核对断言真实执行的证据通道） */
export const EXECUTION_RECEIPT_NAME = 'execution-receipt'

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

export type Transcription =
  | { kind: 'mechanical'; request: CounterexampleRequest; property: string; source: 'counterexample' | 'curl' }
  | { kind: 'draft'; reason: string }

/** 契约 curl 重现器的最小解析（标准 schemathesis 形态；不可解析 → null，不编造） */
export function parseCurl(curl: string): CounterexampleRequest | null {
  const tokens: string[] = []
  const re = /'([^']*)'|"([^"]*)"|(\S+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(curl)) !== null) tokens.push(m[1] ?? m[2] ?? m[3] ?? '')
  let method = ''
  let url = ''
  let data: string | undefined
  let forceGet = false
  const headers: Record<string, string> = {}
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t === 'curl') continue
    if (t === '-X' || t === '--request') { method = (tokens[++i] ?? '').toUpperCase(); continue }
    if (t === '-H' || t === '--header') {
      const h = tokens[++i] ?? ''
      const idx = h.indexOf(':')
      if (idx > 0) headers[h.slice(0, idx).trim().toLowerCase()] = h.slice(idx + 1).trim()
      continue
    }
    if (t === '-d' || t === '--data' || t === '--data-raw' || t === '--data-binary' || t === '--data-urlencode') {
      data = tokens[++i] ?? ''
      continue
    }
    if (t === '-G' || t === '--get') { forceGet = true; continue }
    if (t !== undefined && /^https?:\/\//.test(t)) { url = t; continue }
  }
  if (url === '') return null
  let path: string
  try {
    path = new URL(url).pathname
  } catch {
    return null
  }
  if (path === '') return null
  if (method === '') method = forceGet ? 'GET' : data !== undefined ? 'POST' : 'GET'
  if (!(METHODS as readonly string[]).includes(method)) return null
  let body: unknown
  if (data !== undefined) {
    try {
      body = JSON.parse(data)
    } catch {
      body = data
    }
  }
  const req: CounterexampleRequest = { method: method as CounterexampleRequest['method'], path }
  if (Object.keys(headers).length > 0) req.headers = headers
  if (body !== undefined) req.body = body
  return req
}

/** 机械转写输入判定：反例 request 优先，其次契约 curl；皆无 → 草稿区 */
export function resolveTranscription(d: DefectRecord): Transcription {
  if (!MECHANICAL_ENGINES.has(d.engine)) {
    return { kind: 'draft', reason: `engine=${d.engine} 非机械转写引擎（agent 会话/monkey 等走草稿区）` }
  }
  const ce = CounterexampleSchema.safeParse(d.reproducibility.counterexample)
  const property = ce.success && ce.data.property !== undefined ? ce.data.property : '契约内输入不应引发服务器错误'
  if (ce.success && ce.data.request !== undefined) {
    return { kind: 'mechanical', request: ce.data.request, property, source: 'counterexample' }
  }
  const curl = d.reproducibility.curl
  if (curl !== undefined) {
    const req = parseCurl(curl)
    if (req !== null) return { kind: 'mechanical', request: req, property, source: 'curl' }
  }
  return {
    kind: 'draft',
    reason: `engine=${d.engine} 无可机械转写的契约请求（counterexample.request 缺失且 curl 不可解析；纯函数 input 反例需补完黑盒/白盒断言）`,
  }
}

/** 断言期望状态码：门禁基线签名（或首轮签名）的 http.status.expected 标记 → 整数 */
export function deriveExpectedStatus(d: DefectRecord): number | null {
  const gate = d.reproducibility.gate
  const sig = gate.baselineSignature ?? gate.rounds?.[0]?.signature ?? null
  const marker = sig?.semanticMarkers.find((m) => m.key === 'http.status.expected')
  if (marker === undefined) return null
  const n = Number.parseInt(marker.value, 10)
  return Number.isInteger(n) ? n : null
}

function failLine(id: string): string {
  return `  ${FAIL_LINE_PREFIX} // expected-fail：${id} 未修复；修复确认走 devenv e2e confirm-fix（摘除此行）`
}

/** 阶段 2 之后的机械转写：访问令牌必带；建证据补请求头作用域，建点位由调用方展开作用域。 */
function authenticatedHeaders(req: CounterexampleRequest): Record<string, string> {
  const headers: Record<string, string> = { ...req.headers, authorization: 'Bearer ${field.accessToken}' }
  if (req.method === 'POST' && req.path === '/evidence') {
    headers['x-scope-kind'] = '${field.scope.scopeKind}'
    headers['x-scope-id'] = '${field.scope.scopeId}'
    headers['x-org-id'] = '${field.scope.orgId}'
  }
  return headers
}

/** 转写里的令牌与作用域是模板占位，不能被 JSON.stringify 成字面量。 */
function templateValue(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('"Bearer ${field.accessToken}"', '`Bearer ${field.accessToken}`')
    .replaceAll('"${field.scope.scopeKind}"', 'field.scope.scopeKind')
    .replaceAll('"${field.scope.scopeId}"', 'field.scope.scopeId')
    .replaceAll('"${field.scope.orgId}"', 'field.scope.orgId')
}

function reqCall(req: CounterexampleRequest): string {
  const method = req.method.toLowerCase()
  const parts: string[] = [JSON.stringify(req.path)]
  const opts: string[] = [`headers: ${templateValue(authenticatedHeaders(req))}`]
  if (req.body !== undefined) {
    const data = JSON.stringify(req.body)
    const scoped = req.method === 'POST' && req.path === '/enforcement-points' && data.startsWith('{')
    opts.push(scoped ? `data: { ...field.scope, ${data.slice(1)}` : `data: ${data}`)
  } else if (req.bodyBase64 !== undefined) {
    opts.push(`data: Buffer.from(${JSON.stringify(req.bodyBase64)}, 'base64')`)
  }
  parts.push(`{ ${opts.join(', ')} }`)
  return `await request.${method}(${parts.join(', ')})`
}

/** 执行回执：真实请求事实（请求已发出 + 观测响应状态），毕业真跑核对断言真实执行 */
function receiptLine(req: CounterexampleRequest): string {
  const receipt = `{ schemaVersion: 1, requestSent: true, method: ${JSON.stringify(req.method)}, path: ${JSON.stringify(req.path)}, status: resp.status() }`
  return `  await testInfo.attach(${JSON.stringify(EXECUTION_RECEIPT_NAME)}, { body: JSON.stringify(${receipt}), contentType: 'application/json' })`
}

/** 机械转写：反例请求 → API 复现用例（final 带 expected-fail 行 / verify 去掉该行） */
export function transcribeMechanical(d: DefectRecord, withFailLine: boolean): string {
  const t = resolveTranscription(d)
  if (t.kind !== 'mechanical') {
    throw new Error(`engine=${d.engine} 机械转写需要 counterexample.request 或可解析 curl：${t.reason}`)
  }
  const { request, property, source } = t
  const expectedStatus = deriveExpectedStatus(d)
  const assertion =
    expectedStatus !== null
      ? `expect(resp.status(), ${JSON.stringify(property)}).toBe(${expectedStatus})`
      : `expect(resp.status(), ${JSON.stringify(property)}).toBeLessThan(500)`
  const sourceNote = source === 'curl' ? '契约 curl 重现器' : '反例'
  const lines = [
    `// defect: ${d.id}`,
    `// track: repro — devenv e2e graduate 自 ${d.engine} ${sourceNote}机械转写（模板 v1）`,
    `// replay: ${d.reproducibility.replayCommand}`,
  ]
  if (d.reproducibility.seed !== undefined) {
    lines.push(`// seed: ${d.reproducibility.seed}${d.reproducibility.path !== undefined ? ` path: ${d.reproducibility.path}` : ''}`)
  }
  lines.push(
    `import { expect, test } from '@playwright/test'`,
    `import { signInFieldScope } from '../field-session.js'`,
    ``,
    `test(${JSON.stringify(`${d.id} ${d.title}`)}, async ({ request }, testInfo) => {`,
  )
  if (withFailLine) lines.push(failLine(d.id))
  lines.push(
    `  const field = await signInFieldScope(request)`,
    `  const resp = ${reqCall(request)}`,
    receiptLine(request),
    `  ${assertion}`,
    `})`,
    ``,
  )
  return lines.join('\n')
}

/** 非机械转写：草稿骨架入 tests/repro/_drafts/（CI 不收集；文件头链 reported 缺陷） */
export function transcribeDraft(d: DefectRecord): string {
  return [
    `// defect: ${d.id}`,
    `${DRAFT_TRACK_PREFIX}devenv e2e graduate 生成（${d.engine} 无机械转写${DRAFT_TRACK_SUFFIX}`,
    `// replay: ${d.reproducibility.replayCommand}`,
    `import { expect, test } from '@playwright/test'`,
    ``,
    `test(${JSON.stringify(`${d.id} ${d.title}`)}, async ({ request, page }, testInfo) => {`,
    `  ${DRAFT_FAIL_MARKER} // expected-fail：${d.id} 未修复；graduate 转正时启用此行`,
    `  // TODO(agent/human)：按缺陷报告补完复现步骤与断言；证据见 defect 记录 evidence 字段`,
    `  // 锚行必须在断言之前（test.fail() 调用时生效——断言先抛错则标记永不执行，`,
    `  // 转正用例失去预期失败豁免；#117 ci117-final regression-fail 实证）。`,
    `  ${PLACEHOLDER_ASSERT}`,
    `})`,
    ``,
  ].join('\n')
}

export type DraftActivation = { ok: true; content: string } | { ok: false; error: string }

/**
 * 草稿转正：占位断言必须已替换；注释态锚行启用（final）或删除（verify）；
 * track 行改写为 repro 形态（草稿转正）——转正用例不得再自称 repro-draft
 * （review-round3：两路径分叉修复）。改写是草稿内容的确定函数：verify/final
 * 两形态与正式位占用字节比对（幂等重毕业）均从同一份草稿派生，语义不破。
 */
export function activateDraft(content: string, withFailLine: boolean): DraftActivation {
  if (content.includes(PLACEHOLDER_ASSERT)) {
    return { ok: false, error: '草稿仍含占位断言（补完真实断言后重跑 graduate）' }
  }
  if (!content.includes(DRAFT_FAIL_MARKER)) {
    return { ok: false, error: `草稿缺 ${DRAFT_FAIL_MARKER} 转正锚行（不要改动模板标记）` }
  }
  const lines = content.split('\n')
  const trackIdx = lines.findIndex((l) => l.startsWith(DRAFT_TRACK_PREFIX) && l.endsWith(DRAFT_TRACK_SUFFIX))
  if (trackIdx < 0) {
    return { ok: false, error: `草稿缺 ${DRAFT_TRACK_PREFIX}… track 行（模板标记与锚行同纪律，不得改动）` }
  }
  const track = lines[trackIdx] ?? ''
  lines[trackIdx] = `// track: repro — ${track.slice(DRAFT_TRACK_PREFIX.length, track.length - DRAFT_TRACK_SUFFIX.length)}${PROMOTED_TRACK_SUFFIX}`
  const rewritten = lines.join('\n')
  const out = withFailLine
    ? rewritten.replace(DRAFT_FAIL_MARKER, FAIL_LINE_PREFIX)
    : rewritten
        .split('\n')
        .filter((l) => !l.includes(DRAFT_FAIL_MARKER))
        .join('\n')
  return { ok: true, content: out }
}

/** confirm-fix：摘除 expected-fail 行（首个 test.fail( 起始行，精确行匹配非正则改写） */
export function stripFailLine(content: string): { ok: true; content: string } | { ok: false; error: string } {
  const lines = content.split('\n')
  const idx = lines.findIndex((l) => l.trimStart().startsWith(FAIL_LINE_PREFIX))
  if (idx < 0) return { ok: false, error: '未找到 test.fail( 行（已摘除或模板被改）' }
  return { ok: true, content: lines.filter((_, i) => i !== idx).join('\n') }
}

/** 内容中 test.fail( 起始行的数量（注解纪律校验用） */
export function countFailLines(content: string): number {
  return content.split('\n').filter((l) => l.trimStart().startsWith(FAIL_LINE_PREFIX)).length
}

/** 文件头 defect 链接（前 5 行内 defect: DEF-NNNN；双向匹配校验用） */
export function headerDefectId(content: string): string | undefined {
  for (const line of content.split('\n').slice(0, 5)) {
    const m = /defect:\s*(DEF-\d{4})/.exec(line)
    if (m?.[1]) return m[1]
  }
  return undefined
}

/**
 * 预期断言标识（复现轨道身份）：签名经 verify-run 产生后 rebased 到 repro 路径——
 * CI（#112）比对的是复现轨道真跑提取的签名，与入库 graduation.failureSignature 同一份。
 * 形态与 signature/extract.ts 的 Playwright 来源同构：file#测试标题#断言序号。
 * 路径分量经 normalizeSpecPath 归一（与 rebaseSignatureToSpec 同一 canonical 形态，
 * review 整改 R1）——两侧任一残留 `./` 前缀都会让断言标识不符而签名永不匹配。
 */
export function expectedAssertionId(d: DefectRecord, specRel: string): string {
  return `${normalizeSpecPath(specRel)}#${d.id} ${d.title}#a1`
}