# shellcheck shell=bash
# ============================================================================
# 智能体界面静态门禁库（agent-facing prose → 可执行检查）
#
# 被 devenv/devenv、devenv/lib/docs.sh 与 devenv/test/agent-surface-offline.test.sh
# source，不直接执行。纯静态：不触网络 / 容器 / 引擎，单次运行 < 1 秒；
# 宿主工具只用 bash / grep / sed / awk / find / jq / git。
#
# agent_surface_check <root>：写 AGENT_SURFACE_VIOLATIONS（换行分隔），干净返回 0，
# 有违规返回 1。检查项：
#   a) 指针完整性  AGENTS.md / CLAUDE.md / docs/agents/*.md 反引号内的仓库相对路径必须存在；
#                  紧跟「（可选）」的指针不检查（目标允许缺失，如尚未建立的 GLOSSARY.md）
#   b) ADR 命名    docs/adr/ 文件名格式 + 时间戳合法 + 时间戳唯一
#   c) 证据目录    EVIDENCE_DIR 默认值只落 .artifacts/<票号>-<slug>/ 或
#                  .artifacts/{e2e,ci,auth-acceptance}/；.artifacts/ 必须被 .gitignore 忽略
#   d) compose     devenv/compose*.yaml 禁止 network_mode: host 与宿主路径 bind 挂载
#   e) 供应链补充  devenv/lib/supply-chain.sh 静态门禁尚未覆盖的声明
#   f) 版本矩阵    docs/research/README.md 版本矩阵 ↔ catalog / images.lock 的精确 pin
#   g) worktree    .worktreeinclude 三分类标题（自 docs_check 迁入）
#   h) @import     CLAUDE.md 里 @路径 后必须是空白或行尾（否则 Claude Code 静默不导入），
#                  且导入目标必须存在
#   i) 文档内链    docs/**/*.md 与根目录 *.md 的相对 Markdown 链接目标必须存在
#                  (#73b5588 删除 docs/agents/ 后 ADR 内链断而门禁未报——补此检查）
#   j) CI 轨道     .github/workflows/*.yml|yaml 不得调用 `devenv journey`
#                  （journey 是显式验收命令，不在 CI 常规门禁）
#   k) 迁移登记    旧点位/证据 UI 迁移登记（#195/#217）中的组件/API 测试、同源 smoke
#                  脚本与 explore charter 与实际文件一致，且 charter 不落入 journey 目录
#
# agent_surface_orphans <root>：docs/agents/*.md 必须能从 AGENTS.md / CLAUDE.md 沿仓库相对
# 引用传递到达（暂不接入 docs_check）。
#
# 判定口径（有意为之，避免把「文档树整体移除」误判为指针漂移）：
#   - 目标缺失且其父目录也不存在 → 视为子树整体移除，不判悬空；
#   - 目录指针（结尾 /）缺失 → 同上不判悬空；文件指针的父目录存在而文件缺失 → 判悬空；
#   - GLOSSARY.md 与 docs/adr/ 是领域文档对：docs/adr/ 不存在时不判 GLOSSARY.md 悬空。
#
# 已知偏离登记（pre-existing；本次不得改文档/脚本，故显式登记并上报，禁止新增）：
#   1. docs/adr/ 有两条 ADR 共用时间戳 2026-11-29-00-30（charter 认领 / 毕业转写）；
#   修复任一条后应删除对应登记；新增登记需审查。
# ============================================================================

AGENT_SURFACE_VIOLATIONS=""

# --- 已知偏离登记（见文件头说明） -------------------------------------------
AS_KNOWN_POINTER_GAPS=''
AS_KNOWN_ADR_DUP_TIMESTAMPS='2026-11-29-00-30'
AS_KNOWN_EVIDENCE_DIRS=''

_as_add() { AGENT_SURFACE_VIOLATIONS+="${AGENT_SURFACE_VIOLATIONS:+$'\n'}$1"; }

_as_in_list() { # <换行分隔列表> <needle>；命中返回 0
  local line
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    [[ "$line" == "$2" ]] && return 0
  done <<< "$1"
  return 1
}

