// defect: DEF-0003
// 点位名称非空白控制字符被接受入库（契约输入卫生规则缺席）。
//
// 缺陷：POST /enforcement-points 接受内嵌 SOH（U+0001，非空白 C0 控制字符）的名称并入库，
// 返回 201 + 数字 id。契约 nameSchema 正则只排除 NUL（#66 先例，字符类排除 U+0000），
// 其余 C0/C1 控制字符不受约束；对照证据展示名 validateOriginalName 显式拒绝 C0/C1
// 控制符 + 行段分隔符 + 双向控制符——同一系统两个人读名称字段口径不一致。
// 与 DEF-0001/0002 的空白族纠缠显式隔离：本反例字符（U+0001）不是空白字符，
// trim/nonblank 修复不影响本缺陷的复现性。是否收紧契约属业务决策。
//
// 零第三方依赖（node 内建 fetch）；退出码约定：**0=复现 / 1=未复现 / 2=基础设施错误**。
// 失败输出约定（#108）：stdout 一行 `NE-E2E-SIGNATURE <compact JSON>`，只放语义维度
// （http.status.expected = 规则要求的取值；http.status.actual = 实际观测），不放消息文本。
// 修复后语义自动反转：契约收紧 → actual=400 → 签名不符 → exit 1（走 confirm-fix 确认）。
//
// 门禁前置状态（每轮独立键空间）：空库 + migrate deploy + 空 bucket + 空队列，无种子数据；
// 固定反例名（#117 charter #130 收缩后最小反例：SOH 内嵌，seed=676207566）在该轮库内不存在，
// 故 name 唯一约束不撞（同库重复重放会 409 伪装成未复现）。
// 坐标用广州（市政府一带），与项目地理背景一致。
const base = process.env.E2E_API_BASE_URL ?? 'http://127.0.0.1:3000'
const AID = 'post-enforcement-points.control-char-name'
const SOH = String.fromCharCode(1)
const NAME = '点位卫生-0000' + SOH + '00'
const mark = (errorClass, outcome, markers) =>
  console.log('NE-E2E-SIGNATURE ' + JSON.stringify({
    schemaVersion: 1, assertionId: AID, errorClass, outcome, semanticMarkers: markers,
  }))

let resp
let body
try {
  resp = await fetch(`${base}/enforcement-points`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: NAME, lat: 23.1291, lng: 113.2644 }),
  })
  body = await resp.json().catch(() => ({}))
} catch (e) {
  // 连接失败/超时/服务不健康 = 基础设施档，**不是**「未复现」
  mark('infrastructure', 'unknown', [
    { key: 'error.code', value: String(e?.cause?.code ?? 'FETCH_FAILED') },
  ])
  process.exit(2)
}

// 规则要求：控制字符名称应被契约拒绝（400）。实际 201 + 数字 id = 规则缺席，缺陷复现。
const reproduced = resp.status === 201 && typeof body.id === 'number'
mark('assertion', reproduced ? 'reproduced' : 'not-reproduced', [
  { key: 'http.status.expected', value: '400' },
  { key: 'http.status.actual', value: String(resp.status) },
  { key: 'body.id', value: typeof body.id },
])
process.exit(reproduced ? 0 : 1)
