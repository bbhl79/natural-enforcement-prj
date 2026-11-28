# shellcheck shell=bash
# ============================================================================
# e2e confirm-fix —— 修复确认闭环（#112；被 devenv/devenv source，不直接执行）
#
# Spec-e2e §7「confirm-fix：真跑验证（expect=pass，核对断言真实执行）→ 摘注解转 fixed」
# / ADR 双轨 §5：`devenv e2e confirm-fix <ID>` 把 graduated（预期失败）缺陷转入常绿回归。
#
# 三段式（决策在容器内纯引擎，落盘在宿主原子应用；镜像 #110 graduate 编排）：
#   ① confirm-fix plan <ID>   只读事实源：状态机预检（仅 graduated）+ 用例在场 + 注解
#                             恰一行 → 摘除预期失败行（**精确行匹配**，非正则改写）产
#                             verify 形态 + V 载荷（expect=pass）；零落盘
#   ② 宿主真跑一次            per-run 隔离栈内用 verify 形态跑独立 verify 配置，导出
#                             verify-results.json → graduate judge（#110 同一判定器）
#                             **expect=pass 方向核对证据真实执行**：真通过（unexpected=0）
#                             且执行回执在场（断言真实行使被测路径，非空转）
#   ③ confirm-fix commit      写锁内重预检（状态/记录绑定哈希/摘除后字节与真跑字节一致）
#                             → 用例（摘注解）+ 记录（status=fixed + fix）+ 缓存同一事务
#
# 判定不符 → **exit 9 零落盘**；前置健康检查失败 → 环境错误（3/5）。
# 状态机：仅 graduated 可确认修复；reported/fixed/retired → 8；未知 ID/用例缺失 → 10。
# **任一步失败工作区全量还原**；**不自动 commit**（用例与记录同一 commit 由人合入）。
# 修复本体（应用代码 + 单测）不在本命令内——本命令只验证修复并摘注解（#117 项 8）。
#
# 并发：真跑运行期持 stack-<wt> **共享租约** + e2e-owner/e2e-admit；落账持
#   e2e-lifecycle-<wt> **排他写锁**（取锁到 op 应用结束同一临界区）。
#   锁序：stack 租约 → lifecycle 写锁（无反向持有者，故无环）。
#
# 退出码：0 确认成功 | 2 用法 | 3 环境未就绪 | 4 任务失败（容器/落盘/导出）| 5 超时 |
#   6 锁/租约冲突 | 8 状态转移/前置不符（零落盘）| 9 真跑判定不符（零落盘）| 10 缺陷不存在/用例缺失。
# ============================================================================

E2E_CF_REFUSAL=""          # 拒绝原因（人类可读）
E2E_CF_SPEC_REL=""         # 复现轨道用例相对路径
E2E_CF_ASSERTION_ID=""     # 预期断言标识（repro 身份）
E2E_CF_REQ_METHOD=""       # 反例请求方法（回执核对；非机械记录为空）
E2E_CF_REQ_PATH=""         # 反例请求路径
E2E_CF_RECORD_SHA=""       # 记录绑定哈希（plan↔commit）
E2E_CF_TITLE=""            # 缺陷标题（留痕）
E2E_CF_VERIFY_B64=""       # verify 形态字节（已摘预期失败行）
E2E_CF_FAIL_LINE=""        # 被摘除的那一行（精确行匹配留痕）
E2E_CF_VID=""              # V 载荷 id 数字段
E2E_CF_VB64=""             # V 载荷字节
E2E_CF_VERDICT_JSON="null" # 真跑判定证据（单行紧凑 JSON）
E2E_CF_TASK_RC=""          # verify 真跑 Playwright 原始退出码（诊断）

