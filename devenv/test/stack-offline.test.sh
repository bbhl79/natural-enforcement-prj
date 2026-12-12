#!/usr/bin/env bash
# ============================================================================
# 命令面离线测试：引擎端点解析 / 矩阵校验 / mkdir 锁 / 输出协议
# （不访问真实引擎——docker 全部 mock；Spec-工程基座「支持环境」节与 §4 的可测部分）
#
# 覆盖：
#   1. DEVENV_DOCKER_HOST 显式覆盖优先并报告覆盖关系（覆盖与默认不同不报错）
#   2. DOCKER_HOST 环境变量次之；平台默认发现兜底
#   3. 选定端点连接失败即报错（exit 3），绝不偷换下一个候选
#   4. 矩阵校验：podman 开发机通过；moby 非 CI 拒绝；moby + CI 通过；未识别拒绝
#   5. doctor --json 输出为可解析 JSON，含引擎身份/版本/架构/端点
#   6. mkdir 原子锁：互斥（exit 6）、失效锁（持有者已死）可清理取得、
#      慢构建存活时锁不被误清
#   7. 输出协议：进度走 stderr，stdout 只放 JSON；未知子命令 exit 2
#   8. DEVENV_DB_IMAGE 覆盖生效并报告来源；非法格式 exit 2
#   9. 共享栈使用租约（#61）：多个读者并行、与排他锁双向互斥、失效租约清理
#      （写者与读者两条路径）、空 owner 宽限、kill 持有者与存活持有者两个故障反例
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

