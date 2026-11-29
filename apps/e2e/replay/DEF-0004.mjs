// defect: DEF-0004
// nearby 查询空坐标参数被静默当作 0（契约数值语义的空串语义缺席）。
//
// 缺陷：GET /enforcement-points/nearby?lat=&lng=113.2644&radiusM=5000 返回 200，
// lat 空串被 z.coerce.number() 静默当作 0（JavaScript Number("") === 0 语义泄漏），
// 查询静默落在原点（0,0）而非拒绝。对照非数值输入 lat=abc → 400（NaN 被 min 约束拒绝）
// ——空串与非数值同样不是合法数字字面量，却被当作有效数值。契约 intent 是数值 query
// 参数（lat∈[-90,90]），空串语义缺席使「键名在手但值未填」的客户端错误从 400 变成
// 静默的错误查询结果（广州执法点位查询落到几内亚湾原点——记录完整性/管辖事实基础受损）。
// 发现：#117 毕业演练 agent 会话手工探针（非机械引擎：断言需完整旅程补完）。
//
// 零第三方依赖（node 内建 fetch）；退出码约定：**0=复现 / 1=未复现 / 2=基础设施错误**。
// 失败输出约定（#108）：stdout 一行 `NE-E2E-SIGNATURE <compact JSON>`，只放语义维度
// （http.status.expected = 规则要求的取值；http.status.actual = 实际观测），不放消息文本。
// 修复后语义自动反转：契约收紧 → actual=400 → 签名不符 → exit 1（走 confirm-fix 确认）。
//
// 门禁前置状态（每轮独立键空间）：空库 + migrate deploy + 空 bucket + 空队列，无种子数据；
// 探测是只读查询（不写数据），不依赖库内内容——键空间独立性仍按门禁纪律保留。
const base = process.env.E2E_API_BASE_URL ?? 'http://127.0.0.1:3000'
const AID = 'get-enforcement-points-nearby.empty-lat-coerced'
const mark = (errorClass, outcome, markers) =>
  console.log('NE-E2E-SIGNATURE ' + JSON.stringify({
    schemaVersion: 1, assertionId: AID, errorClass, outcome, semanticMarkers: markers,
  }))

let resp
let body
try {
  resp = await fetch(`${base}/enforcement-points/nearby?lat=&lng=113.2644&radiusM=5000`)
  body = await resp.json().catch(() => ({}))
} catch (e) {
  // 连接失败/超时/服务不健康 = 基础设施档，**不是**「未复现」
  mark('infrastructure', 'unknown', [
    { key: 'error.code', value: String(e?.cause?.code ?? 'FETCH_FAILED') },
  ])
  process.exit(2)
}

// 规则要求：空坐标参数应被契约拒绝（400）。实际 200 + center.lat=0 = 空串静默 coercion，缺陷复现。
const reproduced = resp.status === 200 && body?.center?.lat === 0
mark('assertion', reproduced ? 'reproduced' : 'not-reproduced', [
  { key: 'http.status.expected', value: '400' },
  { key: 'http.status.actual', value: String(resp.status) },
  { key: 'body.center.lat', value: String(body?.center?.lat) },
])
process.exit(reproduced ? 0 : 1)
