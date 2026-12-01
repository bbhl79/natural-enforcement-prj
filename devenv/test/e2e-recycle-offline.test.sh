#!/usr/bin/env bash
# ============================================================================
# e2e 回收窗口与钉住离线编排测试（#113）——不访问真实引擎（docker 全部 mock）
#
# 覆盖 Spec-e2e §12「回收与钉住」全部判定分支（验收项 13 回收安全实证）：
#   1. explore run 默认钉住：数据环境（库/bucket/队列）+ 产物豁免回收；
#      run 结束停 per-run 计算容器但**不**删数据；登记册 pin 状态可查
#   2. 窗口清理：到期且未钉住的 run 资源 + 产物在 explore 启动时机会式清理；
#      窗口内 run 保留；ci/replay/report run 不钉住（即时回收，产物按窗口）
#   3. 删除双条件：e2e 专属前缀 AND 登记册记录，缺一不删只 WARN；
#      开发库 natural_enforcement_dev / 开发 bucket ne-dev-evidence 永不进候选集
#   4. 钉住上限：达上限拒绝新 explore（exit 6）+ 列出待复核清单（零资源创建）
#   5. 到期清单：JSONL 机器可解析、强制显式复核（拒绝新 explore）、到期不自动删
#   6. 解钉：发现全部过门禁登记（登记册关联）或显式放弃（记原因）；续钉记原因
#   7. 钉住清单查询（原因 + 时长）；e2e runs 含 pin 状态
#
# 接缝（Spec-e2e Testing Decisions / note 01 §7）：devenv 命令面（唯一验收面）+
# 零基础设施判定分支（mock docker，stateful 风格）。沙箱时间经 DEVENV_E2E_NOW 注入。
# ============================================================================
set -Eeuo pipefail

TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"

FAILURES=0
PASS_COUNT=0
pass() { printf 'PASS: %s\n' "$1"; PASS_COUNT=$((PASS_COUNT + 1)); }
fail() { printf 'FAIL: %s —— %s\n' "$1" "$2"; FAILURES=$((FAILURES + 1)); }

SANDBOX=$(mktemp -d /tmp/devenv-e2e-recycle.XXXXXX)
trap 'rm -rf "$SANDBOX"' EXIT
echo "沙箱：$SANDBOX"

# ---------------------------------------------------------------------------
# 最小仓库（真实 devenv 库 + e2e 包清单）+ stateful mock docker
# ---------------------------------------------------------------------------
MINI="$SANDBOX/mini"
mkdir -p "$MINI"
cp -r "$REPO_ROOT/devenv" "$MINI/devenv"
mkdir -p "$MINI/apps/api" "$MINI/apps/web" "$MINI/apps/e2e" \
         "$MINI/packages/contracts" "$MINI/packages/tsconfig"
printf 'node_modules/\n.devenv-state/\n.artifacts/\n' > "$MINI/.gitignore"
cp "$REPO_ROOT/package.json" "$MINI/package.json"
cp "$REPO_ROOT/pnpm-lock.yaml" "$MINI/pnpm-lock.yaml"
cp "$REPO_ROOT/pnpm-workspace.yaml" "$MINI/pnpm-workspace.yaml"
cp "$REPO_ROOT/apps/api/package.json" "$MINI/apps/api/package.json"
cp "$REPO_ROOT/apps/web/package.json" "$MINI/apps/web/package.json"
cp "$REPO_ROOT/apps/e2e/package.json" "$MINI/apps/e2e/package.json"
cp "$REPO_ROOT/packages/contracts/package.json" "$MINI/packages/contracts/package.json"
cp "$REPO_ROOT/packages/tsconfig/package.json" "$MINI/packages/tsconfig/package.json"
printf '{"compilerOptions":{}}\n' > "$MINI/packages/tsconfig/tsconfig.json"
git -C "$MINI" init -q
git -C "$MINI" config user.email "offline@test"
git -C "$MINI" config user.name "offline"
git -C "$MINI" add -A
git -C "$MINI" commit -qm init

STATE="$SANDBOX/docker-state"
mkdir -p "$STATE/images" "$STATE/tags" "$SANDBOX/bin"
# 资源台账（mock 引擎内的真实资源；枚举查询从此读，CREATE/DROP/删除从此改）
: > "$STATE/dbs.txt"
: > "$STATE/buckets.txt"
: > "$STATE/redis-keys.txt"
printf 'natural_enforcement_dev\n' >> "$STATE/dbs.txt"
printf 'ne-dev-evidence\n' >> "$STATE/buckets.txt"

cat > "$SANDBOX/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
STATE="${MOCK_DOCKER_STATE:?}"
mkdir -p "$STATE/images" "$STATE/tags"
joined="$*"
{
  printf 'docker %s' "$*"
  printf ' | E2E_RUN_ID=%s E2E_DATABASE_URL=%s E2E_S3_BUCKET=%s E2E_QUEUE_NAME=%s E2E_TRACK=%s\n' \
    "${E2E_RUN_ID:-}" "${E2E_DATABASE_URL:-}" "${E2E_S3_BUCKET:-}" "${E2E_QUEUE_NAME:-}" "${E2E_TRACK:-}"
} >> "$STATE/calls.log"
sanitize() { printf '%s' "$1" | tr '/:' '__'; }

