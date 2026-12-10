#!/usr/bin/env bash
# agent-guard（Claude Code PreToolUse 守卫）与 git pre-push 守卫的离线测试。
# 纯静态：向守卫喂 JSON，检查 deny/allow 判定；不触网、不触引擎。
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GUARD="$REPO_ROOT/devenv/agent-guard.sh"
PREPUSH="$REPO_ROOT/devenv/hooks/pre-push"
PASS_COUNT=0
FAILURES=0

pass() { PASS_COUNT=$((PASS_COUNT + 1)); printf 'PASS: %s\n' "$1"; }
fail() { FAILURES=$((FAILURES + 1)); printf 'FAIL: %s —— %s\n' "$1" "$2"; }

# expect <deny|allow> <命令>
expect() {
  local want="$1" cmd="$2" out got
  out="$(printf '%s' "$(jq -nc --arg c "$cmd" '{tool_input:{command:$c}}')" | bash "$GUARD" 2>/dev/null)"
  if [[ "$out" == *'"permissionDecision":"deny"'* ]]; then got=deny; else got=allow; fi
  if [[ "$got" == "$want" ]]; then
    pass "[$want] $cmd"
  else
    fail "[$want] $cmd" "实际 ${got}：${out}"
  fi
}

[[ -x "$GUARD" ]] || { fail "agent-guard 可执行" "$GUARD 不可执行"; }
[[ -x "$PREPUSH" ]] || { fail "pre-push 可执行" "$PREPUSH 不可执行"; }

# --- 放行：唯一入口与只读观察 ---
expect allow './devenv/devenv up'
expect allow './devenv/devenv gh issue view 152 --json body --jq .body'
expect allow './devenv/devenv git-push origin HEAD:refs/heads/x'
expect allow 'DEVENV_X=1 ./devenv/devenv doctor'
expect allow 'git status --porcelain'
expect allow 'git diff --stat'
expect allow 'git commit -m "fix(auth): x"'
expect allow 'git log --oneline -5'
expect allow 'git worktree list'
expect allow 'git branch --show-current'
expect allow 'docker ps'
expect allow 'docker images'
expect allow 'podman inspect x'
expect allow 'grep -rn "node" apps/api/src'
expect allow 'echo "gh is fine" | wc -l'
expect allow 'cat devenv/COMMANDS.md | head -50'
expect allow 'find . -name "*.ts" -newer package.json'
expect allow 'jq .x file.json'
expect allow 'sed -n "1,10p" AGENTS.md'
expect allow 'git add apps/api/src && git status'

# --- 拒绝：GitHub 入口 ---
expect deny 'gh issue list'
expect deny 'gh auth status'
expect deny 'git push origin dev'
expect deny 'git push --force origin dev'
expect deny 'git fetch origin'
expect deny './devenv/devenv test:unit && gh issue list'
expect deny 'echo hi; git push origin dev'
expect deny 'bash -c "gh issue list"'
expect deny 'echo $(gh api /user)'
expect deny 'sudo gh pr view 1'

# --- 拒绝：worktree/分支删除 ---
expect deny 'git worktree remove ../x'
expect deny 'git worktree prune'
expect deny 'git branch -D task/x'
expect deny 'git branch -d task/x'
expect deny 'git branch --delete task/x'

# --- 拒绝：宿主工具链 ---
expect deny 'pnpm install'
expect deny 'pnpm -w exec eslint .'
expect deny 'npm run test'
expect deny 'npx tsc --noEmit'
expect deny 'node -e "1+1"'
expect deny 'prisma generate'
expect deny 'turbo run build'
expect deny 'vitest run'
expect deny 'eslint .'
expect deny 'cat x | node'
expect deny './devenv/devenv up && pnpm test'

# --- 拒绝：门禁/测试/构建的原始输出未落盘 ---
expect deny './devenv/devenv verify'
expect deny './devenv/devenv test:unit'
expect deny './devenv/devenv test test/x.spec.ts'
expect deny './devenv/devenv lint'
expect deny './devenv/devenv typecheck'
expect deny './devenv/devenv build'
expect deny './devenv/devenv supply-chain'
expect deny './devenv/devenv --json verify'
expect deny './devenv/devenv verify 2>&1 | tail -20'
expect deny './devenv/devenv verify > /tmp/verify.log 2>&1'
expect deny 'mkdir -p .artifacts/174-x && ./devenv/devenv verify'
expect deny 'cat .artifacts/174-x/verify.log && ./devenv/devenv verify'
expect deny 'git diff > .artifacts/174-x/diff.patch && ./devenv/devenv verify > /tmp/v.log'
expect deny './devenv/devenv verify > .artifacts/174-x/verify.log 2>&1; ./devenv/devenv lint > /tmp/l.log'
expect deny 'out=$(./devenv/devenv verify)'
expect deny 'bash -c "./devenv/devenv verify"'
expect deny './devenv/devenv test:devenv'

