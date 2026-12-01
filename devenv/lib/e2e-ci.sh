# shellcheck shell=bash
# ============================================================================
# devenv ci —— CI 同构复现轨道质量门 + 失败签名判定引擎宿主桥（#112）
#
# Spec-e2e §7「预期失败闭环」/ §13「CI 集成」/ ADR 双轨 §5：
#   `devenv ci` 起隔离栈 → **只跑复现轨道**（playwright.repro.config.ts）→ 逐条失败
#   签名判定 → 拆栈。判绿**不依赖裸 expected-fail 语义**：判定权收归判定引擎
#   （apps/e2e/src/judger/，纯函数库），读结果 JSON 逐条比对入库
#   graduation.failureSignature（毕业 verify-run 经人确认的那份证据）。
#   GHA CI（#72 接线）经同一入口同一判定器——本地与 CI 同构。
#
# 判定矩阵（引擎输出 branch，宿主只翻译退出码）：
#   预期失败且签名匹配 → 绿；常绿回归通过 → 绿；
#   基础设施错误（连接/超时/不健康）→ 红；定位失败 → 红 +「需要人判断是 UI 改版还是缺陷」；
#   其他签名不符 → 红；预期失败却通过 → 红（触发 confirm-fix）；unknown 档永不判绿。
#
# 退出码语义（**与 explore 明确区分**）：
#   ci 判红 = **任务失败** exit 4（质量门未过：环境故障/断言弱化/签名漂移/缺陷已修待确认），
#   不是 explore 的「发现=产出」语义；ci 不产出新缺陷登记，判红须先判读证据再动手。
#   0 判绿（含预期失败且签名匹配）| 2 用法 | 3 环境未就绪 | 4 任务失败（判红/无证据）|
#   5 超时 | 6 锁/租约冲突。
#
# 并发：运行期持 stack-<wt> **共享租约** + e2e-owner/e2e-admit（与 explore/replay/report/
#   graduate 同口径）；**只读事实源**（判定不改记录），不取生命周期写锁。
#   启动机会式回收钩子（#113 e2e_recycle_cleanup）+ 钉住到期清单（advisory，不阻塞 ci）。
# ============================================================================

E2E_CI_VERDICT_JSON="null"   # 判定引擎逐条判定结果（单行紧凑 JSON）
E2E_CI_REFUSAL=""            # 拒绝/判红原因（人类可读）
E2E_CI_PLAYWRIGHT_RC=""      # 复现轨道 Playwright 原始退出码（诊断；判定权威在引擎）

# --- 复现轨道真跑（只跑 repro 配置；探索轨道不进 CI）--------------------------
e2e_ci_run_repro() { # → Playwright 退出码（预期失败用例会被 Playwright 计为通过/失败，判定权威在引擎）
  local rc=0
  e2e_compose run --rm -T e2e \
    pnpm --filter @ne/e2e exec playwright test --config=playwright.repro.config.ts >&2 || rc=$?
  return "$rc"
}

