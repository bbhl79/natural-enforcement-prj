# shellcheck shell=bash
# ============================================================================
# e2e graduate 毕业转写与真跑校验落账（#110；被 devenv/devenv source，不直接执行）
#
# Spec-e2e §6 毕业事务 / §7 失败签名闭环 / ADR 双轨 §4/§5：
#   `devenv e2e graduate <ID> [--fixed]` 把 reported 缺陷转写为复现轨道用例并落账。
#   本票**一段式原子落账**（两段式确认令牌归 #111；transcribe→commit 边界已为其留位）。
#
# 三段式（决策在容器内纯引擎，落盘在宿主原子应用；镜像 #109 report 编排）：
#   ① graduate transcribe  只读事实源：状态机预检 + 转写 → 数据线 + V 校验载荷（零落盘）
#   ② 宿主真跑一次        per-run 隔离栈（#70 机制）内用 verify 形态跑独立 verify 配置，
#                         导出 verify-results.json → graduate judge **两方向核对证据真实执行**
#                         （fail=预期断言失败非环境错误；pass=断言真跑非空转）+ 复现配置收集核对
#   ③ graduate commit     携实测签名/runId → 写锁内重预检 → 用例 + 记录 + 缓存同一事务原子应用
#
# 判定不符 → **exit 9 零落盘**；前置健康检查失败 → 环境错误（3/5，v1 归因盲区接受）。
# 状态机：reported→graduated（expected-fail 带签名）；fixImmediate 生来绿→fixed。
# 重复毕业/退役后毕业 → 8；未知 ID/非法记录 → 10；草稿不可转正 → 8。
# **任一步失败工作区全量还原**（op 原子应用）；**不自动 commit**（测试与记录同一 commit 由人合入）。
# 毕业**不改任何 CI 文件**——目录约定 + 独立 repro/verify 配置使双轨自动生效。
#
# 并发：真跑运行期持 stack-<wt> **共享租约** + e2e-owner/e2e-admit（与 explore/replay/report
#   同口径）；落账持 e2e-lifecycle-<wt> **排他写锁**（取锁到 op 应用结束同一临界区）。
#   锁序：stack 租约 → lifecycle 写锁（无反向持有者，故无环）。
#
# 退出码：0 毕业成功 | 2 用法 | 3 环境未就绪 | 4 任务失败（容器/落盘/收集）| 5 超时 |
#   6 锁/租约冲突 | 8 状态转移/前置不符（零落盘）| 9 真跑判定不符（零落盘）| 10 缺陷不存在/schema。
# ============================================================================

E2E_GRAD_OPS=""            # commit 引擎协议输出临时文件
E2E_GRAD_REFUSAL=""        # 拒绝原因（人类可读）
E2E_GRAD_MODE=""           # mechanical | promote | draft
E2E_GRAD_EXPECT=""         # fail | pass（机械/转正）
E2E_GRAD_FIXED="0"         # fixImmediate 旗标
E2E_GRAD_SPEC_REL=""       # 正式用例相对路径
E2E_GRAD_DRAFT_REL=""      # 草稿相对路径
E2E_GRAD_ASSERTION_ID=""   # 预期断言标识（repro 身份）
E2E_GRAD_REQ_METHOD=""     # 反例请求方法（回执核对）
E2E_GRAD_REQ_PATH=""       # 反例请求路径
E2E_GRAD_EXPECT_STATUS=""  # 派生期望状态码（空 = 回落 <500）
E2E_GRAD_TITLE=""          # 缺陷标题（留痕）
E2E_GRAD_RECORD_SHA=""     # 记录绑定哈希（transcribe↔commit）
E2E_GRAD_VERIFY_B64=""     # verify 形态字节
E2E_GRAD_FINAL_B64=""      # final 形态字节
E2E_GRAD_DRAFT_B64=""      # 草稿骨架字节
E2E_GRAD_VID=""            # V 载荷 id 数字段
E2E_GRAD_VEXPECT=""        # V 载荷 expect
E2E_GRAD_VB64=""           # V 载荷字节
E2E_GRAD_SIGNATURE="null"  # 真跑产出的失败签名（rebased；判定相符时非 null）
E2E_GRAD_VERDICT_JSON="null" # 真跑判定证据（单行紧凑 JSON，留痕/终值）

