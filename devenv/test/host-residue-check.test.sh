#!/usr/bin/env bash
# ============================================================================
# host-residue-check.sh 可重复回归（#77 PR #137 评审整改；隔离 HOME，零基础设施）
#
# 覆盖（每用例独立 mktemp HOME，互不影响）：
#   正向  clean → 0；macOS 默认路径（~/Library/Caches/pnpm）clean → 0
#   反例  workspace node_modules → 1；pnpm metadata（Linux 与 macOS 路径各一）→ 1；
#         npm cacache 单条 → 1；npx → 1；全局（HRC_GLOBAL_ROOTS 覆盖根）→ 1
#   评审发现回归
#     R2  workspace 子目录 000 不可读 → 2（不得 PASS）；pnpm cache 不可读 → 2；
#         npm cache 不可读 → 2；全局根不可读 → 2
#     R3  npm cacache 2000 条命中（SIGPIPE 假绿回归）→ 1
#     R4  scoped 边界：@types/node 命中 → 1；仅 @types/node-fetch → 0
#   兼容  静态门禁：检查器不得含 bash 4+ 专用构造（mapfile/declare -A 等，
#         macOS 宿主 bash 3.2 约定见 devenv/lib/ci.sh）
#
# 用法：bash devenv/test/host-residue-check.test.sh   （退出码 0=全过 1=有失败）
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECKER="$TEST_DIR/host-residue-check.sh"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

# run_checker <home> <workspace> [extra-env...] → 设置 RC 与 OUT
run_checker() {
  local home="$1" ws="$2"; shift 2
  local out rc=0
  out="$(env HOME="$home" HRC_GLOBAL_ROOTS="$home/global-roots" "$@" \
        bash "$CHECKER" --workspace "$ws" 2>&1)" || rc=$?
  RC=$rc
  OUT="$out"
}

expect_rc() {  # expect_rc <用例名> <期望 rc>
  if [[ "$RC" == "$2" ]]; then
    pass "$1"
  else
    fail "$1" "期望 rc=$2 实际 rc=${RC}；输出：$(printf '%s' "$OUT" | tail -3)"
  fi
}

new_home() {
  local h
  h="$(mktemp -d)"
  mkdir -p "$h/ws" "$h/global-roots"
  printf '%s' "$h"
}

CLEANUPS=()
cleanup_all() { local d; for d in ${CLEANUPS[@]+"${CLEANUPS[@]}"}; do chmod -R u+rwx "$d" 2>/dev/null; rm -rf "$d"; done; }
trap cleanup_all EXIT

plant_cacache() {  # plant_cacache <home> <key-url>
  local h="$1" url="$2"
  mkdir -p "$h/.npm/_cacache/index-v5/aa/bb"
  printf '{"key":"make-fetch-happen:request-cache:%s","integrity":"sha512-fake"}\n' "$url" \
    > "$h/.npm/_cacache/index-v5/aa/bb/entry$RANDOM"
}

# --- 正向：clean -------------------------------------------------------------
H="$(new_home)"; CLEANUPS+=("$H")
run_checker "$H" "$H/ws"
expect_rc "clean（空 HOME）→ 0" 0

H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/Library/Caches/pnpm/v12/metadata/https%3A+registry.npmjs.org"
run_checker "$H" "$H/ws"
expect_rc "clean（macOS 默认路径为空）→ 0" 0

# --- 反例：五区 --------------------------------------------------------------
H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/ws/node_modules/zod"
run_checker "$H" "$H/ws"
expect_rc "workspace node_modules → 1" 1

H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/.cache/pnpm/v12/metadata/https%3A+registry.npmjs.org"
echo '{}' > "$H/.cache/pnpm/v12/metadata/https%3A+registry.npmjs.org/zod.jsonl"
run_checker "$H" "$H/ws"
expect_rc "pnpm metadata（Linux 路径）→ 1" 1

H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/Library/Caches/pnpm/v12/metadata/https%3A+registry.npmjs.org"
echo '{}' > "$H/Library/Caches/pnpm/v12/metadata/https%3A+registry.npmjs.org/zod.jsonl"
run_checker "$H" "$H/ws"
expect_rc "pnpm metadata（macOS 路径）→ 1" 1

H="$(new_home)"; CLEANUPS+=("$H")
plant_cacache "$H" "https://registry.npmjs.org/zod"
run_checker "$H" "$H/ws"
expect_rc "npm cacache 单条 → 1" 1

H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/.npm/_npx/deadbeef/node_modules/prisma"
echo '{}' > "$H/.npm/_npx/deadbeef/node_modules/prisma/package.json"
run_checker "$H" "$H/ws"
expect_rc "npx 缓存 → 1" 1