# --- 判定引擎桥：树 tar（入库签名）+ 载荷（本次结果 JSON）同一 stdin 通道 -------
e2e_ci_judge() { # → 0 判定完成（结果入 E2E_CI_VERDICT_JSON）/ 非 0 无证据或引擎拒绝
  local results="$E2E_RUN_DIR/results.json" payload rc=0
  E2E_CI_REFUSAL=""
  E2E_CI_VERDICT_JSON="null"
  if [[ ! -f "$results" ]]; then
    E2E_CI_REFUSAL="复现轨道未产出 results.json（执行器/配置异常？）——无证据不得判定"
    return 4
  fi
  payload="$(mktemp)" || { E2E_CI_REFUSAL="无法创建判定载荷临时文件"; return 4; }
  jq -cn --argjson results "$(cat "$results")" --arg runId "$E2E_RUN_ID" \
    '{results:$results,runId:$runId}' > "$payload" \
    || { rm -f "$payload"; E2E_CI_REFUSAL="判定载荷装配失败（results.json 非法 JSON？）"; return 4; }
  e2e_lifecycle_payload_cli "$payload" ci judge || rc=$?
  rm -f "$payload"
  local ops="$E2E_LIFECYCLE_OPS"
  # 先捕获 rc 再判协议（set -e 不吞 END 诊断）：无 END = 容器/构建问题
  if (( rc != 0 )) && ! e2e_lifecycle_ops_has_end "$ops"; then
    rm -f "$ops"
    E2E_CI_REFUSAL="判定引擎异常退出（exit ${rc}，无 END 行——容器/构建问题？）"
    return 4
  fi
  if (( rc != 0 )); then
    local endline _t status code msg
    endline="$(e2e_lifecycle_ops_end "$ops")"
    rm -f "$ops"
    IFS=$'\t' read -r _t status code msg <<<"$endline"
    E2E_CI_REFUSAL="判定引擎拒绝（exit ${rc}）：${msg:-无消息}"
    return 4
  fi
  local verdict
  verdict="$(e2e_lifecycle_data "$ops" | awk -F'\t' '$1=="VERDICT"{print $2}')"
  rm -f "$ops"
  if [[ -z "$verdict" ]]; then
    E2E_CI_REFUSAL="判定引擎未输出 VERDICT 数据线（协议通道被污染？）"
    return 4
  fi
  if ! printf '%s' "$verdict" | jq -e '.schemaVersion == 1 and (.cases | type == "array")' >/dev/null 2>&1; then
    E2E_CI_REFUSAL="判定引擎输出形态非法（缺 schemaVersion/cases）"
    return 4
  fi
  E2E_CI_VERDICT_JSON="$verdict"
  # 判定证据落盘（gitignored 证据区；#72 CI 产物上传 / #116 校验器消费同一份）
  printf '%s\n' "$verdict" > "$E2E_RUN_DIR/ci-verdict.json" 2>/dev/null \
    || warn "判定结果落盘失败：$E2E_RUN_DIR/ci-verdict.json"
  return 0
}