# --- commit 引擎桥：树 tar + 载荷同一 stdin 通道（镜像 #109 report 桥）-----------
# commit 既需事实源树（状态机/记录绑定/位占用重预检 + 缓存重建）又需实测证据载荷，
# 故载荷作为 tar 成员 `.graduate-payload.json` 与树同批只读进容器，解包后以该成员为
# stdin exec 引擎（--root 指向解包目录）。无 bind 架构的读取通道语义不变。
e2e_graduate_cli() { # <payload-file> <args...> → 引擎退出码（协议输出入 $E2E_GRAD_OPS）
  local payload="$1"; shift
  [[ -n "${WS_IMAGE_EFFECTIVE:-}" ]] || die 3 "graduate 引擎需要 workspace 镜像（先 ensure_fresh_workspace）"
  local tarfile stagedir p
  tarfile="$(mktemp)" || die 4 "无法创建 graduate 树 tar 临时文件"
  stagedir="$(mktemp -d)" || { rm -f "$tarfile"; die 4 "无法创建 graduate 载荷暂存目录"; }
  if ! cp "$payload" "$stagedir/.graduate-payload.json"; then
    rm -rf "$stagedir"; rm -f "$tarfile"; die 4 "graduate 载荷暂存失败：$payload"
  fi
  local -a tar_paths=()
  for p in defects replay tests "$E2E_LIFECYCLE_REGISTRY"; do
    if [[ -e "$E2E_LIFECYCLE_DIR/$p" ]]; then tar_paths+=("$p"); fi
  done
  if (( ${#tar_paths[@]} > 0 )); then
    (cd "$E2E_LIFECYCLE_DIR" && tar -cf "$tarfile" "${tar_paths[@]}") \
      || { rm -rf "$stagedir"; rm -f "$tarfile"; die 4 "graduate 事实源树打包失败"; }
  else
    tar -cf "$tarfile" -T /dev/null \
      || { rm -rf "$stagedir"; rm -f "$tarfile"; die 4 "graduate 空树打包失败"; }
  fi
  (cd "$stagedir" && tar -rf "$tarfile" .graduate-payload.json) \
    || { rm -rf "$stagedir"; rm -f "$tarfile"; die 4 "graduate 载荷入 tar 失败"; }
  rm -rf "$stagedir"
  E2E_GRAD_OPS="$(mktemp)"
  local inner='mkdir -p /tmp/in && tar -x -C /tmp/in && exec node /workspace/apps/e2e/dist/main.js --root /tmp/in "$@" < /tmp/in/.graduate-payload.json'
  local rc=0
  compose run --rm -T tools bash -c "$inner" _ "$@" < "$tarfile" > "$E2E_GRAD_OPS" || rc=$?
  rm -f "$tarfile"
  return "$rc"
}

# --- ① transcribe：只读事实源 → 数据线 + V 载荷（零落盘）-----------------------
e2e_graduate_transcribe() { # <id> <fixed:0|1> → 0 计划入 E2E_GRAD_* / 非 0 拒绝码
  local id="$1" fixed="$2" rc=0
  E2E_GRAD_REFUSAL=""
  local -a targs=(graduate transcribe "$id")
  [[ "$fixed" == "1" ]] && targs+=(--fixed)
  e2e_lifecycle_cli "${targs[@]}" || rc=$?
  local ops="$E2E_LIFECYCLE_OPS"
  # 先捕获 rc 再判协议（set -e 不吞 END 诊断）：无 END = 容器/构建问题
  if (( rc != 0 )) && ! e2e_lifecycle_ops_has_end "$ops"; then
    rm -f "$ops"
    E2E_GRAD_REFUSAL="graduate 引擎异常退出（exit ${rc}，无 END 行——容器/构建问题？）"
    return 4
  fi
  local endline
  endline="$(e2e_lifecycle_ops_end "$ops")"
  if [[ -n "$endline" ]]; then
    local _t status code msg
    IFS=$'\t' read -r _t status code msg <<<"$endline"
    if [[ "$status" != "ok" ]]; then
      rm -f "$ops"
      E2E_GRAD_REFUSAL="${msg:-graduate 引擎拒绝（无消息）}"
      if [[ ! "$code" =~ ^[0-9]+$ ]] || (( code == 0 )); then code=8; fi
      return "$code"
    fi
  fi
  # 数据线 → 全局；V 载荷 → 全局（宿主真跑据此驱动）
  local data line k v
  data="$(e2e_lifecycle_data "$ops")"
  E2E_GRAD_MODE=""; E2E_GRAD_EXPECT=""; E2E_GRAD_FIXED="0"; E2E_GRAD_SPEC_REL=""
  E2E_GRAD_DRAFT_REL=""; E2E_GRAD_ASSERTION_ID=""; E2E_GRAD_REQ_METHOD=""; E2E_GRAD_REQ_PATH=""
  E2E_GRAD_EXPECT_STATUS=""; E2E_GRAD_TITLE=""; E2E_GRAD_RECORD_SHA=""
  E2E_GRAD_VERIFY_B64=""; E2E_GRAD_FINAL_B64=""; E2E_GRAD_DRAFT_B64=""
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    IFS=$'\t' read -r k v <<<"$line"
    case "$k" in
      MODE) E2E_GRAD_MODE="$v" ;;
      EXPECT) E2E_GRAD_EXPECT="$v" ;;
      FIXED) E2E_GRAD_FIXED="$v" ;;
      SPEC_REL) E2E_GRAD_SPEC_REL="$v" ;;
      DRAFT_REL) E2E_GRAD_DRAFT_REL="$v" ;;
      ASSERTION_ID) E2E_GRAD_ASSERTION_ID="$v" ;;
      REQUEST_METHOD) E2E_GRAD_REQ_METHOD="$v" ;;
      REQUEST_PATH) E2E_GRAD_REQ_PATH="$v" ;;
      EXPECT_STATUS) E2E_GRAD_EXPECT_STATUS="$v" ;;
      TITLE) E2E_GRAD_TITLE="$v" ;;
      RECORD_SHA) E2E_GRAD_RECORD_SHA="$v" ;;
      VERIFY_B64) E2E_GRAD_VERIFY_B64="$v" ;;
      FINAL_B64) E2E_GRAD_FINAL_B64="$v" ;;
      DRAFT_B64) E2E_GRAD_DRAFT_B64="$v" ;;
    esac
  done <<<"$data"
  local vline
  vline="$(awk -F'\t' '$1=="V"{print; exit}' "$ops")"
  rm -f "$ops"
  if [[ -n "$vline" ]]; then
    local _t
    IFS=$'\t' read -r _t E2E_GRAD_VID E2E_GRAD_VEXPECT E2E_GRAD_VB64 <<<"$vline"
  fi
  if [[ -z "$E2E_GRAD_MODE" || -z "$E2E_GRAD_RECORD_SHA" ]]; then
    E2E_GRAD_REFUSAL="graduate 转写计划不完整（缺 MODE/RECORD_SHA——引擎协议异常）"
    return 4
  fi
  return 0
}