cmd="${1:-}"; [[ $# -gt 0 ]] && shift
case "$cmd" in
  version)
    printf '%s\n' '{"Client":{"Version":"29.1.3"},"Server":{"Version":"6.1.4","Os":"linux","Arch":"amd64","Components":[{"Name":"Podman Engine","Version":"6.1.4"}]}}' ;;
  compose)
    if [[ "${1:-}" == "version" ]]; then printf '2.40.3\n'; exit 0; fi
    project=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        -p) project="$2"; shift 2 ;;
        -f) shift 2 ;;
        *) break ;;
      esac
    done
    sub="${1:-}"
    if [[ "$sub" == "up" ]]; then
      : > "$STATE/e2e-up-$project"
      # 模拟 per-run 服务建立数据环境：api 自建 bucket、worker 写队列键空间
      if [[ -n "${E2E_S3_BUCKET:-}" && "${E2E_S3_BUCKET}" == e2e-* ]]; then
        grep -qx "${E2E_S3_BUCKET}" "$STATE/buckets.txt" || printf '%s\n' "${E2E_S3_BUCKET}" >> "$STATE/buckets.txt"
      fi
      if [[ -n "${E2E_QUEUE_NAME:-}" ]]; then
        printf 'bull:%s:heartbeat\n' "${E2E_QUEUE_NAME}" >> "$STATE/redis-keys.txt"
      fi
    elif [[ "$sub" == "down" ]]; then
      rm -f "$STATE/e2e-up-$project"
    elif [[ "$sub" == "run" && "$joined" == *"playwright test"* ]]; then
      exit "${MOCK_PLAYWRIGHT_RC:-0}"
    fi
    # --- 数据环境命令（exec/run）：维护资源台账 + 回答枚举查询 ---
    # DROP 先于 CREATE 处理（与 psql -c 实参顺序一致：幂等重建 = DROP IF EXISTS → CREATE）
    if [[ "$joined" == *"DROP DATABASE"* ]]; then
      n="$(printf '%s' "$joined" | sed -n 's/.*DROP DATABASE IF EXISTS "\([^"]*\)".*/\1/p')"
      if [[ -n "$n" ]]; then grep -vx "$n" "$STATE/dbs.txt" > "$STATE/dbs.tmp" || true; mv "$STATE/dbs.tmp" "$STATE/dbs.txt"; fi
    fi
    if [[ "$joined" == *"CREATE DATABASE"* ]]; then
      n="$(printf '%s' "$joined" | sed -n 's/.*CREATE DATABASE "\([^"]*\)".*/\1/p')"
      [[ -n "$n" ]] && printf '%s\n' "$n" >> "$STATE/dbs.txt"
    fi
    if [[ "$joined" == *"SELECT datname"* ]]; then
      grep '^e2e_' "$STATE/dbs.txt" || true
    fi
    if [[ "$joined" == *"delete-bucket.js"* ]]; then
      n="$(printf '%s' "$joined" | sed -n 's/.*delete-bucket.js \([^ ]*\).*/\1/p')"
      if [[ -n "$n" ]]; then grep -vx "$n" "$STATE/buckets.txt" > "$STATE/buckets.tmp" || true; mv "$STATE/buckets.tmp" "$STATE/buckets.txt"; fi
    fi
    if [[ "$joined" == *"ListBucketsCommand"* ]]; then
      grep '^e2e-' "$STATE/buckets.txt" || true
    fi
    if [[ "$joined" == *"redis-cli --scan"* ]]; then
      pat="$(printf '%s' "$joined" | sed -n 's/.*--pattern "\([^"]*\)".*/\1/p')"
      [[ -n "$pat" ]] || pat="$(printf '%s' "$joined" | sed -n "s/.*--pattern '\([^']*\)'.*/\1/p")"
      prefix="${pat%\*}"
      if [[ "$joined" == *"DEL"* ]]; then
        grep -v "^$prefix" "$STATE/redis-keys.txt" > "$STATE/redis.tmp" || true; mv "$STATE/redis.tmp" "$STATE/redis-keys.txt"
      else
        grep "^$prefix" "$STATE/redis-keys.txt" || true
      fi
    fi
    exit 0 ;;
  build)
    tag=""; snap=""; pw=""; pwver=""; bargs=""; file=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        -t) tag="$2"; shift 2 ;;
        --label)
          case "$2" in
            devenv.snapshot.hash=*) snap="${2#*=}" ;;
            devenv.playwright.image=*) pw="${2#*=}" ;;
            devenv.playwright.version=*) pwver="${2#*=}" ;;
          esac; shift 2 ;;
        --build-arg) bargs="$bargs$2;"; shift 2 ;;
        -f) file="$2"; shift 2 ;;
        *) shift ;;
      esac
    done
    id="sha256:$(printf '%s|%s|%s|%s|%s|%s' "$tag" "$snap" "$pw" "$pwver" "$bargs" "$file" | sha256sum | awk '{print $1}')"
    printf 'SNAPSHOT_HASH=%s\nPW=%s\nPWVER=%s\nTAG=%s\nFILE=%s\n' "$snap" "$pw" "$pwver" "$tag" "$file" > "$STATE/images/$id"
    [[ -n "$tag" ]] && printf '%s\n' "$id" > "$STATE/tags/$(sanitize "$tag")"
    printf '%s\n' "${id#sha256:}" ;;
  image)
    [[ "${1:-}" == "inspect" ]] || exit 0
    shift; ref=""; fmt=""
    while [[ $# -gt 0 ]]; do case "$1" in --format) fmt="$2"; shift 2 ;; *) ref="$1"; shift ;; esac; done
    id="$ref"
    if [[ "$ref" != sha256:* ]]; then tf="$STATE/tags/$(sanitize "$ref")"; [[ -f "$tf" ]] || exit 1; id="$(cat "$tf")"; fi
    [[ -f "$STATE/images/$id" ]] || exit 1
    snap="$(awk -F= '/^SNAPSHOT_HASH=/{print $2}' "$STATE/images/$id")"
    pw="$(awk -F= '/^PW=/{print $2}' "$STATE/images/$id")"
    pwver="$(awk -F= '/^PWVER=/{print $2}' "$STATE/images/$id")"
    case "$fmt" in
      *Os*Architecture*) printf '%s\n' "${MOCK_IMAGE_PLATFORM:-linux/amd64}" ;;
      *devenv.snapshot.hash*devenv.playwright.image*) printf '%s %s\n' "$snap" "$pw" ;;
      *devenv.playwright.version*) printf '%s\n' "$pwver" ;;
      *devenv.snapshot.hash*) printf '%s\n' "$snap" ;;
      *'{{.Id}}'*) printf '%s\n' "$id" ;;
      *) printf '\n' ;;
    esac ;;
  tag)
    src="$1"; tag="$2"; id="$src"
    if [[ "$src" != sha256:* ]]; then id="$(cat "$STATE/tags/$(sanitize "$src")")"; fi
    printf '%s\n' "$id" > "$STATE/tags/$(sanitize "$tag")" ;;
  pull) exit 0 ;;
  ps)
    project=""; service=""; runid=""; fmt=""
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --filter) f="$2"; shift 2
          case "$f" in
            label=com.docker.compose.project=*) project="${f#label=com.docker.compose.project=}" ;;
            label=com.docker.compose.service=*) service="${f#label=com.docker.compose.service=}" ;;
            label=devenv.e2e.run-id=*) runid="${f#label=devenv.e2e.run-id=}" ;;
            label=devenv.e2e.worktree=*) : ;;
          esac ;;
        --format) fmt="$2"; shift 2 ;;
        -a) shift ;;
        *) shift ;;
      esac
    done
    if [[ -n "$runid" ]]; then [[ "${MOCK_LIVE_RUN_ID:-}" == "$runid" ]] && printf '%s\n' "$runid"; exit 0; fi
    cid=""
    if [[ -n "$project" && "$project" == *-e2e-* ]]; then
      if [[ -f "$STATE/e2e-up-$project" && "$service" =~ ^(api|worker|web)$ ]]; then cid="cid-$project-$service"; fi
    elif [[ -n "$service" ]]; then
      [[ "${MOCK_INFRA_DOWN:-}" == "1" ]] || case "$service" in db|redis|rustfs) cid="cid-$service" ;; esac
    fi
    if [[ "$fmt" == *'{{.Names}}'* ]]; then [[ -n "$cid" ]] && printf '%s-name\n' "$cid"
    else [[ -n "$cid" ]] && printf '%s\n' "$cid"; fi
    exit 0 ;;
  inspect)
    fmt=""
    while [[ $# -gt 0 ]]; do case "$1" in --format) fmt="$2"; shift 2 ;; *) shift ;; esac; done
    if [[ "$fmt" == *Health.Status* ]]; then printf 'healthy\n'; fi ;;
  network)
    sub="$1"; shift || true
    case "$sub" in
      inspect) [[ -f "$STATE/net-$1" ]] ;;
      create) : > "$STATE/net-$1" ;;
      connect|disconnect) : ;;
      rm) rm -f "$STATE/net-$1" ;;
    esac ;;
  create) printf 'cid-artifacts\n' ;;
  cp)
    dest="${!#}"
    mkdir -p "$dest/test-results"
    printf '{"stats":{"expected":3,"unexpected":%s,"flaky":0,"skipped":0},"suites":[]}\n' "${MOCK_UNEXPECTED:-0}" > "$dest/results.json"
    printf 'trace\n' > "$dest/test-results/trace.zip" ;;
  rm|rmi) exit 0 ;;
  logs) printf 'mock logs\n' ;;
  *) exit 0 ;;