# --- 逐条判定输出：JSONL 事件（机读）+ 人读行（stderr）------------------------
# exit 0 时**也必须看得见失败用例与其签名匹配**（Spec-e2e §7：判绿不是静默通过）。
e2e_ci_emit_cases() { # <verdict-json>
  local verdict="$1" row mark branch file defect green ec sm nh cf reason
  while IFS= read -r row; do
    [[ -n "$row" ]] || continue
    branch="$(jq -r '.branch' <<<"$row")"
    file="$(jq -r '.file' <<<"$row")"
    defect="$(jq -r '.defectId // "（无记录）"' <<<"$row")"
    green="$(jq -r '.green' <<<"$row")"
    ec="$(jq -r '.errorClass // "none"' <<<"$row")"
    sm="$(jq -r 'if .signatureMatched == null then "n/a" else (.signatureMatched|tostring) end' <<<"$row")"
    nh="$(jq -r '.needsHumanJudgment' <<<"$row")"
    cf="$(jq -r '.confirmFix' <<<"$row")"
    reason="$(jq -r '.reason' <<<"$row")"
    if [[ "$green" == "true" ]]; then mark="绿"; else mark="红"; fi
    ev ci.case defect="$defect" file="$file" branch="$branch" green="$green" \
      errorClass="$ec" signatureMatched="$sm" needsHumanJudgment="$nh" confirmFix="$cf"
    note "  [${mark}] ${defect} ${file} — ${branch}（errorClass=${ec}，签名匹配=${sm}）：${reason}"
    if [[ "$nh" == "true" ]]; then
      note "        待判断：需要人判断是 UI 改版还是缺陷（定位失败不得一律归环境问题）"
    fi
    if [[ "$cf" == "true" ]]; then
      note "        触发 confirm-fix：devenv e2e confirm-fix ${defect}（真跑 expect=pass + 核对断言真实执行 → 摘注解转 fixed）"
    fi
    if [[ "$green" != "true" ]]; then
      local diffs
      diffs="$(jq -r '(.differences // []) | map("\(.dimension)\(if .key then ":" + .key else "" end) 入库=\(.a // "缺") 本次=\(.b // "缺")") | join("；")' <<<"$row")"
      [[ -n "$diffs" ]] && note "        签名差异：${diffs}"
    fi
  done < <(jq -c '.cases[]' <<<"$verdict")
  local missing
  missing="$(jq -r '(.missingCases // []) | map("\(.defectId)（\(.status)）缺用例 \(.specPath)") | join("；")' <<<"$verdict")"
  if [[ -n "$missing" ]]; then
    ev ci.missing_cases detail="$missing"
    note "  [红] 回归保障缺失：${missing}——用例被删/未被复现配置收集（索引一致性权威校验归 #116）"
  fi
  local orphans
  orphans="$(jq -r '(.orphanCases // []) | join("；")' <<<"$verdict")"
  if [[ -n "$orphans" ]]; then
    ev ci.orphan_cases files="$orphans"
    warn "复现轨道存在无缺陷记录背书的用例：${orphans}（索引一致性校验归 #116；判定侧只按签名/回归口径判）"
  fi
}

# --- 命令面 -------------------------------------------------------------------
cmd_ci() { # devenv ci [--run-id BASE]：起栈 → 只跑复现轨道 → 签名判定 → 拆栈
  local base=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --run-id) [[ $# -ge 2 ]] || die 2 "--run-id 需要值"; base="$2"; shift 2 ;;
      *) die 2 "未知参数：$1（用法：ci [--run-id BASE]）" ;;
    esac
  done
  [[ -n "$base" ]] || base="ci-${WT_SUFFIX}-$(date +%s)-${RANDOM}"
  e2e_run_id_validate "$base"
  if (( ${#base} > 40 )); then
    die 2 "--run-id 过长（${#base} 字符）：超出 run id 上限 40，请缩短"
  fi

  # 栈使用租约（#61）：run 全生命周期持共享租约，down/restart/migrate 不会中途拆栈
  lease_acquire "stack-$WT_SUFFIX" 120
  require_services db redis rustfs

  # 机会式回收（#113，Spec-e2e §12）：ci 启动顺手清理到期且未钉住的 run 资源 + 产物。
  # 钩子缺席（#113 未合入）时登记事件，不阻塞 ci；合入后此处即生效（调用方须已持栈租约）。
  if declare -f e2e_recycle_cleanup >/dev/null 2>&1; then
    ev ci.recycle hook="e2e_recycle_cleanup" status="invoked"
    e2e_recycle_cleanup || warn "机会式回收未完成（best-effort，不阻塞 ci）"
  else
    ev ci.recycle hook="e2e_recycle_cleanup" status="absent" hint="#113 未合入：合入后 ci 启动在此调用机会式回收"
  fi
  # 钉住到期清单（#113）：advisory——ci 不被探索钉住复核 backlog 阻塞（强制门只在 explore 侧）
  if declare -f e2e_pins_due_list >/dev/null 2>&1; then
    e2e_pins_due_list || warn "钉住到期清单输出失败（advisory，不阻塞 ci）"
  fi

  ensure_fresh_workspace
  e2e_build_image "$ENSURE_SNAPSHOT_HASH"

  e2e_derive_names "$base" "ci"
  local rid="$E2E_RUN_ID"
  E2E_ACTIVE_RUN_ID=""
  mkdir -p "$E2E_RUN_DIR" || die 4 "run 产物目录不可写：$E2E_RUN_DIR"
  e2e_admission_begin
  note "CI 复现轨道 run=${rid}：db=${E2E_DB_NAME} bucket=${E2E_BUCKET} queue=${E2E_QUEUE_NAME}（独立键空间）"
  note "只跑复现轨道（playwright.repro.config.ts）；探索轨道不进 CI。判定权在判定引擎（读结果 JSON 逐条比对入库签名）"

  e2e_connect_infra
  ev step.started target="e2e database" runId="$rid"
  e2e_db_purge
  e2e_migrate
  ev step.completed target="e2e database" runId="$rid" precondition="fresh-database+migrate-deploy+empty-bucket+empty-queue"
  e2e_stack_start

  ev step.started target="repro suite" runId="$rid" config="playwright.repro.config.ts"
  local test_rc=0
  e2e_ci_run_repro || test_rc=$?
  E2E_CI_PLAYWRIGHT_RC="$test_rc"
  ev step.completed target="repro suite" runId="$rid" playwrightExitCode="$test_rc"

  local export_rc=0
  e2e_export_artifacts || export_rc=$?
  if (( export_rc != 0 )); then
    warn "CI 产物导出失败（docker cp，退出码 ${export_rc}）：$E2E_RUN_DIR"
  fi

  # 判定（引擎权威）：Playwright 退出码只作诊断——预期失败且签名匹配时 rc≠0 仍判绿
  ev step.started target="ci signature judgment" runId="$rid"
  local judge_rc=0
  e2e_ci_judge || judge_rc=$?
  local green="false" verdict="$E2E_CI_VERDICT_JSON"
  if (( judge_rc == 0 )); then
    green="$(jq -r '.green' <<<"$verdict")"
  fi
  ev step.completed target="ci signature judgment" runId="$rid" verdict="$([[ "$green" == "true" ]] && printf 'green' || printf 'red')" engineExitCode="$judge_rc"

  local status="ok" code=0
  if (( judge_rc != 0 )) || [[ "$green" != "true" ]] || (( export_rc != 0 )); then
    status="failed"; code=4
  fi
  e2e_write_manifest "$test_rc" "$status" || warn "run.json 写入失败：$E2E_RUN_DIR/run.json"
  if (( judge_rc == 0 )); then
    e2e_ci_emit_cases "$verdict"
    # 机读判定结果（嵌套对象，#72/#116 消费）：终值事件字段均为字符串，故另发专用事件
    if (( JSON )); then
      jq -cn --arg runId "$rid" --argjson verdict "$verdict" '{event:"ci.verdict",runId:$runId,verdict:$verdict}'
    fi
  fi

  e2e_teardown
  e2e_registry_write "$status" "$code"
  E2E_ACTIVE_RUN_ID=""
  lock_release_one "$(e2e_owner_lock_name)"

  if (( judge_rc != 0 )); then
    E2E_CI_REFUSAL="${E2E_CI_REFUSAL:-判定引擎未给出结果}"
    final failed 4 runId="$rid" track=ci green=false reason="$E2E_CI_REFUSAL" artifacts="$E2E_RUN_DIR"
    die 4 "CI 判定未完成：${E2E_CI_REFUSAL}（证据：${E2E_RUN_DIR}）"
  fi
  if (( export_rc != 0 )); then
    final failed 4 runId="$rid" track=ci green=false reason=artifact-export artifacts="$E2E_RUN_DIR"
    die 4 "CI 产物导出失败（退出码 ${export_rc}）——无法留存证据，判任务失败（与 explore 同口径）"
  fi

  local summary red_cases nh_count cf_count
  summary="$(jq -c '.summary' <<<"$verdict")"
  red_cases="$(jq -r '[.cases[] | select(.green == false) | .defectId // .file] | join(",")' <<<"$verdict")"
  nh_count="$(jq -r '.summary.needsHumanJudgment' <<<"$verdict")"
  cf_count="$(jq -r '.summary.confirmFix' <<<"$verdict")"

  if [[ "$green" != "true" ]]; then
    local reason
    reason="$(jq -r '[.cases[] | select(.green == false) | "\(.defectId // .file):\(.branch)"] | join("；")' <<<"$verdict")"
    [[ -n "$reason" ]] || reason="$(jq -r '(.errors // []) | join("；")' <<<"$verdict")"
    [[ -n "$reason" ]] || reason="回归保障缺失（graduated/fixed 记录无对应用例结果）"
    note "CI 判红 = **任务失败**（质量门未过），不是探索发现产出语义：先读证据判读，再动手。"
    if [[ "$cf_count" != "0" ]]; then
      note "预期失败却通过（缺陷可能已修复）→ 真跑验证后摘注解：devenv e2e confirm-fix <ID>"
    fi
    if [[ "$nh_count" != "0" ]]; then
      note "定位失败用例带「待判断」标记：需要人判断是 UI 改版还是缺陷（不得一律归环境问题）"
    fi
    note "证据：${E2E_RUN_DIR}/（results.json / ci-verdict.json / trace / html-report / logs / run.json）"
    final failed 4 runId="$rid" track=ci green=false reason="$reason" redCases="$red_cases" \
      needsHumanJudgment="$nh_count" confirmFix="$cf_count" artifacts="$E2E_RUN_DIR" summary="$summary"
    exit 4
  fi

  note "CI 判绿（run=${rid}）：全部用例通过或预期失败且签名匹配（判定引擎逐条比对入库签名，非裸 expected-fail 语义）"
  note "证据：${E2E_RUN_DIR}/（results.json / ci-verdict.json / run.json）"
  final ok 0 runId="$rid" track=ci green=true artifacts="$E2E_RUN_DIR" \
    database="$E2E_DB_NAME" bucket="$E2E_BUCKET" queue="$E2E_QUEUE_NAME" summary="$summary"
}