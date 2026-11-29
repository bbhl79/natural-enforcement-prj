// 毕业命令决策面（#110 三段式；#111 两段式确认令牌；Spec-e2e §6 / ADR 双轨 §4）。
//
// 引擎子命令（宿主编排见 devenv/lib/e2e-graduate.sh，镜像 report 三段式）：
//   transcribe <ID> [--fixed]  只读事实源：状态机预检 + 转写 → 数据线 + V 校验载荷（零落盘）
//   judge                      stdin {results,expect,…} → 真跑判定（两方向核对证据真实执行）
//   commit                     stdin {id,mode,signature,runId,…} → 写锁内重预检 + 落账 op（一段式遗留）
//   confirm                    stdin {id,confirm,proposal,live} → 写锁内重验令牌六元组 + 重转写/重判定
//                              + 落账（确认记录写入缺陷 JSON）——#111 两段式第二段
//
// 状态机：reported → graduated（expected-fail，带签名）；fixImmediate 生来绿 → fixed。
// 重复毕业（graduated/fixed）/退役后毕业 → 8；未知 ID/非法记录 → 10；草稿不可转正 → 8。
// 签名经 verify-run 产生（judge），rebased 到复现轨道身份后写入 graduation.failureSignature
// ——CI（#112）比对同一份。**任一步失败工作区全量还原**（宿主原子应用）；不自动 commit。
//
// 两段式（#111）：第一段 transcribe→真跑→judge 产证据摘要 + 确认令牌（六元组），**不落账**；
// 第二段 confirm 在生命周期写锁单一临界区内逐元重验令牌（树哈希/证据/无更新运行/登记册一致）
// 并重转写 + 重判定后落账，确认记录（确认者/时间/证据快照/六元组）写入 graduation.confirmation。
import {
  FailureSignatureSchema,
  type DefectRecord,
  type Graduation,
} from '../defect/schema.js'
import { emit, end, human, type OpSink } from '../ops.js'
import { REGISTRY_FILE, rebuildRegistry } from '../registry.js'
import {
  draftRel,
  loadTree,
  readIfExists,
  specRel,
  type DefectTree,
} from '../tree.js'
import { judgeVerifyRun } from './judge.js'
import {
  parseConfirmationToken,
  verifyConfirmationToken,
  type TokenLiveFacts,
  type TokenRegistryEntry,
} from './token.js'
import {
  activateDraft,
  expectedAssertionId,
  resolveTranscription,
  transcribeDraft,
  transcribeMechanical,
} from './transcribe.js'
import { flat, recordBindingSha, refuseIdIntegrity, refuseParseErrors, sha256 } from '../util.js'
import { z } from 'zod'

/** 状态机预检：只有 reported 可毕业；replay 脚本必须在场（前置不符 → 8） */
function precheck(r: DefectRecord, tree: DefectTree, sink: OpSink): number | null {
  if (r.status !== 'reported') {
    const why =
      r.status === 'retired'
        ? '已退役（终态，记录永久留档）；退役后毕业被拒'
        : `已是 ${r.status}；重复毕业被拒（生命周期单向：reported → graduated → fixed）`
    return end(sink, 'error', 8, why)
  }
  if (!tree.replayScripts.has(`${r.id}.mjs`)) {
    return end(sink, 'error', 8, `复现脚本缺失：apps/e2e/replay/${r.id}.mjs（脚本随记录入库，毕业前置）`)
  }
  return null
}

/**
 * transcribe：只读事实源 → 转写产物（数据线）+ V 校验载荷。零落盘。
 * 机械直通 / 草稿转正走 verify 真跑；草稿区骨架无真跑（CI 不收集，占位断言自毁）。
 */
