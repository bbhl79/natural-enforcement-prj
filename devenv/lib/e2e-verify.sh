# shellcheck shell=bash
# ============================================================================
# e2e 防降级校验聚合与退役/重排出口（#116；被 devenv/devenv source，不直接执行）
#
# Spec-e2e §8 防降级校验 / §9 退役 / §4 编号机械重排：
#   - `devenv verify` 聚合生命周期校验 INTO 既有质量门（lint/typecheck/test:unit +
#     栈租约不变）：本地与 CI **同一入口同一校验器**。违规 → exit 7 + 类别输出。
#   - diff 级（`verify --diff-base <ref>`）：用例删除/移出须伴随退役；**删缺陷记录
#     无条件红**——「删账+重排编号」洗白路径唯有此闸能抓。本地默认不跑 diff 级；
#     CI 必须带基线参数（#72 接线）。基线缺失/不可解析 → 显式错误（绝不静默跳过）。
#   - `devenv e2e retire <ID> --reason <r>`：reason 必填、同事务删用例、记录永久留档
#     （status=retired）；不设审批门——PR review 即控制点。退役后毕业被拒（exit 8）。
#   - `devenv e2e renumber`：撞号/断号机械重排为唯一连续（后合入方执行）；连带
#     spec/draft/replay 改名改引用 + 记录 id 同步 + 缓存重建。
#
# 并发：retire/renumber 持 e2e-lifecycle-<wt> 排他写锁（取锁到 op 应用结束同一临界区）；
#   verify 的生命周期校验段亦持写锁（注册表重建是写操作）。锁序：stack 租约 →
#   lifecycle 写锁（无反向持有者，故无环）。diff 级是纯 git 只读，不取锁。
#
# 退出码：0 成功 | 2 用法/基线不可解析 | 3 环境未就绪 | 4 任务失败 | 6 锁冲突 |
#   7 生命周期校验失败（索引/注解/编号/diff 级）| 8 状态转移/前置不符 | 10 缺陷不存在。
# ============================================================================

E2E_VERIFY_REFUSAL=""       # 拒绝原因（人类可读）
E2E_VERIFY_CATEGORIES=""    # 违规类别（index/annotation/numbering/…）
E2E_VERIFY_VIOLATIONS=""    # 违规明细（VIOLATION 数据线原文）

# --- 生命周期校验段：写锁内跑引擎 verify → 违规 exit 7 / 全绿重建注册表 ----------
e2e_verify_lifecycle() { # → 0 全绿（注册表已重建）/ 7 违规 / 其它拒绝码
  E2E_VERIFY_REFUSAL=""
  E2E_VERIFY_CATEGORIES=""
  E2E_VERIFY_VIOLATIONS=""
  e2e_lifecycle_write_lock
  local rc=0
  e2e_lifecycle_cli verify || rc=$?
  local ops="$E2E_LIFECYCLE_OPS"
  E2E_LIFECYCLE_TASK_RC="$rc"
  # 先捕获 rc 再判协议（set -e 不吞 END 诊断）
  if (( rc != 0 )) && ! e2e_lifecycle_ops_has_end "$ops"; then
    rm -f "$ops"
    E2E_VERIFY_REFUSAL="生命周期校验引擎异常退出（exit ${rc}，无 END 行——容器/构建问题？）"
    return 4
  fi
  local endline
  endline="$(e2e_lifecycle_ops_end "$ops")"
  # 缺 END 终值行 → 协议截断（fail-closed，review2 P13）：即便引擎 rc=0 也**不得**
  # 判全绿——「引擎说成功但没给终值」不是成功，是协议异常（exit 4）。
  if [[ -z "$endline" ]]; then
    rm -f "$ops"
    E2E_VERIFY_REFUSAL="生命周期校验引擎未输出 END 终值行（协议截断）——fail-closed，零落盘"
    return 4
  fi
  if [[ -n "$endline" ]]; then
    local _t status code msg
    IFS=$'\t' read -r _t status code msg <<<"$endline"
    if [[ "$status" != "ok" ]]; then
      # 违规数据线 → 类别输出（机器可消费）+ 人类明细 stderr
      E2E_VERIFY_VIOLATIONS="$(awk -F'\t' '$1=="VIOLATION"{print}' "$ops")"
      E2E_VERIFY_CATEGORIES="$(printf '%s\n' "$E2E_VERIFY_VIOLATIONS" | awk -F'\t' '{split($2,a,":"); print a[1]}' | LC_ALL=C sort -u | tr '\n' '/' | sed 's:/$::')"
      rm -f "$ops"
      E2E_VERIFY_REFUSAL="${msg:-生命周期校验失败}"
      if [[ ! "$code" =~ ^[0-9]+$ ]] || (( code == 0 )); then code=7; fi
      return "$code"
    fi
  fi
  # 全绿：原子应用 W 注册表（始终重建；漂移仅 WARN 由引擎 human 通道输出）
  local apply_rc=0
  e2e_ops_apply "$ops" || apply_rc=$?
  rm -f "$ops"
  if (( apply_rc != 0 )); then
    E2E_VERIFY_REFUSAL="$E2E_LIFECYCLE_REFUSAL"
    return "$apply_rc"
  fi
  return 0
}

