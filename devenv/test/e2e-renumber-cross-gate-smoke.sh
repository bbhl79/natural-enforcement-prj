#!/usr/bin/env bash
# ============================================================================
# 真引擎 renumber → verify --diff-base 端到端跨闸冒烟（review2 P3/P4）
#
# 为什么单独一个脚本：P3/P4 的要害是「机械重排的真实产物」与「diff 级闸」在**同一条
# 链上**相遇——离线套件只能复刻协议字节与 git 形态，不能证明真引擎的重排产物形状与
# 闸门的放行条件一致。本脚本用**真引擎**（容器内 apps/e2e/dist/main.js）跑一次
# renumber，用**真宿主桥**（e2e_ops_apply）落盘，再让**真 diff 级闸**
# （e2e_verify_diff_against）判同一对 git 提交：
#
#   A 真引擎 renumber → 宿主原子应用 → 树自洽（编号唯一连续 + 文件名↔id 绑定 +
#     specPath 指向唯一用例路径）
#   B 真引擎 verify（同一棵树）→ 全绿（exit 0，无 VIOLATION）
#   C mini git repo：base=原树 / HEAD=重排后树 → diff 级闸 → **绿**
#     （旧口径「R* 一律按删处理」在这里必红——这就是 P3 的 bug 现场）
#   D 对照：把重排后树的**记录 id 改回旧号**（模拟「改名不同步改 id」）→ diff 级闸 → 红
#
# 判定：任一步不符 → 失败（exit 1，保留原始证据到 .artifacts/review-round2/）。
# 用法：bash devenv/test/e2e-renumber-cross-gate-smoke.sh
# 要求：引擎已就绪（devenv doctor 退出 0）。
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"
ART="$REPO_ROOT/.artifacts/review-round2/cross-gate"
SANDBOX="$(mktemp -d /tmp/devenv-cross-gate.XXXXXX)"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1" | tee -a "$ART/results.txt"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2" | tee -a "$ART/results.txt"; FAILURES=$((FAILURES + 1)); }
mkdir -p "$ART"
: > "$ART/results.txt"
trap 'rm -rf "$SANDBOX"' EXIT

# --- 合成事实源树（断号 + 已毕业缺陷 + 用例 + replay 脚本）---------------------
TREE="$SANDBOX/tree/apps/e2e"
mkdir -p "$TREE/defects" "$TREE/replay" "$TREE/tests/repro"
rec() { # <id> <status>
  printf '{"schemaVersion":1,\n "id":"%s",\n "title":"点位名称接受 NUL",\n "summary":"契约内输入引发 500",\n "status":"%s",\n "engine":"agent-session",\n "layer":"api",\n "discoveredAt":"2026-11-28T00:00:00Z",\n "discoveredBy":"offline",\n "charter":"创建点位输入空间全量安全",\n "suspectedArea":"packages/contracts",\n "severity":"low",\n "reproducibility":{"kind":"pure","replayCommand":"node apps/e2e/replay/%s.mjs","gate":{"attempts":1,"keySpaces":["k"],"allFailed":true}},\n "evidence":[],\n "sanitized":true%s}\n' \
    "$1" "$2" "$1" \
    "$( [[ "$2" == graduated ]] && printf ',\n "graduation":{"at":"x","by":"human","specPath":"tests/repro/def-%s.spec.ts","mode":"expected-fail","verifiedRun":{"expect":"fail","outcome":"fail","at":"x","runId":"g"},"failureSignature":{"errorClass":"assertion","assertionId":"tests/repro/def-%s.spec.ts#DEF-%s#a1","semanticMarkers":[{"key":"actual","value":"201"}]},"confirmation":{"at":"x","by":"human","evidenceSnapshot":"x","token":{"verifyRunId":"g","evidenceHash":"a","sourceTreeHash":"b","appImageDigest":"c","executorImageDigest":"d","migrationVersion":"e"}}}' \
        "${1#DEF-}" "${1#DEF-}" "${1#DEF-}" || printf '' )"
}
rec DEF-0001 reported > "$TREE/defects/DEF-0001.json"
rec DEF-0003 graduated > "$TREE/defects/DEF-0003.json"
printf 'process.exit(0)\n' > "$TREE/replay/DEF-0001.mjs"
printf 'process.exit(0)\n' > "$TREE/replay/DEF-0003.mjs"
printf '// defect: DEF-0003\n// track: repro\n// replay: node apps/e2e/replay/DEF-0003.mjs\nimport { expect, test } from "@playwright/test"\n\ntest("DEF-0003 缺陷", async ({ request }) => {\n  const resp = await request.post("/enforcement-points", { data: { "name": " " } })\n  expect(resp.status()).toBe(400)\n})\n' > "$TREE/tests/repro/def-0003.spec.ts"