# --- 极简 YAML 读取（不 source 供应链库，保持本库自包含） --------------------
_as_yaml_scalar() { # <file> <顶层键> → 值（去引号/行尾注释）
  LC_ALL=C awk -v want="$2" '
    $0 ~ "^" want "[ \t]*:" {
      v = $0; sub(/^[^:]*:/, "", v); sub(/[ \t]+#.*$/, "", v)
      gsub(/^[ \t]+|[ \t]+$/, "", v); gsub(/^"|"$/, "", v)
      print v; exit
    }
  ' "$1"
}

_as_yaml_list() { # <file> <顶层键> → 每行一项（inline [a, b] 与块状 "- a"）
  LC_ALL=C awk -v want="$2" '
    $0 ~ "^" want "[ \t]*:" {
      rest = $0; sub(/^[^:]*:/, "", rest); gsub(/^[ \t]+|[ \t]+$/, "", rest)
      if (rest ~ /^\[/) {
        sub(/^\[/, "", rest); sub(/\][ \t]*$/, "", rest)
        n = split(rest, a, ",")
        for (i = 1; i <= n; i++) {
          v = a[i]; gsub(/^[ \t]+|[ \t]+$/, "", v); gsub(/^"|"$/, "", v)
          if (v != "") print v
        }
        exit
      }
      inlist = 1; next
    }
    inlist && /^[ \t]*-[ \t]+/ {
      v = $0; sub(/^[ \t]*-[ \t]+/, "", v); sub(/[ \t]+#.*$/, "", v)
      gsub(/^[ \t]+|[ \t]+$/, "", v); gsub(/^"|"$/, "", v)
      if (v != "") print v
      next
    }
    inlist && /^[^ \t#]/ { exit }
  ' "$1"
}

_as_catalog_value() { # <pnpm-workspace.yaml> <包名> → catalog 精确 pin
  LC_ALL=C awk -v want="$2" '
    /^catalog[ \t]*:/ { incat = 1; next }
    incat && /^[^ \t#]/ { incat = 0 }
    incat && /^[ \t]+[^ \t#]/ {
      line = $0; sub(/[ \t]+#.*$/, "", line)
      key = line; sub(/:.*$/, "", key)
      gsub(/^[ \t]+|[ \t]+$/, "", key); gsub(/^"|"$/, "", key)
      if (key != want) next
      val = line; sub(/^[^:]*:/, "", val)
      gsub(/^[ \t]+|[ \t]+$/, "", val); gsub(/^"|"$/, "", val)
      print val; exit
    }
  ' "$1"
}

_as_lock_value() { # <images.lock> <KEY> → 值（不 source，避免执行内容）
  LC_ALL=C awk -F= -v k="$2" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' "$1"
}

# --- a) 指针完整性 -----------------------------------------------------------
_as_pointer_spans() { # <file> → 每行一个反引号内、符合前缀约定的路径
  LC_ALL=C awk '
    {
      line = $0
      while (match(line, /`[^`]+`/)) {
        span = substr(line, RSTART + 1, RLENGTH - 2)
        line = substr(line, RSTART + RLENGTH)
        if (line ~ /^[[:blank:]]*（可选）/) continue   # 显式标为可选的指针不检查
        if (span ~ /^(devenv|docs|apps|packages|\.claude|\.github)\/[^` ]+$/ \
            || span == ".worktreeinclude" || span == "GLOSSARY.md")
          print span
      }
    }
  ' "$1"
}

_as_pointer_files() { # <root> → 每行一个待扫的仓库相对文件
  local root="$1" f
  [[ -f "$root/AGENTS.md" ]] && printf 'AGENTS.md\n'
  [[ -f "$root/CLAUDE.md" ]] && printf 'CLAUDE.md\n'
  for f in "$root"/docs/agents/*.md; do
    [[ -f "$f" ]] || continue
    printf 'docs/agents/%s\n' "${f##*/}"
  done
  return 0
}

_as_check_pointers() { # <root>
  local root="$1" f span p dir is_dir
  while IFS= read -r f; do
    [[ -n "$f" ]] || continue
    while IFS= read -r span; do
      [[ -n "$span" ]] || continue
      case "$span" in *'<'*|*'>'*|*'*'*) continue ;; esac
      is_dir=0
      case "$span" in */) is_dir=1 ;; esac
      p="$span"
      p="${p%%:[0-9]*}"          # 去 :行号 后缀
      p="${p%[.,;:!?]}"          # 去尾随标点
      p="${p%/}"
      [[ -n "$p" ]] || continue
      [[ -e "$root/$p" ]] && continue
      _as_in_list "$AS_KNOWN_POINTER_GAPS" "${f}|${p}" && continue
      dir="${p%/*}"
      if [[ "$dir" != "$p" && ! -d "$root/$dir" ]]; then continue; fi  # 子树整体移除
      if (( is_dir )); then continue; fi                              # 目录指针缺失
      if [[ "$p" == "GLOSSARY.md" && ! -d "$root/docs/adr" ]]; then continue; fi
      _as_add "指针悬空：${f} 引用 ${p}，仓库中不存在"
    done < <(_as_pointer_spans "$root/$f" | sort -u)
  done < <(_as_pointer_files "$root")
  return 0
}

# --- b) ADR 命名与时间戳 -----------------------------------------------------
_as_check_adr() { # <root>
  local root="$1" dir="$root/docs/adr" f b ts names
  [[ -d "$dir" ]] || return 0
  local tmp
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/agent-surface-adr.XXXXXX")" || return 0
  : > "$tmp/ts"
  for f in "$dir"/*; do
    [[ -f "$f" ]] || continue
    b="${f##*/}"
    if ! printf '%s\n' "$b" | LC_ALL=C grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{2}-[^/]+\.md$'; then
      _as_add "ADR 命名违规：docs/adr/${b}（应为 年-月-日-时-分-描述.md）"
      continue
    fi
    ts="${b:0:16}"
    if (( 10#${b:5:2} < 1 || 10#${b:5:2} > 12 || 10#${b:8:2} < 1 || 10#${b:8:2} > 31 \
          || 10#${b:11:2} > 23 || 10#${b:14:2} > 59 )); then
      _as_add "ADR 时间戳非法：docs/adr/${b}（月 1–12 / 日 1–31 / 时 0–23 / 分 0–59）"
      continue
    fi
    printf '%s\t%s\n' "$ts" "$b" >> "$tmp/ts"
  done
  cut -f1 "$tmp/ts" | sort | uniq -d > "$tmp/dup"
  while IFS= read -r ts; do
    [[ -n "$ts" ]] || continue
    _as_in_list "$AS_KNOWN_ADR_DUP_TIMESTAMPS" "$ts" && continue
    names="$(awk -F '\t' -v t="$ts" '$1 == t { printf "%s ", $2 }' "$tmp/ts")"
    _as_add "ADR 时间戳重复：${ts} → ${names}"
  done < "$tmp/dup"
  rm -rf "$tmp"
  return 0
}

# --- c) 证据目录约定 ---------------------------------------------------------
_as_check_evidence_dirs() { # <root>
  local root="$1" f rel line ln rest p re_ticket re_named
  re_ticket='^\.artifacts/[0-9]+-[a-z0-9-]+(/|$)'
  re_named='^\.artifacts/(e2e|ci|auth-acceptance)/'
  for f in "$root"/devenv/test/*.sh "$root"/devenv/lib/*.sh; do
    [[ -f "$f" ]] || continue
    rel="${f#"$root"/}"
    while IFS= read -r line; do
      [[ -n "$line" ]] || continue
      case "$line" in *'.artifacts/'*) ;; *) continue ;; esac
      ln="${line%%:*}"
      rest="${line#*:}"
      p=".artifacts/${rest#*.artifacts/}"
      p="$(printf '%s\n' "$p" | LC_ALL=C sed 's/[^A-Za-z0-9._\/-].*$//')"
      [[ -n "$p" ]] || continue
      if [[ "$p" =~ $re_ticket ]] || [[ "$p" =~ $re_named ]]; then continue; fi
      _as_in_list "$AS_KNOWN_EVIDENCE_DIRS" "${rel}|${p}" && continue
      _as_add "证据目录默认值不合约定：${rel}:${ln} → ${p}（应为 .artifacts/<票号>-<slug>/ 或 .artifacts/{e2e,ci,auth-acceptance}/）"
    done < <(LC_ALL=C grep -n 'EVIDENCE_DIR=' "$f" || true)
  done
  if [[ ! -f "$root/.gitignore" ]]; then
    _as_add "缺 .gitignore（.artifacts/ 证据区必须被忽略，不入库）"
  elif git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git -C "$root" check-ignore -q .artifacts/agent-surface-probe \
      || _as_add ".gitignore 未忽略 .artifacts/（原始运行证据不得入库）"
  elif ! LC_ALL=C grep -Eq '^/?\.artifacts/?$' "$root/.gitignore"; then
    _as_add ".gitignore 未忽略 .artifacts/（原始运行证据不得入库）"
  fi
  return 0
}

# --- d) compose 无 bind 挂载 / 无宿主网络 ------------------------------------
_as_check_compose() { # <root>
  local root="$1" f rel msg
  for f in "$root"/devenv/compose*.yaml "$root"/devenv/compose*.yml; do
    [[ -f "$f" ]] || continue
    rel="${f#"$root"/}"
    while IFS= read -r msg; do
      [[ -n "$msg" ]] || continue
      _as_add "compose 违规：${msg}"
    done < <(LC_ALL=C awk -v src="$rel" -v sq="'" '
      function indent_of(s,   m) { m = match(s, /[^ \t]/); return (m == 0 ? 9999 : m) }
      function report(item) {
        gsub(/^[ \t]+|[ \t]+$/, "", item)
        gsub("^[\"" sq "]|[\"" sq "]$", "", item)
        if (item == "") return
        if (item ~ /^(\.\/|\.\.\/|[\/~])/)
          printf "%s:%d: 宿主路径 bind 挂载：%s\n", src, NR, item
      }
      {
        line = $0
        if (line ~ ("^[ \t]*network_mode[ \t]*:[ \t]*[\"" sq "]?host")) {
          printf "%s:%d: network_mode: host（禁止宿主网络）\n", src, NR
        }
        if (line ~ /^[ \t]*volumes[ \t]*:[ \t]*\[/) {
          n = split(line, parts, ",")
          for (i = 1; i <= n; i++) report(parts[i])
          inv = 0
          next
        }
        if (line ~ /^[ \t]*volumes[ \t]*:[ \t]*$/) { inv = 1; inv_indent = indent_of(line); next }
        if (inv) {
          if (line ~ /^[ \t]*$/) next
          if (indent_of(line) <= inv_indent) { inv = 0 }
          else if (line ~ /^[ \t]*-[ \t]+/) {
            item = line
            sub(/^[ \t]*-[ \t]+/, "", item)
            report(item)
          }
        }
      }
    ' "$f" || true)
  done
  return 0
}

# --- e) 供应链声明（supply-chain.sh 静态门禁未覆盖的部分） --------------------
_as_check_supply_chain_claims() { # <root>
  local root="$1" ws="$root/pnpm-workspace.yaml" v ex key
  if [[ ! -f "$ws" ]]; then
    _as_add "缺 pnpm-workspace.yaml（catalog / 冷却期 / 构建脚本审批的权威位置）"
    return 0
  fi
  v="$(_as_yaml_scalar "$ws" minimumReleaseAgeIgnoreMissingTime)"
  [[ "$v" == "false" ]] \
    || _as_add "pnpm-workspace.yaml 必须显式 minimumReleaseAgeIgnoreMissingTime: false（实际：${v:-缺失}）"
  while IFS= read -r ex; do
    [[ -n "$ex" ]] || continue
    if printf '%s\n' "$ex" | LC_ALL=C grep -Eq '^(@[^/@]+/[^/@]+|[^/@][^/@]*)@[0-9][0-9A-Za-z.+-]*$'; then
      continue
    fi
    _as_add "minimumReleaseAgeExclude 例外必须精确到 pkg@version：${ex}（禁止裸包名 / 范围 / 通配）"
  done < <(_as_yaml_list "$ws" minimumReleaseAgeExclude)
  for key in onlyBuiltDependencies ignoredBuiltDependencies; do
    if LC_ALL=C grep -Eq "^[ \t]*${key}[ \t]*:" "$ws"; then
      _as_add "pnpm-workspace.yaml 禁止 ${key}（pnpm 12.21 不生效；构建脚本只认版本化 allowBuilds）"
    fi
  done
  return 0
}

# --- f) 版本矩阵漂移 ---------------------------------------------------------
_as_matrix_rows() { # <README> → 每行：组件<TAB>锁定值
  LC_ALL=C awk '
    /^#/ && /版本矩阵/ { in_sec = 1; next }
    in_sec && /^\|/ {
      line = $0
      gsub(/\\\|/, "@@PIPE@@", line)
      n = split(line, c, "|")
      if (n < 4) { in_sec = 0; next }
      label = c[2]; val = c[3]
      gsub(/^[ \t]+|[ \t]+$/, "", label); gsub(/^[ \t]+|[ \t]+$/, "", val)
      if (label ~ /^:?-+:?$/) next
      if (label == "") next
      print label "\t" val
      next
    }
    in_sec && !/^\|/ && NF { in_sec = 0 }
  ' "$1"
}

_as_emit_src() { printf '%s\t%s\t%s\n' "$1" "$2" "$3"; }

_as_matrix_sources() { # <root> <组件标签> → 每行：kind<TAB>来源名<TAB>值
  local root="$1" label="$2" lock="$root/devenv/images.lock" ws="$root/pnpm-workspace.yaml" v f
  case "$label" in
    *Node.js*)
      [[ -f "$lock" ]] && _as_emit_src image "images.lock NODE_IMAGE" "$(_as_lock_value "$lock" NODE_IMAGE)" ;;
    *TypeScript*)
      [[ -f "$ws" ]] && _as_emit_src catalog "catalog typescript" "$(_as_catalog_value "$ws" typescript)" ;;
    *Prisma*)
      [[ -f "$ws" ]] && _as_emit_src catalog "catalog @prisma/client" "$(_as_catalog_value "$ws" '@prisma/client')" ;;
    *PostgreSQL*|*PostGIS*)
      [[ -f "$lock" ]] && _as_emit_src image "images.lock DB_IMAGE" "$(_as_lock_value "$lock" DB_IMAGE)" ;;
    *Redis*)
      [[ -f "$lock" ]] && _as_emit_src image "images.lock REDIS_IMAGE" "$(_as_lock_value "$lock" REDIS_IMAGE)" ;;
    *rustfs*)
      [[ -f "$lock" ]] && _as_emit_src image "images.lock RUSTFS_IMAGE" "$(_as_lock_value "$lock" RUSTFS_IMAGE)" ;;
    *Playwright*)
      [[ -f "$ws" ]] && _as_emit_src catalog "catalog @playwright/test" "$(_as_catalog_value "$ws" '@playwright/test')"
      [[ -f "$lock" ]] && _as_emit_src image "images.lock PLAYWRIGHT_IMAGE" "$(_as_lock_value "$lock" PLAYWRIGHT_IMAGE)" ;;
    *pnpm*|*Turborepo*|*turbo*)
      if [[ -f "$root/package.json" ]] && command -v jq >/dev/null 2>&1; then
        v="$(jq -r '.packageManager // empty' "$root/package.json" 2>/dev/null || true)"
        [[ -n "$v" ]] && _as_emit_src other "package.json packageManager" "$v"
        v="$(jq -r '.devDependencies.turbo // empty' "$root/package.json" 2>/dev/null || true)"
        [[ -n "$v" ]] && _as_emit_src other "package.json devDependencies.turbo" "$v"
      fi
      if [[ -f "$ws" ]]; then
        v="$(_as_catalog_value "$ws" pnpm)"
        [[ -n "$v" ]] && _as_emit_src other "catalog pnpm" "$v"
        v="$(_as_catalog_value "$ws" turbo)"
        [[ -n "$v" ]] && _as_emit_src other "catalog turbo" "$v"
      fi
      for f in "$root"/devenv/*.Dockerfile; do
        [[ -f "$f" ]] || continue
        v="$(LC_ALL=C grep -h -oE 'pnpm@[0-9][0-9A-Za-z.+-]*' "$f" | head -1 || true)"
        [[ -n "$v" ]] && _as_emit_src other "${f##*/} pnpm 安装行" "$v"
      done ;;
  esac
  return 0
}

_as_check_version_matrix() { # <root>
  local root="$1" readme="$root/docs/research/README.md" rows label cell token kind name value
  [[ -f "$readme" ]] || return 0
  rows="$(_as_matrix_rows "$readme")"
  if [[ -z "$rows" ]]; then
    _as_add "docs/research/README.md 缺「版本矩阵」表（锁定决策速览）"
    return 0
  fi
  local verified=0 mode tokens
  while IFS=$'\t' read -r label cell; do
    [[ -n "$label" ]] || continue
    case "$cell" in *备选*|*回退*) continue ;; esac
    mode="all"
    case "$label" in *pnpm*|*Turborepo*|*turbo*) mode="any" ;; esac
    tokens="$(printf '%s\n' "$cell" | LC_ALL=C grep -oE '[A-Za-z0-9._/-]+:[A-Za-z0-9][A-Za-z0-9._-]*' || true)"
    tokens="${tokens:+$'\n'}$(printf '%s\n' "$cell" | LC_ALL=C grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || true)"
    tokens="$(printf '%s\n' "$tokens" | LC_ALL=C grep -v '^$' | sort -u || true)"
    [[ -n "$tokens" ]] || continue
    local row_checked=0
    while IFS= read -r token; do
      [[ -n "$token" ]] || continue
      case "$token" in *'*'*|*'^'*|*'~'*|*'>'*|*'<'*|*'|'*) continue ;; esac
      if printf '%s\n' "$token" | LC_ALL=C grep -Eq '[0-9]x'; then continue; fi
      local kind_filter="version"
      case "$token" in *:*) kind_filter="image" ;; esac
      local seen=0 hit=0 miss=""
      while IFS=$'\t' read -r kind name value; do
        [[ -n "$value" ]] || continue
        if [[ "$kind_filter" == "image" && "$kind" != "image" ]]; then continue; fi
        seen=$((seen + 1))
        if [[ "$value" == *"$token"* ]]; then
          hit=$((hit + 1))
        else
          miss="${miss}${miss:+；}${name}=${value}"
        fi
      done < <(_as_matrix_sources "$root" "$label")
      (( seen == 0 )) && continue
      row_checked=1
      if [[ "$kind_filter" == "image" || "$mode" == "any" ]]; then
        (( hit > 0 )) && continue
        _as_add "版本矩阵漂移：README 行「${label}」的 ${token} 未出现在任一对应来源（${miss}）"
      else
        [[ -z "$miss" ]] && continue
        _as_add "版本矩阵漂移：README 行「${label}」的 ${token} 未出现在对应来源（${miss}）"
      fi
    done <<< "$tokens"
    (( row_checked == 1 )) && verified=$((verified + 1))
  done <<< "$rows"
  if (( verified < 5 )); then
    _as_add "版本矩阵可核对条目不足（${verified} 行；拒绝空集假通过）"
  fi
  return 0
}