esac
MOCK
chmod +x "$SANDBOX/bin/docker"

export PATH="$SANDBOX/bin:$PATH"
export MOCK_DOCKER_STATE="$STATE"
export DEVENV_DOCKER_HOST="unix:///mock.sock"
export DEVENV_LOCK_ROOT="$SANDBOX/locks"
export DEVENV_STATE_DIR="$MINI/.devenv-state"
export DEVENV_E2E_ARTIFACTS_DIR="$SANDBOX/artifacts"
export DEVENV_E2E_LIFECYCLE_DIR="$MINI/apps/e2e"
export DEVENV_WORKTREE_ID="wt-recycle"
export MOCK_STACK_SUFFIX="$(printf '%s' "wt-recycle" | sha256sum | awk '{print $1}' | cut -c1-8)"
export DEVENV_LOCK_TIMEOUT=5
PROJECT="natural-enforcement-$MOCK_STACK_SUFFIX"
DEVENV="$MINI/devenv/devenv"
REGDIR="$DEVENV_STATE_DIR/e2e-runs"
ART="$SANDBOX/artifacts"

run_cmd() { local name="$1"; shift; set +e; "$@" > "$SANDBOX/$name.out" 2> "$SANDBOX/$name.err"; RC=$?; set -e; }

# 登记册夹具：直接写一条 run 记录（模拟历史 run；字段与 #70/#109 同形）
seed_reg() { # <rid> <track> <status> <updatedAtISO> [pinned]
  local rid="$1" track="$2" status="$3" upd="$4" pinned="${5:-false}"
  mkdir -p "$REGDIR"
  local db="e2e_$(printf '%s' "$rid" | tr -c 'a-z0-9' '_')"
  local bucket="e2e-$rid" queue="e2e-$rid-evidence-processing"
  local pin='null'
  if [[ "$pinned" == "true" ]]; then
    pin="$(jq -cn --arg since "$upd" --arg expires "2099-01-01T00:00:00Z" \
      '{pinned:true,reason:"explore 默认钉住",since:$since,expires:$expires,by:"seed",history:[],unpinnedAt:null,unpinReason:null,registeredDefects:[],abandoned:null}')"
  fi
  jq -cn --arg rid "$rid" --arg track "$track" --arg status "$status" --arg upd "$upd" \
    --arg db "$db" --arg bucket "$bucket" --arg queue "$queue" \
    --arg project "$PROJECT-e2e-$rid" --arg network "$PROJECT-e2e-$rid-net" \
    --arg art "$ART/$rid" --arg wt "$MOCK_STACK_SUFFIX" --argjson pin "$pin" \
    '{schemaVersion:1,runId:$rid,track:$track,status:$status,exitCode:"0",
      startedAt:$upd,updatedAt:$upd,worktreeSuffix:$wt,
      database:$db,bucket:$bucket,queue:$queue,project:$project,network:$network,
      artifactsDir:$art,images:{workspace:"sha256:ws",executor:"sha256:exec",playwright:"pw",playwrightVersion:"1.65.1"}}
     + (if $pin == null then {} else {pin:$pin} end)' > "$REGDIR/$rid.json"
  mkdir -p "$ART/$rid"
  printf '{"stats":{"expected":3,"unexpected":0},"suites":[]}\n' > "$ART/$rid/results.json"
  printf 'artifacts\n' > "$ART/$rid/trace.zip"
  jq -cn --arg rid "$rid" --arg status "$status" --arg art "$ART/$rid" \
    '{schemaVersion:1,runId:$rid,track:"explore",status:$status,playwrightExitCode:0,
      startedAt:"x",finishedAt:"x",resources:{},images:{},artifactsDir:$art,
      stats:{expected:3,unexpected:0,flaky:0,skipped:0},pin:null}' > "$ART/$rid/run.json"
  # mock 引擎台账：该 run 的数据环境真实存在（供回收删除 / 孤儿枚举）
  grep -qx "$db" "$STATE/dbs.txt" || printf '%s\n' "$db" >> "$STATE/dbs.txt"
  grep -qx "$bucket" "$STATE/buckets.txt" || printf '%s\n' "$bucket" >> "$STATE/buckets.txt"
  printf 'bull:%s:heartbeat\n' "$queue" >> "$STATE/redis-keys.txt"
}

