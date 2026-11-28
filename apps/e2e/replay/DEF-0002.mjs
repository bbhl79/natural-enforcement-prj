// defect: DEF-0002
// 点位名称首尾空白填充绕过查重（记录完整性——查重失效，Spec-e2e §15 高价值清单）。
//
// 缺陷：基准名创建后，首尾空白填充名（基准名 + 尾随空格）仍 201 入库——契约
// nameSchema 无 trim/规范化，DB 唯一约束按字节精确匹配，填充名与基准名视觉同名
// 但字节不同 → 绕过查重，产生重复点位记录（证据链分裂锚点）。与 DEF-0001（纯空白
// 名被接受，nonblank 契约缺席）同根因（空白处理缺席）但不同规则：本条是查重/唯一性
// 规范化缺席。是否收紧契约（trim/规范化）属业务决策，不在 e2e 票顺手改。
//
// 零第三方依赖（node 内建 fetch）；退出码约定：**0=复现 / 1=未复现 / 2=基础设施错误**。
// 失败输出约定（#108）：stdout 一行 NE-E2E-SIGNATURE <compact JSON>，只放语义维度。
// 修复后语义自动反转：契约收紧/查重规范化 → 填充名 409 → actual=409 → exit 1。
//
// 门禁前置状态（每轮独立键空间）：空库 + migrate deploy + 空桶/空队列，无种子数据。
// 脚本自建立前置：先创建基准名（201 新建；409 已在场——幂等），再创建填充名行使查重。
// 坐标用广州（市政府一带），与项目地理背景一致。
const base = process.env.E2E_API_BASE_URL ?? 'http://127.0.0.1:3000'
const AID = 'post-enforcement-points.padded-name-dedup'
const mark = (errorClass, outcome, markers) =>
  console.log('NE-E2E-SIGNATURE ' + JSON.stringify({
    schemaVersion: 1, assertionId: AID, errorClass, outcome, semanticMarkers: markers,
  }))
const GZ = { lat: 23.1291, lng: 113.2644 }
const BASE_NAME = '点位查重-000000'
const PADDED_NAME = '点位查重-000000 ' // 尾随空格（#114 收缩后最小反例 pad=" "）
const post = (name) =>
  fetch(`${base}/enforcement-points`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, lat: GZ.lat, lng: GZ.lng }),
  })

let first
let second
let body
try {
  first = await post(BASE_NAME)
  // 前置：基准点在场（201 新建；409 已在场——幂等前置）。其余码 = 前置未建立，
  // 被测路径（填充名查重）根本没有行使 → 基础设施档，不是「未复现」。
  if (first.status !== 201 && first.status !== 409) {
    mark('infrastructure', 'unknown', [{ key: 'precondition.status', value: String(first.status) }])
    process.exit(2)
  }
  second = await post(PADDED_NAME)
  body = await second.json().catch(() => ({}))
} catch (e) {
  mark('infrastructure', 'unknown', [
    { key: 'error.code', value: String(e?.cause?.code ?? 'FETCH_FAILED') },
  ])
  process.exit(2)
}

// 规则要求：填充名与基准名视觉同名，查重应拒绝（409）。实际 201 + 数字 id = 查重失效，缺陷复现。
const reproduced = second.status === 201 && typeof body.id === 'number'
mark('assertion', reproduced ? 'reproduced' : 'not-reproduced', [
  { key: 'http.status.expected', value: '409' },
  { key: 'http.status.actual', value: String(second.status) },
  { key: 'body.id', value: typeof body.id },
])
process.exit(reproduced ? 0 : 1)