# --- g) .worktreeinclude 三分类 ---------------------------------------------
_as_check_worktreeinclude() { # <root>
  local root="$1" f="$root/.worktreeinclude"
  if [[ ! -f "$f" ]] \
    || ! LC_ALL=C grep -q '^## 可复制' "$f" \
    || ! LC_ALL=C grep -q '^## 每 worktree 必须重新生成' "$f" \
    || ! LC_ALL=C grep -q '^## 不得复制' "$f"; then
    _as_add ".worktreeinclude 缺可复制/每 worktree 必须重新生成/不得复制三分类"
  fi
  return 0
}

# --- h) CLAUDE.md 的 @import 语法 --------------------------------------------
# Claude Code 只在 @路径 后面是空白或行尾时才导入该文件；紧跟标点（如句号）时静默不导入。
# 消融评测里 B/C 的最小 CLAUDE.md 就因为一个句号导致 AGENTS.md 没进上下文（偏差 D1）。
_as_check_claude_imports() { # <root>
  local root="${1:-${REPO_ROOT:-.}}"
  local f="$root/CLAUDE.md"
  [[ -f "$f" ]] || return 0
  local hit imp
  while IFS= read -r hit; do
    [[ -n "$hit" ]] || continue
    _as_add "CLAUDE.md 的 @import「${hit}」后面紧跟标点，Claude Code 不会导入它（@路径 后必须是空白或行尾）"
  done < <(LC_ALL=C grep -oE '(^|[[:space:]])@[A-Za-z0-9._/-]+\.md[^[:space:]]' "$f" 2>/dev/null | sed 's/^[[:space:]]*//' || true)
  while IFS= read -r imp; do
    [[ -n "$imp" ]] || continue
    [[ -f "$root/$imp" ]] || _as_add "CLAUDE.md 的 @import 目标不存在：${imp}"
  done < <(LC_ALL=C grep -oE '(^|[[:space:]])@[A-Za-z0-9._/-]+\.md' "$f" 2>/dev/null | sed 's/^[[:space:]]*@//' || true)
  return 0
}