# --- 真引擎 + 真宿主桥（子 shell 内 source 真实库）--------------------------
run_engine() { # <label> <args...> → 协议输出入 $OUTFILE，退出码入 $RC
  local label="$1"; shift
  OUTFILE="$SANDBOX/$label.ops"
  RC=0
  (
    set -Eeuo pipefail
    rc=0
    REPO_ROOT="$REPO_ROOT"
    export REPO_ROOT
    source "$REPO_ROOT/devenv/lib/output.sh"
    source "$REPO_ROOT/devenv/lib/engine.sh"
    source "$REPO_ROOT/devenv/lib/lock.sh"
    source "$REPO_ROOT/devenv/lib/snapshot.sh"
    source "$REPO_ROOT/devenv/lib/stack.sh"
    source "$REPO_ROOT/devenv/lib/supply-chain.sh"
    source "$REPO_ROOT/devenv/lib/ci.sh"
    source "$REPO_ROOT/devenv/lib/gen.sh"
    source "$REPO_ROOT/devenv/lib/e2e.sh"
    source "$REPO_ROOT/devenv/lib/github-app-auth.sh"
    source "$REPO_ROOT/devenv/lib/e2e-lifecycle.sh"
    source "$REPO_ROOT/devenv/lib/e2e-verify.sh"
    JSON=1; CMD="e2e"
    E2E_LIFECYCLE_DIR="$TREE"
    DEVENV_E2E_LIFECYCLE_DIR="$TREE"
    case "$label" in
      renumber)
        e2e_lifecycle_cli renumber || rc=$?
        cp "$E2E_LIFECYCLE_OPS" "$SANDBOX/$label.ops" 2>/dev/null || true
        printf '%s' "$rc" > "$SANDBOX/$label.rc"
        ;;
      verify)
        e2e_lifecycle_cli verify || rc=$?
        cp "$E2E_LIFECYCLE_OPS" "$SANDBOX/$label.ops" 2>/dev/null || true
        printf '%s' "$rc" > "$SANDBOX/$label.rc"
        ;;
      apply)
        e2e_ops_apply "$1" || rc=$?
        printf '%s' "$rc" > "$SANDBOX/$label.rc"
        ;;
    esac
  ) > "$SANDBOX/$label.out" 2> "$SANDBOX/$label.err"
  RC="$(cat "$SANDBOX/$label.rc" 2>/dev/null || echo 99)"
}

printf '=== 真引擎 renumber（断号 DEF-0001/DEF-0003 → 收敛 0001/0002）===\n'
run_engine renumber renumber
if [[ "$RC" == 0 ]]; then pass "A1 真引擎 renumber exit 0"; else fail "A1" "rc=$RC err=$(tail -5 "$SANDBOX/renumber.err")"; fi
grep -q '^W	defects/DEF-0002.json' "$OUTFILE" \
  && pass "A2 真引擎产出新编号记录（DEF-0002.json）" || fail "A2" "协议输出：$(head -5 "$OUTFILE")"
grep -q '^D	defects/DEF-0003.json' "$OUTFILE" \
  && pass "A3 真引擎产出旧编号删除（DEF-0003.json）" || fail "A3" "协议输出：$(head -5 "$OUTFILE")"
grep -q '^W	tests/repro/def-0002.spec.ts' "$OUTFILE" \
  && pass "A4 真引擎改写用例文件名（def-0002.spec.ts）" || fail "A4" "协议输出：$(head -8 "$OUTFILE")"

# 真宿主桥原子应用（与生产同一条路径）
run_engine apply "$OUTFILE"
if [[ "$RC" == 0 ]]; then pass "A5 宿主原子应用真引擎 op → exit 0"; else fail "A5" "rc=$RC err=$(tail -5 "$SANDBOX/apply.err")"; fi
[[ -f "$TREE/defects/DEF-0002.json" && ! -f "$TREE/defects/DEF-0003.json" && -f "$TREE/tests/repro/def-0002.spec.ts" ]] \
  && pass "A6 重排后树：DEF-0002.json + def-0002.spec.ts 落位（旧名已删）" \
  || fail "A6" "树=$(find "$TREE" -type f | sort)"
grep -q 'tests/repro/def-0002.spec.ts' "$TREE/defects/DEF-0002.json" \
  && pass "A7 记录 specPath 同步改写（不再指旧名）" \
  || fail "A7" "记录内容：$(cat "$TREE/defects/DEF-0002.json")"