echo "沙箱 worktree 身份：${DEVENV_WORKTREE_ID}（suffix=${MOCK_STACK_SUFFIX}）"

# 全局沙箱时钟（所有 run 同一「现在」，避免跨节时间跳变使早先钉住意外超期）
NOW=1800000000
export DEVENV_E2E_NOW="$NOW"
# GNU/BSD date 双兼容（macOS BSD date 无 -d；lib 内 e2e_epoch_to_iso 同一口径）
epoch_iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ; }
NOW_ISO="$(epoch_iso "$NOW")"
AGED_ISO="$(epoch_iso "$((NOW - 8 * 86400))")"
FRESH_ISO="$(epoch_iso "$((NOW - 1 * 86400))")"

# ---------------------------------------------------------------------------
# R1 explore run 默认钉住：数据环境 + 产物豁免；停计算容器但不删数据
# ---------------------------------------------------------------------------
: > "$STATE/calls.log"
run_cmd r1 "$DEVENV" explore --run-id pinned-a1
REG="$REGDIR/pinned-a1.json"
if [[ "$RC" == 0 ]]; then pass "R1 explore 成功 exit 0"; else fail "R1" "rc=$RC err=$(tail -8 "$SANDBOX/r1.err")"; fi
if [[ -f "$REG" ]] && [[ "$(jq -r '.pin.pinned' "$REG")" == "true" ]]; then
  pass "R1 登记册记录 explore 默认钉住 pin.pinned=true"
else
  fail "R1" "pin 状态缺失：$(cat "$REG" 2>/dev/null)"
fi
if grep -q 'down --remove-orphans -v' "$STATE/calls.log"; then
  pass "R1 run 结束停 per-run 计算容器（compose down）"
else
  fail "R1" "未停计算容器：$(tail -10 "$STATE/calls.log")"
fi
if grep 'DROP DATABASE IF EXISTS "e2e_pinned_a1"' "$STATE/calls.log" | grep -vq 'CREATE DATABASE' \
  || grep -q 'delete-bucket.js e2e-pinned-a1' "$STATE/calls.log" \
  || grep -q 'bull:e2e-pinned-a1-evidence-processing:\*' "$STATE/calls.log"; then
  fail "R1" "钉住 run 的数据环境被回收（应豁免）：$(grep -E 'DROP DATABASE|delete-bucket|bull:' "$STATE/calls.log")"
else
  pass "R1 钉住 run 数据环境豁免回收（库/bucket/队列键空间未删；启动期幂等重建不算回收）"
fi
if [[ -f "$ART/pinned-a1/results.json" && -f "$ART/pinned-a1/run.json" ]]; then
  pass "R1 钉住 run 产物保留（results.json + run.json）"
else
  fail "R1" "产物缺失：$(find "$ART/pinned-a1" -type f 2>/dev/null)"
fi
if [[ -f "$ART/pinned-a1/run.json" ]] && [[ "$(jq -r '.pin.pinned' "$ART/pinned-a1/run.json")" == "true" ]]; then
  pass "R1 run.json 含 pin 状态（向后兼容增量字段）"
else
  fail "R1" "run.json pin 缺失：$(cat "$ART/pinned-a1/run.json" 2>/dev/null)"
fi
# 数据环境真实留存（mock 台账）：库/bucket 仍在
if grep -qx 'e2e_pinned_a1' "$STATE/dbs.txt" && grep -qx 'e2e-pinned-a1' "$STATE/buckets.txt"; then
  pass "R1 数据环境留存于共享基础设施（库 + bucket 台账仍在）"
else
  fail "R1" "台账缺钉住 run 资源：dbs=$(cat "$STATE/dbs.txt") buckets=$(cat "$STATE/buckets.txt")"
fi

# ---------------------------------------------------------------------------
# R2 窗口清理：到期且未钉住 run 的资源 + 产物在 explore 启动时机会式清理；
#    窗口内 run 与钉住 run 保留；开发库/开发 bucket 永不进候选集
# ---------------------------------------------------------------------------
seed_reg aged-a1 explore ok "$AGED_ISO" false
seed_reg fresh-a1 explore ok "$FRESH_ISO" false
seed_reg pinned-aged-a1 explore ok "$AGED_ISO" true
: > "$STATE/calls.log"
run_cmd r2 "$DEVENV" explore --run-id trigger-a1
[[ "$RC" == 0 ]] && pass "R2 触发清理的 explore 成功 exit 0" || fail "R2" "rc=$RC err=$(tail -8 "$SANDBOX/r2.err")"
# 到期未钉住：库/bucket/队列 + 产物被清理，登记册标 recycled
if grep 'DROP DATABASE IF EXISTS "e2e_aged_a1"' "$STATE/calls.log" | grep -vq 'CREATE DATABASE' \
  && grep -q 'delete-bucket.js e2e-aged-a1' "$STATE/calls.log" \
  && grep -q 'bull:e2e-aged-a1-evidence-processing:\*' "$STATE/calls.log"; then
  pass "R2 到期未钉住 run 资源回收（库/bucket/队列键空间）"
else
  fail "R2" "到期 run 资源未回收：$(grep -E 'aged_a1|aged-a1' "$STATE/calls.log" | tail -5)"
fi
[[ ! -d "$ART/aged-a1" ]] && pass "R2 到期未钉住 run 产物目录清理" || fail "R2" "产物目录仍在：$ART/aged-a1"
[[ "$(jq -r '.status' "$REGDIR/aged-a1.json" 2>/dev/null)" == "recycled" ]] \
  && pass "R2 回收后登记册标 recycled（保留审计）" || fail "R2" "登记册状态：$(jq -r '.status' "$REGDIR/aged-a1.json" 2>/dev/null)"