# --- i) Markdown 相对内链完整性 ----------------------------------------------
# 只查相对路径（./ ../）且目标是 .md 的链接；http(s) 外链、纯 #锚点、mailto 不查。
_as_check_doc_links() { # <root>
  local root="$1" f rel dir target
  while IFS= read -r f; do
    [[ -n "$f" ]] || continue
    rel="${f#"$root"/}"
    dir="$(dirname "$rel")"
    while IFS= read -r target; do
      [[ -n "$target" ]] || continue
      # 去掉 #锚点 与 ?query 后按相对路径解析；存在（文件或目录）即放行。
      target="${target%%#*}"
      target="${target%%\?*}"
      [[ -n "$target" ]] || continue
      if [[ "$dir" == "." ]]; then
        [[ -e "$root/$target" ]] && continue
      else
        [[ -e "$root/$dir/$target" ]] && continue
      fi
      _as_add "文档内链断：${rel} → ${target}"
    done < <(LC_ALL=C grep -oE '\]\((\./|\.\./)[^)[:space:]]+\.md' "$f" 2>/dev/null | sed 's/^](//' || true)
  done < <({ find "$root" -maxdepth 1 -name '*.md'; find "$root/docs" -name '*.md'; } 2>/dev/null | LC_ALL=C sort || true)
  return 0
}