export function cmdGraduateTranscribe(args: string[], root: string, sink: OpSink): number {
  const id = args[0]
  if (id === undefined || !/^DEF-\d{4}$/.test(id)) return end(sink, 'error', 10, `ID 格式应为 DEF-NNNN：${id ?? '缺'}`)
  const fixed = args.includes('--fixed')
  for (const a of args.slice(1)) {
    if (a !== '--fixed') return end(sink, 'error', 2, `未知参数：${a}（用法：graduate transcribe <ID> [--fixed]）`)
  }
  const tree = loadTree(root)
  const refused = refuseParseErrors(tree, sink)
  if (refused !== null) return refused
  const idRefused = refuseIdIntegrity(tree, sink)
  if (idRefused !== null) return idRefused
  const loaded = tree.defects.get(id)
  if (!loaded) return end(sink, 'error', 10, `缺陷不存在：${id}（defects/ 下无对应 JSON）`)
  const r = loaded.record
  const pre = precheck(r, tree, sink)
  if (pre !== null) return pre

  const spec = specRel(id)
  const draft = draftRel(id)
  // 绑定哈希取**实际文件**（review2 P2(c)）；文件缺失 → 无从绑定（不得退化成 sha256("") 恒真）
  const recordText = readIfExists(tree, loaded.file)
  if (recordText === undefined) return end(sink, 'error', 10, `缺陷记录文件缺失：${loaded.file}`)
  const recordSha = sha256(recordText)
  const out = (s: string): void => sink.protocol(s)
  const specOccupied = tree.reproSpecs.has(id)
  const draftPresent = tree.draftSpecs.has(id)
  const t = resolveTranscription(r)

  // 草稿区骨架（非机械且无草稿）：状态保持 reported，无真跑
  if (t.kind === 'draft' && !draftPresent) {
    if (specOccupied) return end(sink, 'error', 8, `正式用例位已被占用：${spec}（reported 不得有正式用例；毕业是唯一合法写入路径）`)
    out(`MODE\tdraft`)
    out(`DRAFT_REL\t${draft}`)
    out(`DRAFT_B64\t${Buffer.from(transcribeDraft(r), 'utf8').toString('base64')}`)
    out(`TITLE\t${flat(r.title)}`)
    out(`RECORD_SHA\t${recordSha}`)
    return end(sink, 'ok', 0, `草稿骨架已生成（${id}，${t.reason}）：补完断言后重跑 graduate 转正；状态保持 reported`)
  }

  // 机械直通 / 草稿转正：产 verify + final 两形态
  let verify: string
  let final: string
  let mode: 'mechanical' | 'promote'
  let method = ''
  let path = ''
  if (t.kind === 'mechanical') {
    mode = 'mechanical'
    verify = transcribeMechanical(r, false)
    final = transcribeMechanical(r, !fixed)
    method = t.request.method
    path = t.request.path
  } else {
    // 非机械但有草稿 → 转正（占位断言必须已替换、锚行在场）
    mode = 'promote'
    const draftContent = readIfExists(tree, draft) ?? ''
    const av = activateDraft(draftContent, false)
    if (!av.ok) return end(sink, 'error', 8, `草稿不可转正：${av.error}`)
    const af = activateDraft(draftContent, !fixed)
    if (!af.ok) return end(sink, 'error', 8, `草稿不可转正：${af.error}`)
    verify = av.content
    final = af.content
  }
  // 正式位占用：字节 == 重转写 final（同一缺陷先前毕业产物）→ 幂等重毕业（夹具 retrofit/重置后重跑）；
  // 否则 8（毕业是唯一合法写入路径，外来用例不得占用）
  if (specOccupied) {
    const existing = readIfExists(tree, spec) ?? ''
    if (existing !== final) {
      return end(sink, 'error', 8, `正式用例位已被占用且非本缺陷转写产物：${spec}（毕业是唯一合法写入路径）`)
    }
  }
  const expect: 'fail' | 'pass' = fixed ? 'pass' : 'fail'
  const expectStatus = t.kind === 'mechanical' ? deriveStatus(r) : null
  out(`MODE\t${mode}`)
  out(`EXPECT\t${expect}`)
  out(`FIXED\t${fixed ? '1' : '0'}`)
  out(`SPEC_REL\t${spec}`)
  out(`DRAFT_REL\t${draft}`)
  out(`ASSERTION_ID\t${expectedAssertionId(r, spec)}`)
  out(`REQUEST_METHOD\t${method}`)
  out(`REQUEST_PATH\t${path}`)
  out(`EXPECT_STATUS\t${expectStatus === null ? '' : String(expectStatus)}`)
  out(`TITLE\t${flat(r.title)}`)
  out(`RECORD_SHA\t${recordSha}`)
  out(`VERIFY_B64\t${Buffer.from(verify, 'utf8').toString('base64')}`)
  out(`FINAL_B64\t${Buffer.from(final, 'utf8').toString('base64')}`)
  // V 校验载荷（#106 op 协议）：宿主据此真跑一次（verify 形态，独立配置）
  emit(sink, { op: 'V', id: id.slice(4), expect, content: verify })
  return end(sink, 'ok', 0, `转写完成（${id}，mode=${mode}，expect=${expect}）：宿主真跑校验后落账`)
}