# --- ② 真跑：verify 形态注入执行器 → 独立 verify 配置真跑一次 → 导出结果 ---------
# 复用 #106 V 载荷机制（宿主 .verify-run 生成 → tar 注入执行器 overlay → verify 配置），
# 但毕业需要**证据反馈**（签名写入记录），故由本编排驱动真跑 + 导出 + judge，再 commit。
e2e_graduate_verify_run() { # → 0 真跑完成（结果已导出）/ 非 0 环境错误码
  local vid="$E2E_GRAD_VID" b64="$E2E_GRAD_VB64"
  [[ -n "$vid" && -n "$b64" ]] || { E2E_GRAD_REFUSAL="缺 V 校验载荷（转写协议异常）"; return 4; }
  # 前置健康检查（v1 失败归因靠前置健康 + 日志判读，Spec-e2e 风险节）：环境未就绪归 3/5
  e2e_wait_healthy api 120
  local tmpd="$E2E_LIFECYCLE_DIR/.verify-run"
  rm -rf "$tmpd"
  mkdir -p "$tmpd" || { E2E_GRAD_REFUSAL="校验运行临时目录不可写：$tmpd"; return 4; }
  if ! printf '%s' "$b64" | openssl base64 -d -A > "$tmpd/def-$vid.verify.spec.ts" 2>/dev/null; then
    rm -rf "$tmpd"
    E2E_GRAD_REFUSAL="V 载荷 base64 解码失败（def-${vid}）"
    return 4
  fi
  ev step.started target="graduate verify-run" defect="$vid" expect="$E2E_GRAD_VEXPECT" runId="$E2E_ACTIVE_RUN_ID"
  local rc=0
  (cd "$tmpd" && tar -cf - .) \
    | e2e_compose run --rm -T e2e bash -c \
      'mkdir -p /workspace/apps/e2e/.verify-run && tar -x -C /workspace/apps/e2e/.verify-run && cd /workspace/apps/e2e && pnpm --filter @ne/e2e exec playwright test --config=playwright.verify.config.ts' >&2 || rc=$?
  rm -rf "$tmpd"
  E2E_LIFECYCLE_TASK_RC="$rc"
  # 导出产物（verify-results.json 全量结果 → 签名提取与判定）；导出失败 = 无证据
  local export_rc=0
  e2e_export_artifacts || export_rc=$?
  if (( export_rc != 0 )); then
    E2E_GRAD_REFUSAL="校验运行产物导出失败（exit ${export_rc}）——无法留存证据：$E2E_RUN_DIR"
    return 4
  fi
  if [[ ! -f "$E2E_RUN_DIR/verify-results.json" ]]; then
    E2E_GRAD_REFUSAL="校验运行未产出 verify-results.json（执行器/配置异常？）——无证据不得判定"
    return 4
  fi
  return 0
}