! grep -qx 'e2e_aged_a1' "$STATE/dbs.txt" && ! grep -qx 'e2e-aged-a1' "$STATE/buckets.txt" \
  && pass "R2 到期 run 数据环境从共享基础设施台账移除" || fail "R2" "台账残留：dbs=$(cat "$STATE/dbs.txt")"
# 窗口内 run 保留
grep -qx 'e2e_fresh_a1' "$STATE/dbs.txt" && [[ -d "$ART/fresh-a1" ]] \
  && [[ "$(jq -r '.status' "$REGDIR/fresh-a1.json")" == "ok" ]] \
  && pass "R2 窗口内 run 保留（资源 + 产物 + 登记册不变）" || fail "R2" "窗口内 run 被误清"
# 钉住 run 豁免（即使到期）
grep -qx 'e2e_pinned_aged_a1' "$STATE/dbs.txt" && [[ -d "$ART/pinned-aged-a1" ]] \
  && pass "R2 钉住 run 豁免窗口（到期仍保留）" || fail "R2" "钉住 run 被误清"
# 开发资源永不进候选集
grep -qx 'natural_enforcement_dev' "$STATE/dbs.txt" && grep -qx 'ne-dev-evidence' "$STATE/buckets.txt" \
  && pass "R2 开发库/开发 bucket 永不进候选集（仍在台账）" || fail "R2" "开发资源被误删"
if grep -q 'DROP DATABASE IF EXISTS "natural_enforcement_dev"' "$STATE/calls.log"; then
  fail "R2" "开发库出现在 DROP 候选"
else
  pass "R2 开发库无 DROP 命令（最坏情况实证；-d 连接目标不算删除候选）"
fi

# ---------------------------------------------------------------------------
# R3 删除双条件 WARN 分支：篡改记录（缺 e2e 前缀/派生名不符）+ 孤儿资源（无登记册）
# ---------------------------------------------------------------------------
# (a) 篡改记录：database/bucket 指向开发资源（缺 e2e 前缀）→ 双条件不满足，WARN 不删
seed_reg tampered-a1 explore ok "$AGED_ISO" false
jq '.database="natural_enforcement_dev" | .bucket="ne-dev-evidence"' "$REGDIR/tampered-a1.json" > "$REGDIR/t.tmp" && mv "$REGDIR/t.tmp" "$REGDIR/tampered-a1.json"
# (b) 孤儿资源：有 e2e 前缀但无登记册记录 → WARN 不删
printf 'e2e_orphan_x1\n' >> "$STATE/dbs.txt"
printf 'e2e-orphan-x1\n' >> "$STATE/buckets.txt"
mkdir -p "$ART/orphan-x1"; printf 'orphan\n' > "$ART/orphan-x1/results.json"
: > "$STATE/calls.log"
run_cmd r3 "$DEVENV" explore --run-id trigger-b1
[[ "$RC" == 0 ]] && pass "R3 触发 explore 成功" || fail "R3" "rc=$RC err=$(tail -6 "$SANDBOX/r3.err")"
grep -q '双条件不满足' "$SANDBOX/r3.err" \
  && pass "R3 篡改记录（缺 e2e 前缀/派生名不符）→ WARN 不删" || fail "R3" "缺双条件 WARN：$(tail -6 "$SANDBOX/r3.err")"
if grep -q 'DROP DATABASE IF EXISTS "natural_enforcement_dev"' "$STATE/calls.log" \
  || grep -q 'delete-bucket.js ne-dev-evidence' "$STATE/calls.log"; then
  fail "R3" "开发资源被篡改记录拖入删除候选"
else
  pass "R3 开发库/开发 bucket 未被篡改记录删除（最坏情况实证）"
fi
[[ "$(jq -r '.status' "$REGDIR/tampered-a1.json")" == "ok" ]] \
  && pass "R3 篡改记录跳过回收（状态不变，宁漏勿误）" || fail "R3" "篡改记录被回收"
grep -q '孤儿资源' "$SANDBOX/r3.err" \
  && pass "R3 孤儿资源（无登记册记录）→ WARN 不删" || fail "R3" "缺孤儿 WARN：$(tail -6 "$SANDBOX/r3.err")"
grep -qx 'e2e_orphan_x1' "$STATE/dbs.txt" && grep -qx 'e2e-orphan-x1' "$STATE/buckets.txt" && [[ -d "$ART/orphan-x1" ]] \
  && pass "R3 孤儿资源未被删除（库/bucket/产物仍在）" || fail "R3" "孤儿资源被误删"
grep -qx 'natural_enforcement_dev' "$STATE/dbs.txt" && grep -qx 'ne-dev-evidence' "$STATE/buckets.txt" \
  && pass "R3 开发资源完好" || fail "R3" "开发资源受损"

# ---------------------------------------------------------------------------
# R4 钉住上限：达上限拒绝新 explore（exit 6）+ 待复核清单（零资源创建）
# ---------------------------------------------------------------------------
seed_reg cap-p1 explore ok "$NOW_ISO" true
seed_reg cap-p2 explore ok "$NOW_ISO" true
: > "$STATE/calls.log"
run_cmd r4 env E2E_MAX_PINNED_RUNS=2 "$DEVENV" --json explore --run-id cap-new-a1
[[ "$RC" == 6 ]] && pass "R4 钉住达上限拒绝新 explore exit 6" || fail "R4" "rc=${RC}（期望 6）err=$(tail -6 "$SANDBOX/r4.err")"
if grep -q 'network create' "$STATE/calls.log" || grep -q 'up -d api worker web' "$STATE/calls.log" \
  || grep -q 'CREATE DATABASE' "$STATE/calls.log"; then
  fail "R4" "上限拒绝后仍创建资源：$(tail -5 "$STATE/calls.log")"
else
  pass "R4 上限拒绝零资源创建"
fi
jq -e 'select(.event=="e2e_pins.pending_review") | .count >= 2' "$SANDBOX/r4.out" >/dev/null 2>&1 \
  && pass "R4 JSONL 待复核清单事件（机器可解析，含全部钉住）" || fail "R4" "缺 pending_review 事件：$(cat "$SANDBOX/r4.out")"
