#!/usr/bin/env bash
# ============================================================================
# e2e 确认令牌两段式毕业真跑演练（#111；opt-in 真引擎，非离线 mock）
#
# 接缝 = 命令面（devenv e2e graduate）。用**临时夹具缺陷**（DEF-0090，untracked，演练后
# 清理，不入库）实证：
#   1. 两段式：第一段产令牌不落账（记录保持 reported）；第二段 --confirm 落账（confirmation）。
#   2. 令牌失效：第一段后改一行源码 → 旧令牌 --confirm 被拒 exit 8 零落账。
#   3. 并发确认：两进程同时携同一令牌 --confirm → 恰好一个落账，另一个锁冲突/令牌失效。
#   4. 六元组采集：run 登记册 runtime/evidenceHash 扩展字段实查非空。
#
# 前置：devenv up（共享基础设施 db/redis/rustfs 运行）；执行器镜像由 graduate 自动构建。
# 用法：bash devenv/test/e2e-confirm-token-smoke.sh [证据目录]
#   证据默认 .artifacts/e2e-confirm-token-smoke/（gitignored）。原始捕获 .out/.err/.rc。
# 清理：trap 移除临时夹具（defects/replay/tests/repro 下 DEF-0090），不污染入库事实源。
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"
DEVENV="$REPO_ROOT/devenv/devenv"
EVID="${1:-$REPO_ROOT/.artifacts/e2e-confirm-token-smoke}"
mkdir -p "$EVID"
FIX="DEF-0090"
NUM="${FIX#DEF-}"
E2E="$REPO_ROOT/apps/e2e"

FAILURES=0
pass() { printf 'PASS: %s\n' "$1"; }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

cleanup() {
  rm -f "$E2E/defects/$FIX.json" "$E2E/replay/$FIX.mjs" "$E2E/tests/repro/def-$NUM.spec.ts"
  rm -rf "$E2E/tests/repro/_drafts/def-$NUM.draft.spec.ts"
}
trap cleanup EXIT

# 临时夹具：从 DEF-0001 形状派生（reported 机械记录，纯空白名反例可复现），改 id/标题/脚本位
jq --arg id "$FIX" --arg cmd "node apps/e2e/replay/$FIX.mjs" --arg rp "apps/e2e/replay/$FIX.mjs" \
  '.id=$id | .status="reported" | del(.graduation) | del(.fix) | del(.retirement)
   | .title="临时夹具：纯空白名被接受入库（#111 令牌演练，不入库）"
   | .reproducibility.replayCommand=$cmd | .reproducibility.replayPath=$rp' \
  "$E2E/defects/DEF-0001.json" > "$E2E/defects/$FIX.json"
sed "s/DEF-0001/$FIX/g" "$E2E/replay/DEF-0001.mjs" > "$E2E/replay/$FIX.mjs"

token_of() { tail -1 "$EVID/$1.out" | jq -r '.token // empty'; }

# --- 1) 第一段：产令牌不落账 ---------------------------------------------------
set +e
"$DEVENV" --json e2e graduate "$FIX" --run-id "tok111-s1" > "$EVID/stage1.out" 2> "$EVID/stage1.err"
printf '%s' "$?" > "$EVID/stage1.rc"
set -e
S1_RC="$(cat "$EVID/stage1.rc")"
TOKEN1="$(token_of stage1)"
if [[ "$S1_RC" == 0 ]] && [[ "$TOKEN1" == grd1.* ]] \
  && tail -1 "$EVID/stage1.out" | jq -e '.stage=="stage1" and .landed=="false"' >/dev/null 2>&1; then
  pass "第一段 exit 0 产令牌（grd1.）不落账（stage1/landed=false）"
else
  fail "第一段" "rc=$S1_RC token=$TOKEN1 err=$(tail -4 "$EVID/stage1.err")"
fi
[[ "$(jq -r '.status' "$E2E/defects/$FIX.json")" == "reported" ]] && [[ ! -f "$E2E/tests/repro/def-$NUM.spec.ts" ]] \
  && pass "第一段记录保持 reported、无用例落盘" || fail "第一段不落账" "记录/用例被误改"