# --- ② judge：两方向核对证据真实执行（纯引擎 judgeVerifyRun）--------------------
e2e_graduate_judge() { # → 0 判定相符（签名入 E2E_GRAD_SIGNATURE）/ 9 不符 / 非 0 其它
  local payload verdict rc=0
  payload="$(mktemp)" || { E2E_GRAD_REFUSAL="无法创建 judge 载荷临时文件"; return 4; }
  local es="null"
  [[ -n "$E2E_GRAD_EXPECT_STATUS" ]] && es="$E2E_GRAD_EXPECT_STATUS"
  jq -cn --argjson results "$(cat "$E2E_RUN_DIR/verify-results.json")" \
    --arg expect "$E2E_GRAD_EXPECT" --arg specRel "$E2E_GRAD_SPEC_REL" \
    --arg assertionId "$E2E_GRAD_ASSERTION_ID" --arg method "$E2E_GRAD_REQ_METHOD" \
    --arg path "$E2E_GRAD_REQ_PATH" --argjson es "$es" \
    '{results:$results,expect:$expect,specRel:$specRel,assertionId:$assertionId,
      request:{method:$method,path:$path},expectStatus:$es}' > "$payload" \
    || { rm -f "$payload"; E2E_GRAD_REFUSAL="judge 载荷装配失败"; return 4; }
  e2e_signature_query "$payload" graduate judge || rc=$?
  rm -f "$payload"
  if (( rc != 0 )); then
    E2E_GRAD_REFUSAL="真跑判定引擎拒绝（exit ${rc}）：${E2E_SIG_REFUSAL}"
    return "$rc"
  fi
  verdict="$(printf '%s\n' "$E2E_SIG_DATA" | awk -F'\t' '$1=="VERDICT"{print $2}')"
  if [[ -z "$verdict" ]]; then
    E2E_GRAD_REFUSAL="判定引擎未输出 VERDICT 数据线（协议通道被污染？）"
    return 4
  fi
  E2E_GRAD_VERDICT_JSON="$verdict"
  local ok kind reason
  ok="$(printf '%s' "$verdict" | jq -r '.ok')"
  kind="$(printf '%s' "$verdict" | jq -r '.verdict')"
  reason="$(printf '%s' "$verdict" | jq -r '.reason')"
  E2E_GRAD_SIGNATURE="$(printf '%s' "$verdict" | jq -c '.signature // null')"
  ev step.completed target="graduate verify-run" defect="$E2E_GRAD_VID" expect="$E2E_GRAD_EXPECT" \
    verdict="$kind" executed="$(printf '%s' "$verdict" | jq -r '.executed')" taskRc="$E2E_LIFECYCLE_TASK_RC"
  if [[ "$ok" != "true" ]]; then
    E2E_GRAD_REFUSAL="毕业校验运行判定不符（expect=${E2E_GRAD_EXPECT}，verdict=${kind}）：${reason}——工作区零改动（全有或全无）"
    return 9
  fi
  return 0
}

