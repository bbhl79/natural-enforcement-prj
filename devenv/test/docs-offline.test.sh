#!/usr/bin/env bash
# ============================================================================
# 文档收敛离线测试（#76）——不访问真实引擎
#
# 接缝：真实 devenv CLI（devenv --json verify）+ 静态文档断言。
# 覆盖：
#   1. 帮助与 COMMANDS.md 一致时 verify=0，六阶段终值字段齐全；
#   2. Command 位置参数/选项必填可选、Action/逐命令退出码漂移 → 4 + docs；
#   3. 并发语义、输出分流、全局/逐命令退出码契约删除或空集 → 4 + docs；
#   4. docs/lint/lifecycle 提前失败时六阶段终值字段保持稳定；
#   5. AGENTS/worktree/session 文档分类、指针与安全手工步骤存在。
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
PRISTINE="$SANDBOX/pristine"
mkdir -p "$ROOT" "$BIN" "$PRISTINE/devenv/lib" "$PRISTINE/docs/agents"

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

cp -p "$ROOT/devenv/devenv" "$PRISTINE/devenv/devenv"
cp -p "$ROOT/devenv/lib/docs.sh" "$PRISTINE/devenv/lib/docs.sh"
cp -p "$ROOT/devenv/COMMANDS.md" "$PRISTINE/devenv/COMMANDS.md"
cp -p "$ROOT/AGENTS.md" "$PRISTINE/AGENTS.md"
cp -p "$ROOT/docs/agents/worktree-guide.md" "$PRISTINE/docs/agents/worktree-guide.md"

restore_fixture() {
  cp -p "$PRISTINE/devenv/devenv" "$ROOT/devenv/devenv"
  cp -p "$PRISTINE/devenv/lib/docs.sh" "$ROOT/devenv/lib/docs.sh"
  cp -p "$PRISTINE/devenv/COMMANDS.md" "$ROOT/devenv/COMMANDS.md"
  cp -p "$PRISTINE/AGENTS.md" "$ROOT/AGENTS.md"
  cp -p "$PRISTINE/docs/agents/worktree-guide.md" "$ROOT/docs/agents/worktree-guide.md"
}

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
    [[ "${MOCK_FAIL_FRESHNESS:-}" == "1" ]] && exit 1
    fmt="${5:-}"
    case "$fmt" in
      *Os*Architecture*) printf '%s' "${MOCK_IMAGE_PLATFORM:-linux/amd64}" ;;
      *devenv.tools.input-hash*) printf '%s' "$MOCK_TOOLS_HASH" ;;
      *devenv.snapshot.hash*) printf '%s %s' "$MOCK_SNAPSHOT" "$MOCK_TOOLS_ID" ;;
      *) exit 1 ;;
    esac
    ;;
  tag) exit 0 ;;
  build) [[ "${MOCK_FAIL_FRESHNESS:-}" == "1" ]] && exit 1; exit 0 ;;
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
    if [[ "${1:-}" == "pnpm" ]]; then
      cmd="$*"
      if [[ "${MOCK_FAIL_GATE:-}" == "lint" && "$cmd" == *eslint* ]]; then exit 1; fi
      if [[ "${MOCK_FAIL_GATE:-}" == "typecheck" && "$cmd" == *typecheck* ]]; then exit 1; fi
      if [[ "${MOCK_FAIL_GATE:-}" == "test:unit" && "$cmd" == *test:unit* ]]; then exit 1; fi
      exit 0
    fi
    cat >/dev/null
    if [[ "${MOCK_FAIL_LIFECYCLE:-}" == "1" ]]; then
      printf 'END\terror\t7\tlifecycle fixture failure\n'
      exit 7
    fi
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

expect_docs_fail() { # <name> <fixed-string>
  local name="$1" pattern="$2" rc=0
  run_verify "$SANDBOX/$name" || rc=$?
  if (( rc == 4 )); then pass "${name}：verify → 4"; else fail "$name" "期望 4 实际 ${rc}：$(tail -3 "$SANDBOX/$name.err")"; fi
  if grep -Fq -- "$pattern" "$SANDBOX/$name.err"; then
    pass "${name}：报告含 $pattern"
  else
    fail "${name}：报告" "缺 ${pattern}：$(tail -3 "$SANDBOX/$name.err")"
  fi
}

