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
  # mock 引擎台账：该 run 的数据环境真实存在（供回收删除 / 孤儿枚举）
  grep -qx "$db" "$STATE/dbs.txt" || printf '%s\n' "$db" >> "$STATE/dbs.txt"
  grep -qx "$bucket" "$STATE/buckets.txt" || printf '%s\n' "$bucket" >> "$STATE/buckets.txt"
  printf 'bull:%s:heartbeat\n' "$queue" >> "$STATE/redis-keys.txt"
}

echo "沙箱 worktree 身份：$DEVENV_WORKTREE_ID（suffix=$MOCK_STACK_SUFFIX）"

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
NOW=1800000000
export DEVENV_E2E_NOW="$NOW"
AGED_ISO="$(date -u -d "@$((NOW - 8 * 86400))" +%Y-%m-%dT%H:%M:%SZ)"
FRESH_ISO="$(date -u -d "@$((NOW - 1 * 86400))" +%Y-%m-%dT%H:%M:%SZ)"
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
unset DEVENV_E2E_NOW

# ---------------------------------------------------------------------------
# R3 删除双条件 WARN 分支：篡改记录（缺 e2e 前缀/派生名不符）+ 孤儿资源（无登记册）
# ---------------------------------------------------------------------------
export DEVENV_E2E_NOW="$NOW"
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
unset DEVENV_E2E_NOW

# ---------------------------------------------------------------------------
echo "------------------------------------------------------------"
echo "e2e 回收窗口与钉住离线测试完成：${PASS_COUNT} 通过，${FAILURES} 失败"
[[ "$FAILURES" == 0 ]]