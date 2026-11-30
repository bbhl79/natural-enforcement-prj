# shellcheck shell=bash
# ============================================================================
# 文档一致性门禁库（#76；被 devenv/devenv source，不直接执行）
#
# COMMANDS.md 是命令面唯一权威。本库独立解析：
#   - 手册 Action/Command/退出码表中的命令路径与选项；
#   - devenv --help 的命令路径与选项；
#   - 全局退出码枚举与输出协议/JSON schema 章节；
#   - AGENTS 入口预算、worktree 三分类、会话协议与状态事实源指针。
# 任一漂移 → exit 4 + categories=docs（7–10 为 e2e 保留码段）。校验只读，不生成第二份命令表。
# ============================================================================

DOCS_VIOLATIONS=""
DOCS_CATEGORIES=""

_docs_add_violation() {
  DOCS_VIOLATIONS+="${DOCS_VIOLATIONS:+$'\n'}$1"
}

# 从手册命令表提取反引号命令，输出：raw command <TAB> source line。
_docs_manual_commands() { # <COMMANDS.md>
  awk '
    function emit_commands(cell,    rest, span) {
      rest = cell
      while (match(rest, /`[^`]+`/)) {
        span = substr(rest, RSTART + 1, RLENGTH - 2)
        gsub(/@@PIPE@@/, "|", span)
        if (span ~ /^devenv[[:space:]]/) print span "\t" NR
        rest = substr(rest, RSTART + RLENGTH)
      }
    }
    /^\|/ {
      line = $0
      gsub(/\\\|/, "@@PIPE@@", line)
      n = split(line, cells, "|")
      if (cells[2] ~ /Action/ && cells[3] ~ /Command/ && cells[4] ~ /退出码/) {
        in_table = 1
        next
      }
      if (in_table && n >= 5 && cells[4] ~ /[0-9]/) emit_commands(cells[3])
      next
    }
    { in_table = 0 }
  ' "$1"
}

# 从手册命令表提取同源机器字段：raw command <TAB> Action <TAB> exit cell。
# devenv --help 尾部由这些字段生成，避免自然语言帮助与权威表各自漂移。
_docs_manual_field_records() { # <COMMANDS.md>
  awk '
    function trim(s) { sub(/^[[:space:]]+/, "", s); sub(/[[:space:]]+$/, "", s); return s }
    function emit_fields(action_cell, command_cell, exit_cell,    action, rest, span) {
      action = trim(action_cell)
      rest = command_cell
      while (match(rest, /`[^`]+`/)) {
        span = substr(rest, RSTART + 1, RLENGTH - 2)
        gsub(/@@PIPE@@/, "|", span)
        if (span ~ /^devenv[[:space:]]/) print span "\t" action "\t" trim(exit_cell)
        rest = substr(rest, RSTART + RLENGTH)
      }
    }
    /^\|/ {
      line = $0
      gsub(/\\\|/, "@@PIPE@@", line)
      n = split(line, cells, "|")
      if (cells[2] ~ /Action/ && cells[3] ~ /Command/ && cells[4] ~ /退出码/) {
        in_table = 1
        next
      }
      if (in_table && n >= 5 && cells[4] ~ /[0-9]/) emit_fields(cells[2], cells[3], cells[4])
      next
    }
    { in_table = 0 }
  ' "$1" | sort -u
}

# 帮助尾部的同源字段索引（人读；verify 再独立解析回比）。
usage_command_fields() {
  local root="${REPO_ROOT:-.}"
  if [[ ! -f "$root/devenv/COMMANDS.md" ]]; then
    printf '  [field] ERROR: COMMANDS.md 缺失\n'
    return 0
  fi
  _docs_manual_field_records "$root/devenv/COMMANDS.md" | while IFS=$'\t' read -r command action exits; do
    printf '  [field] %s | action=%s | exits=%s\n' "$command" "$action" "$exits"
  done
}