# --- j) CI 常规门禁不得调用 journey -----------------------------------------
# journey 属实施验收显式命令：需要真实栈 + 留证，不作为常规 CI 门禁信号。
# 只扫 YAML 非注释行，要求同一行出现 devenv 入口与 journey 子命令词。
_as_check_ci_journey() { # <root>
  local root="$1" f rel ln
  for f in "$root"/.github/workflows/*.yml "$root"/.github/workflows/*.yaml; do
    [[ -f "$f" ]] || continue
    rel="${f#"$root"/}"
    while IFS= read -r ln; do
      [[ -n "$ln" ]] || continue
      _as_add "CI 常规门禁不得调用 journey：${rel}:${ln}"
    done < <(LC_ALL=C awk '
      {
        line = $0
        sub(/#.*$/, "", line)
        if (line ~ /(^|[^A-Za-z0-9_-])devenv([[:space:]]|$)/ \
            && line ~ /(^|[^A-Za-z0-9_-])journey([^A-Za-z0-9_-]|$)/) {
          print NR
        }
      }
    ' "$f")
  done
  return 0
}

# --- k) 旧点位/证据 UI 迁移登记一致性（#195/#217） ---------------------------
# 登记事实源在此：旧 UI 无真实浏览器覆盖，由组件测试 / jsdom 同源 smoke / API 集成承接；
# explore charter 只保留同源通道自检，不随 journey。文档只留记录与到本检查的指针。
AS_EVIDENCE_UI_MIGRATION_COMPONENT_TESTS='
apps/web/test/evidence-panel.spec.tsx
apps/web/test/nearby-table.spec.tsx
apps/web/test/evidence-upload.spec.ts
apps/web/test/form-uniqueness.spec.tsx
'
AS_EVIDENCE_UI_MIGRATION_API_TESTS='
apps/api/test/evidence.spec.ts
apps/api/test/point-guard.spec.ts
apps/api/test/api-flow.spec.ts
'
AS_EVIDENCE_UI_SMOKE_SCRIPT='devenv/test/evidence-ui-smoke.sh'
AS_EVIDENCE_UI_SMOKE_TEST='apps/web/test/evidence-ui-flow.spec.tsx'
AS_EVIDENCE_UI_EXPLORE_CHARTER='apps/e2e/tests/explore/charter-ui-journey.spec.ts'

_as_check_evidence_ui_migration() { # <root>
  local root="$1" rel
  local kind list
  for kind in component api; do
    case "$kind" in
      component) list="$AS_EVIDENCE_UI_MIGRATION_COMPONENT_TESTS" ;;
      api) list="$AS_EVIDENCE_UI_MIGRATION_API_TESTS" ;;
    esac
    while IFS= read -r rel; do
      [[ -n "$rel" ]] || continue
      [[ -f "$root/$rel" ]] \
        || _as_add "旧点位/证据 UI 迁移登记缺测试文件：${rel}"
    done <<< "$list"
  done
  [[ -f "$root/$AS_EVIDENCE_UI_SMOKE_TEST" ]] \
    || _as_add "旧点位/证据 UI 迁移登记缺 smoke 测试文件：${AS_EVIDENCE_UI_SMOKE_TEST}"
  if [[ ! -f "$root/$AS_EVIDENCE_UI_SMOKE_SCRIPT" ]]; then
    _as_add "旧点位/证据 UI 迁移登记缺 smoke 脚本：${AS_EVIDENCE_UI_SMOKE_SCRIPT}"
  else
    local smoke_test_ref="test/${AS_EVIDENCE_UI_SMOKE_TEST##*/}"
    if ! LC_ALL=C grep -Fq -- "$smoke_test_ref" "$root/$AS_EVIDENCE_UI_SMOKE_SCRIPT" \
       && ! LC_ALL=C grep -Fq -- "$AS_EVIDENCE_UI_SMOKE_TEST" "$root/$AS_EVIDENCE_UI_SMOKE_SCRIPT"; then
      _as_add "旧点位/证据 UI 迁移登记与 smoke 脚本不一致：${AS_EVIDENCE_UI_SMOKE_SCRIPT} 未引用 ${smoke_test_ref}"
    fi
  fi
  if [[ ! -f "$root/$AS_EVIDENCE_UI_EXPLORE_CHARTER" ]]; then
    _as_add "旧点位/证据 UI 迁移登记缺 explore charter：${AS_EVIDENCE_UI_EXPLORE_CHARTER}"
  fi
  local charter_base="${AS_EVIDENCE_UI_EXPLORE_CHARTER##*/}"
  local journey_dup="apps/e2e/tests/journey/${charter_base}"
  if [[ -e "$root/$journey_dup" ]]; then
    _as_add "旧点位/证据 UI 迁移登记不一致：${journey_dup} 应由 explore 运行，不得出现在 journey 目录"
  fi
  return 0
}