# 六元组采集（登记册扩展字段实查）
REG="$REPO_ROOT/.devenv-state/e2e-runs/tok111-s1.json"
jq -e '(.runtime.appImageDigest|startswith("sha256:")) and (.runtime.executorImageDigest|startswith("sha256:")) and (.runtime.migrationChecksum|startswith("sha256:")) and (.runtime.sourceTreeHash|length==40) and (.runtime.migrations|length>=1) and (.evidenceHash|startswith("sha256:"))' "$REG" >/dev/null 2>&1 \
  && pass "六元组采集：登记册 runtime/evidenceHash 实查非空（容器 digest/迁移校验和/树哈希）" || fail "六元组" "扩展字段缺失：$(cat "$REG" 2>/dev/null)"
jq -e '.runtime.appImageDigest == .images.workspace' "$REG" >/dev/null 2>&1 \
  && pass "树哈希→digest 对应：运行容器实查 digest == workspace 绑定" || fail "绑定" "digest 不符"

# --- 2) 令牌失效：改一行源码 → 旧令牌 confirm 被拒 exit 8 零落账 ----------------
printf '// drill-invalidation-line（改一行源码）\n' >> "$E2E/replay/$FIX.mjs"
set +e
"$DEVENV" --json e2e graduate "$FIX" --confirm "$TOKEN1" > "$EVID/invalidate.out" 2> "$EVID/invalidate.err"
printf '%s' "$?" > "$EVID/invalidate.rc"
set -e
INV_RC="$(cat "$EVID/invalidate.rc")"
[[ "$INV_RC" == 8 ]] && tail -1 "$EVID/invalidate.out" | jq -e '.landed=="false" and (.reason|contains("sourceTreeHash"))' >/dev/null 2>&1 \
  && pass "令牌失效实证：改一行代码后旧令牌 confirm 被拒 exit 8（sourceTreeHash）零落账" || fail "令牌失效" "rc=$INV_RC out=$(tail -1 "$EVID/invalidate.out")"
[[ "$(jq -r '.status' "$E2E/defects/$FIX.json")" == "reported" ]] \
  && pass "令牌失效零落账（记录仍 reported）" || fail "失效落账" "误落账"
# 还原源码行（重建夹具脚本）
sed "s/DEF-0001/$FIX/g" "$E2E/replay/DEF-0001.mjs" > "$E2E/replay/$FIX.mjs"

# --- 3) 并发确认：两进程同令牌 → 恰好一个落账 ----------------------------------
set +e
"$DEVENV" --json e2e graduate "$FIX" --run-id "tok111-s2" > "$EVID/stage2-pre.out" 2> "$EVID/stage2-pre.err"
printf '%s' "$?" > "$EVID/stage2-pre.rc"
set -e
TOKEN2="$(token_of stage2-pre)"
( set +e; "$DEVENV" --json e2e graduate "$FIX" --confirm "$TOKEN2" > "$EVID/conc-a.out" 2> "$EVID/conc-a.err"; printf '%s' "$?" > "$EVID/conc-a.rc" ) &
( set +e; "$DEVENV" --json e2e graduate "$FIX" --confirm "$TOKEN2" > "$EVID/conc-b.out" 2> "$EVID/conc-b.err"; printf '%s' "$?" > "$EVID/conc-b.rc" ) &
wait
CA="$(cat "$EVID/conc-a.rc")"; CB="$(cat "$EVID/conc-b.rc")"
if { [[ "$CA" == 0 ]] && [[ "$CB" != 0 ]]; } || { [[ "$CB" == 0 ]] && [[ "$CA" != 0 ]]; }; then
  pass "并发确认实证：两进程同令牌 → 恰好一个 exit 0（另一 rc=$CA/$CB 锁冲突或令牌失效）"
else
  fail "并发确认" "rc=$CA/${CB}（期望恰好一个 0）"
fi
[[ "$(jq -r '.status' "$E2E/defects/$FIX.json")" == "graduated" ]] \
  && jq -e '.graduation.confirmation.token.verifyRunId=="tok111-s2"' "$E2E/defects/$FIX.json" >/dev/null 2>&1 \
  && pass "并发恰好一个落账（graduated + confirmation 六元组 verifyRunId 一致）" || fail "并发落账" "落账数/确认记录不符"

echo "------------------------------------------------------------"
echo "确认令牌真跑演练完成：证据 ${EVID}（失败 ${FAILURES}）"
[[ "$FAILURES" == 0 ]]