function deriveStatus(r: DefectRecord): number | null {
  const gate = r.reproducibility.gate
  const sig = gate.baselineSignature ?? gate.rounds?.[0]?.signature ?? null
  const m = sig?.semanticMarkers.find((x) => x.key === 'http.status.expected')
  if (m === undefined) return null
  const n = Number.parseInt(m.value, 10)
  return Number.isInteger(n) ? n : null
}

/** judge 载荷（宿主真跑后装配：results JSON + 转写阶段给出的预期身份/请求事实） */
const JudgePayloadSchema = z.strictObject({
  results: z.unknown(),
  expect: z.enum(['fail', 'pass']),
  specRel: z.string().min(1),
  assertionId: z.string().min(1),
  request: z.strictObject({ method: z.string(), path: z.string() }),
  expectStatus: z.number().int().nullable().optional(),
})

/** judge：真跑判定（纯引擎 judgeVerifyRun）；判定证据走数据线，宿主据此 exit 9 或落账 */
export function cmdGraduateJudge(sink: OpSink, readStdin: () => string): number {
  let raw: unknown
  try {
    raw = JSON.parse(readStdin())
  } catch (e) {
    return end(sink, 'error', 2, `judge 载荷 JSON 解析失败：${String(e instanceof Error ? e.message : e)}`)
  }
  const parsed = JudgePayloadSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return end(sink, 'error', 2, `judge 载荷形态不符：${first?.path.join('.') ?? ''} ${first?.message ?? ''}`.trim())
  }
  const v = judgeVerifyRun(parsed.data)
  sink.protocol(`VERDICT\t${JSON.stringify(v)}`)
  return end(sink, 'ok', 0, `真跑判定：${v.verdict}（ok=${v.ok}，executed=${v.executed}）`)
}

/** graduate 子命令路由（transcribe/judge/commit/confirm）；未知动作 → 用法错误 2 */
export function cmdGraduate(args: string[], root: string, sink: OpSink, readStdin: () => string): number {
  const action = args[0]
  if (action === 'transcribe') return cmdGraduateTranscribe(args.slice(1), root, sink)
  if (action === 'judge') return cmdGraduateJudge(sink, readStdin)
  if (action === 'commit') return cmdGraduateCommit(sink, readStdin, root)
  if (action === 'confirm') return cmdGraduateConfirm(sink, readStdin, root)
  human(sink, '用法：graduate <transcribe <DEF-NNNN> [--fixed] | judge | commit | confirm>')
  return end(sink, 'error', 2, `未知 graduate 动作：${action ?? '缺'}（当前：transcribe | judge | commit | confirm）`)
}

/** commit 载荷（宿主携实测证据：签名/runId/时刻/操作者 + 转写产物字节 + 记录绑定哈希） */
const CommitPayloadSchema = z.strictObject({
  id: z.string().regex(/^DEF-\d{4}$/),
  mode: z.enum(['mechanical', 'promote', 'draft']),
  fixed: z.boolean(),
  by: z.string().min(1),
  at: z.string().min(1),
  runId: z.string().min(1).optional(),
  signature: FailureSignatureSchema.nullable().optional(),
  recordSha: z.string().min(1),
  specRel: z.string().min(1),
  draftRel: z.string().min(1),
  finalB64: z.string().optional(),
  draftB64: z.string().optional(),
})

/**
 * commit：写锁内重预检（状态/记录绑定/位占用）→ 落账 op（W/D）。
 * expected-fail → graduated + 签名；fixImmediate → fixed + fix（生来绿，无签名）；
 * draft → 草稿骨架（reported）。签名缺失（expected-fail）→ 8（无证据不落账）。
 */