# --- ① plan：只读事实源 → 数据线 + V 载荷（零落盘）---------------------------
e2e_confirm_fix_plan() { # <id> → 0 计划入 E2E_CF_* / 非 0 拒绝码
  local id="$1" rc=0
  E2E_CF_REFUSAL=""
  e2e_lifecycle_query confirm-fix plan "$id" || rc=$?
  if (( rc != 0 )); then
    E2E_CF_REFUSAL="$E2E_LIFECYCLE_REFUSAL"
    return "$rc"
  fi
  local data line k v
  data="$E2E_LIFECYCLE_DATA"
  E2E_CF_SPEC_REL=""; E2E_CF_ASSERTION_ID=""; E2E_CF_REQ_METHOD=""; E2E_CF_REQ_PATH=""
  E2E_CF_RECORD_SHA=""; E2E_CF_TITLE=""; E2E_CF_VERIFY_B64=""; E2E_CF_FAIL_LINE=""
  E2E_CF_VID="${id:4:4}"; E2E_CF_VB64=""
  # 查询桥的数据行不含协议行（W/D/V/END 被过滤）——verify 形态字节走 VERIFY_B64 数据线，
  # V 协议行仍由引擎发射（与 graduate transcribe 同构，供协议审计）；宿主真跑用数据线。
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    IFS=$'\t' read -r k v <<<"$line"
    case "$k" in
      SPEC_REL) E2E_CF_SPEC_REL="$v" ;;
      ASSERTION_ID) E2E_CF_ASSERTION_ID="$v" ;;
      REQUEST_METHOD) E2E_CF_REQ_METHOD="$v" ;;
      REQUEST_PATH) E2E_CF_REQ_PATH="$v" ;;
      RECORD_SHA) E2E_CF_RECORD_SHA="$v" ;;
      TITLE) E2E_CF_TITLE="$v" ;;
      VERIFY_B64) E2E_CF_VERIFY_B64="$v"; E2E_CF_VB64="$v" ;;
      FAIL_LINE) E2E_CF_FAIL_LINE="$v" ;;
      *) ;;
    esac
  done <<<"$data"
  if [[ -z "$E2E_CF_SPEC_REL" || -z "$E2E_CF_RECORD_SHA" || -z "$E2E_CF_VB64" ]]; then
    E2E_CF_REFUSAL="confirm-fix 计划不完整（缺 SPEC_REL/RECORD_SHA/verify 字节——引擎协议异常）"
    return 4
  fi
  return 0
}

# --- ② 真跑：verify 形态注入执行器 → 独立 verify 配置真跑一次 → 导出结果 -------
e2e_confirm_fix_verify_run() { # → 0 真跑完成（结果已导出）/ 非 0 环境错误码
  local vid="$E2E_CF_VID" b64="$E2E_CF_VB64"
  [[ -n "$vid" && -n "$b64" ]] || { E2E_CF_REFUSAL="缺 V 校验载荷（plan 协议异常）"; return 4; }
  e2e_wait_healthy api 120
  local tmpd="$E2E_LIFECYCLE_DIR/.verify-run"
  rm -rf "$tmpd"
  mkdir -p "$tmpd" || { E2E_CF_REFUSAL="校验运行临时目录不可写：$tmpd"; return 4; }
  if ! printf '%s' "$b64" | openssl base64 -d -A > "$tmpd/def-$vid.verify.spec.ts" 2>/dev/null; then
    rm -rf "$tmpd"
    E2E_CF_REFUSAL="V 载荷 base64 解码失败（def-${vid}）"
    return 4
  fi
  ev step.started target="confirm-fix verify-run" defect="$vid" expect="pass" runId="$E2E_ACTIVE_RUN_ID"
  local rc=0
  (cd "$tmpd" && tar -cf - .) \
    | e2e_compose run --rm -T e2e bash -c \
      'mkdir -p /workspace/apps/e2e/.verify-run && tar -x -C /workspace/apps/e2e/.verify-run && cd /workspace/apps/e2e && pnpm --filter @ne/e2e exec playwright test --config=playwright.verify.config.ts' >&2 || rc=$?
  rm -rf "$tmpd"
  E2E_CF_TASK_RC="$rc"
  local export_rc=0
  e2e_export_artifacts || export_rc=$?
  if (( export_rc != 0 )); then
    E2E_CF_REFUSAL="校验运行产物导出失败（exit ${export_rc}）——无法留存证据：$E2E_RUN_DIR"
    return 4
  fi
  if [[ ! -f "$E2E_RUN_DIR/verify-results.json" ]]; then
    E2E_CF_REFUSAL="校验运行未产出 verify-results.json（执行器/配置异常？）——无证据不得判定"
    return 4
  fi
  return 0
}

