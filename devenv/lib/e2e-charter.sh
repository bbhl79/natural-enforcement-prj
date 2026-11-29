# shellcheck shell=bash
# ============================================================================
# e2e charter 认领与 triage 衔接（#114；被 devenv/devenv source，不直接执行）
#
# Spec-e2e §15「charter 五要素（缺一不得认领）」/ §16「charter 以 issue 认领
# （复用五标签与既有认领语义）；过门禁缺陷 → needs-triage；证据不全 → needs-info」：
#
#   - charter issue 正文约定（五要素小节，解析器唯一口径）：
#       ## 业务场景 / ## 操作角色 / ## 被检验的规则 / ## 高风险边界 / ## 预期结论
#     标题级 1–6 均可；要素名后可带冒号内联内容（## 业务场景：……）；小节内容为
#     该标题至下一个**同级或更高级**标题之间的正文（子标题算内容）。要素名是
#     精确匹配——「## 被检验的规则补充」不算「被检验的规则」。内容为空/纯空白
#     视同缺失。缺失任一要素 → 认领被拒（exit 8），拒绝原因**逐项点名**缺哪项。
#   - 认领机制（平台偏差，票面核实）：GitHub App installation token **不能**
#     assign issue（--add-assignee 被平台拒绝）。以**评论留痕 + charter:claimed
#     标签**代替既有「指派给自己」认领语义：评论记录操作者/时间/五要素校验结论，
#     标签是机器可读的认领标记（重复认领拒绝，并发探索互不重复）。
#   - charter validate/claim 是 **tracker 操作**（bash 解析 + devenv gh 入口），
#     不触引擎/容器/栈——与 gh/git-push 同组（无引擎命令）。五要素解析是真实
#     宿主逻辑，离线测试直接覆盖（非 mock 复刻）。
#   - explore --charter 绑定：认领态复核（五要素 + charter:claimed + OPEN）后
#     charter 标识入 run 登记册与 run.json，执行器注入 E2E_CHARTER=#<n>（#107
#     harness 预留位机械回填），会话产出结构化 session sheet（决策引擎
#     charter session-sheet，回答「被检验的规则是否被违反」）。
#   - triage 衔接（e2e triage）：过门禁缺陷（reported + gate 实测通过；graduated
#     存量补登同路——fixed/retired 豁免）→ 经
#     devenv gh 以 App 身份创建 needs-triage issue + 缺陷 JSON issue 字段回链
#     （op 协议宿主侧原子应用，生命周期写锁临界区）；证据不全的发现 →
#     needs-info issue（补证责任明确，零缺陷登记）。
#
# 退出码：0 成功 | 2 用法 | 4 gh 读写失败/任务失败 | 8 五要素缺失/认领态不符/
#   门禁未过/已回链（前置条件不合法，零写入）| 20–23 认证入口（透传）。
# ============================================================================

E2E_CHARTER_CLAIM_LABEL="charter:claimed"
E2E_CHARTER=""                # 执行器注入的 charter 标识（#<n>；harness 预留位回填）
E2E_CHARTER_REF=""            # 绑定的 charter 标识（#<n>；explore 注入执行器）
E2E_CHARTER_JSON=""           # {issue,title,url}（run 登记册/产物关联）
E2E_CHARTER_ELEMENTS=""       # 五要素内容 JSON（label→content；session sheet 语境）
E2E_CHARTER_MISSING=""        # 缺失要素（顿号分隔，人类可读）
E2E_CHARTER_REFUSAL=""        # 拒绝原因
E2E_CHARTER_FETCH_FILE=""     # gh issue view 原始 JSON（临时文件）
E2E_CHARTER_VERDICT=""        # session sheet 判定（violated|not-violated|inconclusive）

