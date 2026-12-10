#!/usr/bin/env bash
# PreToolUse(Bash) 守卫：把「唯一入口」类规则变成可执行拒绝。
#
# 规则来源（原本是 AGENTS.md / docs/agents 的散文）：
#   - 一切 gh / git push 经 ./devenv/devenv（GitHub App 身份）；
#   - 宿主工具链零安装：node/pnpm/prisma/... 只在容器内执行；
#   - 禁止直接操作 compose 与引擎的写操作；
#   - 删除 worktree/分支只走 ./devenv/devenv branch-cleanup；
#   - 当前命令面不提供 fetch（避免继承个人凭据）；
#   - 质量门/测试/构建的原始输出必须落进 .artifacts/<票号>-<slug>/。
#
# 口径：这是合规路径的默认化与误用可检测，不是安全隔离（agent 仍可绕过本脚本）。
# 退出码恒 0；拒绝经 hookSpecificOutput.permissionDecision=deny 表达。
set -uo pipefail

input="$(cat)"
cmd="$(printf '%s' "$input" | jq -r '.tool_input.command // empty' 2>/dev/null || true)"
[[ -n "$cmd" ]] || exit 0

deny() {
  printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":%s}}\n' \
    "$(printf '%s' "$1" | jq -Rs .)"
  exit 0
}

# 引擎只读子命令白名单（ps/images/version/info/inspect/logs/stats/top/context）。
engine_readonly() {
  case "$1" in
    ps|images|image|version|info|inspect|logs|stats|top|context|history) return 0 ;;
    *) return 1 ;;
  esac
}

# 宿主工具链（零安装不变量）。
host_toolchain() {
  case "$1" in
    node|npm|npx|pnpm|yarn|bun|deno|prisma|turbo|tsc|tsx|eslint|vitest|jest|playwright)
      return 0 ;;
    *) return 1 ;;
  esac
}

# 受控子命令：原始输出必须落盘的 devenv 子命令（其余子命令不受此规则约束）。
gate_subcommand() {
  case "$1" in
    verify|test|test:*|lint|typecheck|ci|e2e*|build|supply-chain) return 0 ;;
    *) return 1 ;;
  esac
}

# 证据目录的写法：.artifacts/<票号>-<slug>/ 或 .artifacts/{e2e,ci,auth-acceptance}/，
# 且必须是重定向或 tee 的目标（只提到目录名不算落盘）。
# 放行口径与 agent-surface.sh 的证据目录核对（re_named）一致：CI 取证落
# .artifacts/ci/<run-id>-<attempt>/（COMMANDS.md 取证产物节），受控验收默认落
# .artifacts/auth-acceptance/（integration.test.sh）。
EVIDENCE_TARGET="(>>?|&>|tee([[:space:]]+-[^[:space:]]+)*[[:space:]]+)[[:space:]]*['\"]?\\.artifacts/([0-9]+-[A-Za-z0-9._-]+|e2e|ci|auth-acceptance)/"
GATE_COUNT=0