# 从帮助文本提取命令语法（含折行选项），输出：raw command <TAB> help line。
_docs_help_commands() { # <help-file>
  awk '
    function trim(s) { sub(/^[[:space:]]+/, "", s); sub(/[[:space:]]+$/, "", s); return s }
    function syntax_of(line,    i, j, c, nextc, in_angle, in_bracket, out) {
      out = ""; in_angle = 0; in_bracket = 0
      for (i = 1; i <= length(line); i++) {
        c = substr(line, i, 1)
        if (c == "<") in_angle = 1
        else if (c == ">" && in_angle) in_angle = 0
        else if (c == "[") in_bracket = 1
        else if (c == "]" && in_bracket) in_bracket = 0
        if (!in_angle && !in_bracket && c ~ /[[:space:]]/) {
          j = i
          while (j < length(line) && substr(line, j + 1, 1) ~ /[[:space:]]/) j++
          nextc = substr(line, j + 1, 1)
          if (j > i || nextc ~ /[一-龥]/) break
        }
        out = out c
      }
      return trim(out)
    }
    function flush(    i, n, parts) {
      if (current == "") return
      n = split(current, parts, / \/ /)
      for (i = 1; i <= n; i++) print trim(parts[i]) "\t" current_line
      current = ""
    }
    /^  [a-z]/ {
      flush()
      line = $0
      sub(/^  /, "", line)
      current = syntax_of(line)
      current_line = NR
      next
    }
    /^命令字段（/ { flush(); exit }
    /^  +\[/ {
      if (current != "") current = current " " trim($0)
      next
    }
    END { flush() }
  ' "$1"
}

# 命令语法归一化：保留位置参数数量/顺序/必填性、-- 分隔符，以及每个选项的
# required/optional 与是否带值；只归一占位符名称和描述文案。
# 输出：V <TAB> path <TAB> positional-signature <TAB> sorted-options。
_docs_normalize_commands() {
  awk -F '\t' '
    function add_opt(opt, req, hasval,    item) {
      item = opt ":" req ":" hasval
      if (opts == "") opts = item
      else if (index("," opts ",", "," item ",") == 0) opts = opts "," item
    }
    function sort_options(s,    n, a, i, j, t, out) {
      if (s == "") return "-"
      n = split(s, a, ",")
      for (i = 2; i <= n; i++) {
        t = a[i]; j = i - 1
        while (j >= 1 && a[j] > t) { a[j + 1] = a[j]; j-- }
        a[j + 1] = t
      }
      out = a[1]
      for (i = 2; i <= n; i++) out = out "," a[i]
      return out
    }
    {
      raw = $1
      gsub(/\\\|/, "|", raw)
      sub(/^devenv[[:space:]]+/, "", raw)
      gsub(/<[^>]*>/, "_", raw)
      # 可选旗标整组保留 optional 标记；非旗标方括号是可选位置参数。
      while (match(raw, /\[[^]]*\]/)) {
        bracket = substr(raw, RSTART, RLENGTH)
        if (bracket ~ /-/)
          replacement = " ?OPT? " substr(bracket, 2, length(bracket) - 2) " ?END? "
        else
          replacement = " ?POS? "
        raw = substr(raw, 1, RSTART - 1) replacement substr(raw, RSTART + RLENGTH)
      }
      gsub(/\|/, " ", raw)
      gsub(/[[:space:]]+/, " ", raw)
      sub(/^ /, "", raw); sub(/ $/, "", raw)
      n = split(raw, tok, / /)
      path = ""; path_done = 0; pos = ""; opts = ""; optional = 0
      for (i = 1; i <= n; i++) {
        t = tok[i]
        if (t == "?OPT?") { optional = 1; continue }
        if (t == "?END?") { optional = 0; continue }
        if (t == "?POS?") { path_done = 1; pos = pos "o"; continue }
        if (t == "_") { path_done = 1; pos = pos "r"; continue }
        if (t == "--") { path_done = 1; pos = pos "s"; continue }
        if (t ~ /^-/) {
          path_done = 1
          hasval = 0
          if (i < n && tok[i + 1] !~ /^\?/ && tok[i + 1] !~ /^-/) {
            hasval = 1
            i++
          }
          add_opt(t, (optional ? 0 : 1), hasval)
          continue
        }
        if (!path_done) {
          path = path (path == "" ? "" : " ") t
          continue
        }
        pos = pos "r"
      }
      if (path == "") path = "_unknown"
      print "V\t" path "\t" (pos == "" ? "-" : pos) "\t" sort_options(opts)
    }
  ' | sort -u
}

