#!/usr/bin/env bash
# PreToolUse(Bash) 守卫：把「唯一入口」类规则变成可执行拒绝。
#
# 规则来源（原本是 AGENTS.md / docs/agents 的散文）：
#   - 一切 gh / git push 经 ./devenv/devenv（GitHub App 身份）；
#   - 宿主工具链零安装：node/pnpm/prisma/... 只在容器内执行；
#   - 禁止直接操作 compose 与引擎的写操作；
#   - 删除 worktree/分支只走 ./devenv/devenv branch-cleanup；
#   - 当前命令面不提供 fetch（避免继承个人凭据）。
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

# check_segment <片段>：片段的首个可执行词命中规则即 deny。
check_segment() {
  local seg="$1" word second third tok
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

# check_command <整条命令>：按分隔符切片后逐段检查。
check_command() {
  local whole="$1" seg
  whole="${whole//\$(/$'\n'}"
  whole="${whole//\`/$'\n'}"
  whole="${whole//)/$'\n'}"
  whole="${whole//&&/$'\n'}"
  whole="${whole//||/$'\n'}"
  whole="${whole//;/$'\n'}"
  whole="${whole//|/$'\n'}"
  whole="${whole//&/$'\n'}"
  while IFS= read -r seg; do
    [[ -n "${seg//[[:space:]]/}" ]] || continue
    check_segment "$seg"
  done <<EOF
$whole
EOF
}

check_command "$cmd"
exit 0