export function cmdGraduateCommit(sink: OpSink, readStdin: () => string, root: string): number {
  let raw: unknown
  try {
    raw = JSON.parse(readStdin())
  } catch (e) {
    return end(sink, 'error', 2, `commit 载荷 JSON 解析失败：${String(e instanceof Error ? e.message : e)}`)
  }
  const parsed = CommitPayloadSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return end(sink, 'error', 2, `commit 载荷形态不符：${first?.path.join('.') ?? ''} ${first?.message ?? ''}`.trim())
  }
  const p = parsed.data
  const tree = loadTree(root)
  const refused = refuseParseErrors(tree, sink)
  if (refused !== null) return refused
  const idRefused = refuseIdIntegrity(tree, sink)
  if (idRefused !== null) return idRefused
  const loaded = tree.defects.get(p.id)
  if (!loaded) return end(sink, 'error', 10, `缺陷不存在：${p.id}`)
  const r = loaded.record
  const pre = precheck(r, tree, sink)
  if (pre !== null) return pre
  // 记录绑定：transcribe 与 commit 之间记录被改 → 拒绝要求重跑（#111 令牌六元组的轻量前身）
  // 目标文件缺失 → 判不符（review2 P2(d)）
  const currentSha = recordBindingSha(tree, loaded.file)
  if (currentSha === null || currentSha !== p.recordSha) {
    return end(sink, 'error', 8, `缺陷记录在转写后被改动或缺失（sha256 不符）——重跑 graduate（证据须对应入库那份记录）`)
  }
  if (tree.reproSpecs.has(p.id)) {
    return end(sink, 'error', 8, `正式用例位已被占用：${p.specRel}（毕业是唯一合法写入路径）`)
  }

  // 草稿区：状态保持 reported，只写骨架 + 派生缓存
  if (p.mode === 'draft') {
    const draftContent = Buffer.from(p.draftB64 ?? '', 'base64').toString('utf8')
    if (draftContent === '') return end(sink, 'error', 2, 'draft 模式缺草稿骨架字节')
    emit(sink, { op: 'W', path: p.draftRel, content: draftContent })
    emit(sink, { op: 'W', path: REGISTRY_FILE, content: rebuildRegistry(tree) })
    return end(sink, 'ok', 0, `草稿骨架已落账（${p.id}，reported）：CI 不收集，补完断言后重跑 graduate 转正`)
  }

  // 机械直通 / 草稿转正：写正式用例 + 记录（graduated/fixed）+ 缓存
  const finalContent = Buffer.from(p.finalB64 ?? '', 'base64').toString('utf8')
  if (finalContent === '') return end(sink, 'error', 2, '缺正式用例字节（finalB64）')
  const expect: 'fail' | 'pass' = p.fixed ? 'pass' : 'fail'
  if (!p.fixed && (p.signature === undefined || p.signature === null)) {
    return end(sink, 'error', 8, 'expected-fail 毕业缺失败签名（verify-run 未产出证据）——零落盘')
  }
  const graduation: Graduation = {
    at: p.at,
    by: p.by,
    specPath: p.specRel,
    mode: p.fixed ? 'fixImmediate' : 'expected-fail',
    verifiedRun: {
      expect,
      outcome: expect, // 宿主真跑相符后才落账，故 outcome 恒等于 expect
      at: p.at,
      ...(p.runId === undefined ? {} : { runId: p.runId }),
    },
    ...(p.fixed || p.signature === undefined || p.signature === null ? {} : { failureSignature: p.signature }),
  }
  const newRecord: DefectRecord = {
    ...r,
    status: p.fixed ? 'fixed' : 'graduated',
    graduation,
    ...(p.fixed ? { fix: { at: p.at, by: p.by } } : {}),
  }
  emit(sink, { op: 'W', path: p.specRel, content: finalContent })
  emit(sink, { op: 'W', path: loaded.file, content: `${JSON.stringify(newRecord, null, 2)}\n` })
  if (p.mode === 'promote') emit(sink, { op: 'D', path: p.draftRel })
  const withNew: DefectTree = {
    ...tree,
    defects: new Map([...tree.defects, [p.id, { file: loaded.file, record: newRecord }]]),
  }
  emit(sink, { op: 'W', path: REGISTRY_FILE, content: rebuildRegistry(withNew) })
  human(sink, `毕业落账：${p.id} → ${newRecord.status}（${graduation.mode}），用例 ${p.specRel}`)
  return end(sink, 'ok', 0, `已毕业 ${p.id}（${newRecord.status}；${graduation.mode}；verify-run ${expect}=${expect}）`)
}

// ---------------------------------------------------------------------------
// 第二段 confirm（#111；Spec-e2e §6 两段式 + 确认令牌）：写锁单一临界区内重验令牌
// + 落账。宿主在 e2e-lifecycle-<wt> 写锁内采集现场事实（树哈希/证据哈希/登记册/无更新
// 运行）连同第一段提案装入载荷；引擎逐元重验 → 重转写 + 重判定（落账内容派生自已验证
// 的记录与证据，不信任提案字节）→ 确认记录（确认者/时间/证据快照/六元组）写入缺陷 JSON。
// 任一不符 → END error 8 零落盘（要求重跑）。**校验与写入之间无间隙**（宿主同锁应用）。
// ---------------------------------------------------------------------------