# ---------------------------------------------------------------------------
# 沙箱与 mock docker
# ---------------------------------------------------------------------------
setup() {
  SANDBOX=$(mktemp -d /tmp/devenv-stack-offline.XXXXXX)
  OUT="$SANDBOX/out"
  mkdir -p "$SANDBOX/stubbin" "$OUT"
  cp -r "$REPO_ROOT/devenv" "$SANDBOX/devenv"

  # 供应链静态门禁输入（#63）：doctor 与 build 预检从仓库根读取 catalog /
  # allowBuilds / lockfile 一致性。沙箱只镜像 devenv/，必须同时镜像这些权威
  # 输入，否则门禁会以「缺 pnpm-workspace.yaml」失败，掩盖引擎用例本身。
  cp "$REPO_ROOT/pnpm-workspace.yaml" "$REPO_ROOT/pnpm-lock.yaml" \
     "$REPO_ROOT/package.json" "$SANDBOX/"
  # 逐个镜像仓库里全部 workspace 的 package.json（含 lockfile 未列为 importer 的
# packages/tsconfig）：漏掉后加的 workspace 会让供应链门禁以「锁文件出现
# manifest 未声明的直接依赖」失败，把本文件用例全部染红（实测假失败）。
local _imp _rel
for _imp in "$REPO_ROOT"/apps/* "$REPO_ROOT"/packages/*; do
  [[ -f "$_imp/package.json" ]] || continue
  _rel="${_imp#"$REPO_ROOT"/}"
  mkdir -p "$SANDBOX/$_rel"
  cp "$_imp/package.json" "$SANDBOX/$_rel/package.json"
done

  # mock docker：version 输出可配置 JSON；compose version 正常；ps 空；image inspect 未构建。
  # MOCK_DOCKER_GHOST_ID：造一条「运行时记录已丢失」的容器——列举容器时报
  # container not known，摘掉（rm -f）之后列举恢复正常；MOCK_DOCKER_GHOST_STUBBORN=1
  # 让摘除无效（引擎仍报同样错误），用来验修复不会绕圈。
  cat > "$SANDBOX/stubbin/docker" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  version)
    [[ "${MOCK_DOCKER_DOWN:-}" == "1" ]] && exit 1
    cat "${MOCK_DOCKER_VERSION_JSON:?}"
    ;;
  compose)
    [[ "${2:-}" == "version" ]] && { echo "2.40.3"; exit 0; }
    exit 0 ;;
  ps)
    if [[ -n "${MOCK_DOCKER_GHOST_ID:-}" && ! -f "${MOCK_DOCKER_GHOST_REMOVED_FILE:-/nonexistent}" ]]; then
      echo "Error response from daemon: getting container from store \"${MOCK_DOCKER_GHOST_ID}\": container not known" >&2
      exit 1
    fi
    exit 0 ;;
  rm)
    if [[ "${2:-}" == "-f" && "${3:-}" == "${MOCK_DOCKER_GHOST_ID:-}" && "${MOCK_DOCKER_GHOST_STUBBORN:-}" != "1" ]]; then
      : > "${MOCK_DOCKER_GHOST_REMOVED_FILE:?}"
    fi
    exit 0 ;;
  image)  exit 1 ;;  # 未构建
  info)   exit 0 ;;
  *)      exit 0 ;;
esac
EOF
  chmod +x "$SANDBOX/stubbin/docker"

  cat > "$SANDBOX/version-podman.json" <<'EOF'
{"Client":{"Version":"29.1.3"},"Server":{"Version":"6.1.4","Os":"linux","Arch":"amd64","Components":[{"Name":"Podman Engine","Version":"6.1.4"}]}}
EOF
  cat > "$SANDBOX/version-moby.json" <<'EOF'
{"Client":{"Version":"29.1.3"},"Server":{"Version":"28.0.4","Os":"linux","Arch":"amd64","Components":[{"Name":"Engine","Version":"28.0.4"}]}}
EOF
  cat > "$SANDBOX/version-unknown.json" <<'EOF'
{"Client":{},"Server":{"Version":"1.0","Os":"linux","Arch":"amd64","Components":[{"Name":"WeirdEngine"}]}}
EOF

  export PATH="$SANDBOX/stubbin:$PATH"
  DEVENV="$SANDBOX/devenv/devenv"

  # 离线用例自带全部输入：清除调用者继承的文档化环境。macOS 前置要求导出
  # DEVENV_DOCKER_HOST（COMMANDS.md），届时 T2「无覆盖时 DOCKER_HOST 生效」
  # 会误判来源；CI 托管上下文还会导出 GITHUB_ACTIONS，改变矩阵用例（T4）。
  # 各用例在命令前按需显式注入（见各 T 用例的 `env ...`）。
  unset DEVENV_DOCKER_HOST DOCKER_HOST DEVENV_DB_IMAGE GITHUB_ACTIONS
}

run() { # run <name> <cmd...>；记录 RC 与输出
  local name="$1"; shift
  set +e
  "$@" > "$OUT/$name.out" 2> "$OUT/$name.err"
  RC=$?
  set -e
}

expect_rc() { [[ "$RC" == "$2" ]] && pass "$1" || fail "$1" "期望退出码 $2，实际 ${RC}（stderr: $(tail -1 "$OUT/$3.err" 2>/dev/null)）"; }

setup
trap 'rm -rf "$SANDBOX"' EXIT
echo "沙箱：$SANDBOX"

# ---------------------------------------------------------------------------
# 引擎端点解析（经真实入口 devenv doctor）
# ---------------------------------------------------------------------------

# T1 DEVENV_DOCKER_HOST 显式覆盖优先于 DOCKER_HOST，并报告覆盖关系
export MOCK_DOCKER_VERSION_JSON="$SANDBOX/version-podman.json"
run t1 env DEVENV_DOCKER_HOST="unix:///override.sock" DOCKER_HOST="unix:///env.sock" "$DEVENV" doctor
expect_rc "T1 覆盖后端点可用 doctor 通过" 0 t1
grep -q 'DEVENV_DOCKER_HOST（显式覆盖）' "$OUT/t1.err" \
  && pass "T1 报告覆盖关系" || fail "T1" "未报告覆盖来源（stderr: $(cat "$OUT/t1.err")）"
grep -q 'unix:///override.sock' "$OUT/t1.err" \
  && pass "T1 使用覆盖端点" || fail "T1" "未使用覆盖端点"

# T2 无覆盖时 DOCKER_HOST 环境变量生效
run t2 env DOCKER_HOST="unix:///env.sock" "$DEVENV" doctor
expect_rc "T2 DOCKER_HOST 生效 doctor 通过" 0 t2
grep -q 'DOCKER_HOST 环境变量' "$OUT/t2.err" \
  && pass "T2 报告环境变量来源" || fail "T2" "未报告 DOCKER_HOST 来源"

# T3 选定端点连接失败即报错，绝不偷换下一个候选：
#     覆盖端点已死 + DOCKER_HOST 指向"可用"端点 → 仍失败（不回落）
run t3 env DEVENV_DOCKER_HOST="unix:///dead.sock" DOCKER_HOST="unix:///env.sock" MOCK_DOCKER_DOWN=1 "$DEVENV" doctor
expect_rc "T3 端点连接失败 exit 3" 3 t3
grep -q 'unix:///dead.sock' "$OUT/t3.err" \
  && pass "T3 报告失败端点" || fail "T3" "未报告失败端点"
grep -q 'env.sock' "$OUT/t3.err" \
  && fail "T3 偷换候选" "错误文本出现回落端点" || pass "T3 未偷换下一个候选"

# T4 矩阵：moby + 非 CI → exit 3
run t4 env DOCKER_HOST="unix:///env.sock" MOCK_DOCKER_VERSION_JSON="$SANDBOX/version-moby.json" "$DEVENV" doctor
expect_rc "T4 moby 非 CI 拒绝 exit 3" 3 t4
grep -q '不在支持矩阵' "$OUT/t4.err" \
  && pass "T4 报告矩阵拒绝" || fail "T4" "未报告矩阵拒绝"

# T5 矩阵：moby + CI（GITHUB_ACTIONS=true）→ 通过
run t5 env DOCKER_HOST="unix:///env.sock" MOCK_DOCKER_VERSION_JSON="$SANDBOX/version-moby.json" GITHUB_ACTIONS=true "$DEVENV" doctor
expect_rc "T5 moby + CI 通过" 0 t5

# T6 矩阵：未识别引擎 → exit 3
run t6 env DOCKER_HOST="unix:///env.sock" MOCK_DOCKER_VERSION_JSON="$SANDBOX/version-unknown.json" "$DEVENV" doctor
expect_rc "T6 未识别引擎 exit 3" 3 t6

# T7 podman 开发机：doctor --json 输出可解析 JSON，含引擎身份/版本/架构/端点
run t7 env DOCKER_HOST="unix:///env.sock" "$DEVENV" --json doctor
expect_rc "T7 podman doctor --json 通过" 0 t7
if jq -e '.command == "doctor" and .exitCode == 0
          and ([.checks[] | select(.check == "engine-endpoint" and .result == "ok")] | length) == 1' \
     "$OUT/t7.out" >/dev/null 2>&1; then
  pass "T7 JSON 可解析且引擎检查 ok"
else
  fail "T7" "JSON 结构不符：$(cat "$OUT/t7.out")"
fi
grep -q '"event":"engine"' "$OUT/t7.out" \
  && pass "T7 JSONL 含 engine 事件（身份/版本/架构/端点）" || fail "T7" "缺 engine 事件"

# T8 输出协议：--json 时 stdout 无 [devenv] 进度行（进度全走 stderr）
if grep -q '^\[devenv\]' "$OUT/t7.out"; then
  fail "T8 进度混入结果流" "stdout 出现 [devenv] 行"
else
  pass "T8 进度不混入结果流"
fi
grep -q '^\[devenv\]' "$OUT/t7.err" \
  && pass "T8 进度走 stderr" || fail "T8" "stderr 无进度行"

# T9 未知子命令 → exit 2
run t9 "$DEVENV" frobnicate
expect_rc "T9 未知子命令 exit 2" 2 t9

# T10 images.lock 缺失 → doctor exit 3（fail-closed）
mv "$SANDBOX/devenv/images.lock" "$SANDBOX/images.lock.bak"
run t10 env DOCKER_HOST="unix:///env.sock" "$DEVENV" doctor
expect_rc "T10 锁文件缺失 exit 3" 3 t10
mv "$SANDBOX/images.lock.bak" "$SANDBOX/devenv/images.lock"

# T11 DEVENV_DB_IMAGE 覆盖生效并报告来源（可配置输入，不写死单一平台路线）
FAKE_DIGEST="5fa6f8e228a7$(printf '0%.0s' {1..52})"  # 64 hex
run t11 env DOCKER_HOST="unix:///env.sock" DEVENV_DB_IMAGE="kartoza/postgis:18.6-3.6.4@sha256:$FAKE_DIGEST" "$DEVENV" doctor
expect_rc "T11 DB 镜像覆盖 doctor 通过" 0 t11
grep -q 'DEVENV_DB_IMAGE（显式覆盖' "$OUT/t11.err" \
  && pass "T11 报告 DB 镜像覆盖来源" || fail "T11" "未报告覆盖来源（stderr: $(cat "$OUT/t11.err")）"

# T12 DEVENV_DB_IMAGE 非法格式 → exit 2（用法错误；经 images 命令硬失败路径——
#     doctor 会把同类错误软化为体检 fail/exit 3，硬路径由 images/prefetch 等命令承担）
run t12 env DOCKER_HOST="unix:///env.sock" DEVENV_DB_IMAGE="no-tag-here" "$DEVENV" images
expect_rc "T12 DB 镜像覆盖格式非法 exit 2" 2 t12

# ---------------------------------------------------------------------------
# mkdir 原子锁（直接 source 库做单元级验证）
# ---------------------------------------------------------------------------
export DEVENV_LOCK_ROOT="$SANDBOX/locks"  # 必须先于 source（LOCK_ROOT 在 source 时定型）
export DEVENV_REGISTRY_ROOT="$SANDBOX/registry"  # #75：离线测试不污染真实 worktree 登记册
# shellcheck source=../lib/output.sh
source "$REPO_ROOT/devenv/lib/output.sh"
# shellcheck source=../lib/lock.sh
source "$REPO_ROOT/devenv/lib/lock.sh"
# shellcheck source=../lib/engine.sh
source "$REPO_ROOT/devenv/lib/engine.sh"
# shellcheck source=../lib/stack.sh
source "$REPO_ROOT/devenv/lib/stack.sh"

# T13 互斥：持锁期间第二个取得超时 → exit 6；持锁方退出（trap）后锁释放
(
  trap lock_release_all EXIT  # 与 dispatcher 同款 EXIT 释放
  lock_acquire demo 5
  set +e
  ( lock_acquire demo 2 ) 2>/dev/null
  rc=$?
  set -e
  [[ "$rc" == 6 ]] || { echo "内层 rc=$rc"; exit 1; }
) && pass "T13 持锁期间第二个取得 exit 6" || fail "T13" "互斥语义不符"
[[ -d "$SANDBOX/locks/demo.lock" ]] && fail "T13 锁未释放" "子shell 退出后锁目录残留" || pass "T13 退出后锁释放"

# T14 失效锁：持有者已死 → 清理后可取得
mkdir -p "$SANDBOX/locks/stale.lock"
echo "99999999 $(date +%s)" > "$SANDBOX/locks/stale.lock/owner"  # 不存在的 pid
(
  lock_acquire stale 5
) && pass "T14 失效锁清理后可取得" || fail "T14" "失效锁未取得"

# T15 慢构建存活：锁不被误清（持有进程活着，第二个取得超时 exit 6）
sleep 30 &
SLEEP_PID=$!
mkdir -p "$SANDBOX/locks/live.lock"
echo "$SLEEP_PID $(date +%s)" > "$SANDBOX/locks/live.lock/owner"
set +e
( lock_acquire live 2 ) 2>/dev/null
rc=$?
set -e
kill "$SLEEP_PID" 2>/dev/null; wait "$SLEEP_PID" 2>/dev/null || true
[[ "$rc" == 6 ]] && pass "T15 存活持有者锁不被误清（exit 6）" || fail "T15" "rc=${rc}（期望 6）"
[[ -d "$SANDBOX/locks/live.lock" ]] && pass "T15 锁目录仍在（未误清）" || fail "T15" "锁目录被误清"
rm -rf "$SANDBOX/locks/live.lock"

# ---------------------------------------------------------------------------
# 共享栈使用租约（#61）：读者共享、与排他锁互斥、失效判定与故障演练
# ---------------------------------------------------------------------------

# T16 同一资源可同时持有多个共享租约（多个隔离测试可并行）
(
  trap 'lease_release_all; lock_release_all' EXIT
  lease_acquire shared 5
  # 第二个独立进程（后台子 shell）同时持租约；HELD_LEASES 不继承父进程的槽
  (
    HELD_LEASES=()
    lease_acquire shared 5
    : > "$SANDBOX/t16-ready"
    sleep 30
  ) &
  T16_HOLDER=$!
  for _ in 1 2 3 4 5; do [[ -f "$SANDBOX/t16-ready" ]] && break; sleep 1; done
  n="$(find "$DEVENV_LOCK_ROOT/shared.lease" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')"
  if [[ "$n" != 2 ]]; then
    echo "租约槽数=$n"
    kill -9 "$T16_HOLDER" 2>/dev/null || true
    wait "$T16_HOLDER" 2>/dev/null || true
    exit 1
  fi
  kill -9 "$T16_HOLDER" 2>/dev/null || true
  wait "$T16_HOLDER" 2>/dev/null || true
  # 子进程被 kill 的遗留槽由后续取得路径清理（T20 覆盖）；此处手工清掉以验证父槽释放
  find "$DEVENV_LOCK_ROOT/shared.lease" -mindepth 1 -maxdepth 1 -type d -exec rm -rf {} + 2>/dev/null || true
) && pass "T16 共享租约可并行持有（2 持有者）" || fail "T16" "共享语义不符"
[[ -z "$(find "$DEVENV_LOCK_ROOT/shared.lease" -mindepth 1 -maxdepth 1 -type d 2>/dev/null)" ]] \
  && pass "T16 租约退出后槽位清理" || fail "T16" "租约槽残留"

# T17 活跃租约阻塞排他锁（down/restart/migrate 类）→ exit 6；租约释放后可取得
(
  trap 'lease_release_all' EXIT
  lease_acquire lease-writer 5
  set +e
  ( lock_acquire lease-writer 2 ) 2>/dev/null
  rc=$?
  set -e
  [[ "$rc" == 6 ]] || { echo "排他锁 rc=$rc"; exit 1; }
) && pass "T17 活跃租约阻塞排他锁（exit 6）" || fail "T17" "租约未阻塞排他锁"
( trap 'lock_release_all' EXIT; lock_acquire lease-writer 5 ) \
  && pass "T17 租约释放后排他锁可取得" || fail "T17" "租约释放后仍阻塞"

# T18 排他锁阻塞共享租约（读者等待）→ exit 6；排他锁释放后可取得
(
  trap 'lock_release_all' EXIT
  lock_acquire writer-lease 5
  set +e
  ( lease_acquire writer-lease 2 ) 2>/dev/null
  rc=$?
  set -e
  [[ "$rc" == 6 ]] || { echo "租约 rc=$rc"; exit 1; }
) && pass "T18 排他锁阻塞共享租约（exit 6）" || fail "T18" "排他锁未阻塞租约"
( trap 'lease_release_all' EXIT; lease_acquire writer-lease 5 ) \
  && pass "T18 排他锁释放后租约可取得" || fail "T18" "排他锁释放后仍阻塞"

# T19 失效租约（持有者已死）→ 清理后可取得排他锁
mkdir -p "$DEVENV_LOCK_ROOT/stale-lease.lease/99999999.0"
echo "99999999 $(date +%s)" > "$DEVENV_LOCK_ROOT/stale-lease.lease/99999999.0/owner"
( trap 'lock_release_all' EXIT; lock_acquire stale-lease 5 ) \
  && pass "T19 失效租约清理后可取得排他锁" || fail "T19" "失效租约未清理"
[[ ! -d "$DEVENV_LOCK_ROOT/stale-lease.lease/99999999.0" ]] \
  && pass "T19 失效租约槽被清理" || fail "T19" "失效租约槽残留"

# T20 存活租约不被误清（排他锁 exit 6）→ kill 持有者后恢复（故障反例）
sleep 30 &
LEASE_HOLDER=$!
mkdir -p "$DEVENV_LOCK_ROOT/live-lease.lease/$LEASE_HOLDER.0"
echo "$LEASE_HOLDER $(date +%s)" > "$DEVENV_LOCK_ROOT/live-lease.lease/$LEASE_HOLDER.0/owner"
set +e
( lock_acquire live-lease 2 ) 2>/dev/null
rc=$?
set -e
[[ "$rc" == 6 ]] && pass "T20 存活租约不被误清（排他锁 exit 6）" || fail "T20" "rc=${rc}（期望 6）"
[[ -d "$DEVENV_LOCK_ROOT/live-lease.lease/$LEASE_HOLDER.0" ]] \
  && pass "T20 存活租约槽仍在" || fail "T20" "租约槽被误清"
kill -9 "$LEASE_HOLDER" 2>/dev/null; wait "$LEASE_HOLDER" 2>/dev/null || true
( trap 'lock_release_all' EXIT; lock_acquire live-lease 3 ) \
  && pass "T20 kill 租约持有者后失效租约被清理、排他锁可取得" \
  || fail "T20" "kill 后未恢复"

# T21 kill 持锁进程后恢复（确定性故障演练：失效锁被识别清理）
sleep 30 &
LOCK_HOLDER=$!
mkdir -p "$DEVENV_LOCK_ROOT/killed.lock"
echo "$LOCK_HOLDER $(date +%s)" > "$DEVENV_LOCK_ROOT/killed.lock/owner"
set +e
( lock_acquire killed 2 ) 2>/dev/null
rc=$?
set -e
[[ "$rc" == 6 ]] && pass "T21 kill 前排他锁互斥（exit 6）" || fail "T21" "rc=${rc}（期望 6）"
kill -9 "$LOCK_HOLDER" 2>/dev/null; wait "$LOCK_HOLDER" 2>/dev/null || true
( trap 'lock_release_all' EXIT; lock_acquire killed 3 ) \
  && pass "T21 kill 持锁进程后失效锁被清理、后续可取得" \
  || fail "T21" "kill 后未恢复"

# T22 读者登记时清理失效租约槽（#61 评审修复：不只写者路径清理）
mkdir -p "$DEVENV_LOCK_ROOT/reader-clean.lease/99999999.0"
echo "99999999 $(date +%s)" > "$DEVENV_LOCK_ROOT/reader-clean.lease/99999999.0/owner"
( trap 'lease_release_all; lock_release_all' EXIT; lease_acquire reader-clean 5 ) \
  && pass "T22 读者登记时清理失效租约槽并可取得" || fail "T22" "读者路径未清理失效槽"
[[ ! -d "$DEVENV_LOCK_ROOT/reader-clean.lease/99999999.0" ]] \
  && pass "T22 失效租约槽被读者路径清理" || fail "T22" "失效槽残留"

# T23 owner 空文件给宽限，不立即误删；活 pid 出现后仍等待 → exit 6
mkdir -p "$DEVENV_LOCK_ROOT/empty.lock"
: > "$DEVENV_LOCK_ROOT/empty.lock/owner"
(
  sleep 0.3
  printf '%s %s\n' "$$" "$(date +%s)" > "$DEVENV_LOCK_ROOT/empty.lock/owner"
) &
EMPTY_WRITER=$!
set +e
( lock_acquire empty 1 ) 2>/dev/null
rc=$?
set -e
wait "$EMPTY_WRITER" 2>/dev/null || true
[[ "$rc" == 6 ]] && pass "T23 空 owner 宽限后识别活锁（exit 6）" \
  || fail "T23" "rc=${rc}（期望 6；空 owner 被误判失效）"
[[ -d "$DEVENV_LOCK_ROOT/empty.lock" ]] && pass "T23 活锁未被误删" || fail "T23" "活锁目录被误删"
rm -rf "$DEVENV_LOCK_ROOT/empty.lock"

# ---------------------------------------------------------------------------
# 引擎端点等价别名去重（#89）
# ---------------------------------------------------------------------------
# 造真实 unix socket 文件（bind 后关闭，文件仍以 socket 类型保留）：生产路径的
# [[ -S ]] 过滤必须被真实覆盖，不能只用普通文件。测试夹具优先 perl（macOS 自带、
# 避免触发 python3 CLT 提示），退回 python3。
make_unix_socket() { # <path>
  if command -v perl >/dev/null 2>&1; then
    perl -MIO::Socket::UNIX -e 'IO::Socket::UNIX->new(Local => $ARGV[0]) or exit 1' "$1"
  elif command -v python3 >/dev/null 2>&1; then
    python3 - "$1" <<'PY'
import socket, sys
sock = socket.socket(socket.AF_UNIX)
try:
    sock.bind(sys.argv[1])
finally:
    sock.close()
PY
  else
    return 1
  fi
}

# 用给定候选覆盖平台列表后跑 engine_resolve，输出 ok/failed。候选仍经过生产
# 管线 engine_existing_candidates（[[ -S ]] 过滤 + 等价别名去重）。
engine_resolve_with_candidates() { # <candidate path>...
  local -a cands=("$@")
  (
    HOME="$SANDBOX/home"; mkdir -p "$HOME"; export HOME
    unset DEVENV_DOCKER_HOST DOCKER_HOST
    engine_default_candidates() {
      local c
      for c in "${cands[@]}"; do printf 'unix://%s\n' "$c"; done | engine_existing_candidates
    }
    if engine_resolve; then
      printf 'ok\n%s\n' "$DOCKER_HOST"
    else
      printf 'failed\n%s\n' "$ENGINE_ERROR"
    fi
  )
}

# 同上，但走引擎初始化硬失败路径（engine_init 在 resolve 失败时 die 3）。
engine_init_with_candidates() { # <candidate path>...
  local -a cands=("$@")
  (
    HOME="$SANDBOX/home"; mkdir -p "$HOME"; export HOME
    unset DEVENV_DOCKER_HOST DOCKER_HOST
    engine_default_candidates() {
      local c
      for c in "${cands[@]}"; do printf 'unix://%s\n' "$c"; done | engine_existing_candidates
    }
    engine_init
  )
}

mkdir -p "$SANDBOX/endpoints"
HAVE_SOCKETS=1
make_unix_socket "$SANDBOX/endpoints/target.sock" && make_unix_socket "$SANDBOX/endpoints/other.sock" \
  || HAVE_SOCKETS=0
(( HAVE_SOCKETS )) && pass "T24 fixture：创建真实 unix socket 成功" \
  || fail "T24 fixture" "无法创建 unix socket 夹具（需要 perl 或 python3）"

if (( HAVE_SOCKETS )); then
  ln -s "$SANDBOX/endpoints/target.sock" "$SANDBOX/endpoints/a.sock"
  ln -s "$SANDBOX/endpoints/target.sock" "$SANDBOX/endpoints/b.sock"
  ln -s "$SANDBOX/endpoints/other.sock" "$SANDBOX/endpoints/c.sock"

  # T24 两个符号链接指向同一 socket → 规范化后折叠为单一候选
  out24="$(printf 'unix://%s\nunix://%s\n' \
    "$SANDBOX/endpoints/a.sock" "$SANDBOX/endpoints/b.sock" \
    | engine_existing_candidates 2>/dev/null || true)"
  if [[ "$out24" == "unix://$SANDBOX/endpoints/a.sock" ]]; then
    pass "T24 等价 socket 别名折叠为单一候选（保留首个表示）"
  else
    fail "T24" "期望仅保留首个候选，实际：$out24"
  fi

  # T25 指向不同 socket 的候选不去重（歧义仍保留给 engine_resolve 判定）
  out25="$(printf 'unix://%s\nunix://%s\n' \
    "$SANDBOX/endpoints/a.sock" "$SANDBOX/endpoints/c.sock" \
    | engine_existing_candidates 2>/dev/null || true)"
  if [[ "$(printf '%s\n' "$out25" | wc -l | tr -d ' ')" == "2" ]]; then
    pass "T25 不同 socket 的候选全部保留（不误折叠）"
  else
    fail "T25" "期望 2 个候选，实际：$out25"
  fi

  # T26 非 socket 路径被过滤，只保留真实存在的 socket
  : > "$SANDBOX/endpoints/not-a-socket"
  out26="$(printf 'unix://%s\nunix://%s\n' \
    "$SANDBOX/endpoints/a.sock" "$SANDBOX/endpoints/not-a-socket" \
    | engine_existing_candidates 2>/dev/null || true)"
  if [[ "$out26" == "unix://$SANDBOX/endpoints/a.sock" ]]; then
    pass "T26 非 socket 候选被过滤"
  else
    fail "T26" "期望仅保留 socket 候选，实际：$out26"
  fi

  # T27 不同 socket 的默认发现仍按「歧义即失败」处理（engine_resolve 返回非零并列候选）
  out27="$(engine_resolve_with_candidates \
    "$SANDBOX/endpoints/a.sock" "$SANDBOX/endpoints/c.sock")"
  if [[ "$out27" == failed* && "$out27" == *a.sock* && "$out27" == *c.sock* ]]; then
    pass "T27 不同 socket 仍判歧义并并列候选"
  else
    fail "T27" "期望失败且并列两候选，实际：$out27"
  fi

  # T28 两个别名经真实过滤+去重管线后仅剩单候选，默认发现成功并导出 DOCKER_HOST
  out28="$(engine_resolve_with_candidates \
    "$SANDBOX/endpoints/a.sock" "$SANDBOX/endpoints/b.sock")"
  if [[ "$out28" == ok* && "$out28" == *"a.sock"* ]]; then
    pass "T28 别名经真实管线去重后单候选可解析并导出 DOCKER_HOST"
  else
    fail "T28" "期望解析成功，实际：$out28"
  fi

  # T29 不同 socket 经引擎初始化硬失败路径 → exit 3 且错误并列候选
  set +e
  engine_init_with_candidates "$SANDBOX/endpoints/a.sock" "$SANDBOX/endpoints/c.sock" \
    > /dev/null 2> "$OUT/t29.err"
  rc29=$?
  set -e
  if [[ "$rc29" == "3" ]] && grep -q 'a.sock' "$OUT/t29.err" && grep -q 'c.sock' "$OUT/t29.err"; then
    pass "T29 不同 socket 经 engine_init exit 3 并并列候选"
  else
    fail "T29" "期望 exit 3 且并列两候选，实际 rc=${rc29}：$(cat "$OUT/t29.err")"
  fi
fi

# ---------------------------------------------------------------------------
# 悬空容器记录：compose 列举项目容器失败时先摘掉那条记录，栈才拆得掉
# ---------------------------------------------------------------------------
# 造一条「运行时记录已丢失」的容器：列举容器报 container not known（整条列举失败，
# compose 因此拆不掉这个项目的栈，reclaim-images 的容器引用扫描也 fail closed）。
# 修复后 down 会先摘掉这条记录再拆。
export MOCK_DOCKER_GHOST_ID="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
export MOCK_DOCKER_GHOST_REMOVED_FILE="$SANDBOX/ghost-removed"

# T30 摘掉悬空容器记录后，列举恢复（0）
rm -f "$MOCK_DOCKER_GHOST_REMOVED_FILE"
set +e
stack_dangling_repair "proj-dangling" > "$OUT/t30.out" 2> "$OUT/t30.err"
rc30=$?
set -e
[[ "$rc30" == "0" ]] && pass "T30 摘掉悬空容器记录后列举恢复" \
  || fail "T30" "期望 rc=0，实际 rc=${rc30}（stderr: $(cat "$OUT/t30.err")）"
[[ -f "$MOCK_DOCKER_GHOST_REMOVED_FILE" ]] && pass "T30 悬空容器记录被摘掉" \
  || fail "T30" "悬空容器记录没有被摘掉"
grep -q '悬空容器记录' "$OUT/t30.err" \
  && pass "T30 报告了悬空容器" || fail "T30" "没有报告悬空容器（stderr: $(cat "$OUT/t30.err")）"

# T31 摘不掉时不得绕圈：同一 ID 再报即放弃（rc=1），不无限重试
export MOCK_DOCKER_GHOST_STUBBORN=1
rm -f "$MOCK_DOCKER_GHOST_REMOVED_FILE"
set +e
stack_dangling_repair "proj-dangling" > "$OUT/t31.out" 2> "$OUT/t31.err"
rc31=$?
set -e
unset MOCK_DOCKER_GHOST_STUBBORN
[[ "$rc31" == "1" ]] && pass "T31 摘不掉时放弃并报出来" \
  || fail "T31" "期望 rc=1，实际 rc=${rc31}（stderr: $(cat "$OUT/t31.err")）"
grep -q '摘不掉' "$OUT/t31.err" \
  && pass "T31 摘不掉时报了出来" || fail "T31" "没有报出摘不掉（stderr: $(cat "$OUT/t31.err")）"

# ---------------------------------------------------------------------------
echo "------------------------------------------------------------"
echo "命令面离线测试完成：$PASS_COUNT 通过，$FAILURES 失败"
[[ "$FAILURES" == 0 ]]