grep -q 'cap-p1' "$SANDBOX/r4.err" && grep -q 'cap-p2' "$SANDBOX/r4.err" \
  && pass "R4 人读待复核清单列出钉住 run" || fail "R4" "stderr 缺清单"
grep -q '上限' "$SANDBOX/r4.err" && pass "R4 拒绝原因说明上限" || fail "R4" "缺上限说明"

# ---------------------------------------------------------------------------
# R5 到期清单：JSONL 机器可解析、强制显式复核（拒绝新 explore）、到期不自动删
# ---------------------------------------------------------------------------
seed_reg due-p1 explore ok "$NOW_ISO" true
PAST_ISO="$(epoch_iso "$((NOW - 20 * 86400))")"
jq --arg e "$PAST_ISO" '.pin.expires=$e' "$REGDIR/due-p1.json" > "$REGDIR/d.tmp" && mv "$REGDIR/d.tmp" "$REGDIR/due-p1.json"
: > "$STATE/calls.log"
run_cmd r5 env E2E_MAX_PINNED_RUNS=50 "$DEVENV" --json explore --run-id due-new-a1
[[ "$RC" == 6 ]] && pass "R5 钉住超期强制复核拒绝新 explore exit 6" || fail "R5" "rc=${RC}（期望 6）err=$(tail -6 "$SANDBOX/r5.err")"
if jq -e 'select(.event=="e2e_pins.due") | .count >= 1 and (.pins | any(.runId=="due-p1" and .overdue==true))' "$SANDBOX/r5.out" >/dev/null 2>&1; then
  pass "R5 JSONL 到期清单事件（machine-parseable，overdue 标记 + runId）"
else
  fail "R5" "缺到期清单事件：$(cat "$SANDBOX/r5.out")"
fi
# 到期不自动删除：钉住 run 数据 + 产物 + pin 状态仍在
[[ "$(jq -r '.pin.pinned' "$REGDIR/due-p1.json")" == "true" ]] && [[ -d "$ART/due-p1" ]] \
  && grep -qx 'e2e_due_p1' "$STATE/dbs.txt" \
  && pass "R5 到期不自动删除（pin/数据/产物保留）" || fail "R5" "到期 run 被自动删除"
if grep -q 'DROP DATABASE IF EXISTS "e2e_due_p1"' "$STATE/calls.log"; then
  fail "R5" "到期 run 数据被删"
else
  pass "R5 到期 run 无 DROP 命令"
fi
# 续钉（记原因）解除到期 → 新 explore 放行
run_cmd r5repin "$DEVENV" e2e pin due-p1 --reason "取证仍在进行"
[[ "$RC" == 0 ]] && pass "R5 续钉 exit 0" || fail "R5repin" "rc=$RC err=$(tail -6 "$SANDBOX/r5repin.err")"
[[ "$(jq -r '.pin.pinned' "$REGDIR/due-p1.json")" == "true" ]] \
  && [[ "$(jq -r '.pin.reason' "$REGDIR/due-p1.json")" == "取证仍在进行" ]] \
  && pass "R5 续钉记原因 + 仍钉住" || fail "R5repin" "pin 状态：$(jq -c '.pin' "$REGDIR/due-p1.json")"
run_cmd r5after env E2E_MAX_PINNED_RUNS=50 "$DEVENV" explore --run-id due-after-a1
[[ "$RC" == 0 ]] && pass "R5 续钉后到期解除，新 explore 放行" || fail "R5after" "rc=$RC err=$(tail -6 "$SANDBOX/r5after.err")"

# ---------------------------------------------------------------------------
# R6 解钉：发现全部过门禁登记（关联核对）/ 显式放弃（记原因）/ 绿跑空发现
# ---------------------------------------------------------------------------
mkdir -p "$MINI/apps/e2e/defects"
# 关联且过门禁登记的缺陷记录（evidence 指向 reg-p1 产物）
jq -cn --arg uri ".artifacts/e2e/reg-p1/results.json" \
  '{schemaVersion:1,id:"DEF-9001",status:"reported",engine:"fast-check",layer:"api",severity:"low",
    title:"t",summary:"s",charter:"c",suspectedArea:"a",discoveredAt:"x",discoveredBy:"y",sanitized:true,
    evidence:[{type:"json-report",uri:$uri}],
    reproducibility:{kind:"external-state",replayCommand:"node x.mjs",gate:{attempts:3,keySpaces:["reg-p1"],allFailed:true}}}' \
  > "$MINI/apps/e2e/defects/DEF-9001.json"
seed_reg reg-p1 explore failed "$NOW_ISO" true
jq '.stats.unexpected=1 | .status="failed"' "$ART/reg-p1/run.json" > "$ART/reg-p1/r.tmp" && mv "$ART/reg-p1/r.tmp" "$ART/reg-p1/run.json"
run_cmd r6a "$DEVENV" e2e unpin reg-p1
[[ "$RC" == 0 ]] && pass "R6 发现已登记 → 解钉 exit 0" || fail "R6a" "rc=$RC err=$(tail -6 "$SANDBOX/r6a.err")"
[[ "$(jq -r '.pin.pinned' "$REGDIR/reg-p1.json")" == "false" ]] \
  && [[ "$(jq -r '.pin.unpinReason' "$REGDIR/reg-p1.json")" == *"findings-registered"* ]] \
  && [[ "$(jq -r '.pin.registeredDefects[0]' "$REGDIR/reg-p1.json")" == "DEF-9001" ]] \
  && pass "R6 解钉记原因 + 关联缺陷 ID（登记册可查）" || fail "R6a" "pin：$(jq -c '.pin' "$REGDIR/reg-p1.json")"
