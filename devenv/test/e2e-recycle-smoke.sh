#!/usr/bin/env bash
# ============================================================================
# e2e 回收窗口与钉住真跑冒烟（#113；opt-in，需真实引擎 + devenv up）
#
# 验收实证（Spec-e2e §12 / 验收项 13 回收安全）：
#   1. explore run 默认钉住：登记册 pin 状态 + 数据环境（库/bucket）+ 产物存活过 run 结束
#      回收点；per-run 计算容器已停
#   2. 单 run 占用实测（产物 du + 库 pg_database_size + bucket 对象字节）→ 窗口校准
#   3. 老化未钉住 run 在下次 explore 启动机会式清理（沙箱时间 DEVENV_E2E_NOW 前拨 8 天）；
#      钉住 run 豁免；开发库/开发 bucket 完好
#
# 用法：bash devenv/test/e2e-recycle-smoke.sh [证据目录]
# 证据默认 .artifacts/113-recycle-pin/。一切经 ./devenv/devenv 唯一入口。
# ============================================================================
set -Eeuo pipefail
TEST_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$TEST_DIR/../.." && pwd)"
cd "$REPO_ROOT"
DEVENV="./devenv/devenv"
EV="${1:-$REPO_ROOT/.artifacts/113-recycle-pin}"
source "$TEST_DIR/lib-evidence.sh"
ev_init "$EV"

FAILURES=0
ok() { ev_log "PASS: $1"; }
bad() { ev_log "FAIL: $1 —— $2"; FAILURES=$((FAILURES + 1)); }

WT="$($DEVENV --json status 2>/dev/null | jq -r '.worktree_suffix // empty' 2>/dev/null | head -1)"
PROJ="$($DEVENV --json status 2>/dev/null | jq -r '.project // empty' 2>/dev/null | head -1)"
REG=".devenv-state/e2e-runs"
ART=".artifacts/e2e"
ev_log "HEAD=$(git rev-parse HEAD) clean=$(git status --porcelain | wc -l) worktree=${WT:-?} project=${PROJ:-?}"

# psql 走 TCP + 容器内注入口令：官方 postgres 镜像 socket 为 trust，kartoza
# （macOS 路线 B）为 peer——`psql -U ne` 以 root 执行会 FATAL（#78 Mac 实测）。
db_query() { # <sql> → stdout
  "$DEVENV" exec db -- bash -c \
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U "$POSTGRES_USER" -d natural_enforcement_dev -Atc "$1"' \
    _ "$1"
}

db_exists() { # <dbname> → 0 存在
  local n
  n="$(db_query "SELECT count(*) FROM pg_database WHERE datname='$1'" 2>/dev/null || echo 0)"
  [[ "$n" == "1" ]]
}
# tools 容器偶发启动慢/竞态：S3 探针带超时 + 重试（最多 3 次），避免单次抖动误判
TIMEOUT_BIN="$(command -v timeout || command -v gtimeout || true)"
s3_node() { # <node-script> [args...] → stdout（retry 4，每次 timeout 90s，退避 3s）
  local script="$1"; shift
  local i out
  for i in 1 2 3 4; do
    if [[ -n "$TIMEOUT_BIN" ]]; then
      out="$("$TIMEOUT_BIN" 90 $DEVENV exec tools -- pnpm --filter @ne/api exec node -e "$script" "$@" 2>/dev/null)" && { printf '%s' "$out"; return 0; }
    else
      out="$($DEVENV exec tools -- pnpm --filter @ne/api exec node -e "$script" "$@" 2>/dev/null)" && { printf '%s' "$out"; return 0; }
    fi
    sleep 3
  done
  return 1
}
S3_CLIENT='const{S3Client}=require("@aws-sdk/client-s3");const c=new S3Client({endpoint:process.env.S3_ENDPOINT,region:process.env.S3_REGION||"us-east-1",forcePathStyle:true,credentials:{accessKeyId:process.env.S3_ACCESS_KEY,secretAccessKey:process.env.S3_SECRET_KEY}});'
bucket_list() { s3_node "${S3_CLIENT}const{ListBucketsCommand}=require(\"@aws-sdk/client-s3\");c.send(new ListBucketsCommand({})).then(r=>{(r.Buckets||[]).forEach(b=>console.log(b.Name))}).catch(e=>{console.error(e.message);process.exit(1)});"; }
bucket_exists() { bucket_list | grep -qx "$1"; }