assert_verify_schema() { # <name> <jq-filter>
  local name="$1" filter="$2"
  if tail -1 "$SANDBOX/$name.out" | jq -e "$filter" >/dev/null 2>&1; then
    pass "${name}：verify 六阶段终值字段稳定"
  else
    fail "${name}：终值 schema" "$(tail -1 "$SANDBOX/$name.out")"
  fi
}

# T1：基线一致 → 0，六阶段字段齐全。
rc=0
run_verify "$SANDBOX/baseline" || rc=$?
if (( rc == 0 )); then pass "T1 文档一致：verify → 0"; else fail "T1 文档一致" "期望 0 实际 ${rc}：$(tail -3 "$SANDBOX/baseline.err")"; fi
assert_verify_schema baseline '.docs == "ok" and .lint == "ok" and .typecheck == "ok" and .test_unit == "ok" and .lifecycle == "ok" and .diff == "skipped"'

# T2：帮助命令字段漂移 → 4 + docs，且未运行阶段显式 not-run。
awk '
  /^  doctor[[:space:]]/ { sub(/doctor/, "doctor --bogus") }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail help-drift 'doctor pos=- opts=--bogus:1:0'
assert_verify_schema help-drift '.docs == "fail(4)" and .lint == "not-run" and .typecheck == "not-run" and .test_unit == "not-run" and .lifecycle == "not-run" and .diff == "not-run" and .categories == "docs"'

# T3：手册命令字段漂移 → 4 + docs。
restore_fixture
awk '
  /^\| 一键体检/ { sub(/`devenv doctor`/, "`devenv doctor --bogus`") }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail manual-drift 'doctor pos=- opts=--bogus:1:0'

# T4：帮助全局退出码多登记 → 4 + docs。
restore_fixture
awk '
  /^退出码：/ { $0 = $0 " | 99 未登记演练" }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail exit-drift '退出码 99 仅在帮助全局枚举出现'

# T5：帮助尾部逐命令 Action/退出码同源字段被篡改 → 4 + docs。
restore_fixture
awk '
  /printf .*\[field\]/ { sub(/"\$exits"/, "\"0 或 4\"") }
  { print }
' "$ROOT/devenv/lib/docs.sh" > "$ROOT/devenv/lib/docs.sh.tmp"
mv "$ROOT/devenv/lib/docs.sh.tmp" "$ROOT/devenv/lib/docs.sh"
expect_docs_fail field-drift 'devenv doctor | action=一键体检（'

# T6：删除必填位置参数（gh <args...> → gh）→ 4 + docs。
restore_fixture
awk '
  /^  gh <args\.\.\.>/ { sub(/gh <args\.\.\.>/, "gh") }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail positional-drift 'gh pos=r'

# T7：必填选项改可选（e2e retire --reason → [--reason]）→ 4 + docs。
restore_fixture
awk '
  /^  e2e retire / { sub(/--reason R/, "[--reason R]") }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail required-option-drift '--reason:1:1'

# T8：可选选项改必填（down [--volumes] → --volumes）→ 4 + docs。
restore_fixture
awk '
  /^  down / { sub(/\[--volumes\]/, "--volumes") }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail optional-option-drift '--volumes:0:0'

# T9：多形态命令的可选改必填（graduate [--fixed] → --fixed）→ 4 + docs。
restore_fixture
awk '
  /^  e2e graduate / { sub(/\[--fixed\]/, "--fixed") }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail multi-required-drift '--fixed:0:0'

# T10：删除多形态命令的一个形态（branch-protection 基础形态）→ 4 + docs。
restore_fixture
awk '
  /^  branch-protection[[:space:]]+Git 保护配置漂移核对/ { next }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail variant-deletion 'branch-protection pos=- opts=-'