# 多态命令（同 path 多个手册形态）合并选项并忽略 required/optional，避免把
# graduate 的两阶段语义误报成漂移；单态命令仍走上面的严格比较。
_docs_union_commands() {
  awk -F '\t' '
    function sort_list(s,    n, a, i, j, t, out) {
      if (s == "") return "-"
      n = split(s, a, ",")
      for (i = 2; i <= n; i++) {
        t = a[i]; j = i - 1
        while (j >= 1 && a[j] > t) { a[j + 1] = a[j]; j-- }
        a[j + 1] = t
      }
      out = a[1]
      for (i = 2; i <= n; i++) out = out "," a[i]
      return out
    }
    $1 == "V" {
      key = $2 SUBSEP $3
      path[key] = $2; pos[key] = $3; keys[key] = 1
      n = split($4, a, ",")
      for (i = 1; i <= n; i++) {
        if (a[i] == "-") continue
        split(a[i], b, ":")
        item = b[1] ":" b[3]
        if (!seen[key, item]) {
          list[key] = (list[key] == "" ? item : list[key] "," item)
          seen[key, item] = 1
        }
      }
    }
    END {
      for (key in keys) print "V\t" path[key] "\t" (pos[key] == "" ? "-" : pos[key]) "\t" sort_list(list[key])
    }
  ' | sort -u
}

_docs_help_legend_codes() { # <help-file> → stdout 每行一个码（展开 20–23）
  grep '^退出码：' "$1" | awk -F '|' '
    {
      for (i = 1; i <= NF; i++) {
        segment = $i
        if (!match(segment, /[0-9]+/)) continue
        first = substr(segment, RSTART, RLENGTH) + 0
        rest = substr(segment, RSTART + RLENGTH)
        if (match(rest, /–[0-9]+/)) {
          last = substr(rest, RSTART + 1, RLENGTH - 1) + 0
          for (code = first; code <= last; code++) print code
        } else {
          print first
        }
      }
    }
  ' | sort -nu
}

# 从任意退出码字段文本提取数字并展开 20–23 / 20-23。
_docs_codes_in_text() {
  awk '
    {
      s = $0
      while (match(s, /[0-9]+/)) {
        first = substr(s, RSTART, RLENGTH) + 0
        rest = substr(s, RSTART + RLENGTH)
        if (match(rest, /^[–-][0-9]+/)) {
          last = substr(rest, RSTART + 1, RLENGTH - 1) + 0
          for (code = first; code <= last; code++) print code
          s = substr(rest, RSTART + RLENGTH)
        } else {
          print first
          s = rest
        }
      }
    }
  ' | sort -nu
}