# --- 1. explore 默认钉住 -------------------------------------------------------
RID="exp113-pin-$$"
ev_run explore-pin "$DEVENV" --json explore --run-id "$RID"
RC=$?
[[ "$RC" == 0 ]] && ok "explore 钉住演练 run exit 0（run=${RID}）" || bad "explore-pin" "rc=${RC}（见 explore-pin.err）"
DB="e2e_$(printf '%s' "$RID" | tr -c 'a-z0-9' '_')"; BU="$RID"
[[ "$(jq -r '.pin.pinned' "$REG/$RID.json" 2>/dev/null)" == "true" ]] \
  && ok "登记册 pin.pinned=true（explore 默认钉住）" || bad "pin-state" "$(jq -c '.pin' "$REG/$RID.json" 2>/dev/null)"
db_exists "$DB" && ok "钉住 run 数据库存活过 run 结束回收点（${DB}）" || bad "db-survive" "$DB 不存在"
# bucket 存活断言移至清理后 settled 点（compose down 紧接的 tools 探针有竞态；见末尾 pin-exempt）
[[ -f "$ART/$RID/run.json" && -f "$ART/$RID/results.json" ]] \
  && ok "钉住 run 产物保留（run.json + results.json）" || bad "artifacts" "$ART/$RID 缺失"
[[ "$(jq -r '.pin.pinned' "$ART/$RID/run.json" 2>/dev/null)" == "true" ]] \
  && ok "run.json 含 pin 状态" || bad "runjson-pin" "缺 pin"
# 计算容器已停（per-run 项目容器经 compose down 移除）
LIVE="$($DEVENV --json ps -a 2>/dev/null | jq -s --arg p "${PROJ}-e2e-${RID}" '[.[] | select((.Names // "") | startswith($p))] | length' 2>/dev/null || echo '?')"
[[ "$LIVE" == "0" ]] && ok "钉住 run 计算容器已停（per-run 项目容器已移除）" || bad "compute-stop" "live=${LIVE}（per-run 容器残留）"

# --- 2. 单 run 占用实测（窗口校准）---------------------------------------------
ART_KB="$(du -sk "$ART/$RID" 2>/dev/null | awk '{print $1}')"
DB_BYTES="$(db_query "SELECT pg_database_size('$DB')" 2>/dev/null || echo 0)"
BU_BYTES="$(s3_node "${S3_CLIENT}const{ListObjectsV2Command}=require(\"@aws-sdk/client-s3\");(async()=>{let t=0,n=0,token;do{const p=await c.send(new ListObjectsV2Command({Bucket:process.argv[1],ContinuationToken:token}));for(const o of p.Contents||[]){t+=o.Size||0;n++}token=p.IsTruncated?p.NextContinuationToken:undefined}while(token);console.log(JSON.stringify({objects:n,bytes:t}))})().catch(e=>{console.error(e.message);process.exit(1)});" "$BU" || echo '{"objects":0,"bytes":0}')"
{
  printf 'run=%s\n' "$RID"
  printf 'artifacts_kb=%s\n' "${ART_KB:-0}"
  printf 'db_bytes=%s\n' "${DB_BYTES:-0}"
  printf 'bucket=%s\n' "$BU_BYTES"
} > "$EV/footprint.txt"
ev_log "单 run 占用实测：$(tr '\n' ' ' < "$EV/footprint.txt")"
ok "单 run 占用实测落 footprint.txt（产物 ${ART_KB:-0} KB / 库 ${DB_BYTES:-0} B / bucket ${BU_BYTES}）"