/** 第一段提案（宿主 stage1 持久化于 .devenv-state/e2e-graduate/<ID>.json，gitignored） */
const ConfirmProposalSchema = z.strictObject({
  recordSha: z.string().min(1),
  runId: z.string().min(1),
  token: z.string().min(1), // 第一段签发的令牌字符串（须与呈现令牌一致）
  mode: z.enum(['mechanical', 'promote', 'draft']), // draft 无 verify-run/令牌，confirm 显式拒 8
  fixed: z.boolean(),
  specRel: z.string().min(1),
  draftRel: z.string().min(1),
  verifyAt: z.string().min(1).optional(),
  signature: FailureSignatureSchema.nullable().optional(), // 仅留痕；落账签名由重判定派生
})

/** 现场事实（宿主写锁内采集；registry 为令牌 verify-run 的登记册条目，宽松形态） */
const ConfirmLiveSchema = z.strictObject({
  sourceTreeHash: z.string().min(1),
  evidenceHash: z.string().min(1),
  evidenceResults: z.unknown(), // verify-results.json 内容（重判定据此派生签名）
  registry: z.unknown().nullable(),
  newerVerifyRuns: z.array(z.string()),
})

const ConfirmPayloadSchema = z.strictObject({
  id: z.string().regex(/^DEF-\d{4}$/),
  confirm: z.string().min(1),
  by: z.string().min(1),
  at: z.string().min(1),
  proposal: ConfirmProposalSchema,
  live: ConfirmLiveSchema,
})

/**
 * confirm：重验令牌（六元组逐元 + 登记册一致 + 无更新运行 + 记录绑定）→ 重转写 final
 * + 重判定证据（派生签名）→ 落账（用例 + 记录含 graduation.confirmation + 缓存）。
 * 正式位被占且字节 == 重转写 final → 幂等重毕业（夹具 retrofit / 重置后重跑）；否则 8。
 */
