#!/usr/bin/env bash
# ============================================================================
# 文档收敛离线测试（#76）——不访问真实引擎
#
# 接缝：真实 devenv CLI（devenv --json verify）+ 静态文档断言。
# 覆盖：
#   1. 帮助与 COMMANDS.md 一致时 verify=0，终值 docs=ok；
#   2. 帮助命令字段漂移 → verify=7 + categories=docs；
#   3. 手册命令字段漂移 → verify=7 + categories=docs；
#   4. AGENTS/worktree/session 文档分类与指针存在（静态断言）。
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

SANDBOX="$(mktemp -d /tmp/devenv-docs.XXXXXX)"
trap 'rm -rf "$SANDBOX"' EXIT
ROOT="$SANDBOX/repo"
BIN="$SANDBOX/bin"
mkdir -p "$ROOT" "$BIN"

# 复制当前工作树（含未提交修改，排除 git/运行产物），保证测试绑定实施中的文件。
(
  cd "$REPO_ROOT"
  git ls-files -co --exclude-standard -z \
    | tar --null -T - -cf -
) | ( cd "$ROOT" && tar -xf - )

git -C "$ROOT" init -q
git -C "$ROOT" config user.email "offline@test"
git -C "$ROOT" config user.name "offline"
git -C "$ROOT" add -A
git -C "$ROOT" commit -qm "docs offline fixture"
mkdir -p "$ROOT/apps/e2e/defects" "$ROOT/apps/e2e/replay" "$ROOT/apps/e2e/tests/repro"

TREE="$(git -C "$ROOT" write-tree)"
TOOLS_BLOB="$(git -C "$ROOT" rev-parse "$TREE:devenv/tools.Dockerfile")"
NODE_IMAGE="$(git -C "$ROOT" show "$TREE:devenv/images.lock" | grep '^NODE_IMAGE=' | cut -d= -f2-)"
TOOLS_HASH="$(printf '%s\n%s\n' "$TOOLS_BLOB" "$NODE_IMAGE" | sha256sum | awk '{print $1}')"
TOOLS_ID="sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
WS_ID="sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
mkdir -p "$ROOT/.devenv-state"
printf 'SNAPSHOT_HASH=%s\nIMAGE_ID=%s\nTOOLS_INPUT_HASH=%s\nTOOLS_IMAGE_ID=%s\nBUILT_AT=2026-11-29T00:00:00Z\n' \
  "$TREE" "$WS_ID" "$TOOLS_HASH" "$TOOLS_ID" > "$ROOT/.devenv-state/workspace-image.env"