# --- 五要素解析（真实宿主逻辑；Spec-e2e §15 缺一不得认领）--------------------
# 输出单行 JSON：{valid, missing:[要素名…], elements:{要素名:内容…}}。
# bash 3.2 兼容：无关联数组/mapfile；内容 trim 交 jq（\s + 全角空格）。
e2e_charter_parse_body() { # <bodyfile> → stdout JSON
  local bodyfile="$1"
  local -a labels=("业务场景" "操作角色" "被检验的规则" "高风险边界" "预期结论")
  local -a lines=()
  local -a contents=("" "" "" "" "")
  local line
  while IFS= read -r line || [[ -n "$line" ]]; do lines+=("$line"); done < "$bodyfile"
  local n=${#lines[@]} i j k label hashes level rest inline block nxt nh nlevel
  for k in 0 1 2 3 4; do
    label="${labels[$k]}"
    for ((i = 0; i < n; i++)); do
      line="${lines[$i]}"
      [[ "$line" == '#'* ]] || continue
      hashes="${line%%[!#]*}"
      level=${#hashes}
      (( level >= 1 && level <= 6 )) || continue
      rest="${line:$level}"
      rest="${rest#"${rest%%[![:space:]]*}"}"   # 去前导空白
      rest="${rest%"${rest##*[![:space:]]}"}"   # 去尾部空白
      inline=""
      if [[ "$rest" == "$label" ]]; then
        :
      elif [[ "$rest" =~ ^${label}[[:space:]]*[:：][[:space:]]*(.*)$ ]]; then
        inline="${BASH_REMATCH[1]}"
      else
        continue
      fi
      block=""
      for ((j = i + 1; j < n; j++)); do
        nxt="${lines[$j]}"
        if [[ "$nxt" == '#'* ]]; then
          nh="${nxt%%[!#]*}"
          nlevel=${#nh}
          if (( nlevel >= 1 && nlevel <= 6 && nlevel <= level )); then break; fi
        fi
        block+="$nxt"$'\n'
      done
      contents[$k]="$inline"$'\n'"$block"
      break   # 同名要素多次出现：首个生效
    done
  done
  jq -n \
    --arg c0 "${contents[0]}" --arg c1 "${contents[1]}" --arg c2 "${contents[2]}" \
    --arg c3 "${contents[3]}" --arg c4 "${contents[4]}" '
    def trim: gsub("^[\\s\\u3000]+"; "") | gsub("[\\s\\u3000]+$"; "");
    [ {key:"业务场景",   value:($c0|trim)},
      {key:"操作角色",   value:($c1|trim)},
      {key:"被检验的规则", value:($c2|trim)},
      {key:"高风险边界",  value:($c3|trim)},
      {key:"预期结论",   value:($c4|trim)} ]
    | { valid: (map(select(.value == "")) | length == 0),
        missing: (map(select(.value == "")) | map(.key)),
        elements: from_entries }'
}

# --- gh 读取与校验收口 --------------------------------------------------------
e2e_charter_fetch() { # <issue#> → 0 已取（E2E_CHARTER_FETCH_FILE）/ 4 读取失败 / 20–23 透传
  local n="$1" rc=0
  E2E_CHARTER_FETCH_FILE="$(mktemp)" || die 4 "无法创建 charter 读取临时文件"
  gha_cmd_gh issue view "$n" --json number,title,body,labels,state,url \
    > "$E2E_CHARTER_FETCH_FILE" || rc=$?
  if (( rc != 0 )); then
    rm -f "$E2E_CHARTER_FETCH_FILE"; E2E_CHARTER_FETCH_FILE=""
    if (( rc >= 20 && rc <= 23 )); then return "$rc"; fi
    E2E_CHARTER_REFUSAL="charter issue 读取失败（gh exit ${rc}）：#${n} 不存在或不可读"
    return 4
  fi
  return 0
}

e2e_charter_validate() { # 校验已取 issue 的五要素 → 0 完整 / 8 缺失（点名）
  local bodyfile parsed rc=0
  bodyfile="$(mktemp)" || die 4 "无法创建 charter 正文临时文件"
  jq -r '.body // ""' "$E2E_CHARTER_FETCH_FILE" > "$bodyfile"
  parsed="$(e2e_charter_parse_body "$bodyfile")" || rc=$?
  rm -f "$bodyfile"
  if (( rc != 0 )) || [[ -z "$parsed" ]]; then
    E2E_CHARTER_REFUSAL="charter 正文解析失败（jq 输出非法）"
    return 4
  fi
  E2E_CHARTER_ELEMENTS="$(jq -c '.elements' <<<"$parsed")"
  E2E_CHARTER_MISSING="$(jq -r '.missing | join("、")' <<<"$parsed")"
  if [[ "$(jq -r '.valid' <<<"$parsed")" == "true" ]]; then
    return 0
  fi
  E2E_CHARTER_REFUSAL="charter 五要素校验未过（Spec-e2e §15 缺一不得认领）：缺 ${E2E_CHARTER_MISSING}"
  return 8
}

e2e_charter_label_names() { # 已取 issue 的标签名（每行一个）
  jq -r '.labels[].name' "$E2E_CHARTER_FETCH_FILE"
}

e2e_charter_require_open() { # → 0 OPEN / 8 已关闭
  local state
  state="$(jq -r '.state' "$E2E_CHARTER_FETCH_FILE")"
  if [[ "$state" != "OPEN" ]]; then
    E2E_CHARTER_REFUSAL="charter issue #$(jq -r '.number' "$E2E_CHARTER_FETCH_FILE") 状态为 ${state}（非 OPEN），不得认领/绑定"
    return 8
  fi
  return 0
}

e2e_charter_require_unclaimed() { # → 0 未认领 / 8 已认领
  if e2e_charter_label_names | grep -qx "$E2E_CHARTER_CLAIM_LABEL"; then
    E2E_CHARTER_REFUSAL="charter 已被认领（${E2E_CHARTER_CLAIM_LABEL} 标签在场）——并发探索互不重复：另选 charter，或待该会话结束（关闭 issue）后重开"
    return 8
  fi
  return 0
}

e2e_charter_require_claimed() { # → 0 已认领 / 8 未认领（explore 绑定前置）
  if e2e_charter_label_names | grep -qx "$E2E_CHARTER_CLAIM_LABEL"; then
    return 0
  fi
  E2E_CHARTER_REFUSAL="charter 未认领（缺 ${E2E_CHARTER_CLAIM_LABEL} 标签）——先执行：devenv charter claim <issue#>（认领是探索的前置，Spec-e2e §16）"
  return 8
}

# --- 命令面：charter validate / claim（无引擎 tracker 操作）-------------------
cmd_charter_validate() { # <issue#>
  local n="${1:-}"
  [[ -n "$n" ]] || die 2 "缺 issue 编号（用法：charter validate <issue#>）"
  shift
  [[ $# -eq 0 ]] || die 2 "多余参数：$1（用法：charter validate <issue#>）"
  [[ "$n" =~ ^[1-9][0-9]*$ ]] || die 2 "issue 编号需为正整数：$n"
  local rc=0
  e2e_charter_fetch "$n" || rc=$?
  if (( rc != 0 )); then
    final failed "$rc" reason="$E2E_CHARTER_REFUSAL"
    die "$rc" "$E2E_CHARTER_REFUSAL"
  fi
  local vrc=0
  e2e_charter_validate || vrc=$?
  local title
  title="$(jq -r '.title' "$E2E_CHARTER_FETCH_FILE")"
  if (( vrc == 0 )); then
    if (( JSON )); then
      jq -cn --argjson issue "$n" --arg title "$title" --argjson elements "$E2E_CHARTER_ELEMENTS" \
        '{command:"charter",action:"validate",status:"ok",exitCode:0,issue:$issue,title:$title,
          valid:true,missing:[],elements:$elements}'
    fi
    note "charter #${n} 五要素完整（业务场景/操作角色/被检验的规则/高风险边界/预期结论）：${title}"
    rm -f "$E2E_CHARTER_FETCH_FILE"
    return 0
  fi
  if (( JSON )); then
    jq -cn --argjson issue "$n" --arg title "$title" --arg reason "$E2E_CHARTER_REFUSAL" \
      --arg missing "$E2E_CHARTER_MISSING" \
      '{command:"charter",action:"validate",status:"failed",exitCode:8,issue:$issue,title:$title,
        valid:false,missing:($missing | split("、")),reason:$reason}'
  fi
  rm -f "$E2E_CHARTER_FETCH_FILE"
  die 8 "$E2E_CHARTER_REFUSAL"
}

cmd_charter_claim() { # <issue#> [--by WHO]
  local n="" by=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --by) [[ $# -ge 2 ]] || die 2 "--by 需要值"; by="$2"; shift 2 ;;
      -*) die 2 "未知参数：$1（用法：charter claim <issue#> [--by WHO]）" ;;
      *)
        [[ -z "$n" ]] || die 2 "多余参数：$1（用法：charter claim <issue#> [--by WHO]）"
        n="$1"; shift ;;
    esac
  done
  [[ -n "$n" ]] || die 2 "缺 issue 编号（用法：charter claim <issue#> [--by WHO]）"
  [[ "$n" =~ ^[1-9][0-9]*$ ]] || die 2 "issue 编号需为正整数：$n"
  [[ -n "$by" ]] || by="${NE_AGENT:-${USER:-unknown}}"

  local rc=0
  e2e_charter_fetch "$n" || rc=$?
  if (( rc != 0 )); then
    final failed "$rc" reason="$E2E_CHARTER_REFUSAL"
    die "$rc" "$E2E_CHARTER_REFUSAL"
  fi
  # 前置三连：OPEN → 五要素 → 未认领（任一不符零 gh 写入）
  e2e_charter_require_open || rc=$?
  if (( rc == 0 )); then e2e_charter_validate || rc=$?; fi
  if (( rc == 0 )); then e2e_charter_require_unclaimed || rc=$?; fi
  if (( rc != 0 )); then
    final failed "$rc" issue="$n" reason="$E2E_CHARTER_REFUSAL"
    rm -f "$E2E_CHARTER_FETCH_FILE"
    die "$rc" "$E2E_CHARTER_REFUSAL"
  fi
  local title
  title="$(jq -r '.title' "$E2E_CHARTER_FETCH_FILE")"

  # 认领标签存在性（不存在则创建；App 需 issues 写权限）
  local labels rc2=0
  labels="$(gha_cmd_gh label list --limit 200 --json name --jq '.[].name')" || rc2=$?
  if (( rc2 != 0 )); then
    rm -f "$E2E_CHARTER_FETCH_FILE"
    final failed 4 reason="标签清单读取失败（gh exit ${rc2}）"
    die 4 "标签清单读取失败（gh exit ${rc2}）——认领中止，零写入"
  fi
  if ! printf '%s\n' "$labels" | grep -qx "$E2E_CHARTER_CLAIM_LABEL"; then
    rc2=0
    gha_cmd_gh label create "$E2E_CHARTER_CLAIM_LABEL" --color "5319e7" \
      --description "探索任务书已被会话认领（#114；评论留痕 + 标签代替指派）" >/dev/null || rc2=$?
    if (( rc2 != 0 )); then
      rm -f "$E2E_CHARTER_FETCH_FILE"
      final failed 4 reason="认领标签创建失败（gh exit ${rc2}）"
      die 4 "认领标签创建失败（gh exit ${rc2}）——认领中止，零写入"
    fi
  fi

  # 评论留痕（先评论后标签：标签是机器可读认领标记，评论是审计痕迹）
  local commentfile
  commentfile="$(mktemp)" || die 4 "无法创建认领评论临时文件"
  cat > "$commentfile" <<EOF
## 探索任务书认领（charter claim）

- 操作者：${by}
- 时间：$(date -u +%Y-%m-%dT%H:%M:%SZ)
- 五要素校验：通过（业务场景 / 操作角色 / 被检验的规则 / 高风险边界 / 预期结论）
- 绑定运行：\`devenv explore --charter ${n}\`（charter 标识入 run 登记册与产物；session sheet 回答「被检验的规则是否被违反」）

> 认领机制偏差（平台限制，#114 核实）：GitHub App installation token 不能 assign
> issue（\`--add-assignee\` 被平台拒绝），以**评论留痕 + \`${E2E_CHARTER_CLAIM_LABEL}\` 标签**
> 代替既有「指派给自己」认领语义。重复认领被拒（并发探索互不重复）。
EOF
  local crc=0
  gha_cmd_gh issue comment "$n" --body-file "$commentfile" >/dev/null || crc=$?
  rm -f "$commentfile"
  if (( crc != 0 )); then
    rm -f "$E2E_CHARTER_FETCH_FILE"
    final failed 4 reason="认领评论写入失败（gh exit ${crc}）"
    die 4 "认领评论写入失败（gh exit ${crc}）——认领中止，标签未加"
  fi
  local lrc=0
  gha_cmd_gh issue edit "$n" --add-label "$E2E_CHARTER_CLAIM_LABEL" >/dev/null || lrc=$?
  rm -f "$E2E_CHARTER_FETCH_FILE"
  if (( lrc != 0 )); then
    final failed 4 reason="认领标签写入失败（gh exit ${lrc}）——评论已留痕但标签未加"
    die 4 "认领标签写入失败（gh exit ${lrc}）——评论已留痕但标签未加：重试 claim 或人工补 ${E2E_CHARTER_CLAIM_LABEL} 标签"
  fi
  if (( JSON )); then
    jq -cn --argjson issue "$n" --arg title "$title" --arg by "$by" --arg label "$E2E_CHARTER_CLAIM_LABEL" \
      '{command:"charter",action:"claim",status:"ok",exitCode:0,issue:$issue,title:$title,by:$by,
        label:$label,mechanism:"comment-trail+label",deviation:"App installation token 不能 assign issue（平台限制）"}'
  fi
  note "charter #${n} 已认领（操作者 ${by}；评论留痕 + ${E2E_CHARTER_CLAIM_LABEL} 标签）：${title}"
  note "下一步：devenv explore --charter ${n}（绑定运行；缺口探针 E2E_CHARTER_GAPS=1 显式启用）"
}

cmd_charter() {
  local action="${1:-}"
  [[ -n "$action" ]] || die 2 "用法：charter <validate <issue#>|claim <issue#> [--by WHO]>"
  shift
  case "$action" in
    validate) cmd_charter_validate "$@" ;;
    claim)    cmd_charter_claim "$@" ;;
    *) die 2 "未知 charter 动作：${action}（当前：validate | claim）" ;;
  esac
}

# --- explore --charter 绑定（#114；charter 标识入 run 登记册与产物）-----------
# 绑定前置：OPEN + 五要素完整 + 已认领（charter:claimed）。任一不符 exit 8，
# **零 run 资源创建**（在 admission/网络/库之前拒绝）。认领是探索的前置（§16）。
e2e_charter_bind() { # <issue#>
  local n="$1" rc=0
  E2E_CHARTER_REF=""
  E2E_CHARTER_JSON=""
  e2e_charter_fetch "$n" || rc=$?
  if (( rc != 0 )); then
    final failed "$rc" reason="$E2E_CHARTER_REFUSAL"
    die "$rc" "$E2E_CHARTER_REFUSAL"
  fi
  e2e_charter_require_open || rc=$?
  if (( rc == 0 )); then e2e_charter_validate || rc=$?; fi
  if (( rc == 0 )); then e2e_charter_require_claimed || rc=$?; fi
  if (( rc != 0 )); then
    final failed "$rc" charter="$n" reason="$E2E_CHARTER_REFUSAL"
    rm -f "$E2E_CHARTER_FETCH_FILE"
    die "$rc" "$E2E_CHARTER_REFUSAL"
  fi
  E2E_CHARTER_REF="#$n"
  E2E_CHARTER_JSON="$(jq -c '{issue:.number,title:.title,url:.url}' "$E2E_CHARTER_FETCH_FILE")"
  E2E_CHARTER="$E2E_CHARTER_REF"
  rm -f "$E2E_CHARTER_FETCH_FILE"
  note "charter 绑定：${E2E_CHARTER_REF}（已认领，五要素完整）→ 执行器注入 E2E_CHARTER；run 登记册/产物携带 charter 标识"
}

# 运行登记册关联（jq 补丁，与 #109 defectId 关联同模式；不改共享写入器形状）
e2e_charter_associate_registry() { # <registry-file>
  [[ -n "$E2E_CHARTER_JSON" ]] || return 0
  local f="$1" tmp
  [[ -f "$f" ]] || return 0
  tmp="$(mktemp)" || { warn "charter 登记册关联临时文件创建失败（跳过）：$f"; return 0; }
  if jq --argjson c "$E2E_CHARTER_JSON" '. + {charter:$c}' "$f" > "$tmp" 2>/dev/null; then
    mv "$tmp" "$f"
  else
    rm -f "$tmp"
    warn "charter 登记册关联写入失败（跳过）：$f"
  fi
}

# 会话记录（session sheet）：决策引擎 charter session-sheet（stdin 载荷桥复用
# #108 e2e_signature_query；workspace 镜像在 explore 流程已绑定）。产物缺失或
# 引擎拒绝 → 宿主落 inconclusive 兜底 sheet（不编造规则证据），探索判定不受影响。
e2e_charter_session_sheet() {
  [[ -n "$E2E_CHARTER_JSON" ]] || return 0
  E2E_CHARTER_VERDICT=""
  local results="$E2E_RUN_DIR/results.json" sheet="" md="" rc=0
  if [[ -f "$results" ]]; then
    local payload rules
    payload="$(mktemp)" || { warn "session sheet 载荷临时文件创建失败"; }
    rules="$(jq -r '.["被检验的规则"] // ""' <<<"$E2E_CHARTER_ELEMENTS" 2>/dev/null || printf '')"
    if [[ -n "$payload" ]]; then
      jq -n --argjson charter "$E2E_CHARTER_JSON" --arg runId "$E2E_RUN_ID" \
        --arg artifactsDir "$E2E_RUN_DIR" --arg rules "$rules" --slurpfile results "$results" \
        '{charter:$charter,runId:$runId,artifactsDir:$artifactsDir,results:$results[0]}
         + (if $rules == "" then {} else {rulesUnderTest:$rules} end)' > "$payload" 2>/dev/null || rc=$?
      if (( rc == 0 )); then
        rc=0
        e2e_signature_query "$payload" charter session-sheet || rc=$?
        if (( rc == 0 )); then
          sheet="$(printf '%s\n' "$E2E_SIG_DATA" | awk -F'\t' '$1=="SHEET"{print $2}')"
          md="$(printf '%s\n' "$E2E_SIG_DATA" | awk -F'\t' '$1=="SHEET_MD"{print $2}')"
        else
          warn "session sheet 引擎被拒（退出码 ${rc}）：${E2E_SIG_REFUSAL}——落 inconclusive 兜底记录"
        fi
      fi
      rm -f "$payload"
    fi
  else
    warn "results.json 缺失（产物导出失败？）——session sheet 落 inconclusive 兜底记录"
  fi
  if [[ -z "$sheet" ]] || ! jq -e . >/dev/null 2>&1 <<<"$sheet"; then
    sheet="$(jq -cn --argjson charter "$E2E_CHARTER_JSON" --arg runId "$E2E_RUN_ID" \
      '{schemaVersion:1,charter:$charter,runId:$runId,generatedAt:(now|todateiso8601),
        question:"被检验的规则是否被违反",verdict:"inconclusive",
        answer:"证据不足——results.json 缺失或 session sheet 引擎拒绝，无法归因规则判定；不得据此宣称规则在场。",
        ruleVerdicts:[],greenProperties:[],technicalAnomalies:[],skipped:[],evidencePointers:[],
        nextActions:["修复产物导出/引擎后重跑 devenv explore --charter"]}')"
    md=""
  fi
  E2E_CHARTER_VERDICT="$(jq -r '.verdict' <<<"$sheet")"
  printf '%s\n' "$sheet" > "$E2E_RUN_DIR/session-sheet.json" || warn "session-sheet.json 写入失败"
  if [[ -n "$md" ]]; then
    printf '%s' "$md" | openssl base64 -d -A > "$E2E_RUN_DIR/session-sheet.md" 2>/dev/null \
      || warn "session-sheet.md 解码写入失败"
  else
    {
      printf '# 探索会话记录（session sheet）— charter %s\n\n' "$E2E_CHARTER_REF"
      printf '## 被检验的规则是否被违反\n\n**%s**\n' "$(jq -r '.answer' <<<"$sheet")"
    } > "$E2E_RUN_DIR/session-sheet.md"
  fi
  # run.json 关联（charter + session sheet 指针；与登记册同模式 jq 补丁）
  local manifest="$E2E_RUN_DIR/run.json" tmp
  if [[ -f "$manifest" ]]; then
    tmp="$(mktemp)" || { warn "run.json charter 关联临时文件创建失败（跳过）"; return 0; }
    if jq --argjson c "$E2E_CHARTER_JSON" --arg v "$E2E_CHARTER_VERDICT" \
      '. + {charter:$c,sessionSheet:{json:"session-sheet.json",markdown:"session-sheet.md",verdict:$v}}' \
      "$manifest" > "$tmp" 2>/dev/null; then
      mv "$tmp" "$manifest"
    else
      rm -f "$tmp"
      warn "run.json charter 关联写入失败（跳过）：$manifest"
    fi
  fi
  ev charter.session_sheet charter="$E2E_CHARTER_REF" runId="$E2E_RUN_ID" verdict="$E2E_CHARTER_VERDICT" \
    path="$E2E_RUN_DIR/session-sheet.json"
  note "session sheet（charter ${E2E_CHARTER_REF}）：被检验的规则是否被违反 → ${E2E_CHARTER_VERDICT}（$E2E_RUN_DIR/session-sheet.md）"
}

# --- triage 衔接（#114；Spec-e2e §16）-----------------------------------------
# needs-triage：过门禁缺陷（reported + gate 实测通过；graduated 存量补登同路，
#   fixed/retired 豁免）→ App 身份创建 issue +
#   缺陷 JSON issue 字段回链（op 协议原子应用，生命周期写锁临界区）。
# needs-info：证据不全的发现 → App 身份创建 issue（补证责任明确），零缺陷登记。
E2E_TRIAGE_TITLE=""
E2E_TRIAGE_BODY_FILE=""
E2E_TRIAGE_ISSUE=""
E2E_TRIAGE_ISSUE_URL=""

# 引擎计划数据线解析（TITLE/BODY_B64）→ 文案入全局；body 落临时文件供 gh --body-file
e2e_triage_parse_plan() { # <data> → 0 已解析 / 4 协议不完整
  local data="$1" line k v
  E2E_TRIAGE_TITLE=""
  local body_b64=""
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    IFS=$'\t' read -r k v <<<"$line"
    case "$k" in
      TITLE) E2E_TRIAGE_TITLE="$v" ;;
      BODY_B64) body_b64="$v" ;;
    esac
  done <<<"$data"
  if [[ -z "$E2E_TRIAGE_TITLE" || -z "$body_b64" ]]; then
    E2E_CHARTER_REFUSAL="triage 计划缺 TITLE/BODY_B64（引擎协议不完整）"
    return 4
  fi
  E2E_TRIAGE_BODY_FILE="$(mktemp)" || { E2E_CHARTER_REFUSAL="无法创建 issue 正文临时文件"; return 4; }
  if ! printf '%s' "$body_b64" | openssl base64 -d -A > "$E2E_TRIAGE_BODY_FILE" 2>/dev/null; then
    rm -f "$E2E_TRIAGE_BODY_FILE"; E2E_TRIAGE_BODY_FILE=""
    E2E_CHARTER_REFUSAL="issue 正文 base64 解码失败"
    return 4
  fi
  return 0
}

# gh issue create（App 身份）→ issue 编号/URL；失败透传认证码或 4
e2e_triage_create_issue() { # <label> → 0 编号入 E2E_TRIAGE_ISSUE / 非 0 拒绝
  local label="$1" url rc=0
  E2E_TRIAGE_ISSUE=""
  E2E_TRIAGE_ISSUE_URL=""
  url="$(gha_cmd_gh issue create --title "$E2E_TRIAGE_TITLE" --body-file "$E2E_TRIAGE_BODY_FILE" --label "$label")" || rc=$?
  if (( rc != 0 )); then
    if (( rc >= 20 && rc <= 23 )); then return "$rc"; fi
    E2E_CHARTER_REFUSAL="issue 创建失败（gh exit ${rc}，label=${label}）"
    return 4
  fi
  E2E_TRIAGE_ISSUE_URL="$url"
  E2E_TRIAGE_ISSUE="${url##*/}"
  if [[ ! "$E2E_TRIAGE_ISSUE" =~ ^[1-9][0-9]*$ ]]; then
    E2E_CHARTER_REFUSAL="issue 创建输出非预期 URL（无法取编号）：$url"
    return 4
  fi
  return 0
}

cmd_e2e_triage() { # e2e triage <DEF-NNNN> [--by WHO] | --needs-info --finding <file> --missing "<text>" [--owner WHO]
  local id="" needs_info=0 finding_file="" missing="" owner="" by=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --needs-info) needs_info=1; shift ;;
      --finding) [[ $# -ge 2 ]] || die 2 "--finding 需要值"; finding_file="$2"; shift 2 ;;
      --missing) [[ $# -ge 2 ]] || die 2 "--missing 需要值"; missing="$2"; shift 2 ;;
      --owner) [[ $# -ge 2 ]] || die 2 "--owner 需要值"; owner="$2"; shift 2 ;;
      --by) [[ $# -ge 2 ]] || die 2 "--by 需要值"; by="$2"; shift 2 ;;
      -*) die 2 "未知参数：$1（用法：e2e triage <DEF-NNNN> | --needs-info --finding <file.json> --missing \"<缺证描述>\"）" ;;
      *)
        [[ -z "$id" ]] || die 2 "多余参数：$1（用法：e2e triage <DEF-NNNN> | --needs-info …）"
        id="$1"; shift ;;
    esac
  done
  [[ -n "$by" ]] || by="${NE_AGENT:-${USER:-unknown}}"
  if (( needs_info )) && [[ -n "$id" ]]; then
    die 2 "两种模式互斥：e2e triage <DEF-NNNN>（过门禁 → needs-triage）或 --needs-info --finding …（证据不全）"
  fi
  if (( ! needs_info )) && [[ -z "$id" ]]; then
    die 2 "缺 DEF-NNNN 或 --needs-info（用法：e2e triage <DEF-NNNN> | --needs-info --finding <file.json> --missing \"<缺证描述>\"）"
  fi

  # 决策引擎需要 workspace 镜像（栈使用租约保护新鲜度窗口，与 verify 同口径）
  lease_acquire "stack-$WT_SUFFIX" 120
  ensure_fresh_workspace

  if (( needs_info )); then
    [[ -n "$finding_file" ]] || die 2 "缺 --finding <file.json>（证据不全的发现载荷）"
    [[ -f "$finding_file" ]] || die 2 "发现载荷文件不存在：$finding_file"
    [[ -n "$missing" ]] || die 2 "缺 --missing \"<缺证描述>\"（补证责任必须明确）"
    local payload rc=0
    payload="$(mktemp)" || die 4 "无法创建 needs-info 载荷临时文件"
    jq -cn --rawfile f "$finding_file" --arg missing "$missing" --arg owner "$owner" --arg by "$by" \
      '($f | fromjson) as $p
       | {title:($p.title // ""),summary:($p.summary // ""),missing:$missing}
       + (if $owner != "" then {owner:$owner} else {} end)
       + (if ($p.discoveredBy // "") != "" then {discoveredBy:$p.discoveredBy} else {} end)
       + (if ($p.charter // "") != "" then {charter:$p.charter} else {} end)
       + (if ($p.suspectedArea // "") != "" then {suspectedArea:$p.suspectedArea} else {} end)
       + (if ($p.evidence // null) != null then {evidence:$p.evidence} else {} end)
       + (if ($p.finding // null) != null then {finding:$p.finding} else {} end)' \
      > "$payload" 2>/dev/null || { rm -f "$payload"; die 2 "发现载荷非合法 JSON：$finding_file"; }
    e2e_signature_query "$payload" triage needs-info-plan || rc=$?
    rm -f "$payload"
    if (( rc != 0 )); then
      final failed "$rc" mode="needs-info" reason="$E2E_SIG_REFUSAL"
      die "$rc" "$E2E_SIG_REFUSAL"
    fi
    e2e_triage_parse_plan "$E2E_SIG_DATA" || rc=$?
    if (( rc != 0 )); then
      final failed "$rc" mode="needs-info" reason="$E2E_CHARTER_REFUSAL"
      die "$rc" "$E2E_CHARTER_REFUSAL"
    fi
    rc=0
    e2e_triage_create_issue "needs-info" || rc=$?
    rm -f "$E2E_TRIAGE_BODY_FILE"
    if (( rc != 0 )); then
      final failed "$rc" mode="needs-info" reason="$E2E_CHARTER_REFUSAL"
      die "$rc" "$E2E_CHARTER_REFUSAL"
    fi
    if (( JSON )); then
      jq -cn --arg issue "$E2E_TRIAGE_ISSUE" --arg url "$E2E_TRIAGE_ISSUE_URL" --arg missing "$missing" \
        --arg owner "${owner:-${by}}" \
        '{command:"e2e",subcommand:"triage",mode:"needs-info",status:"ok",exitCode:0,
          issue:($issue|tonumber),issueUrl:$url,label:"needs-info",missing:$missing,owner:$owner,
          registered:false,hint:"证据不全的发现已进 needs-info（补证责任明确）；零缺陷登记。补证完成后走 report → triage 正路"}'
    fi
    note "needs-info issue #${E2E_TRIAGE_ISSUE} 已创建（App 身份；补证责任人 ${owner:-$by}）：${E2E_TRIAGE_ISSUE_URL}"
    note "缺失证据：${missing}"
    note "零缺陷登记——证据不全的发现不进缺陷账本；补证完成后 devenv e2e report → devenv e2e triage <ID>"
    return 0
  fi

  # --- needs-triage 模式：过门禁缺陷 → issue + 回链 ---------------------------
  [[ "$id" =~ ^DEF-[0-9]{4}$ ]] || die 2 "ID 格式应为 DEF-NNNN：$id"
  local rc=0
  e2e_lifecycle_query triage plan "$id" || rc=$?
  if (( rc != 0 )); then e2e_lifecycle_refuse "$rc"; fi
  e2e_triage_parse_plan "$E2E_LIFECYCLE_DATA" || rc=$?
  if (( rc != 0 )); then
    final failed "$rc" defectId="$id" reason="$E2E_CHARTER_REFUSAL"
    die "$rc" "$E2E_CHARTER_REFUSAL"
  fi
  rc=0
  e2e_triage_create_issue "needs-triage" || rc=$?
  if (( rc != 0 )); then
    rm -f "$E2E_TRIAGE_BODY_FILE"
    final failed "$rc" defectId="$id" reason="$E2E_CHARTER_REFUSAL"
    die "$rc" "$E2E_CHARTER_REFUSAL"
  fi
  rm -f "$E2E_TRIAGE_BODY_FILE"
  note "needs-triage issue #${E2E_TRIAGE_ISSUE} 已创建（App 身份）：${E2E_TRIAGE_ISSUE_URL}"

  # 回链（生命周期写锁单一临界区：引擎重核前置 → W 记录 + 缓存原子应用）
  local link_payload link_rc=0 ops apply_rc=0
  link_payload="$(mktemp)" || die 4 "无法创建回链载荷临时文件"
  jq -cn --argjson issue "$E2E_TRIAGE_ISSUE" '{issue:$issue}' > "$link_payload"
  e2e_lifecycle_write_lock
  e2e_report_cli "$link_payload" triage link "$id" || link_rc=$?
  ops="$E2E_REPORT_OPS"
  rm -f "$link_payload"
  if (( link_rc != 0 )) && ! e2e_lifecycle_ops_has_end "$ops"; then
    rm -f "$ops"
    final failed 4 defectId="$id" issue="$E2E_TRIAGE_ISSUE" taskRc="$link_rc" \
      reason="回链引擎异常退出（无 END 行——容器/构建问题？）"
    die 4 "回链引擎异常退出（exit ${link_rc}）——issue #${E2E_TRIAGE_ISSUE} 已创建但回链未完成：人工关闭该 issue 后重试 triage"
  fi
  e2e_ops_apply "$ops" || apply_rc=$?
  rm -f "$ops"
  if (( apply_rc != 0 )); then
    final failed "$apply_rc" defectId="$id" issue="$E2E_TRIAGE_ISSUE" reason="$E2E_LIFECYCLE_REFUSAL"
    die "$apply_rc" "${E2E_LIFECYCLE_REFUSAL}——issue #${E2E_TRIAGE_ISSUE} 已创建但回链未完成：人工关闭该 issue 后重试 triage"
  fi
  if (( JSON )); then
    jq -cn --arg id "$id" --arg issue "$E2E_TRIAGE_ISSUE" --arg url "$E2E_TRIAGE_ISSUE_URL" \
      '{command:"e2e",subcommand:"triage",mode:"needs-triage",status:"ok",exitCode:0,
        defectId:$id,issue:($issue|tonumber),issueUrl:$url,label:"needs-triage",
        backlink:("apps/e2e/defects/"+$id+".json"),
        hint:"过门禁缺陷已进 needs-triage（App 身份）；缺陷 JSON issue 字段已回链（同一事务原子应用）"}'
  fi
  note "已回链 ${id} → issue #${E2E_TRIAGE_ISSUE}（apps/e2e/defects/${id}.json 的 issue 字段；记录与缓存同一事务）"
  note "不自动 commit：回链后的记录随下一 commit 入库（与缺陷记录同一事实源）"
}