# --- ② judge：expect=pass 方向核对证据真实执行（#110 同一判定器）--------------
e2e_confirm_fix_judge() { # → 0 判定相符 / 9 不符 / 非 0 其它
  local payload verdict rc=0
  payload="$(mktemp)" || { E2E_CF_REFUSAL="无法创建 judge 载荷临时文件"; return 4; }
  jq -cn --argjson results "$(cat "$E2E_RUN_DIR/verify-results.json")" \
    --arg expect "pass" --arg specRel "$E2E_CF_SPEC_REL" \
    --arg assertionId "$E2E_CF_ASSERTION_ID" --arg method "$E2E_CF_REQ_METHOD" \
    --arg path "$E2E_CF_REQ_PATH" \
    '{results:$results,expect:$expect,specRel:$specRel,assertionId:$assertionId,
      request:{method:$method,path:$path},expectStatus:null}' > "$payload" \
    || { rm -f "$payload"; E2E_CF_REFUSAL="judge 载荷装配失败"; return 4; }
  e2e_signature_query "$payload" graduate judge || rc=$?
  rm -f "$payload"
  if (( rc != 0 )); then
    E2E_CF_REFUSAL="真跑判定引擎拒绝（exit ${rc}）：${E2E_SIG_REFUSAL}"
    return "$rc"
  fi
  verdict="$(printf '%s\n' "$E2E_SIG_DATA" | awk -F'\t' '$1=="VERDICT"{print $2}')"
  if [[ -z "$verdict" ]]; then
    E2E_CF_REFUSAL="判定引擎未输出 VERDICT 数据线（协议通道被污染？）"
    return 4
  fi
  E2E_CF_VERDICT_JSON="$verdict"
  local ok kind reason executed
  ok="$(printf '%s' "$verdict" | jq -r '.ok')"
  kind="$(printf '%s' "$verdict" | jq -r '.verdict')"
  reason="$(printf '%s' "$verdict" | jq -r '.reason')"
  executed="$(printf '%s' "$verdict" | jq -r '.executed')"
  ev step.completed target="confirm-fix verify-run" defect="$E2E_CF_VID" expect="pass" \
    verdict="$kind" executed="$executed" taskRc="$E2E_CF_TASK_RC"
  if [[ "$ok" != "true" ]]; then
    E2E_CF_REFUSAL="修复确认真跑判定不符（expect=pass，verdict=${kind}）：${reason}——工作区零改动（全有或全无）"
    return 9
  fi
  return 0
}

# --- ③ commit：写锁单一临界区 → 引擎重预检 + 落账 op → 宿主原子应用 ------------
e2e_confirm_fix_commit() { # <payload-file> → 0 已落账 / 非 0 拒绝码
  local payload="$1" rc=0
  E2E_CF_REFUSAL=""
  e2e_lifecycle_write_lock
  e2e_lifecycle_payload_cli "$payload" confirm-fix commit || rc=$?
  local ops="$E2E_LIFECYCLE_OPS"
  if (( rc != 0 )) && ! e2e_lifecycle_ops_has_end "$ops"; then
    rm -f "$ops"
    E2E_CF_REFUSAL="confirm-fix 引擎异常退出（exit ${rc}，无 END 行——容器/构建问题？）"
    return 4
  fi
  local apply_rc=0
  e2e_ops_apply "$ops" || apply_rc=$?
  rm -f "$ops"
  if (( apply_rc != 0 )); then E2E_CF_REFUSAL="$E2E_LIFECYCLE_REFUSAL"; fi
  return "$apply_rc"
}