# 真引擎 verify（同一棵树）→ 必须全绿
run_engine verify verify
if [[ "$RC" == 0 ]]; then pass "B1 真引擎 verify（重排后树）→ 全绿 exit 0"; else fail "B1" "rc=$RC ops=$(head -5 "$OUTFILE")"; fi
grep -q '^VIOLATION' "$OUTFILE" \
  && fail "B2" "有违规行：$(grep '^VIOLATION' "$OUTFILE" | head -3)" \
  || pass "B2 真引擎 verify 无 VIOLATION（编号/绑定/specPath 三条规则均不违规）"

# --- diff 级跨闸（真 git + 真闸门）--------------------------------------------
MINI="$SANDBOX/mini"
mkdir -p "$MINI/apps/e2e"
cp -r "$SANDBOX/tree/apps/e2e/defects" "$MINI/apps/e2e/defects"
cp -r "$SANDBOX/tree/apps/e2e/replay" "$MINI/apps/e2e/replay"
cp -r "$SANDBOX/tree/apps/e2e/tests" "$MINI/apps/e2e/tests"
git -C "$MINI" init -q
git -C "$MINI" config user.email "cross-gate@test"
git -C "$MINI" config user.name "cross-gate"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "base: pre-renumber tree"
BASE_SHA="$(git -C "$MINI" rev-parse HEAD)"

# HEAD = 重排后树（真引擎产物）
rm -rf "$MINI/apps/e2e/defects" "$MINI/apps/e2e/replay" "$MINI/apps/e2e/tests"
cp -r "$TREE/defects" "$MINI/apps/e2e/defects"
cp -r "$TREE/replay" "$MINI/apps/e2e/replay"
cp -r "$TREE/tests" "$MINI/apps/e2e/tests"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "renumber: real engine output"
git -C "$MINI" diff --name-status "$BASE_SHA" HEAD > "$ART/git-name-status.txt"

DIFF_RC=0
(
  set -Eeuo pipefail
  REPO_ROOT="$MINI"
  export REPO_ROOT
  source "$REPO_ROOT/devenv/lib/output.sh"
  source "$REPO_ROOT/devenv/lib/e2e-verify.sh"
  e2e_verify_diff_against "$BASE_SHA" || rc=$?
  printf '%s' "${rc:-0}" > "$SANDBOX/diff.rc"
) > "$SANDBOX/diff.out" 2> "$SANDBOX/diff.err"
DIFF_RC="$(cat "$SANDBOX/diff.rc" 2>/dev/null || echo 99)"
if [[ "$DIFF_RC" == 0 ]]; then
  pass "C1 diff 级闸：真引擎机械重排产物 → 绿（P3 修复生效；旧口径此处必红）"
else
  fail "C1" "rc=$DIFF_RC err=$(tail -4 "$SANDBOX/diff.err")"
fi
grep -q '^R' "$ART/git-name-status.txt" \
  && pass "C2 git 确认为改名路径（R* 分支被真实走到）" \
  || fail "C2" "name-status：$(cat "$ART/git-name-status.txt")"

# D 对照：改名但不同步改 id → 必须红
git -C "$MINI" checkout -q HEAD -- . || true
printf '{"schemaVersion":1,"id":"DEF-0003","status":"graduated"}\n' > "$MINI/apps/e2e/defects/DEF-0002.json"
git -C "$MINI" add -A
git -C "$MINI" commit -qm "tamper: rename without id rewrite"
DIFF2_RC=0
(
  set -Eeuo pipefail
  REPO_ROOT="$MINI"
  export REPO_ROOT
  source "$REPO_ROOT/devenv/lib/output.sh"
  source "$REPO_ROOT/devenv/lib/e2e-verify.sh"
  e2e_verify_diff_against "$BASE_SHA" || rc=$?
  printf '%s' "${rc:-0}" > "$SANDBOX/diff2.rc"
) > "$SANDBOX/diff2.out" 2> "$SANDBOX/diff2.err"
DIFF2_RC="$(cat "$SANDBOX/diff2.rc" 2>/dev/null || echo 99)"
if [[ "$DIFF2_RC" == 7 ]]; then
  pass "D1 对照：改名不同步改 id → diff 级闸红（7）"
else
  fail "D1" "rc=$DIFF2_RC（期望 7）err=$(tail -4 "$SANDBOX/diff2.err")"
fi

cp "$SANDBOX/renumber.ops" "$ART/renumber.ops" 2>/dev/null || true
cp "$SANDBOX/diff.err" "$ART/diff.err" 2>/dev/null || true
printf '\n=== 结果：%d PASS / %d FAIL ===\n' "$PASS_COUNT" "$FAILURES" | tee -a "$ART/results.txt"
[[ "$FAILURES" == 0 ]]