# T11：删除并发语义整节 → 4 + docs。
restore_fixture
awk '
  /^## 并发语义/ { skip = 1 }
  skip && /^## / && $0 !~ /^## 并发语义/ { skip = 0 }
  !skip { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail concurrency-drift '并发语义章节缺字段'

# T10：输出协议只留标题与终值 marker，删除分流/schema 明细 → 4 + docs。
restore_fixture
awk '
  /^## 输出协议与 JSON schema/ {
    print
    print "`{\"command\":\"<cmd>\"}`"
    skip = 1
    next
  }
  skip && /^## / { skip = 0 }
  !skip { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail output-schema-drift '输出协议/JSON schema 缺字段'

# T13：只删除 verify 六阶段 schema → 4 + docs。
restore_fixture
awk '
  /`verify` 终值始终含/ { skip = 1 }
  skip && /人类可读进度/ { skip = 0 }
  !skip { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail verify-schema-drift '输出协议/JSON schema 缺字段：`docs`'

# T14：删除通用 status/exitCode schema → 4 + docs。
restore_fixture
awk '
  /"command":"<cmd>"/ { sub(/"status"/, "\"state\"") }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail generic-schema-drift '输出协议/JSON schema 缺字段："command":"<cmd>","status":"ok|failed","exitCode":N'

# T11：手册全局退出码行与帮助图例同时删除 → 空集拒绝。
restore_fixture
awk '
  /^## 退出码枚举/ { in_exit = 1 }
  in_exit && /^\|/ { next }
  in_exit && /^## / { in_exit = 0 }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
awk '
  /^退出码：/ { next }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail empty-exit-codes '全局退出码枚举为空'

# T12：逐命令声明 exit 1，但全局表/帮助图例漏登 → 4 + docs。
restore_fixture
awk '
  /^\| 1 \| 测试或验收 harness 失败/ { next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
awk '
  /^退出码：/ { sub(/1 测试\/harness 失败 \| /, "") }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail missing-exit-1 '逐命令退出码 1 未进入手册全局枚举'

# T16：Action 置空（同源索引同步为空）→ 仍必须拒绝。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|" }
  /一键体检/ { $2 = " "; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail empty-action '空白 Command/Action/退出码'

# T17：Command 置空且同步删除帮助形态 → 仍必须拒绝。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|" }
  /一键体检/ { $3 = " "; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
awk '
  /^  doctor[[:space:]]/ { next }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail empty-command '命令表行字段非法'

# T18：退出码置空且同步删除帮助形态 → 仍必须拒绝。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|" }
  /一键体检/ { $4 = " "; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
awk '
  /^  doctor[[:space:]]/ { next }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail empty-command-exit '命令表行字段非法'

# T19：删除整个退出码列（两列 malformed row）→ 仍必须拒绝。
restore_fixture
awk -F '|' '
  /一键体检/ { print "|" $2 "|" $3 "|"; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
awk '
  /^  doctor[[:space:]]/ { next }
  { print }
' "$ROOT/devenv/devenv" > "$ROOT/devenv/devenv.tmp"
mv "$ROOT/devenv/devenv.tmp" "$ROOT/devenv/devenv"
chmod +x "$ROOT/devenv/devenv"
expect_docs_fail missing-exit-column '命令表列数不足/缺退出码列'

# T20：反向退出码范围 23–20 → 4 + docs。
restore_fixture
awk '
  /^\| 探索任务书五要素校验/ { sub(/20–23/, "23–20") }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail reverse-range '非法范围'

# T20：缺左端点范围 –23 → 4 + docs。
restore_fixture
awk '
  /^\| 探索任务书五要素校验/ { sub(/20–23/, "–23") }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail missing-range-left '非法范围'

# T21：verify 阶段成功值 ok 被替换 → 4 + docs。
restore_fixture
awk '
  /`ok`，失败为/ { sub(/`ok`，失败为/, "`passed`，失败为") }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail verify-ok-drift '缺字段：`ok`，失败为'

# T13：lint 失败 → 4，后续阶段 not-run。
restore_fixture
export MOCK_FAIL_GATE=lint
rc=0
run_verify "$SANDBOX/lint-fail" || rc=$?
unset MOCK_FAIL_GATE
if (( rc == 4 )); then pass "T13 lint 失败：verify → 4"; else fail "T13 lint 失败" "期望 4 实际 ${rc}：$(tail -3 "$SANDBOX/lint-fail.err")"; fi
assert_verify_schema lint-fail '.docs == "ok" and .lint == "fail(1)" and .typecheck == "ok" and .test_unit == "ok" and .lifecycle == "not-run" and .diff == "not-run"'

# T14：lifecycle 失败 → 7，diff not-run。
restore_fixture
export MOCK_FAIL_LIFECYCLE=1
rc=0
run_verify "$SANDBOX/lifecycle-fail" || rc=$?
unset MOCK_FAIL_LIFECYCLE
if (( rc == 7 )); then pass "T14 lifecycle 失败：verify → 7"; else fail "T14 lifecycle 失败" "期望 7 实际 ${rc}：$(tail -3 "$SANDBOX/lifecycle-fail.err")"; fi
assert_verify_schema lifecycle-fail '.docs == "ok" and .lint == "ok" and .typecheck == "ok" and .test_unit == "ok" and .lifecycle == "fail(7)" and .diff == "not-run"'

# T15：快照/构建提前失败也补六阶段 not-run 字段。
restore_fixture
export MOCK_FAIL_FRESHNESS=1
rc=0
run_verify "$SANDBOX/freshness-fail" || rc=$?
unset MOCK_FAIL_FRESHNESS
if (( rc == 4 )); then pass "T15 新鲜度失败：verify → 4"; else fail "T15 新鲜度失败" "期望 4 实际 ${rc}：$(tail -3 "$SANDBOX/freshness-fail.err")"; fi
assert_verify_schema freshness-fail '.docs == "ok" and .lint == "not-run" and .typecheck == "not-run" and .test_unit == "not-run" and .lifecycle == "not-run" and .diff == "not-run"'

# T16：入口阅读预算与权威指针。
agents_lines="$(wc -l < "$REPO_ROOT/AGENTS.md" | tr -d ' ')"
if (( agents_lines < 200 )); then pass "T15 AGENTS.md 少于 200 行（${agents_lines}）"; else fail "T15 AGENTS.md 阅读预算" "实际 $agents_lines 行"; fi
for pointer in 'devenv/COMMANDS.md' 'docs/agents/worktree-guide.md' 'docs/agents/session-protocol.md' 'docs/agents/issue-tracker.md'; do
  if grep -q "$pointer" "$REPO_ROOT/AGENTS.md"; then pass "T15 AGENTS 指针：$pointer"; else fail "T15 AGENTS 指针" "缺 $pointer"; fi
done

# T16：worktree 三分类与安全手工步骤。
if [[ -f "$REPO_ROOT/.worktreeinclude" ]] \
  && grep -q '^## 可复制' "$REPO_ROOT/.worktreeinclude" \
  && grep -q '^## 每 worktree 必须重新生成' "$REPO_ROOT/.worktreeinclude" \
  && grep -q '^## 不得复制' "$REPO_ROOT/.worktreeinclude"; then
  pass "T16 .worktreeinclude 三分类齐全"
else
  fail "T16 .worktreeinclude" "缺文件或三分类标题"
fi
if [[ -f "$REPO_ROOT/docs/agents/worktree-guide.md" ]] \
  && grep -q 'git worktree add' "$REPO_ROOT/docs/agents/worktree-guide.md" \
  && grep -q '保证边界' "$REPO_ROOT/docs/agents/worktree-guide.md" \
  && grep -q '.worktreeinclude' "$REPO_ROOT/docs/agents/worktree-guide.md" \
  && grep -q './devenv/devenv branch-cleanup' "$REPO_ROOT/docs/agents/worktree-guide.md" \
  && grep -q './devenv/devenv web --down' "$REPO_ROOT/docs/agents/worktree-guide.md" \
  && grep -q 'cd <主工作树>' "$REPO_ROOT/docs/agents/worktree-guide.md" \
  && ! grep -Eq '^[[:space:]]*git (fetch origin|worktree remove|branch -d)' "$REPO_ROOT/docs/agents/worktree-guide.md"; then
  pass "T16b worktree 手工步骤安全且删除只走 branch-cleanup"
else
  fail "T16b worktree 指引" "缺手工步骤/保证边界/安全删除约束"
fi

# T17：会话协议仅文档化，issue tracker 明确为状态事实源。
if [[ -f "$REPO_ROOT/docs/agents/session-protocol.md" ]] \
  && grep -q 'doctor' "$REPO_ROOT/docs/agents/session-protocol.md" \
  && grep -q 'verify' "$REPO_ROOT/docs/agents/session-protocol.md" \
  && grep -q '状态事实源' "$REPO_ROOT/docs/agents/issue-tracker.md" \
  && grep -q 'charter claim' "$REPO_ROOT/docs/agents/issue-tracker.md" \
  && ! grep -q -- '--add-assignee @me' "$REPO_ROOT/docs/agents/issue-tracker.md"; then
  pass "T17 会话首尾协议与 issue 状态事实源已文档化"
else
  fail "T17 会话协议" "缺 session-protocol 或 issue-tracker 状态事实源声明"
fi

printf '\n文档离线测试：%d 通过，%d 失败\n' "$PASS_COUNT" "$FAILURES"
(( FAILURES == 0 ))