# --- ② 收集核对：final 用例被复现配置收集（毕业不改 CI 文件，只验证收集）---------
e2e_graduate_collection_check() { # → 0 已收集 / 4 未收集
  local stagedir rc=0
  stagedir="$(mktemp -d)" || { E2E_GRAD_REFUSAL="无法创建收集核对暂存目录"; return 4; }
  local fname
  fname="$(basename "$E2E_GRAD_SPEC_REL")"
  if ! printf '%s' "$E2E_GRAD_FINAL_B64" | openssl base64 -d -A > "$stagedir/$fname" 2>/dev/null; then
    rm -rf "$stagedir"; E2E_GRAD_REFUSAL="final 用例字节解码失败（收集核对）"; return 4
  fi
  # 注入执行器 overlay 的复现轨道位 → repro 配置 --list（只收集不真跑，无需服务）
  (cd "$stagedir" && tar -cf - "$fname") \
    | e2e_compose run --rm -T e2e bash -c \
      'mkdir -p /workspace/apps/e2e/tests/repro && tar -x -C /workspace/apps/e2e/tests/repro && cd /workspace/apps/e2e && pnpm --filter @ne/e2e exec playwright test --config=playwright.repro.config.ts --list' \
      > "$E2E_RUN_DIR/repro-list.out" 2> "$E2E_RUN_DIR/repro-list.err" || rc=$?
  rm -rf "$stagedir"
  if (( rc != 0 )); then
    E2E_GRAD_REFUSAL="复现配置收集核对失败（exit ${rc}）：$(tail -3 "$E2E_RUN_DIR/repro-list.err" 2>/dev/null)"
    return 4
  fi
  if ! grep -q "$fname" "$E2E_RUN_DIR/repro-list.out"; then
    E2E_GRAD_REFUSAL="毕业用例未被复现配置收集：$fname（repro 配置 testDir/testIgnore 异常？）"
    return 4
  fi
  ev step.completed target="graduate collection" defect="$E2E_GRAD_VID" spec="$E2E_GRAD_SPEC_REL" collected="true"
  return 0
}