# --- 命令面 -------------------------------------------------------------------
cmd_e2e_confirm_fix() { # e2e confirm-fix <DEF-NNNN> [--run-id BASE] [--by WHO]
  local id="" base="" by=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --run-id) base="${2:?--run-id 需要值}"; shift 2 ;;
      --by) by="${2:?--by 需要值}"; shift 2 ;;
      -*) die 2 "未知参数：$1（用法：e2e confirm-fix <DEF-NNNN> [--run-id BASE] [--by WHO]）" ;;
      *)
        [[ -z "$id" ]] || die 2 "多余参数：$1（用法：e2e confirm-fix <DEF-NNNN>）"
        id="$1"; shift ;;
    esac
  done
  [[ -n "$id" ]] || die 2 "缺 ID（用法：e2e confirm-fix <DEF-NNNN> [--run-id BASE] [--by WHO]）"
  [[ "$id" =~ ^DEF-[0-9]{4}$ ]] || die 2 "ID 格式应为 DEF-NNNN：$id"
  [[ -n "$by" ]] || by="${NE_AGENT:-${USER:-unknown}}"

  # 1) 栈使用租约 + 共享基础设施 + 镜像（真跑全生命周期持租约，#61）
  lease_acquire "stack-$WT_SUFFIX" 120
  require_services db redis rustfs
  ensure_fresh_workspace
  e2e_build_image "$ENSURE_SNAPSHOT_HASH"

  # 2) plan（只读事实源；状态/前置不符 → 8，未知 ID/用例缺失 → 10，零资源创建）
  local plan_rc=0
  e2e_confirm_fix_plan "$id" || plan_rc=$?
  if (( plan_rc != 0 )); then
    final failed "$plan_rc" reason="$E2E_CF_REFUSAL" defectId="$id"
    die "$plan_rc" "$E2E_CF_REFUSAL"
  fi
  local at run_id
  at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  note "修复确认 ${id}：${E2E_CF_TITLE}（操作者 ${by}）"
  note "摘除预期失败行（精确行匹配）：${E2E_CF_FAIL_LINE}"

  # 3) per-run 隔离栈真跑一次（verify 形态 = 摘注解后的用例，独立 verify 配置）
  [[ -n "$base" ]] || base="fix-${WT_SUFFIX}-$(date +%s)-${RANDOM}"
  e2e_run_id_validate "$base"
  if (( ${#base} > 40 )); then
    die 2 "--run-id 过长（${#base} 字符）：超出 run id 上限 40，请缩短"
  fi
  run_id="$base"
  e2e_derive_names "$run_id" "confirm-fix"
  E2E_ACTIVE_RUN_ID=""
  mkdir -p "$E2E_RUN_DIR" || die 4 "run 产物目录不可写：$E2E_RUN_DIR"
  e2e_admission_begin
  note "修复确认真跑：run=${run_id} db=${E2E_DB_NAME} bucket=${E2E_BUCKET} queue=${E2E_QUEUE_NAME}（独立键空间，前置状态明确）"
  e2e_connect_infra
  ev step.started target="e2e database" runId="$run_id"
  e2e_db_purge
  e2e_migrate
  ev step.completed target="e2e database" runId="$run_id" precondition="fresh-database+migrate-deploy+empty-bucket+empty-queue"
  e2e_stack_start

  local run_rc=0 judge_rc=0
  e2e_confirm_fix_verify_run || run_rc=$?
  if (( run_rc == 0 )); then
    e2e_confirm_fix_judge || judge_rc=$?
  fi

  local status="ok" code=0
  if (( run_rc != 0 )); then status="failed"; code="$run_rc"
  elif (( judge_rc != 0 )); then status="failed"; code="$judge_rc"; fi
  e2e_write_manifest "$E2E_CF_TASK_RC" "$status" || warn "run.json 写入失败：$E2E_RUN_DIR/run.json"
  e2e_teardown
  e2e_registry_write "$status" "$code"
  E2E_ACTIVE_RUN_ID=""
  lock_release_one "$(e2e_owner_lock_name)"

  local fail_rc=0
  if (( run_rc != 0 )); then fail_rc="$run_rc"; E2E_CF_REFUSAL="${E2E_CF_REFUSAL:-校验运行环境错误}"
  elif (( judge_rc != 0 )); then fail_rc="$judge_rc"; fi
  if (( fail_rc != 0 )); then
    ev step.completed target="confirm-fix" defect="$id" verdict="refused" exitCode="$fail_rc"
    final failed "$fail_rc" reason="$E2E_CF_REFUSAL" defectId="$id" runId="$run_id"
    note "证据：.artifacts/e2e/${run_id}/（verify-results.json/run.json/logs/）"
    die "$fail_rc" "$E2E_CF_REFUSAL"
  fi

  # 4) 落账（生命周期写锁临界区；摘注解用例 + 记录 fixed + 缓存同一事务）
  local commit_payload rc=0
  commit_payload="$(mktemp)" || die 4 "无法创建修复确认落账载荷临时文件"
  jq -cn --arg id "$id" --arg by "$by" --arg at "$at" --arg runId "$run_id" \
    --arg recordSha "$E2E_CF_RECORD_SHA" --arg specRel "$E2E_CF_SPEC_REL" \
    --arg finalB64 "$E2E_CF_VERIFY_B64" --argjson verdict "$E2E_CF_VERDICT_JSON" \
    '{id:$id,by:$by,at:$at,runId:$runId,recordSha:$recordSha,specRel:$specRel,finalB64:$finalB64,verdict:$verdict}' \
    > "$commit_payload" || { rm -f "$commit_payload"; die 4 "修复确认落账载荷装配失败"; }
  ev step.started target="confirm-fix commit" defect="$id"
  e2e_confirm_fix_commit "$commit_payload" || rc=$?
  rm -f "$commit_payload"
  if (( rc != 0 )); then
    ev step.completed target="confirm-fix commit" defect="$id" verdict="refused" exitCode="$rc"
    final failed "$rc" reason="$E2E_CF_REFUSAL" defectId="$id" runId="$run_id"
    die "$rc" "$E2E_CF_REFUSAL"
  fi

  # 5) 运行登记册关联（落账成功后才写）
  local reg="$E2E_REGISTRY_DIR/$run_id.json" tmp
  if [[ -f "$reg" ]]; then
    tmp="$E2E_REGISTRY_DIR/.$run_id.$$.tmp"
    if jq --arg id "$id" '. + {defectId:$id, confirmFixRole:"verify-run"}' "$reg" > "$tmp" 2>/dev/null; then
      mv "$tmp" "$reg"
    else rm -f "$tmp"; warn "运行登记册关联写入失败（跳过）：$reg"; fi
  fi

  ev step.completed target="confirm-fix commit" defect="$id" verdict="fixed" status="fixed"
  ev step.completed target="confirm-fix" defect="$id" verdict="fixed" status="fixed"
  final ok 0 defectId="$id" defectStatus=fixed runId="$run_id" \
    specPath="apps/e2e/$E2E_CF_SPEC_REL" recordPath="apps/e2e/defects/${id}.json" \
    hint="已确认修复 ${id}（fixed）：预期失败注解已摘除，用例进入常绿回归；用例 + 记录同一 commit 入库（由人合入）；devenv ci 应真绿"
  note "修复确认落账：${id} → fixed；用例 apps/e2e/$E2E_CF_SPEC_REL（预期失败行已摘除）"
  note "进入常绿回归：此后该用例必须真通过（devenv ci 判定）；失败即红，不再有预期失败豁免"
  note "不自动 commit：用例与缺陷记录同一 commit 由人合入；证据 .artifacts/e2e/${run_id}/"
}