# --- 主检查 ------------------------------------------------------------------
agent_surface_check() { # <root>
  local root="${1:-${REPO_ROOT:-.}}"
  AGENT_SURFACE_VIOLATIONS=""
  _as_check_pointers "$root"
  _as_check_adr "$root"
  _as_check_evidence_dirs "$root"
  _as_check_compose "$root"
  _as_check_supply_chain_claims "$root"
  _as_check_version_matrix "$root"
  _as_check_worktreeinclude "$root"
  _as_check_claude_imports "$root"
  _as_check_doc_links "$root"
  _as_check_ci_journey "$root"
  _as_check_evidence_ui_migration "$root"
  [[ -z "$AGENT_SURFACE_VIOLATIONS" ]] && return 0
  return 1
}

# --- 孤儿文档（暂不接入 docs_check） ----------------------------------------
_as_doc_refs() { # <file> → 每行一个 docs/agents/*.md 引用
  LC_ALL=C grep -oE 'docs/agents/[A-Za-z0-9._-]+\.md' "$1" 2>/dev/null | sort -u || true
}

agent_surface_orphans() { # <root>
  local root="${1:-${REPO_ROOT:-.}}"
  AGENT_SURFACE_VIOLATIONS=""
  [[ -f "$root/AGENTS.md" ]] || return 0
  local tmp
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/agent-surface-orphans.XXXXXX")" || return 0
  printf 'AGENTS.md\n' > "$tmp/queue"
  if [[ -f "$root/CLAUDE.md" ]]; then printf 'CLAUDE.md\n' >> "$tmp/queue"; fi
  : > "$tmp/visited"
  while [[ -s "$tmp/queue" ]]; do
    : > "$tmp/next"
    while IFS= read -r doc; do
      [[ -n "$doc" ]] || continue
      LC_ALL=C grep -Fxq "$doc" "$tmp/visited" && continue
      printf '%s\n' "$doc" >> "$tmp/visited"
      [[ -f "$root/$doc" ]] || continue
      while IFS= read -r ref; do
        [[ -n "$ref" ]] || continue
        [[ -f "$root/$ref" ]] || continue
        LC_ALL=C grep -Fxq "$ref" "$tmp/visited" && continue
        printf '%s\n' "$ref" >> "$tmp/next"
      done < <(_as_doc_refs "$root/$doc")
    done < "$tmp/queue"
    mv "$tmp/next" "$tmp/queue"
  done
  local f rel
  for f in "$root"/docs/agents/*.md; do
    [[ -f "$f" ]] || continue
    rel="docs/agents/${f##*/}"
    LC_ALL=C grep -Fxq "$rel" "$tmp/visited" && continue
    _as_add "孤儿文档：${rel} 从 AGENTS.md 沿 docs/agents/ 引用不可达"
  done
  rm -rf "$tmp"
  [[ -z "$AGENT_SURFACE_VIOLATIONS" ]] && return 0
  return 1
}