# --- ③ commit：写锁单一临界区 → 引擎重预检 + 落账 op → 宿主原子应用 --------------
e2e_graduate_commit() { # <payload-file> → 0 已落账 / 非 0 拒绝码
  local payload="$1" rc=0
  E2E_GRAD_REFUSAL=""
  e2e_lifecycle_write_lock
  e2e_graduate_cli "$payload" graduate commit || rc=$?
  local ops="$E2E_GRAD_OPS"
  if (( rc != 0 )) && ! e2e_lifecycle_ops_has_end "$ops"; then
    rm -f "$ops"
    E2E_GRAD_REFUSAL="graduate 引擎异常退出（exit ${rc}，无 END 行——容器/构建问题？）"
    return 4
  fi
  local apply_rc=0
  e2e_ops_apply "$ops" || apply_rc=$?
  rm -f "$ops"
  if (( apply_rc != 0 )); then E2E_GRAD_REFUSAL="$E2E_LIFECYCLE_REFUSAL"; fi
  return "$apply_rc"
}

# --- 命令面 -------------------------------------------------------------------
cmd_e2e_graduate() { # e2e graduate <DEF-NNNN> [--fixed] [--run-id BASE] [--by WHO]
  local id="" fixed=0 base="" by=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --fixed) fixed=1; shift ;;
      --run-id) base="${2:?--run-id 需要值}"; shift 2 ;;
      --by) by="${2:?--by 需要值}"; shift 2 ;;
      -*) die 2 "未知参数：$1（用法：e2e graduate <DEF-NNNN> [--fixed] [--run-id BASE] [--by WHO]）" ;;
      *)
        [[ -z "$id" ]] || die 2 "多余参数：$1（用法：e2e graduate <DEF-NNNN> [--fixed]）"
        id="$1"; shift ;;
    esac
  done
  [[ -n "$id" ]] || die 2 "缺 ID（用法：e2e graduate <DEF-NNNN> [--fixed] [--run-id BASE] [--by WHO]）"
  [[ "$id" =~ ^DEF-[0-9]{4}$ ]] || die 2 "ID 格式应为 DEF-NNNN：$id"
  [[ -n "$by" ]] || by="${NE_AGENT:-${USER:-unknown}}"

  # 1) 栈使用租约 + 共享基础设施 + 镜像（真跑全生命周期持租约，#61）
  lease_acquire "stack-$WT_SUFFIX" 120
  require_services db redis rustfs
  ensure_fresh_workspace
  e2e_build_image "$ENSURE_SNAPSHOT_HASH"

  # 2) 转写（只读事实源；状态机/前置不符 → 8，未知 ID → 10，零资源创建）
  local tr_rc=0
  e2e_graduate_transcribe "$id" "$fixed" || tr_rc=$?
  if (( tr_rc != 0 )); then
    final failed "$tr_rc" reason="$E2E_GRAD_REFUSAL" defectId="$id"
    die "$tr_rc" "$E2E_GRAD_REFUSAL"
  fi
  local mode="$E2E_GRAD_MODE"
  note "毕业 ${id}：${E2E_GRAD_TITLE}（mode=${mode}，操作者 ${by}）"

  local at run_id="" signature="null" verdict_json="null"
  at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  # 3) 草稿区骨架：无真跑（CI 不收集），直接落账（状态保持 reported）
  if [[ "$mode" == "draft" ]]; then
    local draft_payload rc=0
    draft_payload="$(mktemp)" || die 4 "无法创建草稿落账载荷临时文件"
    jq -cn --arg id "$id" --arg by "$by" --arg at "$at" --arg recordSha "$E2E_GRAD_RECORD_SHA" \
      --arg specRel "tests/repro/def-${id:4:4}.spec.ts" --arg draftRel "$E2E_GRAD_DRAFT_REL" \
      --arg draftB64 "$E2E_GRAD_DRAFT_B64" \
      '{id:$id,mode:"draft",fixed:false,by:$by,at:$at,recordSha:$recordSha,specRel:$specRel,draftRel:$draftRel,draftB64:$draftB64}' \
      > "$draft_payload" || { rm -f "$draft_payload"; die 4 "草稿落账载荷装配失败"; }
    e2e_graduate_commit "$draft_payload" || rc=$?
    rm -f "$draft_payload"
    if (( rc != 0 )); then
      final failed "$rc" reason="$E2E_GRAD_REFUSAL" defectId="$id" mode=draft
      die "$rc" "$E2E_GRAD_REFUSAL"
    fi
    ev step.completed target="graduate" defect="$id" mode=draft verdict="draft-created"
    final ok 0 defectId="$id" mode=draft defectStatus=reported draftPath="apps/e2e/$E2E_GRAD_DRAFT_REL" \
      hint="草稿骨架已生成（CI 不收集，文件头链 reported 缺陷）：补完断言后重跑 graduate 转正；不自动 commit"
    note "草稿区：apps/e2e/$E2E_GRAD_DRAFT_REL（补完断言 + 执行回执后重跑 devenv e2e graduate $id 转正）"
    return 0
  fi

  # 4) 机械直通 / 草稿转正：per-run 隔离栈真跑一次（verify 形态，独立配置）
  [[ -n "$base" ]] || base="grad-${WT_SUFFIX}-$(date +%s)-${RANDOM}"
  e2e_run_id_validate "$base"
  if (( ${#base} > 40 )); then
    die 2 "--run-id 过长（${#base} 字符）：超出 run id 上限 40，请缩短"
  fi
  run_id="$base"
  e2e_derive_names "$run_id" "graduate"
  E2E_ACTIVE_RUN_ID=""
  mkdir -p "$E2E_RUN_DIR" || die 4 "run 产物目录不可写：$E2E_RUN_DIR"
  e2e_admission_begin
  note "毕业校验运行：run=${run_id} db=${E2E_DB_NAME} bucket=${E2E_BUCKET} queue=${E2E_QUEUE_NAME}（独立键空间，前置状态明确）"
  e2e_connect_infra
  ev step.started target="e2e database" runId="$run_id"
  e2e_db_purge
  e2e_migrate
  ev step.completed target="e2e database" runId="$run_id" precondition="fresh-database+migrate-deploy+empty-bucket+empty-queue"
  e2e_stack_start

  # 真跑 + 判定 + 收集核对（任一不符 → 零落盘；环境错误保持各自码段）
  local run_rc=0 judge_rc=0 coll_rc=0
  e2e_graduate_verify_run || run_rc=$?
  if (( run_rc == 0 )); then
    e2e_graduate_judge || judge_rc=$?
  fi
  if (( run_rc == 0 && judge_rc == 0 )); then
    e2e_graduate_collection_check || coll_rc=$?
  fi
  signature="$E2E_GRAD_SIGNATURE"
  verdict_json="${E2E_GRAD_VERDICT_JSON:-null}"

  # 运行清单 + 回收（真跑证据留存 gitignored 证据区；判定不符也留证据供判读）
  local status="ok" code=0
  if (( run_rc != 0 )); then status="failed"; code="$run_rc"
  elif (( judge_rc != 0 )); then status="failed"; code="$judge_rc"
  elif (( coll_rc != 0 )); then status="failed"; code="$coll_rc"; fi
  e2e_write_manifest "$E2E_LIFECYCLE_TASK_RC" "$status" || warn "run.json 写入失败：$E2E_RUN_DIR/run.json"
  e2e_teardown
  e2e_registry_write "$status" "$code"
  E2E_ACTIVE_RUN_ID=""
  lock_release_one "$(e2e_owner_lock_name)"

  local fail_rc=0
  if (( run_rc != 0 )); then fail_rc="$run_rc"; E2E_GRAD_REFUSAL="${E2E_GRAD_REFUSAL:-校验运行环境错误}"
  elif (( judge_rc != 0 )); then fail_rc="$judge_rc"
  elif (( coll_rc != 0 )); then fail_rc="$coll_rc"; fi
  if (( fail_rc != 0 )); then
    ev step.completed target="graduate" defect="$id" mode="$mode" verdict="refused" exitCode="$fail_rc"
    final failed "$fail_rc" reason="$E2E_GRAD_REFUSAL" defectId="$id" mode="$mode" runId="$run_id"
    note "证据：.artifacts/e2e/${run_id}/（verify-results.json/repro-list.out/run.json/logs/）"
    die "$fail_rc" "$E2E_GRAD_REFUSAL"
  fi

  # 5) 落账（生命周期写锁临界区；携实测签名/runId → 用例 + 记录 + 缓存同一事务）
  local commit_payload rc=0
  commit_payload="$(mktemp)" || die 4 "无法创建毕业落账载荷临时文件"
  local fixed_bool="false"; [[ "$E2E_GRAD_FIXED" == "1" ]] && fixed_bool="true"
  jq -cn --arg id "$id" --arg mode "$mode" --argjson fixed "$fixed_bool" --arg by "$by" --arg at "$at" \
    --arg runId "$run_id" --argjson signature "$signature" --arg recordSha "$E2E_GRAD_RECORD_SHA" \
    --arg specRel "$E2E_GRAD_SPEC_REL" --arg draftRel "$E2E_GRAD_DRAFT_REL" --arg finalB64 "$E2E_GRAD_FINAL_B64" \
    '{id:$id,mode:$mode,fixed:$fixed,by:$by,at:$at,runId:$runId,signature:$signature,recordSha:$recordSha,specRel:$specRel,draftRel:$draftRel,finalB64:$finalB64}' \
    > "$commit_payload" || { rm -f "$commit_payload"; die 4 "毕业落账载荷装配失败"; }
  ev step.started target="graduate commit" defect="$id" mode="$mode"
  e2e_graduate_commit "$commit_payload" || rc=$?
  rm -f "$commit_payload"
  if (( rc != 0 )); then
    ev step.completed target="graduate commit" defect="$id" verdict="refused" exitCode="$rc"
    final failed "$rc" reason="$E2E_GRAD_REFUSAL" defectId="$id" mode="$mode" runId="$run_id"
    die "$rc" "$E2E_GRAD_REFUSAL"
  fi

  # 6) 运行登记册关联（落账成功后才写：判定不符零落盘，亦不留缺陷关联）
  local reg="$E2E_REGISTRY_DIR/$run_id.json" tmp
  if [[ -f "$reg" ]]; then
    tmp="$E2E_REGISTRY_DIR/.$run_id.$$.tmp"
    if jq --arg id "$id" '. + {defectId:$id, graduateRole:"verify-run"}' "$reg" > "$tmp" 2>/dev/null; then
      mv "$tmp" "$reg"
    else rm -f "$tmp"; warn "运行登记册关联写入失败（跳过）：$reg"; fi
  fi

  local new_status="graduated"; [[ "$E2E_GRAD_FIXED" == "1" ]] && new_status="fixed"
  ev step.completed target="graduate commit" defect="$id" mode="$mode" verdict="graduated" status="$new_status"
  ev step.completed target="graduate" defect="$id" mode="$mode" verdict="graduated" status="$new_status"
  final ok 0 defectId="$id" mode="$mode" defectStatus="$new_status" runId="$run_id" \
    specPath="apps/e2e/$E2E_GRAD_SPEC_REL" recordPath="apps/e2e/defects/${id}.json" \
    hint="已毕业 ${id}（${new_status}）：用例 + 记录同一 commit 入库（由人合入）；毕业不改 CI 文件，复现配置自动收集"
  note "毕业落账：${id} → ${new_status}（${mode}）；用例 apps/e2e/$E2E_GRAD_SPEC_REL"
  note "失败签名经 verify-run 产生并写入 graduation（CI #112 比对同一份）；证据 .artifacts/e2e/${run_id}/"
  note "不自动 commit：测试与缺陷记录同一 commit 由人合入（修复 PR 顺带毕业走 --fixed）"
}