# shellcheck shell=bash
# ============================================================================
# 文档一致性门禁库（#76；被 devenv/devenv source，不直接执行）
#
# COMMANDS.md 是命令面唯一权威。本库独立解析：
#   - 手册 Action/Command/退出码/用途表中的命令路径与选项；
#   - devenv --help 的命令路径与选项（帮助描述由「用途」列渲染，见 usage_render）；
#   - 「命令速查」生成区与命令表的同源（`devenv docs --write` 重写）；
#   - 全局退出码枚举与输出协议/JSON schema 章节；
#   - AGENTS 入口阅读预算；
#   - 智能体界面静态门禁（devenv/lib/agent-surface.sh：指针完整性 / ADR 命名 /
#     证据目录约定 / compose 无 bind / 供应链补充声明 / 版本矩阵 / worktree 三分类 /
#     CI 轨道不含 journey / 旧点位证据 UI 迁移登记）。
# 任一漂移 → exit 4 + categories=docs（7–10 为 e2e 保留码段）。校验只读；命令速查与
# 帮助描述都是命令表的生成视图，不是第二份事实源。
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

# 命令表逐行结构校验：四列必须在反引号/数字过滤前独立存在且非空白。
_docs_manual_row_errors() { # <COMMANDS.md>
  awk '
    function trim(s) { sub(/^[[:space:]]+/, "", s); sub(/[[:space:]]+$/, "", s); return s }
    /^\|/ {
      line = $0
      gsub(/\\\|/, "@@PIPE@@", line)
      n = split(line, cells, "|")
      if (cells[2] ~ /Action/ && cells[3] ~ /Command/ && cells[4] ~ /退出码/) {
        in_table = 1
        next
      }
      if (in_table) {
        if (n < 6) {
          printf "line %d: 命令表列数不足/缺退出码或用途列：%s\n", NR, line
          next
        }
        if (cells[2] ~ /^[[:space:]]*:?-+:?[[:space:]]*$/) next
        action = trim(cells[2]); command = trim(cells[3]); exits = trim(cells[4]); use = trim(cells[5])
        if (action == "" || command == "" || exits == "" || use == "")
          printf "line %d: blank Action/Command/退出码/用途（action=%s command=%s exits=%s use=%s）\n", NR, action, command, exits, use
        else if (command !~ /`devenv[[:space:]]/)
          printf "line %d: Command 缺 devenv 命令：%s\n", NR, command
        else if (exits !~ /[0-9]/)
          printf "line %d: 退出码字段无数字：%s\n", NR, exits
        else if (length(use) > 240)
          printf "line %d: 用途超过 240（字节或字符，随 awk 实现）：%s\n", NR, use
        else if (substr(use, 1, 1) == "[")
          printf "line %d: 用途不得以 [ 开头（帮助解析器会把它当作语法折行）：%s\n", NR, use
      }
      next
    }
    { in_table = 0 }
  ' "$1"
}

# 从手册命令表提取机器字段：raw command <TAB> Action <TAB> exit cell。
# 只供门禁核对（字段非空、逐命令退出码 ⊆ 全局枚举）；帮助不再复制这份索引。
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

# 命令表逐命令速查记录（保持表内顺序）：raw command <TAB> 用途 <TAB> 退出码。
# 「命令速查」生成区由它生成；命令描述只在命令表里手写一份。
_docs_manual_quick_records() { # <COMMANDS.md>
  awk '
    function trim(s) { sub(/^[[:space:]]+/, "", s); sub(/[[:space:]]+$/, "", s); return s }
    function emit(command_cell, exit_cell, use_cell,    rest, span) {
      rest = command_cell
      while (match(rest, /`[^`]+`/)) {
        span = substr(rest, RSTART + 1, RLENGTH - 2)
        gsub(/@@PIPE@@/, "|", span)
        if (span ~ /^devenv[[:space:]]/) print span "\t" trim(use_cell) "\t" trim(exit_cell)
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
      if (in_table && n >= 6 && cells[4] ~ /[0-9]/) emit(cells[3], cells[4], cells[5])
      next
    }
    { in_table = 0 }
  ' "$1"
}

# 「命令速查」生成区整块（含 BEGIN/END 标记行）。表格单元格里的 | 必须写成 \|。
_docs_quick_index_block() { # <COMMANDS.md>
  printf '<!-- BEGIN 命令速查 -->\n'
  printf '| 命令 | 用途 | 退出码 |\n'
  printf '|---|---|---|\n'
  _docs_manual_quick_records "$1" | LC_ALL=C awk -F '\t' '
    function esc(s,    out, i, c) {
      out = ""
      for (i = 1; i <= length(s); i++) { c = substr(s, i, 1); out = out (c == "|" ? "\\|" : c) }
      return out
    }
    function unpipe(s,    out, i) {
      out = ""
      while ((i = index(s, "@@PIPE@@")) > 0) { out = out substr(s, 1, i - 1) "\\|"; s = substr(s, i + 10) }
      return out s
    }
    { printf "| `%s` | %s | %s |\n", esc($1), unpipe($2), unpipe($3) }
  '
  printf '<!-- END 命令速查 -->\n'
}

# 生成区与命令表一致返回 0；缺标记或内容不同返回 1。
_docs_quick_index_matches() { # <COMMANDS.md>
  local manual="$1" tmp rc=0
  tmp="$(mktemp -d /tmp/devenv-quick-check.XXXXXX)" || return 1
  _docs_quick_index_block "$manual" > "$tmp/expected"
  awk '
    /^<!-- BEGIN 命令速查 -->$/ { inblock = 1 }
    inblock { print }
    /^<!-- END 命令速查 -->$/ { inblock = 0; seen = 1 }
    END { if (!seen) exit 1 }
  ' "$manual" > "$tmp/actual" || { rm -rf "$tmp"; return 1; }
  cmp -s "$tmp/expected" "$tmp/actual" || rc=1
  rm -rf "$tmp"
  return "$rc"
}

# 用生成内容替换 BEGIN/END 之间的整块；缺标记即失败（不猜测插入位置）。
docs_write_quick_index() { # <COMMANDS.md>
  local manual="$1" tmp
  grep -q '^<!-- BEGIN 命令速查 -->$' "$manual" || return 1
  grep -q '^<!-- END 命令速查 -->$' "$manual" || return 1
  tmp="$(mktemp -d /tmp/devenv-quick-write.XXXXXX)" || return 1
  _docs_quick_index_block "$manual" > "$tmp/block" || { rm -rf "$tmp"; return 1; }
  awk -v block="$tmp/block" '
    /^<!-- BEGIN 命令速查 -->$/ {
      inblock = 1
      while ((getline l < block) > 0) print l
      close(block)
      next
    }
    /^<!-- END 命令速查 -->$/ { inblock = 0; next }
    !inblock { print }
  ' "$manual" > "$tmp/out" || { rm -rf "$tmp"; return 1; }
  cat "$tmp/out" > "$manual" || { rm -rf "$tmp"; return 1; }
  rm -rf "$tmp"
  return 0
}

# 帮助渲染：模板只列语法（段标题 + 用法行 + 退出码图例），用法行的描述取自
# COMMANDS.md 命令表「用途」列，按归一化语法键连接。模板里有表里没有的语法、或
# 表里有模板没列的命令，都在帮助里留下诊断标记（docs_check 据此判漂移）。
usage_render() { # <template-file>
  local root="${REPO_ROOT:-.}" template="$1" tmp manual
  manual="$root/devenv/COMMANDS.md"
  tmp="$(mktemp -d /tmp/devenv-usage.XXXXXX)" || return 1
  _docs_help_commands "$template" \
    | LC_ALL=C awk -F '\t' '{ printf "%s\t%s\tH%d\n", $1, $2, NR }' > "$tmp/help.in"
  if [[ -f "$manual" ]]; then
    _docs_manual_quick_records "$manual" \
      | LC_ALL=C awk -F '\t' '{ printf "%s\t%s\tM%d\n", $1, $2, NR }' > "$tmp/manual.in"
  else
    : > "$tmp/manual.in"
  fi
  cat "$tmp/help.in" "$tmp/manual.in" | _docs_normalize_commands > "$tmp/keys"
  # LC_ALL=C：按字节算宽度（各平台 awk 的 length 语义一致），多字节字符原样透传。
  LC_ALL=C awk -F '\t' '
    function matched(hid, mi,    i, j, a, b, na, nb) {
      # 每个键后带换行，split 的末元素为空串——空串不得算相等
      na = split(keys[hid], a, "\n"); nb = split(keys[mi], b, "\n")
      for (i = 1; i <= na; i++) for (j = 1; j <= nb; j++) if (a[i] != "" && a[i] == b[j]) return 1
      return 0
    }
    function render(raw, use) {
      if (length("  " raw) < 26) printf "  %-26s%s\n", raw, use
      else printf "  %s\n%28s%s\n", raw, "", use
    }
    function unpipe(s,    out, i) {
      out = ""
      while ((i = index(s, "@@PIPE@@")) > 0) { out = out substr(s, 1, i - 1) "|"; s = substr(s, i + 10) }
      return out s
    }
    FILENAME == ARGV[1] { keys[$5] = keys[$5] $1 "\t" $2 "\t" $3 "\t" $4 "\n"; next }
    FILENAME == ARGV[2] { mraw[++mcount] = unpipe($1); muse[mcount] = unpipe($2); mid[mcount] = $3; next }
    FILENAME == ARGV[3] { hraw[++hcount] = $1; hid[hcount] = $3; hline[hcount] = $2; lines[$2] = 1; next }
    /^  +\[/ { next }   # 语法折行已由 _docs_help_commands 并入上一条用法行
    {
      # FNR：模板内的行号（NR 跨文件累计，不能用来对模板行）
      if (FNR in lines) {
        for (hi = 1; hi <= hcount; hi++) if (hline[hi] == FNR) {
          use = ""
          # 一条语法可对应多行（e2e graduate 两段式）：全部记为已引用，描述取表内首行
          for (mi = 1; mi <= mcount; mi++) if (matched(hid[hi], mid[mi])) {
            used[mi] = 1
            if (use == "") use = muse[mi]
          }
          if (use == "") render(hraw[hi], "【无表项：" hraw[hi] "】")
          else render(hraw[hi], use)
        }
        next
      }
      print $0
    }
    END {
      for (mi = 1; mi <= mcount; mi++) if (!(mi in used)) printf "【未引用：%s】\n", mraw[mi]
    }
  ' "$tmp/keys" "$tmp/manual.in" "$tmp/help.in" "$template"
  rm -rf "$tmp"
}

# 从帮助文本提取命令语法（含折行选项），输出：raw command <TAB> help line。
_docs_help_commands() { # <help-file>
  # LC_ALL=C：BSD awk 在 UTF-8 locale 下多字节处理不可靠（[一-龥] 会误匹配任意
  # ASCII 字符；逐字符 [[:space:]] 触发 towc 失败）。C locale 下按字节处理稳定，
  # 用 [\200-\377] 判定「描述起首的非 ASCII 字节」。
  LC_ALL=C awk '
    # 逐字符空白判定用 ASCII 比较：macOS BSD awk 在 C.UTF-8 下对多字节字符
    # 应用 [[:space:]] 会 towc 转换失败（整个帮助解析中止，命令字段假缺失）。
    function is_space(c) { return c == " " || c == "\t" }
    function trim(s) { sub(/^[[:space:]]+/, "", s); sub(/[[:space:]]+$/, "", s); return s }
    function syntax_of(line,    i, j, c, nextc, in_angle, in_bracket, out) {
      out = ""; in_angle = 0; in_bracket = 0
      for (i = 1; i <= length(line); i++) {
        c = substr(line, i, 1)
        if (c == "<") in_angle = 1
        else if (c == ">" && in_angle) in_angle = 0
        else if (c == "[") in_bracket = 1
        else if (c == "]" && in_bracket) in_bracket = 0
        if (!in_angle && !in_bracket && is_space(c)) {
          j = i
          while (j < length(line) && is_space(substr(line, j + 1, 1))) j++
          nextc = substr(line, j + 1, 1)
          if (j > i || nextc ~ /[\200-\377]/) break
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
# 输出：V <TAB> path <TAB> positional-signature <TAB> sorted-options [<TAB> id]。
# 第 3 个输入字段（可选）原样带到输出行尾，供 usage_render 把归一化结果连回原始命令；
# 门禁调用只传两个字段，输出与此前逐字节相同。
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
    function without_option(s, target,    n, a, i, out) {
      n = split(s, a, ","); out = ""
      for (i = 1; i <= n; i++) {
        if (a[i] ~ "^" target ":") continue
        out = out (out == "" ? "" : ",") a[i]
      }
      return (out == "" ? "-" : out)
    }
    function graduate_stage2(s,    n, a, i, b, item, out) {
      # graduate 的确认段只接受 --confirm 与 --by；--fixed/--run-id 属于未确认段。
      n = split(s, a, ","); out = ""
      for (i = 1; i <= n; i++) {
        split(a[i], b, ":")
        if (b[1] == "--confirm") item = b[1] ":1:" b[3]
        else if (b[1] == "--by") item = a[i]
        else continue
        out = out (out == "" ? "" : ",") item
      }
      return (out == "" ? "-" : out)
    }
    {
      raw = $1
      id = ($3 == "" ? "" : "\t" $3)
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
      opts = sort_options(opts)
      if (path == "e2e graduate" && opts ~ /--confirm:0:/ && (opts ~ /--fixed:/ || opts ~ /--run-id:/)) {
        print "V\t" path "\t" (pos == "" ? "-" : pos) "\t" without_option(opts, "--confirm") id
        print "V\t" path "\t" (pos == "" ? "-" : pos) "\t" graduate_stage2(opts) id
        next
      }
      print "V\t" path "\t" (pos == "" ? "-" : pos) "\t" opts id
    }
  ' | sort -u
}

_docs_help_legend_codes() { # <help-file> → stdout 每行一个码（展开 20–23）
  grep '^退出码：' "$1" | _docs_codes_in_text
}

# 从任意退出码字段文本提取数字并展开 20–23 / 20-23；反向/残缺范围即失败。
# 先把 en-dash 归一为 ASCII 连字符（sed 字节级匹配，跨 locale 稳定）；awk 内只用
# ASCII `-`：macOS BSD awk 在 C locale 下会把多字节 `[–-]` 误解析成字节区间，
# 连中文文本也会被当成非法范围。
_docs_codes_in_text() {
  sed 's/–/-/g' | awk '
    function invalid(reason) { printf "invalid exit code range: %s\n", reason > "/dev/stderr"; exit 2 }
    {
      s = $0
      while (match(s, /[0-9]+/)) {
        prefix = substr(s, 1, RSTART - 1)
        if (prefix ~ /-$/) invalid(s)
        first = substr(s, RSTART, RLENGTH) + 0
        rest = substr(s, RSTART + RLENGTH)
        if (match(rest, /^-[0-9]+/)) {
          last = substr(rest, RSTART + 1, RLENGTH - 1) + 0
          if (first > last) invalid(s)
          for (code = first; code <= last; code++) print code
          s = substr(rest, RSTART + RLENGTH)
        } else {
          if (substr(rest, 1, 1) == "-") invalid(s)
          print first
          s = rest
        }
      }
      if (s ~ /-/) invalid(s)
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

  # 0) 命令表逐行结构必须先合法；空白字段不能被后续抽取静默跳过。
  _docs_manual_row_errors "$root/devenv/COMMANDS.md" > "$tmp/manual-row-errors"
  while IFS= read -r row_error; do
    [[ -n "$row_error" ]] || continue
    _docs_add_violation "命令表行字段非法：${row_error}"
  done < "$tmp/manual-row-errors"

  # 1) 命令路径、位置参数与选项必填/可选字段级一致性。
  _docs_manual_commands "$root/devenv/COMMANDS.md" > "$tmp/manual.raw"
  _docs_help_commands "$help_file" > "$tmp/help.raw"
  _docs_normalize_commands < "$tmp/manual.raw" > "$tmp/manual.strict"
  _docs_normalize_commands < "$tmp/help.raw" > "$tmp/help.strict"

  local manual_count help_count
  manual_count="$(wc -l < "$tmp/manual.strict" | tr -d ' ')"
  help_count="$(wc -l < "$tmp/help.strict" | tr -d ' ')"
  if (( manual_count < 20 || help_count < 20 )); then
    _docs_add_violation "命令表解析结果异常（手册=$manual_count 帮助=${help_count}，拒绝空集假通过）"
  fi

  # 逐形态严格比较；仅 e2e graduate 的两阶段互斥在归一化层显式展开，
  # 不再按 path union 清空 requiredness 或形态基数。
  comm -23 "$tmp/manual.strict" "$tmp/help.strict" > "$tmp/manual-only"
  comm -13 "$tmp/manual.strict" "$tmp/help.strict" > "$tmp/help-only"
  local variant path pos opts
  while IFS=$'\t' read -r variant path pos opts; do
    [[ -n "$path" ]] || continue
    _docs_add_violation "命令字段仅手册存在：${path} pos=${pos:-empty} opts=${opts}（帮助缺失或漂移）"
  done < "$tmp/manual-only"
  while IFS=$'\t' read -r variant path pos opts; do
    [[ -n "$path" ]] || continue
    _docs_add_violation "命令字段仅帮助存在：${path} pos=${pos:-empty} opts=${opts}（手册缺失或漂移）"
  done < "$tmp/help-only"

  # 1b) Action 与逐命令期望退出码：表内字段必须齐全非空（帮助不再复制这份索引；
  #     逐命令退出码 ⊆ 全局枚举/帮助图例见第 2 段）。
  _docs_manual_field_records "$root/devenv/COMMANDS.md" > "$tmp/manual.fields"
  local field_count
  field_count="$(wc -l < "$tmp/manual.fields" | tr -d ' ')"
  if (( field_count < 20 )); then
    _docs_add_violation "命令表 Action/退出码字段解析结果异常（$field_count 条，拒绝空集假通过）"
  fi
  awk -F '\t' 'NF < 3 || $1 ~ /^[[:space:]]*$/ || $2 ~ /^[[:space:]]*$/ || $3 ~ /^[[:space:]]*$/ { print }' \
    "$tmp/manual.fields" > "$tmp/empty-fields"
  while IFS= read -r empty_field; do
    [[ -n "$empty_field" ]] || continue
    _docs_add_violation "命令字段存在空白 Command/Action/退出码：${empty_field}"
  done < "$tmp/empty-fields"

  # 1c) 「命令速查」生成区必须与命令表同源（`devenv docs --write` 重写）。
  if ! _docs_quick_index_matches "$root/devenv/COMMANDS.md"; then
    _docs_add_violation "命令速查区与命令表不同步或缺失：运行 ./devenv/devenv docs --write 重写"
  fi

  # 1d) 帮助不得含渲染诊断标记：模板里有表里没有的语法、或表里有模板没列的命令，
  #     usage_render 都会留下标记（与 1 的字段级比较互为独立信号）。
  local render_diag
  render_diag="$(grep -n '【无表项：\|【未引用：' "$help_file" | head -5 || true)"
  if [[ -n "$render_diag" ]]; then
    _docs_add_violation "帮助含渲染诊断标记（帮助模板与命令表未对齐）：${render_diag//$'\n'/ ；}"
  fi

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
  _docs_help_legend_codes "$help_file" > "$tmp/help.codes" || {
    _docs_add_violation "帮助全局退出码图例含非法范围（反向或缺端点）"
    : > "$tmp/help.codes"
  }
  local manual_code_count help_code_count command_code_count
  manual_code_count="$(wc -l < "$tmp/manual.codes" | tr -d ' ')"
  help_code_count="$(wc -l < "$tmp/help.codes" | tr -d ' ')"
  if (( manual_code_count == 0 || help_code_count == 0 )); then
    _docs_add_violation "全局退出码枚举为空（手册=$manual_code_count 帮助=${help_code_count}，拒绝空集假通过）"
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
  if ! cut -f3 "$tmp/manual.fields" | _docs_codes_in_text > "$tmp/command.codes"; then
    _docs_add_violation "逐命令退出码字段含非法范围（反向或缺端点）"
    : > "$tmp/command.codes"
  fi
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
    '"command":"<cmd>","status":"ok|failed","exitCode":N' \
    '`docs`' \
    '`lint`' \
    '`typecheck`' \
    '`test_unit`' \
    '`lifecycle`' \
    '`diff`' \
    '`not-run`' \
    '`skipped`' \
    '`fail(<code>)`' \
    '`ok`，失败为' \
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

  # 4) 短入口文档：阅读预算（指针完整性与 worktree 三分类见 agent_surface_check）。
  local agents_lines
  agents_lines="$(wc -l < "$root/AGENTS.md" 2>/dev/null | tr -d ' ' || printf '0')"
  if (( agents_lines >= 200 )); then
    _docs_add_violation "AGENTS.md 达到 ${agents_lines} 行，超出 <200 行阅读预算"
  fi

  # 5) 智能体界面静态门禁（指针完整性 / ADR 命名 / 证据目录 / compose 无 bind /
  #    供应链补充声明 / 版本矩阵 / .worktreeinclude 三分类）。
  if ! declare -F agent_surface_check >/dev/null 2>&1; then
    local _docs_lib_dir
    _docs_lib_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    # shellcheck source=agent-surface.sh
    if [[ -f "$_docs_lib_dir/agent-surface.sh" ]]; then
      source "$_docs_lib_dir/agent-surface.sh"
    fi
  fi
  if declare -F agent_surface_check >/dev/null 2>&1; then
    if ! agent_surface_check "$root"; then
      local surface_violation
      while IFS= read -r surface_violation; do
        [[ -n "$surface_violation" ]] || continue
        _docs_add_violation "$surface_violation"
      done <<< "$AGENT_SURFACE_VIOLATIONS"
    fi
  else
    _docs_add_violation "devenv/lib/agent-surface.sh 缺失（智能体界面静态门禁不可用）"
  fi

  if [[ -n "$DOCS_VIOLATIONS" ]]; then
    DOCS_CATEGORIES="docs"
    rc=4
  fi
  rm -rf "$tmp"
  return "$rc"
}