# --- 放行：已重定向/tee 进证据目录 ---
expect allow './devenv/devenv verify > .artifacts/174-x/verify.log 2>&1'
expect allow './devenv/devenv test:unit > .artifacts/174-grant/verify.log 2>&1; echo "exit=$?"'
expect allow './devenv/devenv verify 2>&1 | tee .artifacts/174-x/verify.log | tail -20'
expect allow './devenv/devenv verify 2>&1 | tee -a .artifacts/174-x/verify.log | tail -20'
expect allow './devenv/devenv --json verify > .artifacts/12-a/verify.jsonl 2> .artifacts/12-a/verify.err'
expect allow 'mkdir -p .artifacts/174-x && ./devenv/devenv verify > .artifacts/174-x/verify.log 2>&1'
expect allow './devenv/devenv verify > .artifacts/174-x/verify.log 2>&1 && ./devenv/devenv lint > .artifacts/174-x/lint.log 2>&1'
expect allow './devenv/devenv e2e run > .artifacts/e2e/run-1/run.out 2>&1'
expect allow './devenv/devenv doctor > .artifacts/ci/12345-1/doctor.log 2>&1'
expect allow './devenv/devenv verify > .artifacts/auth-acceptance/run/doctor.log 2>&1'
expect allow 'out=$(./devenv/devenv verify > .artifacts/174-x/verify.log 2>&1)'
expect allow 'bash -c "./devenv/devenv verify > .artifacts/9-z/v.log 2>&1"'
expect allow 'git commit -m "run ./devenv/devenv verify before push"'
expect allow 'cat .artifacts/174-x/verify.log'
expect allow './devenv/devenv logs api --tail 20'
expect allow './devenv/devenv exec -- pnpm --filter @ne/web exec vitest run test/x.spec.tsx'
expect allow './devenv/devenv doctor'

# --- heredoc：数据型正文不是命令（不误拒散文）；shell 型正文是命令（照常检查） ---
expect allow $'cat >> notes.md <<\'EOF\'\n用 `devenv verify` 验证过，退出码 0。\nEOF'
expect allow $'git commit -F - <<\'EOF\'\n./devenv/devenv verify 通过\nEOF'
expect allow $'./devenv/devenv gh issue comment 1 --body - <<EOF\n收尾跑 `./devenv/devenv test` 与 `./devenv/devenv verify`\nEOF'
expect allow $'echo "<<EOF" && ./devenv/devenv verify > .artifacts/174-x/verify.log 2>&1'
expect deny $'bash <<\'EOF\'\n./devenv/devenv verify\nEOF'
expect allow $'bash <<\'EOF\'\n./devenv/devenv verify > .artifacts/1-a/v.log 2>&1\nEOF'
expect deny $'cat <<\'EOF\' | bash\n./devenv/devenv verify\nEOF'
expect deny $'bash <<\'EOF\'\n./devenv/devenv verify > .artifacts/1-a/v.log 2>&1\n./devenv/devenv lint > /tmp/l.log\nEOF'

# --- 拒绝：compose 与引擎写操作 ---
expect deny 'docker compose up -d'
expect deny 'docker-compose ps'
expect deny 'podman compose down'
expect deny 'docker run --rm alpine'
expect deny 'docker rm x'
expect deny 'docker system prune -f'
expect deny 'podman volume rm x'

# --- 空命令与畸形输入：放行（不阻断无关工具） ---
if printf '%s' '{"tool_input":{}}' | bash "$GUARD" | grep -q deny; then
  fail "空命令放行" "空 tool_input 被拒"
else
  pass "空命令放行"
fi
if printf '%s' 'not json' | bash "$GUARD" | grep -q deny; then
  fail "畸形 JSON 放行" "非 JSON 输入被拒"
else
  pass "畸形 JSON 放行"
fi

# --- pre-push：只放行 devenv git-push ---
if DEVENV_GIT_PUSH=1 bash "$PREPUSH" </dev/null; then
  pass "pre-push 在 DEVENV_GIT_PUSH=1 时放行"
else
  fail "pre-push 放行" "DEVENV_GIT_PUSH=1 仍被拒"
fi
if bash "$PREPUSH" </dev/null 2>/dev/null; then
  fail "pre-push 拒绝裸推送" "未设 DEVENV_GIT_PUSH 仍放行"
else
  pass "pre-push 拒绝裸推送"
fi

# --- 入口接线：git-push 必须带守卫挂载与环境变量 ---
if grep -q 'DEVENV_GIT_PUSH=1' "$REPO_ROOT/devenv/lib/github-app-auth.sh" \
  && grep -q 'core.hooksPath=' "$REPO_ROOT/devenv/lib/github-app-auth.sh"; then
  pass "devenv git-push 注入 DEVENV_GIT_PUSH=1 并挂载 devenv/hooks"
else
  fail "git-push 接线" "github-app-auth.sh 缺 DEVENV_GIT_PUSH 或 core.hooksPath"
fi
if grep -q 'agent-guard.sh' "$REPO_ROOT/.claude/settings.json" 2>/dev/null; then
  pass ".claude/settings.json 注册 PreToolUse 守卫"
else
  fail "hook 注册" ".claude/settings.json 缺 agent-guard.sh"
fi

printf '\nagent 守卫离线测试：%d 通过，%d 失败\n' "$PASS_COUNT" "$FAILURES"
(( FAILURES == 0 ))