# --- 3. 老化未钉住 run 启动清理；钉住豁免；开发资源完好 -------------------------
AGED="exp113-aged-$$"
ev_run explore-aged "$DEVENV" explore --run-id "$AGED"
[[ "$?" == 0 ]] && ok "老化演练 run exit 0（run=${AGED}）" || bad "explore-aged" "见 explore-aged.err"
ev_run unpin-aged "$DEVENV" e2e unpin "$AGED" --abandon --reason "回收演练：显式放弃转窗口"
[[ "$?" == 0 ]] && ok "老化 run 显式放弃解钉（转窗口）" || bad "unpin-aged" "见 unpin-aged.err"
# 开发 bucket 懒创建（首次 dev 上传才建）：显式建立以便实证「清理永不触碰开发 bucket」
s3_node "${S3_CLIENT}const{CreateBucketCommand}=require(\"@aws-sdk/client-s3\");c.send(new CreateBucketCommand({Bucket:\"ne-dev-evidence\"})).then(()=>console.log(\"created\")).catch(e=>{if(/BucketAlreadyOwnedByYou|BucketAlreadyExists/.test(e.name||e.message))console.log(\"exists\");else{console.error(e.message);process.exit(1)}});" >/dev/null \
  && ok "开发 bucket ne-dev-evidence 在场（供清理豁免实证）" || bad "dev-bucket-setup" "无法建立开发 bucket"
AGED_DB="e2e_$(printf '%s' "$AGED" | tr -c 'a-z0-9' '_')"
# 沙箱时间前拨 8 天（> 7 天窗口）触发机会式清理
NOW_REAL="$(date +%s)"; export DEVENV_E2E_NOW="$((NOW_REAL + 8 * 86400))"
TRIG="exp113-trig-$$"
ev_run explore-trigger "$DEVENV" --json explore --run-id "$TRIG"
[[ "$?" == 0 ]] && ok "触发清理的 explore exit 0（沙箱时间 +8 天）" || bad "explore-trigger" "见 explore-trigger.err"
unset DEVENV_E2E_NOW
[[ "$(jq -r '.status' "$REG/$AGED.json" 2>/dev/null)" == "recycled" ]] \
  && ok "老化未钉住 run 标 recycled（启动机会式清理）" || bad "aged-recycled" "$(jq -r '.status' "$REG/$AGED.json" 2>/dev/null)"
if db_exists "$AGED_DB"; then bad "aged-db" "$AGED_DB 未被清理"; else ok "老化 run 数据库已清理"; fi
if bucket_exists "$AGED"; then bad "aged-bucket" "$AGED 未被清理"; else ok "老化 run bucket 已清理"; fi
[[ ! -d "$ART/$AGED" ]] && ok "老化 run 产物目录已清理" || bad "aged-artifacts" "$ART/$AGED 仍在"
# 钉住 run 豁免（即使沙箱时间 +8 天）；bucket 存活在此 settled 点断言（探针可靠）
db_exists "$DB" && [[ -d "$ART/$RID" ]] && [[ "$(jq -r '.pin.pinned' "$REG/$RID.json")" == "true" ]] \
  && ok "钉住 run 豁免窗口（库/产物/pin 仍在）" || bad "pin-exempt" "钉住 run 被误清"
bucket_exists "$BU" && ok "钉住 run bucket 存活过清理（豁免窗口，${BU}）" || bad "bucket-survive" "$BU 不存在"
# 开发资源完好
db_exists natural_enforcement_dev && ok "开发库 natural_enforcement_dev 完好（永不进候选集）" || bad "dev-db" "开发库受损"
bucket_exists ne-dev-evidence && ok "开发 bucket ne-dev-evidence 完好" || bad "dev-bucket" "开发 bucket 受损"

ev_log "真跑冒烟完成：FAILURES=${FAILURES}（证据 ${EV}）"
[[ "$FAILURES" == 0 ]]