export function cmdGraduateConfirm(sink: OpSink, readStdin: () => string, root: string): number {
  let raw: unknown
  try {
    raw = JSON.parse(readStdin())
  } catch (e) {
    return end(sink, 'error', 2, `confirm 载荷 JSON 解析失败：${String(e instanceof Error ? e.message : e)}`)
  }
  const parsed = ConfirmPayloadSchema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return end(sink, 'error', 2, `confirm 载荷形态不符：${first?.path.join('.') ?? ''} ${first?.message ?? ''}`.trim())
  }
  const p = parsed.data
  const tp = parseConfirmationToken(p.confirm)
  if (!tp.ok) return end(sink, 'error', 8, tp.error)
  const token = tp.token
  if (p.proposal.mode === 'draft') {
    return end(sink, 'error', 8, '草稿无 verify-run/确认令牌，不可 confirm——补完断言后重跑 graduate 转正')
  }

  const tree = loadTree(root)
  const refused = refuseParseErrors(tree, sink)
  if (refused !== null) return refused
  const idRefused = refuseIdIntegrity(tree, sink)
  if (idRefused !== null) return idRefused
  const loaded = tree.defects.get(p.id)
  if (!loaded) return end(sink, 'error', 10, `缺陷不存在：${p.id}`)
  const r = loaded.record
  const pre = precheck(r, tree, sink)
  if (pre !== null) return pre

  // 记录绑定：第一段后记录被改 → 拒绝要求重跑
  const currentSha = recordBindingSha(tree, loaded.file)
  if (currentSha === null || currentSha !== p.proposal.recordSha) {
    return end(sink, 'error', 8, '缺陷记录在第一段后被改动或缺失（sha256 不符）——重跑 graduate（证据须对应入库那份记录）')
  }
  // 呈现令牌须为第一段签发的那份（防换令牌绕过提案绑定）
  if (p.proposal.token !== p.confirm) {
    return end(sink, 'error', 8, '呈现令牌与第一段签发令牌不符——重跑 graduate 第一段')
  }
  if (token.verifyRunId !== p.proposal.runId) {
    return end(sink, 'error', 8, '令牌 verify-run 编号与第一段提案不符——重跑 graduate 第一段')
  }
  // 六元组逐元重验（树哈希/证据/无更新运行/登记册一致）
  const live: TokenLiveFacts = {
    sourceTreeHash: p.live.sourceTreeHash,
    evidenceHash: p.live.evidenceHash,
    registry: p.live.registry as TokenRegistryEntry | null,
    newerVerifyRuns: p.live.newerVerifyRuns,
  }
  const v = verifyConfirmationToken(token, live)
  if (!v.ok) return end(sink, 'error', 8, `确认令牌重验不符（${v.element}）：${v.reason}`)

  // 重转写 final（派生自已验证记录，不信任提案字节）
  const spec = specRel(p.id)
  const draft = draftRel(p.id)
  const fixed = p.proposal.fixed
  let final: string
  let method = ''
  let path = ''
  if (p.proposal.mode === 'mechanical') {
    const t = resolveTranscription(r)
    if (t.kind !== 'mechanical') return end(sink, 'error', 8, `机械转写不可用：${t.reason}——重跑 graduate`)
    final = transcribeMechanical(r, !fixed)
    method = t.request.method
    path = t.request.path
  } else {
    const draftContent = readIfExists(tree, draft) ?? ''
    const af = activateDraft(draftContent, !fixed)
    if (!af.ok) return end(sink, 'error', 8, `草稿不可转正：${af.error}`)
    final = af.content
  }
  // 正式位占用：字节 == 重转写 final → 幂等重毕业；否则 8（毕业是唯一合法写入路径）
  if (tree.reproSpecs.has(p.id)) {
    const existing = readIfExists(tree, spec) ?? ''
    if (existing !== final) {
      return end(sink, 'error', 8, `正式用例位已被占用且非本缺陷转写产物：${spec}（毕业是唯一合法写入路径）`)
    }
  }
  // 重判定证据（派生签名；核对断言真实执行 + 判定方向，兜底提案篡改）
  const expect: 'fail' | 'pass' = fixed ? 'pass' : 'fail'
  const verdict = judgeVerifyRun({
    results: p.live.evidenceResults,
    expect,
    specRel: spec,
    assertionId: expectedAssertionId(r, spec),
    request: { method, path },
    expectStatus: p.proposal.mode === 'mechanical' ? deriveStatus(r) : null,
  })
  if (!verdict.ok) {
    return end(sink, 'error', 8, `证据重判定不符（${verdict.verdict}）：${verdict.reason}——重跑 graduate`)
  }
  if (!fixed && verdict.signature === null) {
    return end(sink, 'error', 8, 'expected-fail 毕业缺失败签名（证据重判定未产出）——零落盘')
  }

  const graduation: Graduation = {
    at: p.at,
    by: p.by,
    specPath: spec,
    mode: fixed ? 'fixImmediate' : 'expected-fail',
    verifiedRun: {
      expect,
      outcome: expect,
      at: p.proposal.verifyAt ?? p.at,
      runId: token.verifyRunId,
    },
    ...(fixed || verdict.signature === null ? {} : { failureSignature: verdict.signature }),
    confirmation: {
      at: p.at,
      by: p.by,
      evidenceSnapshot: `.artifacts/e2e/${token.verifyRunId}/verify-results.json`,
      token,
    },
  }
  const newRecord: DefectRecord = {
    ...r,
    status: fixed ? 'fixed' : 'graduated',
    graduation,
    ...(fixed ? { fix: { at: p.at, by: p.by } } : {}),
  }
  emit(sink, { op: 'W', path: spec, content: final })
  emit(sink, { op: 'W', path: loaded.file, content: `${JSON.stringify(newRecord, null, 2)}\n` })
  if (p.proposal.mode === 'promote') emit(sink, { op: 'D', path: draft })
  const withNew: DefectTree = {
    ...tree,
    defects: new Map([...tree.defects, [p.id, { file: loaded.file, record: newRecord }]]),
  }
  emit(sink, { op: 'W', path: REGISTRY_FILE, content: rebuildRegistry(withNew) })
  human(sink, `确认落账：${p.id} → ${newRecord.status}（${graduation.mode}），用例 ${spec}；确认者 ${p.by}，verify-run ${token.verifyRunId}`)
  return end(sink, 'ok', 0, `已确认毕业 ${p.id}（${newRecord.status}；令牌 verify-run ${token.verifyRunId}；确认记录已写入）`)
}