# --- diff 级防降级（纯 git，宿主侧；原型逻辑原样搬，bash 3.2 / BSD 兼容）---------
# 路径白名单：只扫 apps/e2e/defects + apps/e2e/tests/repro。
# D 与 R*（重命名=删+增，旧路径按删处理）都过 e2e_verify_removed_path。
# 用例删除判定（review 整改 R2 对齐）：tests/repro/ 下**任意深度的任何 spec 文件**
# （bash glob * 跨 `/`——与索引层「递归收集」同口径）；编号从 basename 提取
# （合法位置是顶层 def-NNNN.spec.ts，嵌套位本就是 index:unexpected 违规对象，
# 其删除仍按 spec 用例对待——是清理不是降级，故无 id 时不红）。
e2e_verify_removed_path() { # <被删路径> → 0 合法 / 1 违规（stderr 输出原因）
  local path="$1" id st
  if [[ "$path" == apps/e2e/defects/DEF-*.json ]]; then
    printf '[devenv] ERROR: [diff] 缺陷记录被删除：%s（无条件红——缺陷记录永不删除，退役仍留档）\n' "$path" >&2
    return 1
  fi
  if [[ "$path" == apps/e2e/tests/repro/*.spec.ts ]]; then
    # bash 3.2 正则提取编号（basename；不用 grep -P，BSD grep 无 -P）
    if [[ "$path" =~ (^|/)def-([0-9]{4})\.spec\.ts$ ]]; then
      id="DEF-${BASH_REMATCH[2]}"
    else
      id=""
    fi
    if [[ -n "$id" ]]; then
      local rec="$REPO_ROOT/apps/e2e/defects/$id.json"
      # jq 读状态（不用 grep -P；jq 是白名单宿主工具）
      st="$(jq -r '.status // empty' "$rec" 2>/dev/null || true)"
      # id 对应核对（review2 P16）：被删用例 def-NNNN.spec.ts 必须对应**同号**且
      # 文件名与 record.id 一致的退役记录（编号锚=文件名，见 review2 P2）——
      # 否则「退役」只是同名巧合，不是这条用例的退役。
      local rec_id
      rec_id="$(jq -r '.id // empty' "$rec" 2>/dev/null || true)"
      if [[ "$rec_id" != "$id" ]]; then
        printf '[devenv] ERROR: [diff] 复现用例被删除/移出：%s（须伴随 retire %s；退役记录 id 不符：%s）\n' "$path" "$id" "${rec_id:-无记录}" >&2
        return 1
      fi
      if [[ "$st" != "retired" ]]; then
        printf '[devenv] ERROR: [diff] 复现用例被删除/移出：%s（须伴随 retire %s；当前状态=%s）\n' "$path" "$id" "${st:-无记录}" >&2
        return 1
      fi
    fi
  fi
  return 0
}

# --- 重命名解析（review2 P3）：R* 分支解析**新路径** --------------------------
# 机械重排（renumber）= 记录文件改名 + 记录 id 同步改写（编号的锚是文件名，见
# review2 P2）+ 用例文件改名 + specPath/签名同步改写。旧口径「R* 一律按旧路径
# 删除处理」让**任何真实重排在 CI 必红**（本地 verify 绿、PR 基线 diff 级红），
# 直接堵死 Spec §4「撞号由后合入方机械重排」。
#
# 放行条件（两条都须满足）：
#   1) 新路径在 **HEAD 存在**，且落在白名单**规范形态**：
#      defects/DEF-NNNN.json 或 tests/repro/def-NNNN.spec.ts（顶层）；
#   2) 新路径**自洽**（P2 绑定）：缺陷记录的新文件名编号 == 记录内 id；
#      用例文件的新文件名编号 == 文件头 defect 链接 id。
# 任一不满足 → 回落按「旧路径删除」判定（删记录无条件红 / 删用例须伴随退役），
# 即：把记录移出白名单、挪进嵌套目录、或改名却不同步改 id，都仍然红。
e2e_verify_renamed_path() { # <旧路径> <新路径> → 0 判为改名放行 / 1 不放行
  local old="$1" new="$2" fileid id
  [[ -n "$new" ]] || return 1
  case "$new" in
    apps/e2e/defects/DEF-[0-9][0-9][0-9][0-9].json) fileid="$(basename "$new" .json)" ;;
    apps/e2e/tests/repro/def-[0-9][0-9][0-9][0-9].spec.ts)
      fileid="DEF-$(basename "$new" .spec.ts | sed 's/^def-//')" ;;
    *) return 1 ;;
  esac
  # 新路径必须在 HEAD 存在（改名不是「删旧增新」的幻影）
  git -C "$REPO_ROOT" cat-file -e "HEAD:$new" 2>/dev/null || return 1
  if [[ "$new" == apps/e2e/defects/* ]]; then
    id="$(git -C "$REPO_ROOT" show "HEAD:$new" 2>/dev/null | jq -r '.id // empty' 2>/dev/null)" || id=""
  else
    # 用例文件头：前 5 行内的 `defect: DEF-NNNN`（与索引层 headerDefectId 同口径）
    id="$(git -C "$REPO_ROOT" show "HEAD:$new" 2>/dev/null | head -5 \
      | sed -n 's/.*defect:[ \t]*\(DEF-[0-9][0-9][0-9][0-9]\).*/\1/p' | head -1)" || id=""
  fi
  [[ "$id" == "$fileid" ]] || return 1
  return 0
}

e2e_verify_diff_against() { # <基线 ref> → 0 合法 / 7 违规 / 2 基线不可解析 / 4 git 失败
  local base="$1" bad=0 status path rest
  # 基线不可解析 → 显式错误（绝不静默跳过；CI 必须带基线参数）
  if ! git -C "$REPO_ROOT" rev-parse --verify -q "${base}^{commit}" >/dev/null 2>&1; then
    die 2 "diff 基线不可解析：${base}（CI 必须带基线参数；本地 --diff-base 需可解析的 git ref）"
  fi
  local mb
  mb="$(git -C "$REPO_ROOT" merge-base HEAD "$base" 2>/dev/null)" || {
    die 2 "diff 基线与 HEAD 无共同祖先：${base}（不相关的历史？）"
  }
  # fail-closed（review 整改 R6）：git diff 失败必须先显式收口——进程替换里的
  # `|| true` 会把「扫描零路径」伪装成全绿（fail-open），防降级闸形同虚设。
  # stderr 独立捕获（不混入 name-status 行解析）。
  local diff_out diff_err diff_rc=0
  diff_err="$(mktemp)" || die 4 "无法创建 diff 级错误捕获临时文件"
  diff_out="$(git -C "$REPO_ROOT" diff --name-status "$mb" HEAD -- apps/e2e/defects apps/e2e/tests/repro 2>"$diff_err")" || diff_rc=$?
  if (( diff_rc != 0 )); then
    E2E_VERIFY_REFUSAL="diff 级扫描失败（git diff exit ${diff_rc}）——fail-closed，绝不静默跳过防降级：$(cat "$diff_err")"
    printf '[devenv] ERROR: %s\n' "$E2E_VERIFY_REFUSAL" >&2
    rm -f "$diff_err"
    return 4
  fi
  rm -f "$diff_err"
  while IFS=$'\t' read -r status path rest; do
    [[ -z "${status:-}" ]] && continue
    case "$status" in
      D)  e2e_verify_removed_path "$path" || bad=1 ;;
      R*)
        # 重命名：先解析新路径（review2 P3）——机械重排放行；不放行则按旧路径删除判定
        if ! e2e_verify_renamed_path "$path" "${rest:-}"; then
          e2e_verify_removed_path "$path" || bad=1
        fi ;;
    esac
  done <<<"$diff_out"
  if (( bad )); then
    E2E_VERIFY_REFUSAL="diff 级防降级检查失败（删记录无条件红/删用例须伴随退役）"
    E2E_VERIFY_CATEGORIES="diff"
    return 7
  fi
  return 0
}