cat > "$BIN/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  version)
    if [[ "${2:-}" == "--format" ]]; then
      printf '%s\n' '{"Client":{"Version":"6.1.4"},"Server":{"Version":"6.1.4","Os":"linux","Arch":"amd64","Components":[{"Name":"Podman Engine","Version":"6.1.4"}]}}'
    else
      printf '%s\n' 'Podman Engine 6.1.4'
    fi
    ;;
  image)
    [[ "${2:-}" == "inspect" ]] || exit 0
    fmt="${5:-}"
    case "$fmt" in
      *devenv.tools.input-hash*) printf '%s' "$MOCK_TOOLS_HASH" ;;
      *devenv.snapshot.hash*) printf '%s %s' "$MOCK_SNAPSHOT" "$MOCK_TOOLS_ID" ;;
      *) exit 1 ;;
    esac
    ;;
  tag) exit 0 ;;
  compose)
    shift
    if [[ "${1:-}" == "version" ]]; then
      printf '%s\n' 'Docker Compose version v2.40.3'
      exit 0
    fi
    while [[ $# -gt 0 && "$1" != "run" ]]; do shift; done
    [[ $# -gt 0 ]] || exit 0
    shift
    while [[ $# -gt 0 && "$1" != "tools" ]]; do shift; done
    [[ $# -gt 0 ]] || exit 0
    shift
    if [[ "${1:-}" == "pnpm" ]]; then exit 0; fi
    cat >/dev/null
    reg="$(printf '%s' '{"defects":[]}' | openssl base64 -A)"
    printf 'W\t.registry.json\t%s\n' "$reg"
    printf 'END\tok\t0\tverify 全绿\n'
    ;;
  *) exit 0 ;;
esac
MOCK
chmod +x "$BIN/docker"

export PATH="$BIN:$PATH"
export DEVENV_DOCKER_HOST="unix://$SANDBOX/mock.sock"
export DEVENV_WORKTREE_ID="docs-offline"
export DEVENV_LOCK_ROOT="$SANDBOX/locks"
export DEVENV_LOCK_TIMEOUT=5
export DEVENV_STATE_DIR="$ROOT/.devenv-state"
export MOCK_SNAPSHOT="$TREE"
export MOCK_TOOLS_HASH="$TOOLS_HASH"
export MOCK_TOOLS_ID="$TOOLS_ID"
mkdir -p "$DEVENV_LOCK_ROOT"

run_verify() { # <out-prefix>
  local prefix="$1" rc=0
  ( cd "$ROOT" && ./devenv/devenv --json verify ) >"$prefix.out" 2>"$prefix.err" || rc=$?
  return "$rc"
}

# T1：基线一致 → 0，且 docs 门进入 JSONL 事件与终值。
rc=0
run_verify "$SANDBOX/baseline" || rc=$?
if (( rc == 0 )); then pass "T1 文档一致：verify → 0"; else fail "T1 文档一致" "期望 0 实际 $rc：$(tail -3 "$SANDBOX/baseline.err")"; fi
if grep -q '"gate":"docs"' "$SANDBOX/baseline.out" \
  && tail -1 "$SANDBOX/baseline.out" | grep -q '"docs":"ok"'; then
  pass "T1b docs 门进入 verify JSONL 与终值"
else
  fail "T1b docs 门输出" "缺 gate=docs 或终值 docs=ok：$(tail -2 "$SANDBOX/baseline.out")"
fi

# T2：帮助命令字段漂移 → 7 + docs 类别。
awk '
  /^  doctor[[:space:]]/ { sub(/doctor/, "doctor --bogus") }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
rc=0
run_verify "$SANDBOX/help-drift" || rc=$?
if (( rc == 4 )); then pass "T2 帮助字段漂移：verify → 4"; else fail "T2 帮助字段漂移" "期望 4 实际 $rc：$(tail -3 "$SANDBOX/help-drift.err")"; fi
if tail -1 "$SANDBOX/help-drift.out" | grep -q '"categories":"docs"' \
  && grep -q 'doctor' "$SANDBOX/help-drift.err" && grep -q -- '--bogus' "$SANDBOX/help-drift.err"; then
  pass "T2b 漂移报告含 docs 类别与 doctor/--bogus"
else
  fail "T2b 漂移报告" "终值=$(tail -1 "$SANDBOX/help-drift.out")；stderr=$(tail -3 "$SANDBOX/help-drift.err")"
fi

# 恢复帮助，改手册命令字段 → 同样必须被抓住。
awk '
  /^  doctor --bogus[[:space:]]/ { sub(/doctor --bogus/, "doctor") }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
awk '
  /^\| 一键体检/ { sub(/`devenv doctor`/, "`devenv doctor --bogus`") }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
rc=0
run_verify "$SANDBOX/manual-drift" || rc=$?
if (( rc == 4 )); then pass "T3 手册字段漂移：verify → 4"; else fail "T3 手册字段漂移" "期望 4 实际 $rc：$(tail -3 "$SANDBOX/manual-drift.err")"; fi
if tail -1 "$SANDBOX/manual-drift.out" | grep -q '"categories":"docs"' \
  && grep -q 'doctor' "$SANDBOX/manual-drift.err" && grep -q -- '--bogus' "$SANDBOX/manual-drift.err"; then
  pass "T3b 手册漂移报告含 docs 类别与 doctor/--bogus"
else
  fail "T3b 手册漂移报告" "终值=$(tail -1 "$SANDBOX/manual-drift.out")；stderr=$(tail -3 "$SANDBOX/manual-drift.err")"
fi

# T3c：帮助全局退出码多登记 → 同样必须失败（双向一致性）。
awk '
  /^\| 一键体检/ { sub(/`devenv doctor --bogus`/, "`devenv doctor`") }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
awk '
  /^退出码：/ { $0 = $0 " | 99 未登记演练" }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
rc=0
run_verify "$SANDBOX/exit-drift" || rc=$?
if (( rc == 4 )); then pass "T3c 帮助退出码漂移：verify → 4"; else fail "T3c 帮助退出码漂移" "期望 4 实际 $rc：$(tail -3 "$SANDBOX/exit-drift.err")"; fi
if grep -q '退出码 99 仅在帮助全局枚举出现' "$SANDBOX/exit-drift.err"; then
  pass "T3d 退出码漂移逐字段报告 99"
else
  fail "T3d 退出码漂移报告" "stderr=$(tail -3 "$SANDBOX/exit-drift.err")"
fi

# T3e：帮助尾部的逐命令 Action/退出码同源字段被篡改 → 必须失败。
awk '
  /^退出码：/ { sub(/ \| 99 未登记演练$/, "") }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
awk '
  /printf .*\[field\]/ { sub(/"\$exits"/, "\"0 或 4\"") }
  { print }
' "$ROOT/devenv/lib/docs.sh" > "$ROOT/devenv/lib/docs.sh.tmp"
mv "$ROOT/devenv/lib/docs.sh.tmp" "$ROOT/devenv/lib/docs.sh"
rc=0
run_verify "$SANDBOX/field-drift" || rc=$?
if (( rc == 4 )); then pass "T3e 逐命令退出码字段漂移：verify → 4"; else fail "T3e 逐命令退出码字段漂移" "期望 4 实际 $rc：$(tail -3 "$SANDBOX/field-drift.err")"; fi
if grep -q 'devenv doctor | action=一键体检（.* | exits=0 或 4' "$SANDBOX/field-drift.err"; then
  pass "T3f 逐命令字段漂移报告 doctor/action/exits"
else
  fail "T3f 逐命令字段漂移报告" "stderr=$(tail -3 "$SANDBOX/field-drift.err")"
fi

# T4：入口阅读预算与权威指针。
agents_lines="$(wc -l < "$REPO_ROOT/AGENTS.md" | tr -d ' ')"
if (( agents_lines < 200 )); then pass "T4 AGENTS.md 少于 200 行（$agents_lines）"; else fail "T4 AGENTS.md 阅读预算" "实际 $agents_lines 行"; fi
for pointer in 'devenv/COMMANDS.md' 'docs/agents/worktree-guide.md' 'docs/agents/session-protocol.md' 'docs/agents/issue-tracker.md'; do
  if grep -q "$pointer" "$REPO_ROOT/AGENTS.md"; then pass "T4 AGENTS 指针：$pointer"; else fail "T4 AGENTS 指针" "缺 $pointer"; fi
done

# T5：worktree 三分类与手工步骤（不依赖通用 worktree 管理命令）。
if [[ -f "$REPO_ROOT/.worktreeinclude" ]] \
  && grep -q '^## 可复制' "$REPO_ROOT/.worktreeinclude" \
  && grep -q '^## 每 worktree 必须重新生成' "$REPO_ROOT/.worktreeinclude" \
  && grep -q '^## 不得复制' "$REPO_ROOT/.worktreeinclude"; then
  pass "T5 .worktreeinclude 三分类齐全"
else
  fail "T5 .worktreeinclude" "缺文件或三分类标题"
fi
if [[ -f "$REPO_ROOT/docs/agents/worktree-guide.md" ]] \
  && grep -q 'git worktree add' "$REPO_ROOT/docs/agents/worktree-guide.md" \
  && grep -q '保证边界' "$REPO_ROOT/docs/agents/worktree-guide.md" \
  && grep -q '.worktreeinclude' "$REPO_ROOT/docs/agents/worktree-guide.md"; then
  pass "T5b worktree 手工步骤与保证边界已文档化"
else
  fail "T5b worktree 指引" "缺手工步骤/保证边界/.worktreeinclude 指针"
fi

# T6：会话协议仅文档化，issue tracker 明确为状态事实源。
if [[ -f "$REPO_ROOT/docs/agents/session-protocol.md" ]] \
  && grep -q 'doctor' "$REPO_ROOT/docs/agents/session-protocol.md" \
  && grep -q 'verify' "$REPO_ROOT/docs/agents/session-protocol.md" \
  && grep -q '状态事实源' "$REPO_ROOT/docs/agents/issue-tracker.md"; then
  pass "T6 会话首尾协议与 issue 状态事实源已文档化"
else
  fail "T6 会话协议" "缺 session-protocol 或 issue-tracker 状态事实源声明"
fi

printf '\n文档离线测试：%d 通过，%d 失败\n' "$PASS_COUNT" "$FAILURES"
(( FAILURES == 0 ))