# 解钉后转入窗口（updatedAt 重置）：到期清理可回收
[[ "$(jq -r '.status' "$REGDIR/reg-p1.json")" == "failed" ]] && pass "R6 解钉不改 run 状态（仅 pin）" || fail "R6a" "状态被改"
# 有发现但无关联登记 → 拒绝解钉（exit 8）
seed_reg unreg-p1 explore failed "$NOW_ISO" true
jq '.stats.unexpected=2 | .status="failed"' "$ART/unreg-p1/run.json" > "$ART/unreg-p1/r.tmp" && mv "$ART/unreg-p1/r.tmp" "$ART/unreg-p1/run.json"
run_cmd r6b "$DEVENV" e2e unpin unreg-p1
[[ "$RC" == 8 ]] && pass "R6 有发现未登记 → 拒绝解钉 exit 8" || fail "R6b" "rc=${RC}（期望 8）"
# 显式放弃（记原因）总是可用
run_cmd r6c "$DEVENV" e2e unpin unreg-p1 --abandon --reason "误报，环境故障非缺陷"
[[ "$RC" == 0 ]] && pass "R6 显式放弃解钉 exit 0" || fail "R6c" "rc=$RC err=$(tail -6 "$SANDBOX/r6c.err")"
[[ "$(jq -r '.pin.abandoned.reason' "$REGDIR/unreg-p1.json")" == "误报，环境故障非缺陷" ]] \
  && [[ "$(jq -r '.pin.pinned' "$REGDIR/unreg-p1.json")" == "false" ]] \
  && pass "R6 放弃记原因入登记册" || fail "R6c" "abandoned：$(jq -c '.pin.abandoned' "$REGDIR/unreg-p1.json")"
# 放弃缺原因 → exit 2
seed_reg abandon-noreason explore failed "$NOW_ISO" true
run_cmd r6d "$DEVENV" e2e unpin abandon-noreason --abandon
[[ "$RC" == 2 ]] && pass "R6 显式放弃缺 --reason → exit 2" || fail "R6d" "rc=${RC}（期望 2）"
# 绿跑无发现 → 空发现解钉
seed_reg green-p1 explore ok "$NOW_ISO" true
run_cmd r6e "$DEVENV" e2e unpin green-p1
[[ "$RC" == 0 ]] && [[ "$(jq -r '.pin.unpinReason' "$REGDIR/green-p1.json")" == *"no-findings"* ]] \
  && pass "R6 绿跑无发现 → 解钉（no-findings）" || fail "R6e" "rc=$RC reason=$(jq -r '.pin.unpinReason' "$REGDIR/green-p1.json")"
# 已解钉再解钉 → exit 8
run_cmd r6f "$DEVENV" e2e unpin green-p1
[[ "$RC" == 8 ]] && pass "R6 已解钉重复解钉 → exit 8" || fail "R6f" "rc=${RC}（期望 8）"

# ---------------------------------------------------------------------------
# R8（review2 P9）：篡改登记册 .network 指向开发栈网络 → 双条件不满足 → 不删 + WARN
#     （旧口径只核 db/bucket/queue/project：network 被篡改时双条件仍通过，
#      e2e_disconnect_infra 会拿开发栈 db/redis/rustfs 跑 `network disconnect -f`
#      ——开发栈下线，违 COMMANDS.md §12「开发资源永不进候选集」）
# ---------------------------------------------------------------------------
seed_reg tamper-net explore ok "$AGED_ISO" false
# 篡改成**开发栈默认网络名**（compose 的 <project>_default）——最坏情况
jq --arg n "${PROJECT}_default" '.network=$n' "$REGDIR/tamper-net.json" > "$REGDIR/tn.tmp" && mv "$REGDIR/tn.tmp" "$REGDIR/tamper-net.json"
: > "$STATE/calls.log"
run_cmd r8 env E2E_MAX_PINNED_RUNS=50 "$DEVENV" explore --run-id trigger-c1
[[ "$RC" == 0 ]] && pass "R8 触发 explore 成功" || fail "R8" "rc=$RC err=$(tail -6 "$SANDBOX/r8.err")"
grep -q '双条件不满足' "$SANDBOX/r8.err" \
  && pass "R8 篡改 network（指向开发栈网络）→ 双条件不满足 WARN 不删" || fail "R8" "缺双条件 WARN：$(tail -6 "$SANDBOX/r8.err")"
if grep -q 'DROP DATABASE IF EXISTS "e2e_tamper_net"' "$STATE/calls.log" \
  || grep -q 'delete-bucket.js e2e-tamper-net' "$STATE/calls.log"; then
  fail "R8" "network 被篡改的 run 仍进了删除候选：$(grep -E 'tamper' "$STATE/calls.log" | tail -5)"
else
  pass "R8 篡改 network 的 run 未被回收（库/bucket 未删）"
fi
if grep -q "network disconnect -f ${PROJECT}_default" "$STATE/calls.log" \
  || grep -q "network rm ${PROJECT}_default" "$STATE/calls.log"; then
  fail "R8" "开发栈网络被 disconnect/rm（开发栈下线）：$(grep -E 'network (disconnect|rm)' "$STATE/calls.log" | tail -3)"
else
  pass "R8 开发栈网络未被 disconnect/rm（只拆 per-run 派生网络）"
fi
grep -qx 'natural_enforcement_dev' "$STATE/dbs.txt" && grep -qx 'ne-dev-evidence' "$STATE/buckets.txt" \
  && pass "R8 开发资源完好" || fail "R8" "开发资源受损"

# ---------------------------------------------------------------------------
# R9（review2 P7）：「全部发现已登记」必须可证明——2 发现 / 1 登记 → 拒绝解钉
#     （旧口径只要有一条登记就放行，发现数多于登记数也只是 WARN）
# ---------------------------------------------------------------------------
jq -cn --arg uri ".artifacts/e2e/half-p1/results.json" \
  '{schemaVersion:1,id:"DEF-9002",status:"reported",engine:"fast-check",layer:"api",severity:"low",
    title:"t",summary:"s",charter:"c",suspectedArea:"a",discoveredAt:"x",discoveredBy:"y",sanitized:true,
    evidence:[{type:"json-report",uri:$uri}],
    reproducibility:{kind:"external-state",replayCommand:"node x.mjs",gate:{attempts:3,keySpaces:["half-p1"],allFailed:true}}}' \
  > "$MINI/apps/e2e/defects/DEF-9002.json"