# check_segment <片段>：片段的首个可执行词命中规则即 deny。
check_segment() {
  local seg="$1" word second third tok sub
  # 去掉前导空白、env 赋值与无害前缀词。
  seg="${seg#"${seg%%[![:space:]]*}"}"
  # 去掉包裹整段的引号（bash -c "..." / sh -c '...'）。
  case "$seg" in
    \"*\"|\'*\') seg="${seg:1:${#seg}-2}" ;;
  esac
  seg="${seg#"${seg%%[![:space:]]*}"}"
  while :; do
    word="${seg%%[[:space:]]*}"
    case "$word" in
      *=*) seg="${seg#"$word"}"; seg="${seg#"${seg%%[![:space:]]*}"}" ;;
      sudo|command|exec|time|nohup|env|builtin) seg="${seg#"$word"}"; seg="${seg#"${seg%%[![:space:]]*}"}" ;;
      *) break ;;
    esac
  done
  word="${seg%%[[:space:]]*}"
  [[ -n "$word" ]] || return 0
  rest="${seg#"$word"}"
  rest="${rest#"${rest%%[![:space:]]*}"}"
  second="${rest%%[[:space:]]*}"

  # 证据落盘：受控子命令只计数，是否已落盘在整组结束时判定（见 check_command）。
  case "$word" in
    devenv|*/devenv)
      sub="$second"
      case "$sub" in
        --json|--)
          sub="${rest#"$second"}"; sub="${sub#"${sub%%[![:space:]]*}"}"; sub="${sub%%[[:space:]]*}" ;;
      esac
      if gate_subcommand "$sub"; then GATE_COUNT=$((GATE_COUNT + 1)); fi ;;
  esac

  case "$word" in
    gh)
      deny "本仓库的 gh 操作必须经 GitHub App 入口：./devenv/devenv gh ${rest}（禁止个人 gh 登录）。" ;;
    git)
      third="${rest#"$second"}"
      third="${third#"${third%%[![:space:]]*}"}"
      case "$second" in
        push)
          deny "git push 必须经 GitHub App 入口：./devenv/devenv git-push <remote> <refspec...>（原命令：git ${rest}）。" ;;
        fetch)
          deny "当前命令面不提供 fetch（避免继承个人凭据）；由指挥者用已批准的 App 认证流程同步远端。" ;;
        worktree)
          case "$third" in
            remove*|prune*) deny "删除 worktree 统一由 ./devenv/devenv branch-cleanup <branch> --apply 完成（禁止裸 git worktree remove/prune）。" ;;
          esac ;;
        branch)
          # 只认独立的删除旗标：-d / -D / --delete / -[a-zA-Z]*[dD]（不误伤名字里带 d 的分支）。
          for tok in $third; do
            case "$tok" in
              -d|-D|--delete|-[a-zA-Z]*[dD])
                deny "删除分支统一由 ./devenv/devenv branch-cleanup <branch> --apply 完成（禁止裸 git branch -d/-D）。" ;;
            esac
          done ;;
      esac ;;
    docker|podman)
      if [[ "$second" == "compose" || "$word" == "docker-compose" || "$word" == "podman-compose" ]]; then
        deny "禁止直接操作 compose：改用 ./devenv/devenv（up/down/ps/logs/exec/shell/...）。"
      fi
      if [[ "$second" == "machine" ]]; then
        third="${rest#"$second"}"
        third="${third#"${third%%[![:space:]]*}"}"
        case "$third" in
          list*|info*|inspect*|"") ;;  # podman machine 只读观察
          *) deny "禁止直接改引擎虚拟机（${word} machine ${third}）：引擎端点由 devenv 解析与核对。" ;;
        esac
      elif ! engine_readonly "$second"; then
        deny "禁止直接对引擎执行写操作（${word} ${second}）：改用 ./devenv/devenv 入口；只读观察用 ${word} ps/images/inspect/logs 或 devenv ps/logs/status。"
      fi ;;
    docker-compose|podman-compose)
      deny "禁止直接操作 compose：改用 ./devenv/devenv。" ;;
  esac
  if host_toolchain "$word"; then
    deny "宿主工具链零安装：${word} 只在容器内执行。构建/测试/校验经 ./devenv/devenv（build / test / test:unit / lint / typecheck / verify / exec -- ${word} ...）。"
  fi
  # bash/sh/zsh -c '<命令>'：递归检查一层。
  case "$word" in
    bash|sh|zsh)
      case "$rest" in
        -c*) check_command "${rest#-c}" ;;
      esac ;;
  esac
  return 0
}

# check_group <管道组>：组内按管道/子壳切片后逐段检查（命中即 deny）。
check_group() {
  local group="$1" seg
  group="${group//\$(/$'\n'}"
  group="${group//\`/$'\n'}"
  group="${group//)/$'\n'}"
  group="${group//|/$'\n'}"
  group="${group//&/$'\n'}"
  while IFS= read -r seg; do
    [[ -n "${seg//[[:space:]]/}" ]] || continue
    check_segment "$seg"
  done <<EOF
$group
EOF
}

