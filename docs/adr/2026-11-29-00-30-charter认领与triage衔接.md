# ADR：charter 认领与 triage 衔接（#114）

- 状态：accepted
- 日期：2026-11-29
- 关联：Spec-e2e体系 #21（§15 探索目标与 charter 最小内容 / §16 探索组织与 triage 衔接）；
  工单 #114；上游 #107（属性 harness charter 预留位）/ #109（report 门禁与 issue 回链位）/
  #70（run 登记册与产物）。术语遵循 GLOSSARY.md「探索任务书」。

## 背景

探索以探索任务书（charter）为认领单位，多 agent 并发探索互不重复。charter 须写明五要素
（业务场景/操作角色/被检验的规则/高风险边界/预期结论），缺一不得认领；会话产出结构化
session sheet，必须回答「被检验的规则是否被违反」而非只罗列技术异常；过门禁缺陷以
needs-triage 进 issue tracker（缺陷 JSON issue 回链），证据不全以 needs-info 标记。

## 决策

### 1. charter 以 issue 承载，五要素小节是解析器唯一口径

charter issue 正文含五个 `## <要素名>` 小节（标题级 1–6；可带冒号内联内容；内容至下一个
同级或更高级标题；要素名精确匹配；空/纯空白视同缺失）。解析在宿主 bash
（`devenv/lib/e2e-charter.sh` `e2e_charter_parse_body`），**真实逻辑离线测试直接覆盖**
（非 mock 复刻）。缺任一要素 → 认领/绑定 exit 8，拒绝原因逐项点名。

### 2. 认领机制：评论留痕 + 标签（平台偏差）

既有认领语义是「指派给自己」。**GitHub App installation token 不能 assign issue**
（平台限制，票面核实）。以**评论留痕 + `charter:claimed` 标签**代替：评论记录操作者/
时间/五要素校验结论（审计痕迹），标签是机器可读认领标记（重复认领拒绝）。
`charter validate/claim` 是 **tracker 操作**（bash 解析 + `devenv gh`），不触引擎/容器/栈，
与 gh/git-push 同组（无引擎命令）——认领可在起栈前完成。

### 3. explore 绑定：复核前置 + charter 入登记册/产物 + harness 回填

`explore --charter <issue#>` 在任何 run 资源创建之前复核 OPEN + 五要素 + 已认领
（不符 exit 8 零资源；认领后编辑正文也复核）。charter 标识 `{issue,title,url}` 入 run
登记册与 run.json（jq 补丁，与 #109 defectId 关联同模式，**不改共享写入器形状**）；
执行器注入 `E2E_CHARTER=#<n>`，#107 harness 预留位机械回填 `finding.charter`（report
据此派生缺陷记录 charter 字段）。

### 4. session sheet：规则判定优先，技术异常单列

决策引擎 `charter session-sheet`（stdin 载荷：charter + run 坐标 + results.json）产出
session-sheet.json/.md。`verdict` ∈ violated（有 property-finding 附件）/ not-violated
（规则属性全绿）/ inconclusive（无规则证据——**不得宣称规则在场**）。规则判定按 RULE-ID
逐条归因（seed/反例/证据指针）；无规则附件的失败归技术异常单列（经 #108 错误分类原语
判档），不作规则判定依据。产物缺失/引擎拒绝 → 宿主落 inconclusive 兜底（不编造证据），
探索判定不受影响。

### 5. triage 双路：needs-triage 回链 / needs-info 补证

- 过门禁缺陷（reported + gate 实测通过 + 未回链）→ `devenv gh` 以 App 身份创建
  needs-triage issue → `triage link` 在生命周期写锁临界区重核前置 → 缺陷 JSON issue
  字段回链 + 缓存同事务原子应用。门禁未过/状态不符/已回链 → exit 8 零写入。
- **review-round3 放宽（2026-11-29，PR #121 评审整改）**：状态前置由「仅 reported」
  放宽为「reported + graduated」——DEF-0003/DEF-0004 毕业先于回链，存量缺口经
  `e2e triage` 补登（缺陷未修复，业务决策锚点不可缺席）；**fixed/retired 豁免**
  （DEF-0001 已修复，无待裁决业务决策，不回链）。
- 证据不全的发现 → `e2e triage --needs-info --finding … --missing …` → needs-info issue
  （补证责任人 + 缺失证据明确），**零缺陷登记**。不要求完整 report 契约（缺证正是其本质）。

### 6. 选题取舍：当前域面取记录完整性可检验子集

高价值清单（越权可见/管辖与分派/流程绕过/记录完整性）中，当前域面（点位 + 证据，
无认证/角色/管辖/流程）只有**记录完整性**可检验。越权/管辖/流程暂不可检验——编码缺席的
规则会检验「不存在的规则」，违反「只把有证据支持的分类当确定事实」（Spec §7）。取舍
如实记录于 charter issue 正文与 COMMANDS.md。本票真缺陷素材：GAP-PT-NAME-02（首尾空白
填充名绕过查重，DEF-0002）；证据终态吸收性缺口无公开探测路径 → needs-info 补证。

## 后果与已接受局限

- **认领竞态窗口（v1 接受）**：两进程同时 claim 都读到「未认领」→ 都写评论/标签（标签
  幂等，评论留两条痕迹）；最终一致（标签在场），审计以评论时间序为准。不设分布式认领锁；
  跨 worktree 并发探索靠选题分工 + explore 绑定再验认领态兜底。
- **孤儿 issue 崩溃窗口（v1 接受）**：triage 的 issue 创建成功但回链失败 → 孤儿 issue，
  命令提示人工关闭后重试（不自动回收 issue）。
- **不自动 commit**：回链后的缺陷记录随下一 commit 入库（与事实源同一 commit 口径）。
- charter 关闭后会话收口（tracker 语义）；重开需新 charter 或人工移除标签。
- 调度常态化与归因草稿生成器不在本票（Spec #21 Out of Scope / backlog）。

## 验证

- 离线：`devenv/test/e2e-charter-offline.test.sh`（30 例：真实五要素解析逐要素缺失/认领
  评论+标签/重复认领拒绝/explore 绑定登记册+产物+session sheet/triage 双路回链，mock
  gh/docker）；`apps/e2e/src/session-sheet.spec.ts`（9）+ `triage.spec.ts`（11）vitest。
- 真链路：charter #124（记录完整性）→ claim（评论+标签）→ explore 绑定（GAP-01/02 违反，
  session sheet violated）→ report DEF-0002（external-state 3 轮独立键空间）→ triage
  needs-triage + 回链；needs-info（终态吸收缺口）；五要素缺失认领拒绝（#125 演示）。