seed_reg half-p1 explore failed "$NOW_ISO" true
jq '.stats.unexpected=2 | .status="failed"' "$ART/half-p1/run.json" > "$ART/half-p1/r.tmp" && mv "$ART/half-p1/r.tmp" "$ART/half-p1/run.json"
run_cmd r9 "$DEVENV" e2e unpin half-p1
[[ "$RC" == 8 ]] && pass "R9 2 发现 / 1 登记 → 拒绝解钉 exit 8" || fail "R9" "rc=${RC}（期望 8）err=$(tail -4 "$SANDBOX/r9.err")"
grep -q '不可证明' "$SANDBOX/r9.err" \
  && pass "R9 拒绝原因点明「全部发现已登记」不可证明" || fail "R9" "stderr 缺原因：$(tail -4 "$SANDBOX/r9.err")"
[[ "$(jq -r '.pin.pinned' "$REGDIR/half-p1.json")" == "true" ]] \
  && pass "R9 仍保持钉住（未写 pinned=false）" || fail "R9" "pin 状态被改：$(jq -c '.pin' "$REGDIR/half-p1.json")"

# ---------------------------------------------------------------------------
# R10（review2 P7）：证据损坏（run.json 缺失/损坏）不得当「无发现」解钉
# ---------------------------------------------------------------------------
seed_reg corrupt-p1 explore ok "$NOW_ISO" true
printf 'not-json\n' > "$ART/corrupt-p1/run.json"
run_cmd r10 "$DEVENV" e2e unpin corrupt-p1
[[ "$RC" == 8 ]] && pass "R10 证据损坏 → 拒绝 no-findings 解钉 exit 8" || fail "R10" "rc=${RC}（期望 8）err=$(tail -4 "$SANDBOX/r10.err")"
grep -q '不可判定' "$SANDBOX/r10.err" \
  && pass "R10 拒绝原因点明证据不可判定" || fail "R10" "stderr 缺原因：$(tail -4 "$SANDBOX/r10.err")"
[[ "$(jq -r '.pin.pinned' "$REGDIR/corrupt-p1.json")" == "true" ]] \
  && pass "R10 仍保持钉住" || fail "R10" "pin 状态被改：$(jq -c '.pin' "$REGDIR/corrupt-p1.json")"
# 显式放弃仍是唯一出口
run_cmd r10b "$DEVENV" e2e unpin corrupt-p1 --abandon --reason "取证损坏，人工放弃"
[[ "$RC" == 0 ]] && pass "R10 显式放弃（--abandon --reason）仍可解钉" || fail "R10b" "rc=${RC}（期望 0）"

# ---------------------------------------------------------------------------
# R7 钉住清单查询（原因 + 时长）+ e2e runs 含 pin 状态
# ---------------------------------------------------------------------------
seed_reg query-p1 explore ok "$NOW_ISO" true
run_cmd r7 "$DEVENV" --json e2e pins
if [[ "$RC" == 0 ]] && jq -e '.subcommand=="pins" and (.pins | any(.runId=="query-p1" and (.reason|length>0) and (.durationSeconds>=0)))' "$SANDBOX/r7.out" >/dev/null 2>&1; then
  pass "R7 e2e pins 查询 JSON（原因 + 时长 + 到期标记）"
else
  fail "R7" "rc=$RC out=$(cat "$SANDBOX/r7.out")"
fi
jq -e '.cap >= 1 and .pinnedCount >= 1' "$SANDBOX/r7.out" >/dev/null 2>&1 \
  && pass "R7 pins 终值含上限与钉住计数" || fail "R7" "缺 cap/count"
run_cmd r7runs "$DEVENV" --json e2e runs
jq -e '.runs | any(.runId=="query-p1" and .pin.pinned==true)' "$SANDBOX/r7runs.out" >/dev/null 2>&1 \
  && pass "R7 e2e runs JSON 含 pin 状态（向后兼容增量）" || fail "R7runs" "runs 缺 pin"
run_cmd r7human "$DEVENV" e2e pins
grep -q 'query-p1' "$SANDBOX/r7human.err" && grep -q '原因=' "$SANDBOX/r7human.err" \
  && pass "R7 人读钉住清单（原因 + 时长，stderr）" || fail "R7human" "缺人读清单"

# ---------------------------------------------------------------------------
# R8 多候选单趟回收：全部到期 run 清理 + 锁无残留（子 shell 锁隔离）
# ---------------------------------------------------------------------------
seed_reg aged-m1 explore ok "$AGED_ISO" false
seed_reg aged-m2 explore ok "$AGED_ISO" false
: > "$STATE/calls.log"
run_cmd r8 env E2E_MAX_PINNED_RUNS=50 "$DEVENV" explore --run-id trigger-m1
[[ "$RC" == 0 ]] && pass "R8 多候选触发 explore exit 0" || fail "R8" "rc=$RC err=$(tail -6 "$SANDBOX/r8.err")"
[[ "$(jq -r '.status' "$REGDIR/aged-m1.json")" == "recycled" && "$(jq -r '.status' "$REGDIR/aged-m2.json")" == "recycled" ]] \
  && pass "R8 单趟回收全部到期候选（m1 + m2）" || fail "R8" "候选未全回收"
! grep -qx 'e2e_aged_m1' "$STATE/dbs.txt" && ! grep -qx 'e2e_aged_m2' "$STATE/dbs.txt" \
  && pass "R8 多候选数据环境均清理" || fail "R8" "台账残留"
[[ -z "$(find "$DEVENV_LOCK_ROOT" -maxdepth 1 -name 'e2e-recycle-*.lock' -type d 2>/dev/null)" ]] \
  && pass "R8 回收锁无残留（子 shell 锁隔离，不误释外层锁）" || fail "R8" "回收锁残留"
[[ -z "$(find "$DEVENV_LOCK_ROOT" -maxdepth 1 -name 'e2e-owner-*.lock' -type d 2>/dev/null)" ]] \
  && pass "R8 所有权锁无残留" || fail "R8" "所有权锁残留：$(find "$DEVENV_LOCK_ROOT" -maxdepth 1 -name 'e2e-owner-*.lock' -type d)"

# ---------------------------------------------------------------------------
echo "------------------------------------------------------------"
echo "e2e 回收窗口与钉住离线测试完成：${PASS_COUNT} 通过，${FAILURES} 失败"
[[ "$FAILURES" == 0 ]]