# --- 命令面：retire（退役出口）--------------------------------------------------
cmd_e2e_retire() { # e2e retire <DEF-NNNN> --reason <r> [--by WHO] [--issue N]
  local id="" reason="" by="" issue=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --reason) [[ $# -ge 2 ]] || die 2 "--reason 需要值"; reason="$2"; shift 2 ;;
      --by) [[ $# -ge 2 ]] || die 2 "--by 需要值"; by="$2"; shift 2 ;;
      --issue) [[ $# -ge 2 ]] || die 2 "--issue 需要值"; issue="$2"; shift 2 ;;
      -*) die 2 "未知参数：$1（用法：e2e retire <DEF-NNNN> --reason <r> [--by WHO] [--issue N]）" ;;
      *)
        [[ -z "$id" ]] || die 2 "多余参数：$1（用法：e2e retire <DEF-NNNN> --reason <r>）"
        id="$1"; shift ;;
    esac
  done
  [[ -n "$id" ]] || die 2 "缺 ID（用法：e2e retire <DEF-NNNN> --reason <r> [--by WHO] [--issue N]）"
  [[ "$id" =~ ^DEF-[0-9]{4}$ ]] || die 2 "ID 格式应为 DEF-NNNN：$id"
  # reason 必填（误报/spec 债务/功能下线共用出口；不设审批门，PR review 即控制点）
  [[ -n "$reason" ]] || die 2 "缺 --reason（退役原因必填：误报/spec 债务/功能下线共用此出口）"
  [[ -n "$by" ]] || by="${NE_AGENT:-${USER:-unknown}}"
  if [[ -n "$issue" ]] && [[ ! "$issue" =~ ^[1-9][0-9]*$ ]]; then
    die 2 "--issue 需为正整数：$issue"
  fi

  # 写锁临界区：取锁 → 采集记录绑定哈希 → 引擎重预检 + 落账 op → 原子应用
  ensure_fresh_workspace
  e2e_lifecycle_write_lock
  local record_sha=""
  if [[ -f "$E2E_LIFECYCLE_DIR/defects/$id.json" ]]; then
    record_sha="$(sha256sum "$E2E_LIFECYCLE_DIR/defects/$id.json" | awk '{print $1}')"
  fi
  local at payload
  at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  payload="$(mktemp)" || die 4 "无法创建退役载荷临时文件"
  # recordSha 可选：**记录文件缺失时省略该键**（review2 P11：旧口径传空串，撞 zod
  # min(1) → exit 2「载荷形态不符」，而正确语义是 exit 10「缺陷不存在」）。
  jq -cn --arg reason "$reason" --arg by "$by" --arg at "$at" \
    --arg issue "$issue" --arg recordSha "$record_sha" \
    '{reason:$reason,by:$by,at:$at}
      + (if $issue == "" then {} else {issue:($issue|tonumber)} end)
      + (if $recordSha == "" then {} else {recordSha:$recordSha} end)' > "$payload"
  local rc=0
  e2e_lifecycle_payload_cli "$payload" retire "$id" || rc=$?
  rm -f "$payload"
  local ops="$E2E_LIFECYCLE_OPS"
  if (( rc != 0 )) && ! e2e_lifecycle_ops_has_end "$ops"; then
    rm -f "$ops"
    final failed 4 taskRc="$rc" hint="退役引擎异常退出（无 END 行——容器/构建问题？）"
    die 4 "退役引擎异常退出（exit ${rc}，无 END 行——容器/构建问题？）"
  fi
  local apply_rc=0
  e2e_ops_apply "$ops" || apply_rc=$?
  rm -f "$ops"
  if (( apply_rc != 0 )); then
    final failed "$apply_rc" reason="$E2E_LIFECYCLE_REFUSAL" defectId="$id"
    die "$apply_rc" "$E2E_LIFECYCLE_REFUSAL"
  fi
  ev step.completed target="retire" defect="$id" verdict="retired" reason="$reason"
  final ok 0 defectId="$id" defectStatus=retired reason="$reason" \
    hint="已退役 ${id}：用例同事务删除，记录永久留档（status=retired）；退役后毕业被拒（exit 8）；不自动 commit"
  note "退役落账：${id} → retired（reason=\"${reason}\"）；记录永久留档，用例已移除"
  note "不自动 commit：记录与用例删除同一 commit 由人合入（PR review 即控制点）"
}

# --- 命令面：renumber（编号机械重排）--------------------------------------------
cmd_e2e_renumber() { # e2e renumber（撞号/断号收敛为唯一连续；后合入方执行）
  [[ $# -eq 0 ]] || die 2 "多余参数：$1（用法：e2e renumber）"
  e2e_lifecycle_write_lock
  local rc=0
  e2e_lifecycle_cli renumber || rc=$?
  local ops="$E2E_LIFECYCLE_OPS"
  if (( rc != 0 )) && ! e2e_lifecycle_ops_has_end "$ops"; then
    rm -f "$ops"
    final failed 4 taskRc="$rc" hint="重排引擎异常退出（无 END 行——容器/构建问题？）"
    die 4 "重排引擎异常退出（exit ${rc}，无 END 行——容器/构建问题？）"
  fi
  local apply_rc=0
  e2e_ops_apply "$ops" || apply_rc=$?
  rm -f "$ops"
  if (( apply_rc != 0 )); then
    final failed "$apply_rc" reason="$E2E_LIFECYCLE_REFUSAL"
    die "$apply_rc" "$E2E_LIFECYCLE_REFUSAL"
  fi
  ev step.completed target="renumber" verdict="converged"
  final ok 0 hint="编号机械重排完成（唯一连续）；连带用例/脚本改名改引用 + 缓存重建；不自动 commit"
  note "编号重排完成：撞号/断号已收敛为 DEF-0001..n（仅机械改名改引用，内容不变）"
  note "不自动 commit：重排结果由后合入方同一 commit 入库"
}