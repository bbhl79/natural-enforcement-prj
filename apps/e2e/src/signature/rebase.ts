// 签名 rebase 共享原语（#110/#112 同口径；review 整改 R1）。
//
// 毕业 verify-run 的 file 分量是 `.verify-run/…`（校验运行在 repro/explore 树之外），
// 而复现轨道结果 JSON 的 file 分量相对 testDir（可能只是 basename）——同一证据在两处
// 的 file 形态不同。入库 `graduation.failureSignature` 与 CI（#112）逐条比对的是
// **复现轨道身份**的签名，故两侧都必须经本原语归一：
//   1. file 分量换成记录的 specPath（复现轨道身份），**剥除开头 `./`**（normalizePath
//      同口径——入库/观测两侧任一残留 `./` 前缀都会让 assertionId 不符而签名永不匹配）；
//   2. 标题路径与断言序号原样保留（`file#titlePath#a<n>` 的后两段是结构身份）；
//   3. 语义标记 canonicalize（排序 + trim）——比对与落盘都用规范化形态。
//
// 本模块是**纯函数**：零基础设施、零副作用；graduate/judge.ts 与 judger/matrix.ts
// 共用同一份实现（此前两处复制已发散——一处 canonicalize 一处没有，review R1）。
import { canonicalizeSignature, type FailureSignature } from './model.js'
import type { PlaywrightFailure } from './extract.js'

/** 复现轨道路径归一：剥除开头 `./`（结果 JSON 与入库 specPath 的形态对齐） */
export function normalizeSpecPath(p: string): string {
  return p.replace(/^\.\//, '')
}

/** 签名 rebased 到复现轨道身份：file 分量换成归一后的 specPath，保留标题路径与断言序号 */
export function rebaseSignatureToSpec(f: PlaywrightFailure, specPath: string): FailureSignature {
  const suffix = f.assertionId.split('#').pop() ?? 'a1'
  return canonicalizeSignature({
    errorClass: f.signature.errorClass,
    assertionId: `${normalizeSpecPath(specPath)}#${f.titlePath.join(' > ')}#${suffix}`,
    semanticMarkers: f.signature.semanticMarkers,
  })
}
