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
#   5. AGENTS 入口阅读预算；智能体界面静态门禁（指针完整性等）的 docs_check 接线。
#   6. 命令表「用途」列与「命令速查」生成区：手改/缺失即漂移，`devenv docs --write` 重写；
#   7. 帮助描述由「用途」列渲染：渲染诊断标记（无表项/未引用）与用途以 [ 开头即漂移。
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
  # 工作树里可能有已删但未暂存的文件（git ls-files 仍会列出），只打包存在的路径
  git ls-files -co --exclude-standard -z |
    while IFS= read -r -d '' f; do
      if [ -e "$f" ]; then printf '%s\0' "$f"; fi
    done | tar --null -T - -cf -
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
cp -p "$ROOT/devenv/usage.tmpl" "$PRISTINE/devenv/usage.tmpl"
cp -p "$ROOT/devenv/lib/docs.sh" "$PRISTINE/devenv/lib/docs.sh"
cp -p "$ROOT/devenv/COMMANDS.md" "$PRISTINE/devenv/COMMANDS.md"
cp -p "$ROOT/AGENTS.md" "$PRISTINE/AGENTS.md"

restore_fixture() {
  cp -p "$PRISTINE/devenv/devenv" "$ROOT/devenv/devenv"
  cp -p "$PRISTINE/devenv/usage.tmpl" "$ROOT/devenv/usage.tmpl"
  cp -p "$PRISTINE/devenv/lib/docs.sh" "$ROOT/devenv/lib/docs.sh"
  cp -p "$PRISTINE/devenv/COMMANDS.md" "$ROOT/devenv/COMMANDS.md"
  cp -p "$PRISTINE/AGENTS.md" "$ROOT/AGENTS.md"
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

run_docs() { # <out-prefix> [args...]
  local prefix="$1" rc=0
  shift
  ( cd "$ROOT" && ./devenv/devenv --json docs "$@" ) >"$prefix.out" 2>"$prefix.err" || rc=$?
  return "$rc"
}

expect_docs_rc() { # <name> <expected-rc> [docs args...]
  local name="$1" expected="$2" rc=0 prefix
  shift 2
  prefix="$SANDBOX/$name"
  run_docs "$prefix" "$@" || rc=$?
  if (( rc == expected )); then pass "${name}：docs → ${expected}"; else fail "$name" "期望 ${expected} 实际 ${rc}：$(tail -3 "$prefix.err")"; fi
}

run_help() { # <out-prefix>（帮助文本走 stderr：usage >&2）
  local prefix="$1" rc=0
  ( cd "$ROOT" && ./devenv/devenv --help ) >"$prefix.out" 2>"$prefix.err" || rc=$?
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
  /^  doctor$/ { sub(/doctor/, "doctor --bogus") }
  { print }
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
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
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail exit-drift '退出码 99 仅在帮助全局枚举出现'

# T5：帮助描述与命令表断开（渲染器拿不到表）→ 帮助留下【无表项】标记 → 4 + docs。
#     模板语法未变，字段级比较（检查 1）仍通过——只有标记检查能拦住。
restore_fixture
awk '
  /^    _docs_manual_quick_records "\$manual"/ { sub(/_docs_manual_quick_records "\$manual"/, ":"); print; next }
  { print }
' "$ROOT/devenv/lib/docs.sh" > "$ROOT/devenv/lib/docs.sh.tmp"
mv "$ROOT/devenv/lib/docs.sh.tmp" "$ROOT/devenv/lib/docs.sh"
expect_docs_fail render-missing-entry '帮助含渲染诊断标记'
expect_docs_fail render-missing-entry-detail '【无表项：doctor】'

# T5b：模板解析结果为空（渲染器列不出任何用法行）→ 表里每行都留下【未引用】标记 → 4 + docs。
restore_fixture
awk '
  /^  _docs_help_commands "\$template"/ { sub(/_docs_help_commands "\$template"/, ":"); print; next }
  { print }
' "$ROOT/devenv/lib/docs.sh" > "$ROOT/devenv/lib/docs.sh.tmp"
mv "$ROOT/devenv/lib/docs.sh.tmp" "$ROOT/devenv/lib/docs.sh"
expect_docs_fail render-unreferenced '【未引用：devenv doctor】'

# T6：删除必填位置参数（gh <args...> → gh）→ 4 + docs。
restore_fixture
awk '
  /^  gh <args\.\.\.>/ { sub(/gh <args\.\.\.>/, "gh") }
  { print }
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail positional-drift 'gh pos=r'

# T7：必填选项改可选（e2e retire --reason → [--reason]）→ 4 + docs。
restore_fixture
awk '
  /^  e2e retire / { sub(/--reason R/, "[--reason R]") }
  { print }
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail required-option-drift '--reason:1:1'

# T8：可选选项改必填（down [--volumes] → --volumes）→ 4 + docs。
restore_fixture
awk '
  /^  down / { sub(/\[--volumes\]/, "--volumes") }
  { print }
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail optional-option-drift '--volumes:0:0'

# T9：多形态命令的可选改必填（graduate [--fixed] → --fixed）→ 4 + docs。
restore_fixture
awk '
  /^  e2e graduate / { sub(/\[--fixed\]/, "--fixed") }
  { print }
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail multi-required-drift '--fixed:0:0'

# T10：删除多形态命令的一个形态（branch-protection 基础形态）→ 4 + docs。
restore_fixture
awk '
  /^  branch-protection$/ { next }
  { print }
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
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
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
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
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail missing-exit-1 '逐命令退出码 1 未进入手册全局枚举'

# T16：Action 置空（同源索引同步为空）→ 仍必须拒绝。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|" }
  /^\| 一键体检/ { $2 = " "; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail empty-action '空白 Command/Action/退出码'

# T17：Command 置空且同步删除帮助形态 → 仍必须拒绝。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|" }
  /^\| 一键体检/ { $3 = " "; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
awk '
  /^  doctor$/ { next }
  { print }
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail empty-command '命令表行字段非法'

# T18：退出码置空且同步删除帮助形态 → 仍必须拒绝。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|" }
  /^\| 一键体检/ { $4 = " "; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
awk '
  /^  doctor$/ { next }
  { print }
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail empty-command-exit '命令表行字段非法'

# T19：删除整个退出码列（两列 malformed row）→ 仍必须拒绝。
restore_fixture
awk -F '|' '
  /^\| 一键体检/ { print "|" $2 "|" $3 "|"; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
awk '
  /^  doctor$/ { next }
  { print }
' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail missing-exit-column '命令表列数不足/缺退出码或用途列'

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

# T16：入口阅读预算（指针完整性、worktree 三分类与证据目录约定已迁至
# devenv/lib/agent-surface.sh，由 agent-surface-offline.test.sh 覆盖）。
agents_lines="$(wc -l < "$REPO_ROOT/AGENTS.md" | tr -d ' ')"
if (( agents_lines < 200 )); then pass "T16 AGENTS.md 少于 200 行（${agents_lines}）"; else fail "T16 AGENTS.md 阅读预算" "实际 $agents_lines 行"; fi

# T17：智能体界面静态门禁接线——AGENTS.md 悬空指针 → verify 4 + docs。
restore_fixture
printf '\n参见 `docs/agents/no-such-guide.md`。\n' >> "$ROOT/AGENTS.md"
expect_docs_fail pointer-dangling '指针悬空：AGENTS.md 引用 docs/agents/no-such-guide.md'
restore_fixture

# T18：用途置空 → 4 + docs（速查区同步失配也必须报出）。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|" }
  /^\| 一键体检/ { $5 = " "; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail empty-use 'blank Action/Command/退出码/用途'
expect_docs_fail empty-use-index '命令速查区与命令表不同步或缺失'

# T19：用途超长（>240）→ 4 + docs。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|"; for (i = 0; i < 260; i++) pad = pad "x" }
  /^\| 一键体检/ { $5 = " " pad; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail overlong-use '用途超过 240'

# T20：命令速查区被手改 → 4 + docs；`docs --write` 重写后恢复一致。
restore_fixture
awk '
  /^<!-- BEGIN 命令速查 -->$/ { inblock = 1 }
  inblock && !done && /显示命令帮助/ { sub(/显示命令帮助（等价 --help）/, "手改的描述"); done = 1 }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail quick-index-tampered '命令速查区与命令表不同步或缺失'
expect_docs_rc quick-index-tampered-docs 4
expect_docs_rc quick-index-rewritten 0 --write
expect_docs_rc quick-index-rewritten-check 0
if grep -Fq '手改的描述' "$ROOT/devenv/COMMANDS.md"; then
  fail "quick-index-rewritten" "重写后仍残留手改内容"
else
  pass "quick-index-rewritten：生成区已按命令表重写"
fi
rc=0
run_verify "$SANDBOX/quick-index-rewritten-verify" || rc=$?
if (( rc == 0 )); then pass "quick-index-rewritten：verify → 0"; else fail "quick-index-rewritten" "verify 期望 0 实际 ${rc}：$(tail -3 "$SANDBOX/quick-index-rewritten-verify.err")"; fi

# T21：命令速查区缺 BEGIN 标记 → 4 + docs；--write 拒绝猜测插入位置（exit 4）。
restore_fixture
awk '!/^<!-- BEGIN 命令速查 -->$/' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail quick-index-missing '命令速查区与命令表不同步或缺失'
expect_docs_rc quick-index-missing-write 4 --write

# T22：帮助缺 `docs [--write]` 形态 → 4 + docs。
restore_fixture
awk '!/^  docs \[--write\]/' "$ROOT/devenv/usage.tmpl" > "$ROOT/devenv/usage.tmpl.tmp"
mv "$ROOT/devenv/usage.tmpl.tmp" "$ROOT/devenv/usage.tmpl"
expect_docs_fail docs-help-missing '命令字段仅手册存在：docs'

# T23：devenv docs 基线 → 0（只跑文档门禁，不触引擎）；未知参数 → 2。
restore_fixture
expect_docs_rc docs-baseline 0
if tail -1 "$SANDBOX/docs-baseline.out" | jq -e '.status == "ok" and .exitCode == 0' >/dev/null 2>&1; then
  pass "docs-baseline：终值 status=ok exitCode=0"
else
  fail "docs-baseline：终值 schema" "$(tail -1 "$SANDBOX/docs-baseline.out")"
fi
expect_docs_rc docs-unknown-arg 2 --bogus

# T24：用途以 [ 开头 → 4 + docs（渲染出的描述行会被帮助解析器当成语法折行）。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|" }
  /^\| 一键体检/ { $5 = " [--x] 体检探针"; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_fail bracket-use '用途不得以 [ 开头'

# T25：描述单源——只改命令表「用途」一处，`docs --write` 同步速查区后，帮助与速查区
#      都跟着变，verify 仍全绿；帮助不再有 [field] 索引，也不含渲染诊断标记。
restore_fixture
awk -F '|' '
  BEGIN { OFS = "|" }
  /^\| 一键体检/ { $5 = " 体检改写探针"; print; next }
  { print }
' "$ROOT/devenv/COMMANDS.md" > "$ROOT/devenv/COMMANDS.md.tmp"
mv "$ROOT/devenv/COMMANDS.md.tmp" "$ROOT/devenv/COMMANDS.md"
expect_docs_rc single-source-rewrite 0 --write
rc=0
run_help "$SANDBOX/single-source-help" || rc=$?
if (( rc == 0 )); then pass "single-source：--help → 0"; else fail "single-source：--help" "期望 0 实际 ${rc}：$(tail -3 "$SANDBOX/single-source-help.err")"; fi
if grep -Eq '^  doctor +体检改写探针$' "$SANDBOX/single-source-help.err"; then
  pass "single-source：帮助的 doctor 描述来自命令表"
else
  fail "single-source：帮助描述" "doctor 行缺改写后的用途：$(grep '^  doctor' "$SANDBOX/single-source-help.err")"
fi
if grep -Fq '| `devenv doctor` | 体检改写探针 |' "$ROOT/devenv/COMMANDS.md"; then
  pass "single-source：命令速查区同步为改写后的用途"
else
  fail "single-source：命令速查区" "缺改写后的用途"
fi
if grep -Fq '[field]' "$SANDBOX/single-source-help.err"; then
  fail "single-source：帮助" "仍含 [field] 同源索引行"
else
  pass "single-source：帮助不再含 [field] 索引"
fi
if grep -Fq '【' "$SANDBOX/single-source-help.err"; then
  fail "single-source：帮助" "含渲染诊断标记"
else
  pass "single-source：帮助不含渲染诊断标记"
fi
expect_docs_rc single-source-docs 0
restore_fixture

printf '\n文档离线测试：%d 通过，%d 失败\n' "$PASS_COUNT" "$FAILURES"
(( FAILURES == 0 ))