# heredoc_filter <整条命令>：数据型 heredoc（cat/git/gh 等 <<EOF）的正文是数据不是命令，
# 剔除后再切片——否则正文里以 `devenv verify` 这类字样开头的散文会被当成命令而误拒。
# shell 型 heredoc（bash/sh/zsh <<EOF，或管道给 shell）的正文是命令，保留并照常检查。
# 只有在后面确实能找到结束标记时才按 heredoc 处理（单行命令里的 "<<EOF" 字样不算）。
heredoc_filter() {
  local text="$1" line rest d tok name w s t j found out=""
  local -a lines=() pend=() pdash=() pshell=()
  while IFS= read -r line || [[ -n "$line" ]]; do lines+=("$line"); done <<EOF
$text
EOF
  local i=0 n=${#lines[@]} depth=0
  while (( i < n )); do
    line="${lines[i]}"
    if (( depth > 0 )); then
      t="$line"
      if [[ "${pdash[depth - 1]}" == 1 ]]; then while [[ "$t" == $'\t'* ]]; do t="${t#?}"; done; fi
      if [[ "$t" == "${pend[depth - 1]}" ]]; then depth=$((depth - 1)); i=$((i + 1)); continue; fi
      if [[ "${pshell[depth - 1]}" == 1 ]]; then out+="$line"$'\n'; fi
      i=$((i + 1)); continue
    fi
    rest="$line"
    while [[ "$rest" =~ \<\<(-?)[[:space:]]*([^[:space:]]+) ]]; do
      d="${BASH_REMATCH[1]}"; tok="${BASH_REMATCH[2]}"
      rest="${rest#*"${BASH_REMATCH[0]}"}"
      tok="${tok//\'/}"; tok="${tok//\"/}"; name="$tok"
      [[ "$name" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || break
      found=0
      for (( j = i + 1; j < n; j++ )); do
        t="${lines[j]}"
        if [[ -n "$d" ]]; then while [[ "$t" == $'\t'* ]]; do t="${t#?}"; done; fi
        if [[ "$t" == "$name" ]]; then found=1; break; fi
      done
      (( found == 1 )) || break
      s="$line"; s="${s#"${s%%[![:space:]]*}"}"
      while [[ "$s" =~ ^([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*|sudo|command|exec|time|nohup|env)[[:space:]]+ ]]; do
        s="${s#"${BASH_REMATCH[0]}"}"
      done
      w="${s%%[[:space:]]*}"
      pend[depth]="$name"
      if [[ -n "$d" ]]; then pdash[depth]=1; else pdash[depth]=0; fi
      if [[ "$w" == bash || "$w" == sh || "$w" == zsh || "$line" =~ (\||&&|\|\|)[[:space:]]*(bash|sh|zsh)([[:space:]]|$) ]]; then
        pshell[depth]=1
      else
        pshell[depth]=0
      fi
      depth=$((depth + 1))
    done
    out+="$line"$'\n'
    i=$((i + 1))
  done
  printf '%s' "$out"
}

# check_command <整条命令>：按命令分隔符（&& || ; 换行）切成「管道组」逐组检查；
# 每组里受控 devenv 子命令的出现次数，不得多于组内「重定向/tee 到证据目录」的次数。
check_command() {
  local whole="$1" group targets saved="$GATE_COUNT"
  whole="$(heredoc_filter "$whole")"
  whole="${whole//&&/$'\n'}"
  whole="${whole//||/$'\n'}"
  whole="${whole//;/$'\n'}"
  while IFS= read -r group; do
    [[ -n "${group//[[:space:]]/}" ]] || continue
    GATE_COUNT=0
    check_group "$group"
    if (( GATE_COUNT > 0 )); then
      targets="$(printf '%s' "$group" | grep -oE "$EVIDENCE_TARGET" | wc -l | tr -d ' ')"
      if (( targets < GATE_COUNT )); then
        deny "原始运行输出必须落盘：每条门禁/测试/构建命令的输出都要进 .artifacts/<票号>-<slug>/（例：mkdir -p .artifacts/174-xxx && ./devenv/devenv verify > .artifacts/174-xxx/verify.log 2>&1）。未落盘：${group:0:160}"
      fi
    fi
  done <<EOF
$whole
EOF
  GATE_COUNT="$saved"
}

check_command "$cmd"
exit 0