# 主检查。$1 = devenv --help 的完整输出文件。
# 成功设置 DOCS_CATEGORIES=""；失败设置 docs 并把可读明细放入 DOCS_VIOLATIONS。
docs_check() { # <help-file>
  local help_file="$1" root="${REPO_ROOT:-.}" tmp rc=0
  DOCS_VIOLATIONS=""
  DOCS_CATEGORIES=""
  tmp="$(mktemp -d /tmp/devenv-docs-check.XXXXXX)" || return 4

  # 1) 命令路径、位置参数与选项必填/可选字段级一致性。
  _docs_manual_commands "$root/devenv/COMMANDS.md" > "$tmp/manual.raw"
  _docs_help_commands "$help_file" > "$tmp/help.raw"
  _docs_normalize_commands < "$tmp/manual.raw" > "$tmp/manual.strict"
  _docs_normalize_commands < "$tmp/help.raw" > "$tmp/help.strict"
  _docs_union_commands < "$tmp/manual.strict" > "$tmp/manual.union"
  _docs_union_commands < "$tmp/help.strict" > "$tmp/help.union"

  local manual_count help_count
  manual_count="$(wc -l < "$tmp/manual.strict" | tr -d ' ')"
  help_count="$(wc -l < "$tmp/help.strict" | tr -d ' ')"
  if (( manual_count < 20 || help_count < 20 )); then
    _docs_add_violation "命令表解析结果异常（手册=$manual_count 帮助=$help_count，拒绝空集假通过）"
  fi

  # 同一 path 有多个手册形态时按合并字段比较；单态命令严格比较必填性。
  awk -F '\t' '$1 == "V" { count[$2]++ } END { for (p in count) if (count[p] > 1) print p }' \
    "$tmp/manual.strict" | sort -u > "$tmp/manual.multi"
  {
    awk -F '\t' 'NR == FNR { multi[$1] = 1; next } !($2 in multi)' "$tmp/manual.multi" "$tmp/manual.strict"
    awk -F '\t' 'NR == FNR { multi[$1] = 1; next } ($2 in multi)' "$tmp/manual.multi" "$tmp/manual.union"
  } | sort -u > "$tmp/manual.compare"
  {
    awk -F '\t' 'NR == FNR { multi[$1] = 1; next } !($2 in multi)' "$tmp/manual.multi" "$tmp/help.strict"
    awk -F '\t' 'NR == FNR { multi[$1] = 1; next } ($2 in multi)' "$tmp/manual.multi" "$tmp/help.union"
  } | sort -u > "$tmp/help.compare"

  comm -23 "$tmp/manual.compare" "$tmp/help.compare" > "$tmp/manual-only"
  comm -13 "$tmp/manual.compare" "$tmp/help.compare" > "$tmp/help-only"
  local variant path pos opts
  while IFS=$'\t' read -r variant path pos opts; do
    [[ -n "$path" ]] || continue
    _docs_add_violation "命令字段仅手册存在：${path} pos=${pos:-empty} opts=${opts}（帮助缺失或漂移）"
  done < "$tmp/manual-only"
  while IFS=$'\t' read -r variant path pos opts; do
    [[ -n "$path" ]] || continue
    _docs_add_violation "命令字段仅帮助存在：${path} pos=${pos:-empty} opts=${opts}（手册缺失或漂移）"
  done < "$tmp/help-only"

  # 1b) Action 与逐命令期望退出码：帮助尾部必须保留同源字段索引。
  _docs_manual_field_records "$root/devenv/COMMANDS.md" > "$tmp/manual.fields"
  awk '
    /^  \[field\] / {
      line = $0
      sub(/^  \[field\] /, "", line)
      n = split(line, head, / \| action=/)
      if (n != 2) next
      m = split(head[2], tail, / \| exits=/)
      if (m != 2) next
      print head[1] "\t" tail[1] "\t" tail[2]
    }
  ' "$help_file" | sort -u > "$tmp/help.fields"
  local field_count
  field_count="$(wc -l < "$tmp/manual.fields" | tr -d ' ')"
  if (( field_count < 20 )); then
    _docs_add_violation "Action/退出码同源字段索引解析结果异常（$field_count 条，拒绝空集假通过）"
  fi
  comm -23 "$tmp/manual.fields" "$tmp/help.fields" > "$tmp/manual-field-only"
  comm -13 "$tmp/manual.fields" "$tmp/help.fields" > "$tmp/help-field-only"
  local field_command field_action field_exits
  while IFS=$'\t' read -r field_command field_action field_exits; do
    [[ -n "$field_command" ]] || continue
    _docs_add_violation "Action/退出码字段仅手册存在：${field_command} | action=${field_action} | exits=${field_exits}"
  done < "$tmp/manual-field-only"
  while IFS=$'\t' read -r field_command field_action field_exits; do
    [[ -n "$field_command" ]] || continue
    _docs_add_violation "Action/退出码字段仅帮助存在：${field_command} | action=${field_action} | exits=${field_exits}"
  done < "$tmp/help-field-only"

  # 2) 全局退出码枚举：手册逐码登记，帮助末行必须覆盖同一码集合。
  awk '
    /^## 退出码枚举/ { in_exit = 1; next }
    in_exit && /^\|/ {
      line = $0
      gsub(/\\\|/, "@@PIPE@@", line)
      split(line, c, "|")
      code = c[2]
      gsub(/[[:space:]]/, "", code)
      if (code ~ /^[0-9]+$/) print code
      next
    }
    in_exit && NF && !/^\|/ { in_exit = 0 }
  ' "$root/devenv/COMMANDS.md" | sort -nu > "$tmp/manual.codes"
  _docs_help_legend_codes "$help_file" > "$tmp/help.codes"
  local manual_code_count help_code_count command_code_count
  manual_code_count="$(wc -l < "$tmp/manual.codes" | tr -d ' ')"
  help_code_count="$(wc -l < "$tmp/help.codes" | tr -d ' ')"
  if (( manual_code_count == 0 || help_code_count == 0 )); then
    _docs_add_violation "全局退出码枚举为空（手册=$manual_code_count 帮助=$help_code_count，拒绝空集假通过）"
  fi
  comm -23 "$tmp/manual.codes" "$tmp/help.codes" > "$tmp/manual-code-only"
  comm -13 "$tmp/manual.codes" "$tmp/help.codes" > "$tmp/help-code-only"
  while IFS= read -r code; do
    [[ -n "$code" ]] || continue
    _docs_add_violation "退出码 ${code} 在手册已登记，但帮助的全局退出码枚举缺失"
  done < "$tmp/manual-code-only"
  while IFS= read -r code; do
    [[ -n "$code" ]] || continue
    _docs_add_violation "退出码 ${code} 仅在帮助全局枚举出现，手册未登记"
  done < "$tmp/help-code-only"

  # 逐命令声明的码必须被全局表与帮助图例覆盖（例如 test/harness 的 exit 1）。
  cut -f3 "$tmp/manual.fields" | _docs_codes_in_text > "$tmp/command.codes"
  command_code_count="$(wc -l < "$tmp/command.codes" | tr -d ' ')"
  if (( command_code_count == 0 )); then
    _docs_add_violation "逐命令退出码集合为空（拒绝空集假通过）"
  fi
  comm -23 "$tmp/command.codes" "$tmp/manual.codes" > "$tmp/command-manual-code-only"
  comm -23 "$tmp/command.codes" "$tmp/help.codes" > "$tmp/command-help-code-only"
  while IFS= read -r code; do
    [[ -n "$code" ]] || continue
    _docs_add_violation "逐命令退出码 ${code} 未进入手册全局枚举"
  done < "$tmp/command-manual-code-only"
  while IFS= read -r code; do
    [[ -n "$code" ]] || continue
    _docs_add_violation "逐命令退出码 ${code} 未进入帮助全局图例"
  done < "$tmp/command-help-code-only"

  # 3) 权威手册必须覆盖并发语义、输出分流与 JSON schema；帮助必须说明 --json。
  awk '
    /^## 并发语义/ { in_section = 1 }
    in_section && /^## / && $0 !~ /^## 并发语义/ { exit }
    in_section { print }
  ' "$root/devenv/COMMANDS.md" > "$tmp/concurrency.md"
  local marker
  for marker in \
    '| 命令 | 持有锁/租约 | 互斥对象 |' \
    'stack-<wt>' \
    'stack-<wt>.lease' \
    'e2e-lifecycle-<wt>'; do
    grep -Fq "$marker" "$tmp/concurrency.md" \
      || _docs_add_violation "并发语义章节缺字段：${marker}"
  done
  awk '
    /^## 输出协议与 JSON schema/ { in_section = 1 }
    in_section && /^## / && $0 !~ /^## 输出协议与 JSON schema/ { exit }
    in_section { print }
  ' "$root/devenv/COMMANDS.md" > "$tmp/output.md"
  if ! grep -q '^## 输出协议与 JSON schema' "$tmp/output.md"; then
    _docs_add_violation "COMMANDS.md 缺「输出协议与 JSON schema」权威章节"
  fi
  for marker in \
    '"command":"<cmd>"' \
    'JSON/JSONL' \
    'stdout' \
    'stderr' \
    'exec/shell/logs' \
    '子进程原始流' \
    '不得混入结果流'; do
    grep -Fq "$marker" "$tmp/output.md" \
      || _docs_add_violation "输出协议/JSON schema 缺字段：${marker}"
  done
  if ! grep -q -- '--json' "$help_file"; then
    _docs_add_violation "devenv --help 未说明 --json 输出协议"
  fi

  # 4) 短入口文档：阅读预算 + 权威指针（不以行数替代指针质量）。
  local agents_lines
  agents_lines="$(wc -l < "$root/AGENTS.md" 2>/dev/null | tr -d ' ' || printf '0')"
  if (( agents_lines >= 200 )); then
    _docs_add_violation "AGENTS.md 达到 ${agents_lines} 行，超出 <200 行阅读预算"
  fi
  local pointer
  for pointer in \
    'devenv/COMMANDS.md' \
    'docs/agents/worktree-guide.md' \
    'docs/agents/session-protocol.md' \
    'docs/agents/issue-tracker.md'; do
    grep -q "$pointer" "$root/AGENTS.md" 2>/dev/null \
      || _docs_add_violation "AGENTS.md 缺权威指针：${pointer}"
  done

  # 5) worktree 三分类与手工步骤；会话协议仅文档化。
  if [[ ! -f "$root/.worktreeinclude" ]] \
    || ! grep -q '^## 可复制' "$root/.worktreeinclude" \
    || ! grep -q '^## 每 worktree 必须重新生成' "$root/.worktreeinclude" \
    || ! grep -q '^## 不得复制' "$root/.worktreeinclude"; then
    _docs_add_violation ".worktreeinclude 缺可复制/每 worktree 必须重新生成/不得复制三分类"
  fi
  if [[ ! -f "$root/docs/agents/worktree-guide.md" ]] \
    || ! grep -q 'git worktree add' "$root/docs/agents/worktree-guide.md" \
    || ! grep -q '保证边界' "$root/docs/agents/worktree-guide.md" \
    || ! grep -q '.worktreeinclude' "$root/docs/agents/worktree-guide.md"; then
    _docs_add_violation "worktree 指引缺手工步骤、保证边界或 .worktreeinclude 指针"
  fi
  if [[ ! -f "$root/docs/agents/session-protocol.md" ]] \
    || ! grep -q 'doctor' "$root/docs/agents/session-protocol.md" \
    || ! grep -q 'verify' "$root/docs/agents/session-protocol.md"; then
    _docs_add_violation "会话首尾协议缺 doctor/verify 文档化步骤"
  fi
  if ! grep -q '状态事实源' "$root/docs/agents/issue-tracker.md" 2>/dev/null; then
    _docs_add_violation "issue tracker 未明确为状态事实源"
  fi

  if [[ -n "$DOCS_VIOLATIONS" ]]; then
    DOCS_CATEGORIES="docs"
    rc=4
  fi
  rm -rf "$tmp"
  return "$rc"
}