H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/.npm/_npx/deadbeef/node_modules/@nestjs/core"
echo '{}' > "$H/.npm/_npx/deadbeef/node_modules/@nestjs/core/package.json"
run_checker "$H" "$H/ws"
expect_rc "npx 缓存（scoped）→ 1" 1

H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/global-roots/zod"
echo '{"name":"zod"}' > "$H/global-roots/zod/package.json"
run_checker "$H" "$H/ws"
expect_rc "全局 node_modules（覆盖根）→ 1" 1

# --- R2：不可读区域 fail-closed（exit 2，不得 PASS） ---------------------------
H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/ws/locked/node_modules/zod"
chmod 000 "$H/ws/locked"
run_checker "$H" "$H/ws"
expect_rc "R2 workspace 子目录不可读 → 2" 2
chmod 755 "$H/ws/locked"

H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/.cache/pnpm/v12/metadata/https%3A+registry.npmjs.org"
chmod 000 "$H/.cache/pnpm/v12/metadata"
run_checker "$H" "$H/ws"
expect_rc "R2 pnpm cache 不可读 → 2" 2
chmod 755 "$H/.cache/pnpm/v12/metadata"

H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/.npm/_cacache/index-v5"
chmod 000 "$H/.npm/_cacache/index-v5"
run_checker "$H" "$H/ws"
expect_rc "R2 npm cache 不可读 → 2" 2
chmod 755 "$H/.npm/_cacache/index-v5"

H="$(new_home)"; CLEANUPS+=("$H")
chmod 000 "$H/global-roots"
run_checker "$H" "$H/ws"
expect_rc "R2 全局根不可读 → 2" 2
chmod 755 "$H/global-roots"

# --- R2b：嵌套目录不可读（glob 静默跳过假绿回归；评审第二轮发现） ---------------
H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/.npm/_npx/deadbeef/node_modules/@types/node"
chmod 000 "$H/.npm/_npx/deadbeef/node_modules"
run_checker "$H" "$H/ws"
expect_rc "R2b npx node_modules 嵌套不可读 → 2" 2
chmod 755 "$H/.npm/_npx/deadbeef/node_modules"

H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/global-roots/@types/node"
chmod 000 "$H/global-roots/@types"
run_checker "$H" "$H/ws"
expect_rc "R2b 全局 @scope 嵌套不可读 → 2" 2
chmod 755 "$H/global-roots/@types"

# --- R3：大量命中不得因 SIGPIPE 假绿 ------------------------------------------
H="$(new_home)"; CLEANUPS+=("$H")
mkdir -p "$H/.npm/_cacache/index-v5"
i=0
while [[ $i -lt 2000 ]]; do
  d="$H/.npm/_cacache/index-v5/$(printf '%02x' $((i % 256)))"
  mkdir -p "$d"
  printf '{"key":"make-fetch-happen:request-cache:https://registry.npmjs.org/zod","integrity":"sha512-fake"}\n' \
    > "$d/entry$i"
  i=$((i + 1))
done
run_checker "$H" "$H/ws"
expect_rc "R3 npm cacache 2000 条命中 → 1（非 SIGPIPE 假绿）" 1

# --- R4：scoped 包名右边界 -----------------------------------------------------
H="$(new_home)"; CLEANUPS+=("$H")
plant_cacache "$H" "https://registry.npmjs.org/@types%2fnode"
run_checker "$H" "$H/ws"
expect_rc "R4 @types/node 命中 → 1" 1

H="$(new_home)"; CLEANUPS+=("$H")
plant_cacache "$H" "https://registry.npmjs.org/@types%2fnode-fetch"
run_checker "$H" "$H/ws"
expect_rc "R4 仅 @types/node-fetch（非 catalog）→ 0" 0

H="$(new_home)"; CLEANUPS+=("$H")
plant_cacache "$H" "https://registry.npmjs.org/zod-extras"
run_checker "$H" "$H/ws"
expect_rc "R4 仅 zod-extras（非 catalog）→ 0" 0

# --- 兼容：bash 3.2 静态门禁 ---------------------------------------------------
# 只扫非注释行（注释中说明「不用 mapfile」不算违规）
if grep -vE '^[[:space:]]*#' "$CHECKER" | grep -qE 'mapfile|declare -A|readarray|;;&|;&'; then
  fail "bash 3.2 兼容" "检查器含 bash 4+ 专用构造（mapfile/declare -A/readarray/;;&/;&）"
else
  pass "bash 3.2 兼容（无 bash 4+ 专用构造）"
fi

# --- 汇总 ----------------------------------------------------------------------
printf '%s\n' "---"
printf 'host-residue-check 回归：%d 通过 / %d 失败\n' "$PASS_COUNT" "$FAILURES"
[[ $FAILURES -eq 0 ]]
